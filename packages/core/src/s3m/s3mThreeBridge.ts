/**
 * Pure parser bridge to vendored `s3m-three` pure core modules (zero Three.js / WebGL / sibling-repo coupling).
 */
export {
  parseS3MB,
  type ParseOptions,
  type InflateFn,
  type DecompressFn,
} from '../../vendor/s3m-three/core/S3MBParser.js';
export {
  parseS3MBlock,
  parseS3MBlockTextureFile,
  expandTexblockRequestNames,
  composeLeafAtlas,
  rebuildBlockTextureState,
  type S3MBlockTile,
  type S3MBlockAtlasImage,
  type LeafSprite,
} from '../../vendor/s3m-three/core/S3MBlockParser.js';
export {
  decodeScale,
  decodeRotation,
} from '../../vendor/s3m-three/core/GaussianSplat.js';
export {
  assembleTileGeometry,
  type AssembleOptions,
  type PrimitiveData,
  type PrimitiveAttributes,
  type PlainAttribute,
  type TileGeometryData,
} from '../../vendor/s3m-three/core/TileGeometry.js';
export {
  decodeTextureData,
  type DecodedTextureData,
} from '../../vendor/s3m-three/core/TextureDecode.js';
export {
  decodeTexMatrix,
  isTexCoordDisabled,
  isTexCoordWhite,
  type TexMatrix,
} from '../../vendor/s3m-three/core/TexCoordZ.js';
export {
  parseConfigText,
  classifyDatasetKind,
  readSpatialReference,
  usableGeoBounds,
  reprojectConfigToGeographic,
  type SpatialReference,
} from '../../vendor/s3m-three/tileset/config.js';
export type {
  ParsedTile,
  PageLOD,
  Geode,
  BoundingBox as S3mBoundingBox,
  S3MTexture,
} from '../../vendor/s3m-three/core/types.js';
