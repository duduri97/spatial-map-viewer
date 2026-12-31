/** Just enough WGS84 to place the city, so that the build needs no map library. */
import { CITY_ORIGIN } from './city.ts';

export type Vec3 = [number, number, number];

const A = 6_378_137;
const E2 = 6.694379990141316e-3;
const RAD = Math.PI / 180;
const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LON = 111_320 * Math.cos(CITY_ORIGIN.lat * RAD);

export const cityLonLat = (e: number, n: number): [number, number] => [CITY_ORIGIN.lon + e / M_PER_DEG_LON, CITY_ORIGIN.lat + n / M_PER_DEG_LAT];

/** Earth-centred position of a point of the city. */
export function cityEcef(e: number, n: number, height: number): Vec3 {
  const [lon, lat] = cityLonLat(e, n).map((v) => v * RAD);
  const radius = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
  return [
    (radius + height) * Math.cos(lat) * Math.cos(lon),
    (radius + height) * Math.cos(lat) * Math.sin(lon),
    (radius * (1 - E2) + height) * Math.sin(lat),
  ];
}

/** Unit vectors to the east, north and up at a point of the city. */
export function cityAxes(e: number, n: number): [Vec3, Vec3, Vec3] {
  const [lon, lat] = cityLonLat(e, n).map((v) => v * RAD);
  return [
    [-Math.sin(lon), Math.cos(lon), 0],
    [-Math.sin(lat) * Math.cos(lon), -Math.sin(lat) * Math.sin(lon), Math.cos(lat)],
    [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)],
  ];
}

/** West, south, east, north in radians and the lowest and highest point, as 3D Tiles wants it. */
export function cityRegion(e0: number, n0: number, e1: number, n1: number, top: number): number[] {
  return [...cityLonLat(e0, n0), ...cityLonLat(e1, n1)].map((v) => v * RAD).concat([0, top]);
}
