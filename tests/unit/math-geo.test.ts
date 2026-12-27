import { describe, expect, test } from 'bun:test';
import {
  WGS84_A,
  WGS84_E2,
  WGS84_F,
  eastNorthUpToFixedFrame,
  ecefToGeodetic,
  fixedFrameToEastNorthUp,
  geodeticToEcef,
  multiplyMat4,
  transformPointMat4,
} from '../../packages/core/src/math/index.ts';

describe('WGS84 geodetic & ENU <-> ECEF 4x4 matrices', () => {
  test('matches WGS84 ellipsoid constants', () => {
    expect(WGS84_A).toBe(6378137.0);
    expect(WGS84_F).toBeCloseTo(1 / 298.257223563, 15);
    expect(WGS84_E2).toBeCloseTo(2 * WGS84_F - WGS84_F * WGS84_F, 15);
  });

  test('geodeticToEcef and ecefToGeodetic round-trip across the globe (< 1e-6 m)', () => {
    const samples: Array<[number, number, number]> = [
      [0, 0, 0],
      [116.458, 39.912, 45.2], // Beijing CBD
      [-73.9857, 40.7484, 381.0], // NYC
      [151.2093, -33.8688, -12.5], // Sydney
      [180, 0, 500],
      [0, 89.99, 1000],
      [0, -89.99, 250],
    ];

    for (const [lon, lat, h] of samples) {
      const ecef = geodeticToEcef(lon, lat, h);
      const back = ecefToGeodetic(ecef[0], ecef[1], ecef[2]);
      expect(back[1]).toBeCloseTo(lat, 8);
      expect(back[2]).toBeCloseTo(h, 5);
      // At longitude ±180, normalize diff
      const dLon = Math.abs(((back[0] - lon + 540) % 360) - 180);
      expect(dLon).toBeLessThan(1e-8);
    }
  });

  test('eastNorthUpToFixedFrame matches analytical Cesium reference at equator and Beijing CBD', () => {
    // At (lon=0, lat=0, h=0): East=(0,1,0), North=(0,0,1), Up=(1,0,0), Origin=(WGS84_A, 0, 0)
    const mEq = eastNorthUpToFixedFrame(0, 0, 0);
    const expectedEq = [
      0, 1, 0, 0,
      0, 0, 1, 0,
      1, 0, 0, 0,
      WGS84_A, 0, 0, 1,
    ];
    for (let i = 0; i < 16; i++) {
      expect(mEq[i]).toBeCloseTo(expectedEq[i]!, 9);
    }

    // Beijing CBD (116.458°, 39.912°, 32.5m)
    const lon = 116.458;
    const lat = 39.912;
    const h = 32.5;
    const m = eastNorthUpToFixedFrame(lon, lat, h);
    const inv = fixedFrameToEastNorthUp(lon, lat, h);

    // M * inv === I within 1e-10
    const prod = multiplyMat4(m, inv);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        const expected = c === r ? 1 : 0;
        expect(prod[c * 4 + r]).toBeCloseTo(expected, 9);
      }
    }

    // Moving +100m strictly along ENU Up must match geodeticToEcef(lon, lat, h + 100)
    const up100 = transformPointMat4(m, [0, 0, 100]);
    const refUp100 = geodeticToEcef(lon, lat, h + 100);
    expect(up100[0]).toBeCloseTo(refUp100[0], 6);
    expect(up100[1]).toBeCloseTo(refUp100[1], 6);
    expect(up100[2]).toBeCloseTo(refUp100[2], 6);

    // Rotation upper-left 3x3 is orthonormal right-handed: E × N = U
    const ex = m[0]!, ey = m[1]!, ez = m[2]!;
    const nx = m[4]!, ny = m[5]!, nz = m[6]!;
    const ux = m[8]!, uy = m[9]!, uz = m[10]!;
    expect(ey * nz - ez * ny).toBeCloseTo(ux, 12);
    expect(ez * nx - ex * nz).toBeCloseTo(uy, 12);
    expect(ex * ny - ey * nx).toBeCloseTo(uz, 12);
  });
});
