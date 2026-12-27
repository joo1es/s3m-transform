import { ecefToGeodetic, obbCorners, transformPointMat4, type Mat4, type ObbBox } from '../math/index.ts';

/** A 2D polygon ring of [lon, lat] degree coordinates. */
export type LonLatRing = ReadonlyArray<readonly [number, number]>;
/** A polygon: [outerRing, ...holeRings]. */
export type LonLatPolygon = readonly LonLatRing[];

export interface SpatialRoi {
  readonly polygons: readonly LonLatPolygon[];
  readonly bbox: readonly [number, number, number, number]; // [minLon, minLat, maxLon, maxLat]
}

/**
 * Parse a GeoJSON object (Polygon, MultiPolygon, Feature, FeatureCollection)
 * or a 4-number BBOX `[minLon, minLat, maxLon, maxLat]` into a normalized SpatialRoi.
 */
export function parseRoiGeoJson(input: unknown): SpatialRoi {
  const polygons: LonLatPolygon[] = [];

  if (Array.isArray(input) && input.length === 4 && input.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    const [minLon, minLat, maxLon, maxLat] = input as [number, number, number, number];
    polygons.push([
      [
        [minLon, minLat],
        [maxLon, minLat],
        [maxLon, maxLat],
        [minLon, maxLat],
        [minLon, minLat],
      ],
    ]);
  } else if (input && typeof input === 'object') {
    const visit = (obj: Record<string, unknown>): void => {
      const type = obj.type;
      if (type === 'FeatureCollection' && Array.isArray(obj.features)) {
        for (const f of obj.features) {
          if (f && typeof f === 'object') visit(f as Record<string, unknown>);
        }
      } else if (type === 'Feature' && obj.geometry && typeof obj.geometry === 'object') {
        visit(obj.geometry as Record<string, unknown>);
      } else if (type === 'Polygon' && Array.isArray(obj.coordinates)) {
        polygons.push(obj.coordinates as LonLatPolygon);
      } else if (type === 'MultiPolygon' && Array.isArray(obj.coordinates)) {
        for (const poly of obj.coordinates as LonLatPolygon[]) {
          polygons.push(poly);
        }
      }
    };
    visit(input as Record<string, unknown>);
  }

  if (polygons.length === 0) {
    throw new Error('Invalid ROI GeoJSON: expected Polygon, MultiPolygon, Feature, FeatureCollection, or [minLon,minLat,maxLon,maxLat]');
  }

  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const poly of polygons) {
    for (const ring of poly) {
      for (const pt of ring) {
        const lon = pt[0], lat = pt[1];
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }

  return { polygons, bbox: [minLon, minLat, maxLon, maxLat] };
}

function pointInRing(lon: number, lat: number, ring: LonLatRing): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0], yi = ring[i]![1];
    const xj = ring[j]![0], yj = ring[j]![1];
    const intersect = (yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInRoi(lon: number, lat: number, roi: SpatialRoi): boolean {
  const [minLon, minLat, maxLon, maxLat] = roi.bbox;
  if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) return false;
  for (const poly of roi.polygons) {
    if (poly.length === 0) continue;
    if (!pointInRing(lon, lat, poly[0]!)) continue;
    let inHole = false;
    for (let h = 1; h < poly.length; h++) {
      if (pointInRing(lon, lat, poly[h]!)) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

/**
 * Test whether an ENU tile OBB intersects a WGS84 SpatialRoi (conservative BBOX + corner/center check).
 */
export function obbIntersectsRoi(enuBox: ObbBox, rootTransform: Mat4, roi: SpatialRoi): boolean {
  const pts = [...obbCorners(enuBox), [enuBox[0], enuBox[1], enuBox[2]] as const];
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;

  for (const p of pts) {
    const ecef = transformPointMat4(rootTransform, p);
    const [lon, lat] = ecefToGeodetic(ecef[0], ecef[1], ecef[2]);
    if (pointInRoi(lon, lat, roi)) return true;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  // Also test if any ROI polygon vertex falls inside the tile's lon/lat footprint
  const [rMinLon, rMinLat, rMaxLon, rMaxLat] = roi.bbox;
  if (maxLon < rMinLon || minLon > rMaxLon || maxLat < rMinLat || minLat > rMaxLat) {
    return false;
  }
  for (const poly of roi.polygons) {
    for (const pt of poly[0] ?? []) {
      if (pt[0] >= minLon && pt[0] <= maxLon && pt[1] >= minLat && pt[1] <= maxLat) {
        return true;
      }
    }
  }
  return false;
}
