/**
 * Pure parser bridge to sibling `s3m-three` compiled core modules (zero Three.js / WebGL runtime coupling).
 */
export {
  parseS3MB,
  type ParseOptions,
  type InflateFn,
  type DecompressFn,
} from '../../../../../s3m-maplibre/packages/s3m-three/dist/core/S3MBParser.js';
export {
  parseS3MBlock,
  parseS3MBlockTextureFile,
  expandTexblockRequestNames,
  composeLeafAtlas,
  rebuildBlockTextureState,
  type S3MBlockTile,
  type S3MBlockAtlasImage,
  type LeafSprite,
} from '../../../../../s3m-maplibre/packages/s3m-three/dist/core/S3MBlockParser.js';
export {
  decodeScale,
  decodeRotation,
} from '../../../../../s3m-maplibre/packages/s3m-three/dist/core/GaussianSplat.js';
export {
  assembleTileGeometry,
  type AssembleOptions,
  type PrimitiveData,
  type PrimitiveAttributes,
  type PlainAttribute,
  type TileGeometryData,
} from '../../../../../s3m-maplibre/packages/s3m-three/dist/core/TileGeometry.js';
export {
  decodeTextureData,
  type DecodedTextureData,
} from '../../../../../s3m-maplibre/packages/s3m-three/dist/core/TextureDecode.js';
export {
  decodeTexMatrix,
  isTexCoordDisabled,
  isTexCoordWhite,
  type TexMatrix,
} from '../../../../../s3m-maplibre/packages/s3m-three/dist/core/TexCoordZ.js';
export {
  parseConfigText,
  classifyDatasetKind,
  readSpatialReference,
  usableGeoBounds,
  reprojectConfigToGeographic,
  type SpatialReference,
} from '../../../../../s3m-maplibre/packages/s3m-three/dist/tileset/config.js';
export type {
  ParsedTile,
  PageLOD,
  Geode,
  BoundingBox as S3mBoundingBox,
  S3MTexture,
} from '../../../../../s3m-maplibre/packages/s3m-three/dist/core/types.js';
