/**
 * Converts between an OpenLayers 2D view (centre, EPSG:3857 resolution, rotation) and a Cesium
 * oblique camera (look-at point, range, heading, pitch) so switching 2D <-> 3D keeps the same place
 * and roughly the same ground scale.
 */

export interface MapView2D {
  lon: number;
  lat: number;
  /** OpenLayers EPSG:3857 resolution (projected metres per pixel). */
  resolution: number;
  /** OpenLayers rotation in radians (counter-clockwise, 0 = north up). */
  rotation: number;
}

export interface Camera3D {
  lon: number;
  lat: number;
  /** Distance from camera to the look-at point in metres. */
  range: number;
  /** Cesium heading in radians (clockwise from north). */
  heading: number;
  /** Cesium pitch in radians (negative = looking down). */
  pitch: number;
}

export const DEFAULT_PITCH = -Math.PI / 4;
export const MIN_RANGE = 120;
export const MAX_RANGE = 60_000;

/** Ground metres per pixel at the centre latitude. */
export function groundMpp(resolution3857: number, lat: number): number {
  return resolution3857 * Math.cos((lat * Math.PI) / 180);
}

/** OGC standard scale denominator (0.28 mm rendering pixel). */
export function scaleDenominator(resolution3857: number, lat: number): number {
  return groundMpp(resolution3857, lat) / 0.00028;
}

export function resolutionForScale(scale: number, lat: number): number {
  return (scale * 0.00028) / Math.cos((lat * Math.PI) / 180);
}

/**
 * Range at which the vertical field of view covers the same ground height as the 2D viewport.
 * fovy is the vertical field of view of the 3D camera.
 */
export function viewToCamera(view: MapView2D, viewportHeightPx: number, fovy: number, pitch = DEFAULT_PITCH): Camera3D {
  const coveredM = groundMpp(view.resolution, view.lat) * viewportHeightPx;
  const range = clamp(coveredM / 2 / Math.tan(fovy / 2), MIN_RANGE, MAX_RANGE);
  return { lon: view.lon, lat: view.lat, range, heading: normalizeAngle(-view.rotation), pitch };
}

export function cameraToView(cam: Camera3D, viewportHeightPx: number, fovy: number): MapView2D {
  const coveredM = cam.range * 2 * Math.tan(fovy / 2);
  const mpp = coveredM / viewportHeightPx;
  return {
    lon: cam.lon,
    lat: cam.lat,
    resolution: mpp / Math.cos((cam.lat * Math.PI) / 180),
    rotation: normalizeAngle(-cam.heading),
  };
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** Normalises to (-PI, PI]. */
export function normalizeAngle(rad: number): number {
  let a = rad % (2 * Math.PI);
  if (a <= -Math.PI) a += 2 * Math.PI;
  if (a > Math.PI) a -= 2 * Math.PI;
  return a;
}
