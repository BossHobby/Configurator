import {
  COORD_SCALE,
  WaypointType,
  distance,
  localPoint,
  pathAltitude,
  pathReach,
  type GeoPoint,
  type MissionIssue,
  type MissionLeg,
  type PathVertex,
  type Waypoint,
} from "./mission.ts";

import { decodePng } from "./png.ts";
import { tileCache, type TileCachePolicy } from "./tile-cache.ts";

// Terrarium-encoded elevation tiles from the AWS Terrain Tiles open dataset:
// metres above sea level, mostly SRTM at about 30 m. Like the basemap, every
// request reveals the viewed area to the provider.
export const TERRAIN_URL =
  "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
// About 19 m per pixel at the equator, finer than the source data.
export const TERRAIN_ZOOM = 13;
// The data has not changed since 2017; about 120 kB a tile.
export const TERRAIN_CACHE: TileCachePolicy = {
  name: "terrain",
  maxAge: Infinity,
  maxTiles: 400,
};
// The data is bare ground: trees and buildings are not in it, and it is off by
// 10 to 15 m in places. Warn below this much clearance.
export const TERRAIN_CLEARANCE_WARN = 25;
// A Land waypoint's ground further than this from the elevation data is
// flagged: beyond the data's own error, most likely a flight altitude left
// in the field.
export const LAND_GROUND_WARN = 15;

const TILE_SIZE = 256;
// About 256 kB each; enough for a route across a few tens of kilometres.
const CACHE_TILES = 64;

// Terrarium packs metres as R * 256 + G + B / 256 - 32768.
export function decodeTerrarium(rgba: ArrayLike<number>): Float32Array {
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) {
    out[i] =
      rgba[i * 4] * 256 + rgba[i * 4 + 1] + rgba[i * 4 + 2] / 256 - 32768;
  }
  return out;
}

// Web Mercator position in pixels of the whole world at zoom z.
export function worldPixel(p: GeoPoint, z = TERRAIN_ZOOM) {
  const size = TILE_SIZE * 2 ** z;
  const lat = Math.max(Math.min(p.lat / COORD_SCALE, 85.0511), -85.0511);
  const rad = (lat * Math.PI) / 180;
  return {
    x: ((p.lon / COORD_SCALE + 180) / 360) * size,
    y: ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * size,
  };
}

export type TileLoader = (
  z: number,
  x: number,
  y: number,
) => Promise<Float32Array>;

async function fetchTile(z: number, x: number, y: number) {
  const url = TERRAIN_URL.replace("{z}", String(z))
    .replace("{x}", String(x))
    .replace("{y}", String(y));
  const blob = await tileCache().get(url, TERRAIN_CACHE);
  const png = await decodePng(new Uint8Array(await blob.arrayBuffer()));
  if (png.width != TILE_SIZE || png.height != TILE_SIZE)
    throw new Error(`terrain tile is ${png.width}x${png.height}`);
  return decodeTerrarium(png.rgba);
}

export class Terrain {
  private tiles = new Map<string, Promise<Float32Array>>();
  private ready = new Map<string, Float32Array>();

  private loader: TileLoader;
  private zoom: number;

  constructor(loader: TileLoader = fetchTile, zoom = TERRAIN_ZOOM) {
    this.loader = loader;
    this.zoom = zoom;
  }

  private key(x: number, y: number) {
    return `${x}/${y}`;
  }

  // Loads every tile the points need, so sampling them is synchronous.
  // Rejects when a tile cannot be loaded; the next call retries it.
  async load(points: GeoPoint[]) {
    const max = 2 ** this.zoom;
    const needed = new Set<string>();
    for (const p of points) {
      const { x, y } = worldPixel(p, this.zoom);
      // Bilinear sampling reads the next pixel, which can be the next tile.
      for (const px of [x, x + 1]) {
        for (const py of [y, y + 1]) {
          const tx = Math.floor(px / TILE_SIZE) % max;
          const ty = Math.min(Math.floor(py / TILE_SIZE), max - 1);
          needed.add(this.key(tx, ty));
        }
      }
    }
    await Promise.all(
      [...needed].map((key) => {
        let tile = this.tiles.get(key);
        if (!tile) {
          const [x, y] = key.split("/").map(Number);
          tile = this.loader(this.zoom, x, y).then(
            (data) => {
              this.ready.set(key, data);
              this.evict();
              return data;
            },
            (err) => {
              this.tiles.delete(key);
              throw err;
            },
          );
          this.tiles.set(key, tile);
        } else if (this.ready.has(key)) {
          // Most recently used last.
          const data = this.ready.get(key)!;
          this.ready.delete(key);
          this.ready.set(key, data);
        }
        return tile;
      }),
    );
  }

  private evict() {
    for (const key of this.ready.keys()) {
      if (this.ready.size <= CACHE_TILES) break;
      this.ready.delete(key);
      this.tiles.delete(key);
    }
  }

  private pixel(x: number, y: number) {
    const max = 2 ** this.zoom;
    const tx = Math.floor(x / TILE_SIZE) % max;
    const ty = Math.min(Math.floor(y / TILE_SIZE), max - 1);
    const tile = this.ready.get(this.key(tx, ty));
    if (!tile) return NaN;
    const px = Math.floor(x) % TILE_SIZE;
    const py = Math.min(Math.floor(y) - ty * TILE_SIZE, TILE_SIZE - 1);
    return tile[py * TILE_SIZE + px];
  }

  // Ground elevation in metres above sea level, NaN until its tiles loaded.
  elevation(p: GeoPoint) {
    const { x, y } = worldPixel(p, this.zoom);
    // Pixel values sit at pixel centres.
    const fx = x - 0.5;
    const fy = y - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const dx = fx - x0;
    const dy = fy - y0;
    const top = this.pixel(x0, y0) * (1 - dx) + this.pixel(x0 + 1, y0) * dx;
    const bottom =
      this.pixel(x0, y0 + 1) * (1 - dx) + this.pixel(x0 + 1, y0 + 1) * dx;
    return top * (1 - dy) + bottom * dy;
  }
}

// Terrain samples along a route, at least this far apart.
const TERRAIN_STEP = 10;
const TERRAIN_SAMPLES = 400;

// Where along a route of this length the terrain is sampled.
export function routeSamples(route: GeoPoint[], routeDistance: number) {
  return sampleRoute(
    route,
    Math.max(TERRAIN_STEP, routeDistance / TERRAIN_SAMPLES),
  );
}

// Points every `step` metres along the polyline, including each vertex, with
// the distance from its start.
export function sampleRoute(route: GeoPoint[], step: number) {
  const out: { point: GeoPoint; d: number }[] = [];
  let d = 0;
  for (let i = 0; i < route.length; i++) {
    if (i == 0) {
      out.push({ point: route[0], d: 0 });
      continue;
    }
    const a = route[i - 1];
    const b = route[i];
    const length = distance(a, b);
    const n = Math.max(1, Math.ceil(length / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push({
        point: {
          lat: a.lat + (b.lat - a.lat) * t,
          lon: a.lon + (b.lon - a.lon) * t,
        },
        d: d + length * t,
      });
    }
    d += length;
  }
  return out;
}

export interface ProfileSample {
  d: number; // meters along the route
  ground: number; // meters above the launch point's ground
  flight: number; // lowest planned altitude here, meters above launch
}

// Ground and the planned path on one scale: above the launch point.
export function terrainProfile(
  ground: { d: number; elevation: number }[],
  launchElevation: number,
  path: PathVertex[],
): ProfileSample[] {
  return ground.map(({ d, elevation }) => ({
    d,
    ground: elevation - launchElevation,
    flight: pathAltitude(path, d),
  }));
}

// Lowest clearance over (from, to], skipping the climb out from the ground.
export function lowestClearance(
  profile: ProfileSample[],
  from: number,
  to: number,
  takeoff: number,
) {
  let lowest: ProfileSample | undefined;
  for (const s of profile) {
    if (s.d <= from || s.d > to || s.d <= takeoff) continue;
    if (!lowest || s.flight - s.ground < lowest.flight - lowest.ground)
      lowest = s;
  }
  return lowest && { d: lowest.d, clearance: lowest.flight - lowest.ground };
}

// The climb out from the ground is not checked against terrain, up to #1 or
// the warning clearance, whichever is lower. Without home the path starts at
// #1, in the air.
export function takeoffDistance(
  path: PathVertex[],
  waypoints: Waypoint[],
  fromHome: boolean,
) {
  if (!fromHome || !waypoints.length) return 0;
  const reach = pathReach(
    path,
    Math.min(waypoints[0].alt, TERRAIN_CLEARANCE_WARN),
  );
  return Number.isFinite(reach)
    ? reach
    : (path.find((v) => v.index == 0)?.d ?? 0);
}

// Legs that pass closer to the ground than the warning clearance. Legs start
// at home when it is known, so the arrival leg of a waypoint is offset by one.
export function terrainIssues(
  profile: ProfileSample[],
  legs: MissionLeg[],
  takeoff: number,
  fromHome: boolean,
  waypointCount: number,
): MissionIssue[] {
  if (!profile.length) return [];
  const issues: MissionIssue[] = [];
  const offset = fromHome ? 0 : 1;
  let from = 0;
  legs.forEach((leg, i) => {
    const to = from + leg.distance;
    const low = lowestClearance(profile, from, to, takeoff);
    from = to;
    if (!low || low.clearance >= TERRAIN_CLEARANCE_WARN) return;
    const index = i + offset;
    const name =
      index < waypointCount ? `The leg to #${index + 1}` : "The return home";
    issues.push({
      level: "warning",
      index: index < waypointCount ? index : undefined,
      msg:
        low.clearance < 0
          ? `${name} runs ${Math.round(-low.clearance)} m into the ground.`
          : `${name} passes ${Math.round(low.clearance)} m above the ground, not counting trees and buildings.`,
    });
  });
  return issues;
}

// A flight altitude too close to the ground below it, or a landing's ground
// far from the elevation data. above: meters above the ground there.
export function groundWarn(wp: Waypoint, above: number) {
  return wp.type == WaypointType.Land
    ? Math.abs(above) > LAND_GROUND_WARN
    : above < TERRAIN_CLEARANCE_WARN;
}

// Radio waves bend round the earth's curve as if it were a third larger.
const SIGHT_EARTH = (4 / 3) * 6371000; // meters
// Meters between ground samples along a line, about a pixel of the data.
const SIGHT_STEP = 20;
// The pilot's antenna above the ground at home or the takeoff.
export const PILOT_HEIGHT = 1.5;

// Points along the line between two antennas, every SIGHT_STEP meters, ends
// left out, with their distance from the first.
function sightLine(from: GeoPoint, to: GeoPoint) {
  const total = distance(from, to);
  const n = Math.ceil(total / SIGHT_STEP);
  const points: { point: GeoPoint; d: number }[] = [];
  for (let i = 1; i < n; i++) {
    const t = i / n;
    points.push({
      point: {
        lat: from.lat + (to.lat - from.lat) * t,
        lon: from.lon + (to.lon - from.lon) * t,
      },
      d: total * t,
    });
  }
  return { total, points };
}

// Every point the sight lines from one antenna to the others sample, to load
// their tiles first.
export function sightPoints(from: GeoPoint, targets: GeoPoint[]) {
  return targets.flatMap((to) =>
    sightLine(from, to).points.map((s) => s.point),
  );
}

// The lowest height above sea at `to` from which the craft sees an antenna at
// `from`, `eye` meters above sea, over the ground between them. A link
// weakens before the line touches the ground, and the data is off by 10 to
// 15 m: keep a margin above it. Needs the tiles of sightPoints() loaded.
export function sightAltitude(
  terrain: Terrain,
  from: GeoPoint,
  eye: number,
  to: GeoPoint,
) {
  const { total, points } = sightLine(from, to);
  let need = -Infinity;
  for (const { point, d } of points) {
    // The earth's bulge between the two raises the ground toward the line.
    const obstacle =
      terrain.elevation(point) + (d * (total - d)) / (2 * SIGHT_EARTH);
    // The line passes eye + t * (craft - eye) here.
    need = Math.max(need, eye + ((obstacle - eye) * total) / d);
  }
  return need;
}

export interface SightSample {
  d: number; // meters along the route
  need: number; // meters above launch the craft needs here to keep its link
  flight: number; // its planned altitude here, meters above launch
}

export interface LegSight {
  blocked: number; // meters of the leg flown out of sight
  need: number; // the most altitude above launch it needs there
}

// Where each leg flies out of sight of the pilot, skipping the climb out
// from the ground, undefined for a leg in sight throughout.
export function legSight(
  samples: SightSample[],
  legs: MissionLeg[],
  takeoff: number,
): (LegSight | undefined)[] {
  let from = 0;
  return legs.map((leg) => {
    const to = from + leg.distance;
    let blocked = 0;
    let need = -Infinity;
    let prev: SightSample | undefined;
    for (const s of samples) {
      if (s.d < from || s.d > to || s.d <= takeoff) continue;
      if (s.flight < s.need) {
        need = Math.max(need, s.need);
        if (prev && prev.flight < prev.need) blocked += s.d - prev.d;
      }
      prev = s;
    }
    from = to;
    return Number.isFinite(need) ? { blocked, need } : undefined;
  });
}

// Landings warned about on ground steeper than this, in degrees. The data
// evens out the ground over 20 to 30 m, so small steep spots go unseen.
export const LAND_SLOPE_WARN = 12;
// Meters each way the slope at a landing is measured over.
const SLOPE_SPAN = 25;

// Degrees the ground slopes at a point, from the data around it.
export function groundSlope(terrain: Terrain, p: GeoPoint) {
  const at = (north: number, east: number) =>
    terrain.elevation(localPoint(p, north, east));
  const dn = (at(SLOPE_SPAN, 0) - at(-SLOPE_SPAN, 0)) / (2 * SLOPE_SPAN);
  const de = (at(0, SLOPE_SPAN) - at(0, -SLOPE_SPAN)) / (2 * SLOPE_SPAN);
  return (Math.atan(Math.hypot(dn, de)) * 180) / Math.PI;
}

// The points groundSlope() reads, to load their tiles first.
export function slopePoints(p: GeoPoint) {
  return [
    localPoint(p, SLOPE_SPAN, 0),
    localPoint(p, -SLOPE_SPAN, 0),
    localPoint(p, 0, SLOPE_SPAN),
    localPoint(p, 0, -SLOPE_SPAN),
  ];
}

// Land waypoints set down in the sea, on a slope, or with their ground far
// from the data there. launchElevation: the data's ground at the launch
// point, which Land altitudes are measured from.
export function landingIssues(
  terrain: Terrain,
  waypoints: Waypoint[],
  launchElevation: number,
): MissionIssue[] {
  const issues: MissionIssue[] = [];
  waypoints.forEach((wp, index) => {
    if (wp.type != WaypointType.Land) return;
    const n = index + 1;
    const ground = terrain.elevation(wp);
    if (!Number.isFinite(ground)) return;
    if (ground <= 0.5) {
      issues.push({
        level: "warning",
        index,
        msg: `#${n} lands in the sea.`,
      });
      return;
    }
    const slope = groundSlope(terrain, wp);
    if (slope > LAND_SLOPE_WARN)
      issues.push({
        level: "warning",
        index,
        msg: `#${n} lands on ground sloping about ${Math.round(slope)} degrees. Check the spot is flat and clear.`,
      });
    const above = launchElevation + wp.alt - ground;
    if (Math.abs(above) > LAND_GROUND_WARN)
      issues.push({
        level: "warning",
        index,
        msg:
          above < 0
            ? `#${n} sets its ground ${Math.round(-above)} m below the terrain there: it would touch down before slowing for the ground.`
            : `#${n} sets its ground ${Math.round(above)} m above the terrain there: it would descend slowly the rest of the way.`,
      });
  });
  return issues;
}
