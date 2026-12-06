// Waypoint patterns built from a few measurements: an orbit, a racetrack and a
// lawnmower survey over a polygon. Circles are flown as arcs where the
// vehicle flies them, else as points along the circle.
import { distance, localDelta, localPoint, type GeoPoint } from "./mission.ts";

// Without arcs a circle gets a point at least every this many degrees.
const CHORD_STEP = 30;

export interface PatternWaypoint {
  point: GeoPoint;
  arc: number; // of the leg into the point, whole degrees, positive clockwise
}

const rad = (deg: number) => (deg * Math.PI) / 180;

// The point on a circle round center at a compass bearing.
function onCircle(center: GeoPoint, radius: number, bearing: number) {
  return localPoint(
    center,
    radius * Math.cos(rad(bearing)),
    radius * Math.sin(rad(bearing)),
  );
}

// Points flying round a circle from one bearing through a sweep in degrees,
// positive clockwise, as arcs within maxArc or as chords without arcs. The
// starting point is not included.
function turn(
  center: GeoPoint,
  radius: number,
  from: number,
  sweep: number,
  maxArc: number,
): PatternWaypoint[] {
  const n = maxArc
    ? Math.ceil(Math.abs(sweep) / maxArc)
    : Math.ceil(Math.abs(sweep) / CHORD_STEP);
  const points: PatternWaypoint[] = [];
  let flown = 0;
  for (let i = 1; i <= n; i++) {
    // Whole-degree arcs that add up to the sweep.
    const to = Math.round((sweep * i) / n);
    points.push({
      point: onCircle(center, radius, from + to),
      arc: maxArc ? to - flown : 0,
    });
    flown = to;
  }
  return points;
}

// Laps round a circle, starting on it at a compass bearing from the center.
export function orbit(
  center: GeoPoint,
  radius: number,
  laps: number,
  clockwise: boolean,
  start: number,
  maxArc: number,
): PatternWaypoint[] {
  const points = [{ point: onCircle(center, radius, start), arc: 0 }];
  for (let lap = 0; lap < laps; lap++)
    points.push(...turn(center, radius, start, clockwise ? 360 : -360, maxArc));
  return points;
}

// Laps of two straights of a length along a compass heading, joined by half
// circles of a radius, round a center. It starts at the beginning of the
// straight flown along the heading.
export function racetrack(
  center: GeoPoint,
  length: number,
  radius: number,
  heading: number,
  laps: number,
  clockwise: boolean,
  maxArc: number,
): PatternWaypoint[] {
  const side = clockwise ? -1 : 1; // the outbound straight's side, right of the heading is +1
  const along = (d: number) => [
    d * Math.cos(rad(heading)),
    d * Math.sin(rad(heading)),
  ];
  const across = (d: number) => [
    d * Math.cos(rad(heading + 90)),
    d * Math.sin(rad(heading + 90)),
  ];
  const at = (a: number, c: number) => {
    const [n1, e1] = along(a);
    const [n2, e2] = across(c);
    return localPoint(center, n1 + n2, e1 + e2);
  };
  const sweep = clockwise ? 180 : -180;
  const ends = [at(length / 2, 0), at(-length / 2, 0)];
  // Bearings from each turn's center to where the turn starts.
  const outbound = heading + 90 * side;
  const inbound = outbound + 180;

  const points = [{ point: at(-length / 2, side * radius), arc: 0 }];
  for (let lap = 0; lap < laps; lap++) {
    points.push({ point: at(length / 2, side * radius), arc: 0 });
    points.push(...turn(ends[0], radius, outbound, sweep, maxArc));
    points.push({ point: at(-length / 2, -side * radius), arc: 0 });
    points.push(...turn(ends[1], radius, inbound, sweep, maxArc));
  }
  return points;
}

// Parallel lines across a polygon at a spacing, along a compass bearing,
// flown back and forth, starting at the corner of the pattern nearest to
// start when given. Each line runs between where it first and last crosses
// the polygon, so a concave polygon's gaps are flown across.
export function survey(
  polygon: GeoPoint[],
  spacing: number,
  direction: number,
  start?: GeoPoint,
): PatternWaypoint[] {
  const origin = polygon[0];
  const [dn, de] = [Math.cos(rad(direction)), Math.sin(rad(direction))];
  // u along the lines, v across them.
  const corners = polygon.map((p) => {
    const [n, e] = localDelta(origin, p);
    return { u: n * dn + e * de, v: -n * de + e * dn };
  });
  const vs = corners.map((c) => c.v);
  const low = Math.min(...vs);
  const high = Math.max(...vs);
  // Lines centered across the polygon, half a spacing in from its edges
  // when it is wide enough.
  const count = Math.max(1, Math.round((high - low) / spacing));
  const first = (low + high) / 2 - ((count - 1) * spacing) / 2;
  const toPoint = (u: number, v: number) =>
    localPoint(origin, u * dn - v * de, u * de + v * dn);

  const lines: [GeoPoint, GeoPoint][] = [];
  for (let i = 0; i < count; i++) {
    const v = first + i * spacing;
    const crossings: number[] = [];
    corners.forEach((a, k) => {
      const b = corners[(k + 1) % corners.length];
      if (a.v == b.v || v < Math.min(a.v, b.v) || v > Math.max(a.v, b.v))
        return;
      crossings.push(a.u + ((v - a.v) * (b.u - a.u)) / (b.v - a.v));
    });
    if (crossings.length)
      lines.push([
        toPoint(Math.min(...crossings), v),
        toPoint(Math.max(...crossings), v),
      ]);
  }

  // Back and forth, from either end of the first or the last line.
  const route = (reverse: boolean, flip: boolean) =>
    (reverse ? [...lines].reverse() : lines).flatMap(([a, b], i) =>
      (i % 2 == 0) != flip ? [a, b] : [b, a],
    );
  let points = route(false, false);
  if (start) {
    let nearest = Infinity;
    for (const reverse of [false, true])
      for (const flip of [false, true]) {
        const candidate = route(reverse, flip);
        const d = candidate.length ? distance(start, candidate[0]) : Infinity;
        if (d < nearest) [nearest, points] = [d, candidate];
      }
  }
  return points.map((point) => ({ point, arc: 0 }));
}
