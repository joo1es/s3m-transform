export interface S3mMaterialTextureUnit {
  readonly textureId: string;
  readonly wrapS: 'REPEAT' | 'CLAMP_TO_EDGE';
  readonly wrapT: 'REPEAT' | 'CLAMP_TO_EDGE';
}

export interface S3mMaterialInfo {
  readonly id: string;
  readonly baseColorFactor: readonly [number, number, number, number];
  readonly metallicFactor: number;
  readonly roughnessFactor: number;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly alphaCutoff: number;
  readonly doubleSided: boolean;
  readonly units: readonly S3mMaterialTextureUnit[];
}

interface RawMaterialUnit {
  name?: string;
  id?: string;
  textureName?: string;
  textureunitstate?: RawMaterialUnit;
  textureUnitState?: RawMaterialUnit;
  addressmode?: { u?: number; v?: number };
  uAddressMode?: number;
  vAddressMode?: number;
}

interface RawPbr {
  baseColor?: unknown;
  baseColorFactor?: unknown;
  metallicFactor?: number;
  roughnessFactor?: number;
}

interface RawMaterialDef {
  name?: string;
  id?: string;
  type?: string;
  pass?: RawMaterialDef;
  material?: RawMaterialDef;
  diffuse?: unknown;
  baseColor?: unknown;
  baseColorFactor?: unknown;
  metallicFactor?: number;
  roughnessFactor?: number;
  alphaMode?: string;
  alphaCutoff?: number;
  cullMode?: string;
  transparentsorting?: boolean;
  textureStates?: RawMaterialUnit[];
  textureunitstates?: RawMaterialUnit[];
  pbrMetallicRoughness?: RawPbr;
}

function readRgba(v: unknown, fallback: [number, number, number, number]): [number, number, number, number] {
  if (Array.isArray(v) && v.length >= 3) {
    return [
      Number.isFinite(Number(v[0])) ? Number(v[0]) : fallback[0],
      Number.isFinite(Number(v[1])) ? Number(v[1]) : fallback[1],
      Number.isFinite(Number(v[2])) ? Number(v[2]) : fallback[2],
      v.length >= 4 && Number.isFinite(Number(v[3])) ? Number(v[3]) : fallback[3],
    ];
  }
  if (v && typeof v === 'object') {
    const o = v as { r?: number; g?: number; b?: number; a?: number; x?: number; y?: number; z?: number; w?: number };
    const r = o.r ?? o.x;
    const g = o.g ?? o.y;
    const b = o.b ?? o.z;
    const a = o.a ?? o.w;
    return [
      typeof r === 'number' && Number.isFinite(r) ? r : fallback[0],
      typeof g === 'number' && Number.isFinite(g) ? g : fallback[1],
      typeof b === 'number' && Number.isFinite(b) ? b : fallback[2],
      typeof a === 'number' && Number.isFinite(a) ? a : fallback[3],
    ];
  }
  return fallback;
}

function resolveWrap(mode: number | undefined): 'REPEAT' | 'CLAMP_TO_EDGE' {
  // SuperMap S3MContentParser.js: 0 = REPEAT, others = CLAMP_TO_EDGE
  return mode === undefined || mode === 0 ? 'REPEAT' : 'CLAMP_TO_EDGE';
}

function unwrapMaterial(entry: RawMaterialDef | undefined): RawMaterialDef | undefined {
  if (!entry) return undefined;
  const inner = entry.material ?? entry;
  if (inner.pass && typeof inner.pass === 'object') {
    return {
      ...inner.pass,
      name: inner.name ?? inner.pass.name,
      id: inner.id ?? inner.pass.id,
      type: inner.type ?? inner.pass.type,
    };
  }
  return inner;
}

/**
 * Parse S3M tile.materials JSON (compatible with v1/v2 `{material:[...]}`, v3 `{materials:[...]}`, and raw arrays)
 * into a normalized Map keyed by material id/name.
 */
export function parseS3mMaterials(materialsDoc: unknown): Map<string, S3mMaterialInfo> {
  const result = new Map<string, S3mMaterialInfo>();
  if (!materialsDoc) return result;

  let list: RawMaterialDef[] = [];
  if (Array.isArray(materialsDoc)) {
    list = materialsDoc as RawMaterialDef[];
  } else if (typeof materialsDoc === 'object') {
    const obj = materialsDoc as { materials?: unknown; material?: unknown };
    const raw = obj.materials ?? obj.material;
    if (Array.isArray(raw)) list = raw as RawMaterialDef[];
  }

  for (const entry of list) {
    const m = unwrapMaterial(entry);
    if (!m) continue;
    const id = m.name ?? m.id;
    if (!id) continue;

    const pbr = m.pbrMetallicRoughness;
    const baseColorFactor = readRgba(
      pbr?.baseColorFactor ?? pbr?.baseColor ?? m.baseColorFactor ?? m.baseColor ?? m.diffuse,
      [1, 1, 1, 1],
    );
    const metallicFactor =
      typeof (pbr?.metallicFactor ?? m.metallicFactor) === 'number'
        ? Math.max(0, Math.min(1, Number(pbr?.metallicFactor ?? m.metallicFactor)))
        : 0.0;
    const roughnessFactor =
      typeof (pbr?.roughnessFactor ?? m.roughnessFactor) === 'number'
        ? Math.max(0.04, Math.min(1, Number(pbr?.roughnessFactor ?? m.roughnessFactor)))
        : 0.88;

    const rawAlphaMode = String(m.alphaMode ?? '').trim().toUpperCase();
    let alphaMode: 'OPAQUE' | 'MASK' | 'BLEND' = 'OPAQUE';
    if (rawAlphaMode === 'BLEND' || m.transparentsorting || baseColorFactor[3] < 0.99) {
      alphaMode = 'BLEND';
    } else if (rawAlphaMode === 'MASK') {
      alphaMode = 'MASK';
    }
    const alphaCutoff =
      typeof m.alphaCutoff === 'number' && Number.isFinite(m.alphaCutoff)
        ? Math.max(0.01, Math.min(1, m.alphaCutoff))
        : 0.5;

    const cull = String(m.cullMode ?? '').trim().toUpperCase();
    const doubleSided = cull !== 'CULL_BACK' && cull !== 'BACKWARD';

    const rawUnits = m.textureStates ?? m.textureunitstates ?? [];
    const units: S3mMaterialTextureUnit[] = [];
    for (const rawU of rawUnits) {
      const u = rawU?.textureunitstate ?? rawU?.textureUnitState ?? rawU;
      if (!u) continue;
      const texId = u.id ?? u.name ?? u.textureName;
      if (!texId) continue;
      units.push({
        textureId: texId,
        wrapS: resolveWrap(u.addressmode?.u ?? u.uAddressMode),
        wrapT: resolveWrap(u.addressmode?.v ?? u.vAddressMode),
      });
    }

    result.set(id, {
      id,
      baseColorFactor,
      metallicFactor,
      roughnessFactor,
      alphaMode,
      alphaCutoff,
      doubleSided,
      units,
    });
  }

  return result;
}
