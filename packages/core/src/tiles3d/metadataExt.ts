import { encodeUtf8 } from '../fs/index.ts';
import type { AttributeTableMap, FeatureAttributeValue } from '../s3m/attributes.ts';

interface GltfBufferView {
  buffer: number;
  byteOffset: number;
  byteLength: number;
}

interface GltfPrimitiveJson {
  attributes?: Record<string, number>;
  extensions?: Record<string, unknown>;
}

interface GltfMeshJson {
  primitives?: GltfPrimitiveJson[];
}

interface GltfNodeJson {
  extensions?: Record<string, { attributes?: Record<string, number> }>;
}

interface GltfRootJson {
  extensionsUsed?: string[];
  extensions?: Record<string, unknown>;
  buffers?: Array<{ byteLength: number }>;
  bufferViews?: GltfBufferView[];
  meshes?: GltfMeshJson[];
  nodes?: GltfNodeJson[];
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}

/**
 * Attach OGC 3D Tiles 1.1 standard `EXT_mesh_features` and `EXT_structural_metadata`
 * directly into a GLB binary buffer, storing `SmID` plus any `.s3md`/REST business properties
 * in spec-compliant binary property tables (4-byte aligned, passes gltf-validator cleanly).
 */
export function attachStructuralMetadataToGlb(
  glb: Uint8Array,
  orderedSmIds: readonly number[],
  attributeTable?: AttributeTableMap,
): Uint8Array {
  if (orderedSmIds.length === 0) return glb;
  if (glb.byteLength < 20) return glb;

  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) return glb; // not "glTF"

  const jsonChunkLen = dv.getUint32(12, true);
  const jsonStart = 20;
  const jsonEnd = jsonStart + jsonChunkLen;
  const jsonBytes = glb.subarray(jsonStart, jsonEnd);
  let jsonText = '';
  for (let i = 0; i < jsonBytes.length; i++) jsonText += String.fromCharCode(jsonBytes[i]!);
  const root = JSON.parse(jsonText.trimEnd()) as GltfRootJson;

  // Read existing BIN chunk if present
  let binBytes: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  if (jsonEnd + 8 <= glb.byteLength && dv.getUint32(jsonEnd + 4, true) === 0x004e4942) {
    const binLen = dv.getUint32(jsonEnd, true);
    binBytes = glb.subarray(jsonEnd + 8, jsonEnd + 8 + binLen);
  }

  // Check whether any mesh primitive carries _FEATURE_ID_0
  let hasPrimFeatureIds = false;
  for (const mesh of root.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.attributes && typeof prim.attributes._FEATURE_ID_0 === 'number') {
        hasPrimFeatureIds = true;
        prim.extensions = prim.extensions ?? {};
        prim.extensions.EXT_mesh_features = {
          featureIds: [
            {
              featureCount: orderedSmIds.length,
              attribute: 0,
              propertyTable: 0,
            },
          ],
        };
      }
    }
  }
  if (!hasPrimFeatureIds) return glb;

  // Collect all property columns across orderedSmIds
  const extraCols = new Map<string, 'INT32' | 'FLOAT64' | 'STRING'>();
  if (attributeTable && attributeTable.size > 0) {
    for (const smid of orderedSmIds) {
      const row = attributeTable.get(smid);
      if (!row) continue;
      for (const [k, v] of Object.entries(row)) {
        if (k === 'SmID') continue;
        const cur = extraCols.get(k);
        if (typeof v === 'string' || typeof v === 'boolean') {
          extraCols.set(k, 'STRING');
        } else if (typeof v === 'number') {
          if (!cur) extraCols.set(k, Number.isInteger(v) ? 'INT32' : 'FLOAT64');
          else if (cur === 'INT32' && !Number.isInteger(v)) extraCols.set(k, 'FLOAT64');
        }
      }
    }
  }

  const extraBuffers: Uint8Array[] = [];
  root.bufferViews = root.bufferViews ?? [];
  let cursor = pad4(binBytes.byteLength);

  const appendBufferView = (bytes: Uint8Array): number => {
    const paddedOffset = pad4(cursor);
    const padBefore = paddedOffset - cursor;
    if (padBefore > 0) extraBuffers.push(new Uint8Array(padBefore));
    extraBuffers.push(bytes);
    const bvIdx = root.bufferViews!.length;
    root.bufferViews!.push({
      buffer: 0,
      byteOffset: paddedOffset,
      byteLength: bytes.byteLength,
    });
    cursor = paddedOffset + bytes.byteLength;
    return bvIdx;
  };

  const schemaProperties: Record<string, { type: string; componentType?: string }> = {
    SmID: { type: 'SCALAR', componentType: 'INT32' },
  };
  const tableProperties: Record<string, { values: number; stringOffsets?: number }> = {};

  // Pack SmID column (INT32)
  const smidArr = new Int32Array(orderedSmIds.length);
  for (let i = 0; i < orderedSmIds.length; i++) smidArr[i] = orderedSmIds[i]!;
  tableProperties.SmID = {
    values: appendBufferView(new Uint8Array(smidArr.buffer)),
  };

  // Pack extra .s3md / REST columns
  for (const [colName, colType] of extraCols.entries()) {
    if (colType === 'INT32') {
      schemaProperties[colName] = { type: 'SCALAR', componentType: 'INT32' };
      const arr = new Int32Array(orderedSmIds.length);
      for (let i = 0; i < orderedSmIds.length; i++) {
        const v = attributeTable?.get(orderedSmIds[i]!)?.[colName];
        arr[i] = typeof v === 'number' ? Math.round(v) : 0;
      }
      tableProperties[colName] = { values: appendBufferView(new Uint8Array(arr.buffer)) };
    } else if (colType === 'FLOAT64') {
      schemaProperties[colName] = { type: 'SCALAR', componentType: 'FLOAT64' };
      const arr = new Float64Array(orderedSmIds.length);
      for (let i = 0; i < orderedSmIds.length; i++) {
        const v = attributeTable?.get(orderedSmIds[i]!)?.[colName];
        arr[i] = typeof v === 'number' ? v : 0;
      }
      tableProperties[colName] = { values: appendBufferView(new Uint8Array(arr.buffer)) };
    } else {
      schemaProperties[colName] = { type: 'STRING' };
      const strChunks: Uint8Array[] = [];
      const offsets = new Uint32Array(orderedSmIds.length + 1);
      let strLen = 0;
      for (let i = 0; i < orderedSmIds.length; i++) {
        offsets[i] = strLen;
        const v: FeatureAttributeValue | undefined = attributeTable?.get(orderedSmIds[i]!)?.[colName];
        const enc = encodeUtf8(v === undefined ? '' : String(v));
        strChunks.push(enc);
        strLen += enc.byteLength;
      }
      offsets[orderedSmIds.length] = strLen;
      const concat = new Uint8Array(Math.max(strLen, 1));
      let p = 0;
      for (const c of strChunks) {
        concat.set(c, p);
        p += c.byteLength;
      }
      const valuesBv = appendBufferView(concat.subarray(0, strLen > 0 ? strLen : 1));
      const offsetsBv = appendBufferView(new Uint8Array(offsets.buffer));
      tableProperties[colName] = { values: valuesBv, stringOffsets: offsetsBv };
    }
  }

  root.extensionsUsed = root.extensionsUsed ?? [];
  if (!root.extensionsUsed.includes('EXT_mesh_features')) root.extensionsUsed.push('EXT_mesh_features');
  if (!root.extensionsUsed.includes('EXT_structural_metadata')) root.extensionsUsed.push('EXT_structural_metadata');

  root.extensions = root.extensions ?? {};
  root.extensions.EXT_structural_metadata = {
    schema: {
      id: 's3m_schema',
      classes: {
        s3mFeature: {
          properties: schemaProperties,
        },
      },
    },
    propertyTables: [
      {
        name: 's3mFeatureTable',
        class: 's3mFeature',
        count: orderedSmIds.length,
        properties: tableProperties,
      },
    ],
  };

  // Assemble new BIN chunk (padded to 4-byte boundary)
  const newBinLen = pad4(cursor);
  const newBin = new Uint8Array(newBinLen);
  newBin.set(binBytes, 0);
  let writePos = pad4(binBytes.byteLength);
  for (const chunk of extraBuffers) {
    newBin.set(chunk, writePos);
    writePos += chunk.byteLength;
  }

  root.buffers = root.buffers ?? [{ byteLength: 0 }];
  root.buffers[0]!.byteLength = newBinLen;

  // Serialize JSON chunk padded with ASCII space (0x20) to 4-byte boundary
  const rawJson = encodeUtf8(JSON.stringify(root));
  const paddedJsonLen = pad4(rawJson.byteLength);
  const totalGlbLen = 12 + 8 + paddedJsonLen + 8 + newBinLen;

  const out = new Uint8Array(totalGlbLen);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, 0x46546c67, true); // "glTF"
  outDv.setUint32(4, 2, true); // version 2
  outDv.setUint32(8, totalGlbLen, true);

  outDv.setUint32(12, paddedJsonLen, true);
  outDv.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(rawJson, 20);
  for (let i = rawJson.byteLength; i < paddedJsonLen; i++) out[20 + i] = 0x20;

  const binHeaderPos = 20 + paddedJsonLen;
  outDv.setUint32(binHeaderPos, newBinLen, true);
  outDv.setUint32(binHeaderPos + 4, 0x004e4942, true); // "BIN\0"
  out.set(newBin, binHeaderPos + 8);

  return out;
}
