import { dirnameRelPath, joinRelPath, type TileFS } from '../fs/index.ts';
import {
  composeLeafAtlas,
  expandTexblockRequestNames,
  parseS3MBlock,
  parseS3MBlockTextureFile,
  rebuildBlockTextureState,
  type InflateFn,
  type LeafSprite,
  type S3MBlockAtlasImage,
  type S3MBlockTile,
} from './s3mThreeBridge.ts';

/**
 * Parse an `.s3mblock` tile and resolve any external `.texblock` sprite atlases from `TileFS`
 * (works identically for local directories and online iServer HTTP sources).
 */
export async function parseS3mBlockWithExternalAtlases(
  arrayBuffer: ArrayBuffer,
  tileRelPath: string,
  inputFs: TileFS,
  inflate?: InflateFn,
  texblockCache = new Map<string, S3MBlockAtlasImage[] | null>(),
): Promise<S3MBlockTile> {
  const tile = await parseS3MBlock(arrayBuffer, inflate ? { inflate } : undefined);
  const tileDir = dirnameRelPath(tileRelPath);
  let mutated = false;

  for (const tex of Object.values(tile.texturePackage ?? {})) {
    if (tex.data || !tex.requestNames || tex.requestNames.length === 0) continue;

    const plan = expandTexblockRequestNames(tex.requestNames);
    const sprites = new Map<string, LeafSprite>();

    for (const reqFile of plan.names) {
      const reqPath = joinRelPath(tileDir, reqFile);
      let imgs = texblockCache.get(reqPath);
      if (imgs === undefined) {
        const rawBytes = await inputFs.readBytes(reqPath);
        if (!rawBytes) {
          texblockCache.set(reqPath, null);
          imgs = null;
        } else {
          const ab = new Uint8Array(rawBytes).buffer;
          imgs = await parseS3MBlockTextureFile(ab, inflate ? { inflate } : undefined);
          texblockCache.set(reqPath, imgs);
        }
      }
      if (!imgs) continue;
      for (const img of imgs) {
        if (!img.id) continue;
        sprites.set(img.id, { source: reqFile, image: img });
        if (img.id === tex.id && img.data && img.width > 0 && img.height > 0) {
          tex.data = img.data;
          tex.width = img.width;
          tex.height = img.height;
          tex.compressType = img.compressType;
          tex.pixelFormat = img.pixelFormat;
          tex.flipY = true;
          mutated = true;
        }
      }
    }

    if (!tex.data && sprites.size > 0 && tex.subTexInfos.length > 0) {
      const composed = composeLeafAtlas(tex, sprites);
      if (composed) {
        tex.data = composed.data;
        tex.width = composed.width;
        tex.height = composed.height;
        tex.compressType = composed.compressType ?? 0;
        tex.pixelFormat = composed.pixelFormat ?? 28;
        tex.flipY = composed.compressed ? true : false;
        tex.composed = true;
        mutated = true;
      }
    }
  }

  if (mutated) {
    rebuildBlockTextureState(tile);
  }
  return tile;
}
