import type { TileFS } from '../fs/index.ts';
import { obbCorners, type ObbBox } from '../math/index.ts';
import type { TilesetJson, TilesetNodeJson } from '../pipeline/s3mTo3dTiles.ts';

export interface TilesetSchemaIssue {
  readonly pointer: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

/**
 * Validate an OGC 3D Tiles 1.1 `tileset.json` against structural schema & spatial invariants:
 * - asset.version === '1.1'
 * - finite 16-element root.transform & 12-element boundingVolume.box
 * - valid refine ('REPLACE' | 'ADD')
 * - leaf geometricError === 0 & monotonic parent.geometricError >= child.geometricError
 * - parent bounding box strictly encloses all child bounding box corners
 * - referenced content URIs exist in outputFs
 */
export async function validateTilesetSchema(
  tileset: TilesetJson,
  outputFs?: TileFS,
): Promise<TilesetSchemaIssue[]> {
  const issues: TilesetSchemaIssue[] = [];

  if (!tileset.asset || tileset.asset.version !== '1.1') {
    issues.push({
      pointer: '/asset/version',
      severity: 'error',
      message: `Expected OGC 3D Tiles asset.version "1.1", got "${String(tileset.asset?.version)}"`,
    });
  }
  if (!Number.isFinite(tileset.geometricError) || tileset.geometricError < 0) {
    issues.push({
      pointer: '/geometricError',
      severity: 'error',
      message: `Invalid root tileset geometricError: ${tileset.geometricError}`,
    });
  }

  const checkNode = async (node: TilesetNodeJson, ptr: string): Promise<void> => {
    const box = node.boundingVolume?.box;
    if (!Array.isArray(box) || box.length !== 12 || !box.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      issues.push({
        pointer: `${ptr}/boundingVolume/box`,
        severity: 'error',
        message: 'boundingVolume.box must be 12 finite numbers',
      });
    }

    if (node.transform !== undefined) {
      if (
        !Array.isArray(node.transform) ||
        node.transform.length !== 16 ||
        !node.transform.every((n) => typeof n === 'number' && Number.isFinite(n))
      ) {
        issues.push({
          pointer: `${ptr}/transform`,
          severity: 'error',
          message: 'transform must be 16 finite numbers',
        });
      }
    }

    if (node.refine !== undefined && node.refine !== 'REPLACE' && node.refine !== 'ADD') {
      issues.push({
        pointer: `${ptr}/refine`,
        severity: 'error',
        message: `Invalid refine value "${String(node.refine)}" (expected REPLACE or ADD)`,
      });
    }

    if (!Number.isFinite(node.geometricError) || node.geometricError < 0) {
      issues.push({
        pointer: `${ptr}/geometricError`,
        severity: 'error',
        message: `Invalid geometricError: ${node.geometricError}`,
      });
    }

    if (node.content?.uri && outputFs) {
      const exists = outputFs.exists
        ? await outputFs.exists(node.content.uri)
        : (await outputFs.readBytes(node.content.uri)) !== null;
      if (!exists) {
        issues.push({
          pointer: `${ptr}/content/uri`,
          severity: 'error',
          message: `Referenced content URI does not exist: ${node.content.uri}`,
        });
      }
    }

    const children = node.children ?? [];
    if (children.length === 0) {
      if (node.geometricError !== 0 && !node.content?.uri?.endsWith('.json')) {
        issues.push({
          pointer: `${ptr}/geometricError`,
          severity: 'error',
          message: `Leaf tile must have geometricError === 0 (got ${node.geometricError})`,
        });
      }
    } else {
      for (let i = 0; i < children.length; i++) {
        const child = children[i]!;
        const cPtr = `${ptr}/children/${i}`;
        if (child.geometricError > node.geometricError + 1e-6) {
          issues.push({
            pointer: `${cPtr}/geometricError`,
            severity: 'error',
            message: `Child geometricError (${child.geometricError}) exceeds parent (${node.geometricError})`,
          });
        }
        // Check parent-encloses-child OBB (for axis-aligned parent boxes)
        if (Array.isArray(box) && box.length === 12 && Array.isArray(child.boundingVolume?.box) && child.boundingVolume.box.length === 12) {
          const [pcx, pcy, pcz, phx, pxy, pxz, pyx, phy, pyz, pzx, pzy, phz] = box as unknown as ObbBox;
          const isAxisAligned =
            Math.abs(pxy) < 1e-9 && Math.abs(pxz) < 1e-9 &&
            Math.abs(pyx) < 1e-9 && Math.abs(pyz) < 1e-9 &&
            Math.abs(pzx) < 1e-9 && Math.abs(pzy) < 1e-9;
          if (isAxisAligned) {
            for (const [cx, cy, cz] of obbCorners(child.boundingVolume.box as unknown as ObbBox)) {
              if (
                Math.abs(cx - pcx) > Math.abs(phx) + 1e-3 ||
                Math.abs(cy - pcy) > Math.abs(phy) + 1e-3 ||
                Math.abs(cz - pcz) > Math.abs(phz) + 1e-3
              ) {
                issues.push({
                  pointer: `${cPtr}/boundingVolume/box`,
                  severity: 'warning',
                  message: 'Child boundingVolume extends outside parent boundingVolume',
                });
                break;
              }
            }
          }
        }
        await checkNode(child, cPtr);
      }
    }
  };

  if (!tileset.root) {
    issues.push({ pointer: '/root', severity: 'error', message: 'Missing root node' });
  } else {
    await checkNode(tileset.root, '/root');
  }

  return issues;
}
