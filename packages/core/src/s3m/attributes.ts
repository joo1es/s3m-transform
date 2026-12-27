import { decodeTextAuto } from '../fs/index.ts';
import type { InflateFn } from './s3mThreeBridge.ts';

export type FeatureAttributeValue = string | number | boolean;
export type FeatureAttributeRow = Record<string, FeatureAttributeValue>;
export type AttributeTableMap = Map<number, FeatureAttributeRow>;

function normalizeValue(v: unknown): FeatureAttributeValue | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'boolean') return v;
  return undefined;
}

function extractSmid(obj: Record<string, unknown>): number | null {
  for (const key of ['SmID', 'SMID', 'smid', 'smId', 'id', 'ID', 'featureId']) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
    if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) return Number(val.trim());
  }
  return null;
}

/**
 * Parse SuperMap `.s3md` (zlib-compressed or plain JSON) or JSON feature attribute tables
 * into a normalized `Map<SmID, Record<field, value>>`.
 */
export function parseS3mdAttributes(
  bytes: Uint8Array,
  inflate?: (data: Uint8Array) => Uint8Array,
): AttributeTableMap {
  let payload = bytes;
  // Detect zlib header (0x78 0x01 / 0x5E / 0x9C / 0xDA)
  if (
    inflate &&
    bytes.byteLength >= 2 &&
    bytes[0] === 0x78 &&
    (bytes[1] === 0x01 || bytes[1] === 0x5e || bytes[1] === 0x9c || bytes[1] === 0xda)
  ) {
    try {
      payload = inflate(bytes);
    } catch {
      payload = bytes;
    }
  }

  const { text } = decodeTextAuto(payload);
  const doc = JSON.parse(text) as unknown;
  const map: AttributeTableMap = new Map();

  const ingestRow = (raw: Record<string, unknown>): void => {
    // Handle SuperMap `{ fieldNames: [...], fieldValues: [...] }` format
    if (Array.isArray(raw.fieldNames) && Array.isArray(raw.fieldValues)) {
      const flat: Record<string, unknown> = {};
      if (raw.ID !== undefined) flat.SmID = raw.ID;
      for (let i = 0; i < raw.fieldNames.length; i++) {
        const name = String(raw.fieldNames[i]);
        flat[name] = raw.fieldValues[i];
      }
      ingestRow(flat);
      return;
    }

    const smid = extractSmid(raw);
    if (smid === null) return;

    const row: FeatureAttributeRow = {};
    for (const [k, v] of Object.entries(raw)) {
      const norm = normalizeValue(v);
      if (norm !== undefined) row[k] = norm;
    }
    row.SmID = smid;
    map.set(smid, row);
  };

  if (Array.isArray(doc)) {
    for (const item of doc) {
      if (item && typeof item === 'object') ingestRow(item as Record<string, unknown>);
    }
  } else if (doc && typeof doc === 'object') {
    const obj = doc as Record<string, unknown>;
    const listCandidates = [
      obj['s3m:attInfos'],
      obj.attInfos,
      obj.layerInfos,
      obj.features,
      obj.records,
    ];
    let foundList = false;
    for (const cand of listCandidates) {
      if (Array.isArray(cand)) {
        foundList = true;
        for (const item of cand) {
          if (item && typeof item === 'object') {
            const sub = item as Record<string, unknown>;
            if (Array.isArray(sub.records)) {
              for (const r of sub.records) {
                if (r && typeof r === 'object') ingestRow(r as Record<string, unknown>);
              }
            } else {
              ingestRow(sub);
            }
          }
        }
      }
    }
    if (!foundList) {
      // Map of { "236": { Name: "CCTV", Height: 234 } }
      for (const [k, v] of Object.entries(obj)) {
        if (/^-?\d+$/.test(k) && v && typeof v === 'object') {
          ingestRow({ SmID: Number(k), ...(v as Record<string, unknown>) });
        }
      }
    }
  }

  return map;
}
