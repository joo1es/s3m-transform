/** 3D vector / coordinate tuple [x, y, z]. */
export type Vec3 = readonly [number, number, number];

/** 4x4 column-major affine/homogeneous transform matrix (glTF & 3D Tiles standard). */
export type Mat4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

/**
 * 12-float Oriented Bounding Box (`boundingVolume.box` in OGC 3D Tiles):
 * [cx, cy, cz, xx, xy, xz, yx, yy, yz, zx, zy, zz]
 */
export type ObbBox = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
  number, number, number,
];
