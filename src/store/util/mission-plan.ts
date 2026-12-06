// Mission edits as an AI client or a script describes them: waypoints added
// at coordinates, or meters and a bearing from home, the previous waypoint or
// a numbered one, or a whole pattern at once; waypoints moved, changed or
// removed by number. Unset fields of a new waypoint follow the planner's
// defaults.
import {
  COORD_SCALE,
  SPEED_SCALE,
  WaypointType,
  localPoint,
  newWaypoint,
  setWaypointType,
  type GeoPoint,
  type MissionLimits,
  type Waypoint,
} from "./mission.ts";
import {
  orbit,
  racetrack,
  survey,
  type PatternWaypoint,
} from "./mission-patterns.ts";

export interface PlanPosition {
  lat?: number; // degrees
  lon?: number;
  north?: number; // meters from `from`
  east?: number;
  distance?: number; // meters from `from` along bearing
  bearing?: number; // compass degrees
  // "home", "previous", a waypoint number from 1, or "lat,lon"; the previous
  // waypoint by default, home for the first.
  from?: string | number;
}

export interface PlanStep extends PlanPosition {
  // add (default): new waypoints, appended or inserted before waypoint at;
  // move: waypoint n to the position, from itself by default; set: fields of
  // waypoints n (a number, a list or "all"); remove: waypoints n; clear: all.
  op?: "add" | "move" | "set" | "remove" | "clear";
  at?: number;
  n?: number | number[] | "all";
  pattern?: "orbit" | "racetrack" | "survey";
  radius?: number;
  length?: number;
  heading?: number;
  laps?: number;
  direction?: "cw" | "ccw";
  polygon?: (string | PlanPosition)[];
  spacing?: number;
  alt?: number; // meters above launch; Land: the ground there
  speed?: number; // m/s, 0 = navigation speed
  type?: "stop" | "pass" | "takeoff" | "land";
  hold?: number; // seconds, Stop only
  arc?: number; // degrees the leg into it turns, positive clockwise
}

const POSITION_KEYS = [
  "lat",
  "lon",
  "north",
  "east",
  "distance",
  "bearing",
  "from",
];
const FIELD_KEYS = ["alt", "speed", "type", "hold", "arc"];
const PATTERN_KEYS = [
  "pattern",
  "radius",
  "length",
  "heading",
  "laps",
  "direction",
  "polygon",
  "spacing",
];
// The fields each operation takes.
const OP_KEYS: Record<string, string[]> = {
  add: ["op", "at", ...POSITION_KEYS, ...PATTERN_KEYS, ...FIELD_KEYS],
  move: ["op", "n", ...POSITION_KEYS, "arc"],
  set: ["op", "n", ...FIELD_KEYS],
  remove: ["op", "n"],
  clear: ["op"],
};

const TYPES: Record<string, WaypointType> = {
  stop: WaypointType.Stop,
  pass: WaypointType.Pass,
  takeoff: WaypointType.Takeoff,
  land: WaypointType.Land,
};

export function parseCoord(text: string, what: string): GeoPoint {
  const parts = text.split(",").map((x) => Number(x.trim()));
  if (
    parts.length != 2 ||
    !parts.every(Number.isFinite) ||
    Math.abs(parts[0]) > 90 ||
    Math.abs(parts[1]) > 180
  )
    throw new Error(`${what} must be "lat,lon" in degrees, got "${text}"`);
  return {
    lat: Math.round(parts[0] * COORD_SCALE),
    lon: Math.round(parts[1] * COORD_SCALE),
  };
}

function checkKeys(value: object, keys: string[], what: string) {
  for (const key of Object.keys(value))
    if (!keys.includes(key))
      throw new Error(
        `${what}: unknown field "${key}", use ${keys.join(", ")}`,
      );
}

function number(value: unknown, name: string) {
  if (value === undefined) return undefined;
  if (typeof value != "number" || !Number.isFinite(value))
    throw new Error(`${name} must be a number`);
  return value;
}

/**
 * The waypoints after the edits, applied in order. Waypoint numbers count
 * from 1 in the list as it stands when an edit applies.
 */
export function editWaypoints(
  edits: PlanStep[],
  base: Waypoint[],
  limits: MissionLimits,
  home?: GeoPoint,
): Waypoint[] {
  let wps = base.map((wp) => ({ ...wp }));
  // Where an add places its next waypoint; "previous" is the one before.
  let cursor = wps.length;

  const waypoint = (n: unknown, what: string) => {
    if (typeof n != "number" || !Number.isInteger(n) || !wps[n - 1])
      throw new Error(
        `${what}: there is no waypoint ${JSON.stringify(n)}, the mission has ${wps.length}`,
      );
    return n - 1;
  };

  const origin = (from: string | number | undefined, what: string) => {
    if (from === undefined || from === "previous") {
      const prev = wps[cursor - 1];
      if (prev) return prev;
      if (from === "previous") throw new Error(`${what}: no previous waypoint`);
      from = "home";
    }
    if (from === "home") {
      if (!home)
        throw new Error(`${what}: no home; pass home or give coordinates`);
      return home;
    }
    const n = typeof from == "number" ? from : Number(from);
    if (Number.isInteger(n)) return wps[waypoint(n, what)];
    return parseCoord(String(from), `${what}: from`);
  };

  // The point a position names, undefined when it names none.
  const position = (p: PlanPosition, what: string): GeoPoint | undefined => {
    const lat = number(p.lat, `${what}: lat`);
    const lon = number(p.lon, `${what}: lon`);
    const north = number(p.north, `${what}: north`);
    const east = number(p.east, `${what}: east`);
    const dist = number(p.distance, `${what}: distance`);
    const bearing = number(p.bearing, `${what}: bearing`);
    const absolute = lat !== undefined || lon !== undefined;
    const offset = north !== undefined || east !== undefined;
    const polar = dist !== undefined || bearing !== undefined;
    if (+absolute + +offset + +polar > 1)
      throw new Error(
        `${what}: give lat/lon, north/east or distance/bearing, not several`,
      );
    if (absolute) {
      if (lat === undefined || lon === undefined)
        throw new Error(`${what}: needs both lat and lon`);
      return parseCoord(`${lat},${lon}`, what);
    }
    if (offset) return localPoint(origin(p.from, what), north ?? 0, east ?? 0);
    if (polar) {
      if (dist === undefined || bearing === undefined)
        throw new Error(`${what}: needs both distance and bearing`);
      const rad = (bearing * Math.PI) / 180;
      return localPoint(
        origin(p.from, what),
        dist * Math.cos(rad),
        dist * Math.sin(rad),
      );
    }
    if (p.from !== undefined) return origin(p.from, what);
    return undefined;
  };

  const required = (step: PlanStep, name: keyof PlanStep, what: string) => {
    const value = number(step[name], `${what}: ${name}`);
    if (!(value! > 0)) throw new Error(`${what}: ${name} must be above 0`);
    return value!;
  };

  const pattern = (step: PlanStep, what: string): PatternWaypoint[] => {
    const laps = number(step.laps, `${what}: laps`) ?? 1;
    if (!Number.isInteger(laps) || laps < 1)
      throw new Error(`${what}: laps must be a whole number from 1`);
    const clockwise = (step.direction ?? "cw") == "cw";
    const heading = number(step.heading, `${what}: heading`) ?? 0;
    if (step.pattern == "survey") {
      const corners = (step.polygon ?? []).map((c, i) => {
        const name = `${what}: polygon corner ${i + 1}`;
        if (typeof c == "string") return parseCoord(c, name);
        checkKeys(c, POSITION_KEYS, name);
        const point = position({ from: "home", ...c }, name);
        if (!point) throw new Error(`${name} has no position`);
        return point;
      });
      if (corners.length < 3)
        throw new Error(`${what}: survey needs a polygon of 3 corners or more`);
      return survey(
        corners,
        required(step, "spacing", what),
        heading,
        wps[cursor - 1] ?? home,
      );
    }
    // A pattern without a position is laid round home.
    const center = position(step, what) ?? home;
    if (!center) throw new Error(`${what}: no center; give one or pass home`);
    if (step.pattern == "orbit")
      return orbit(
        center,
        required(step, "radius", what),
        laps,
        clockwise,
        heading,
        limits.max_arc,
      );
    if (step.pattern == "racetrack")
      return racetrack(
        center,
        required(step, "length", what),
        required(step, "radius", what),
        heading,
        laps,
        clockwise,
        limits.max_arc,
      );
    throw new Error(
      `${what}: unknown pattern "${step.pattern}", use orbit, racetrack or survey`,
    );
  };

  // The fields a step gives, on the waypoint at index.
  const apply = (step: PlanStep, index: number, what: string) => {
    const wp = wps[index];
    if (step.type !== undefined) {
      const type = TYPES[step.type];
      if (type === undefined)
        throw new Error(
          `${what}: unknown type "${step.type}", use ${Object.keys(TYPES).join(", ")}`,
        );
      setWaypointType(wps, index, type);
    }
    const alt = number(step.alt, `${what}: alt`);
    const speed = number(step.speed, `${what}: speed`);
    const hold = number(step.hold, `${what}: hold`);
    const arc = number(step.arc, `${what}: arc`);
    if (alt !== undefined) wp.alt = Math.round(alt);
    if (speed !== undefined) wp.speed = Math.round(speed / SPEED_SCALE);
    if (hold !== undefined) wp.hold = Math.round(hold);
    if (arc !== undefined) wp.arc = Math.round(arc);
  };

  // A new waypoint copies the altitude and speed it follows.
  const add = (step: PlanStep, point: GeoPoint, arc: number, what: string) => {
    wps.splice(cursor, 0, newWaypoint(point, limits, wps[cursor - 1]));
    wps[cursor].arc = arc;
    apply({ ...step, arc: undefined }, cursor, what);
    cursor++;
  };

  const numbers = (n: PlanStep["n"], what: string) => {
    if (n === "all") return wps.map((_, i) => i);
    const list = Array.isArray(n) ? n : [n];
    if (!list.length) throw new Error(`${what}: n names no waypoint`);
    return list.map((x) => waypoint(x, what));
  };

  edits.forEach((step, i) => {
    const what = `edit ${i + 1}`;
    if (!step || typeof step != "object")
      throw new Error(`${what} must be an object`);
    const op = step.op ?? "add";
    const keys = OP_KEYS[op];
    if (!keys)
      throw new Error(
        `${what}: unknown op "${op}", use ${Object.keys(OP_KEYS).join(", ")}`,
      );
    checkKeys(step, keys, `${what} (${op})`);
    cursor = wps.length;

    if (op == "clear") {
      wps = [];
    } else if (op == "remove") {
      // From the last, so the numbers stay put.
      const indices = [...new Set(numbers(step.n, what))].sort((a, b) => b - a);
      for (const index of indices) wps.splice(index, 1);
    } else if (op == "set") {
      for (const index of numbers(step.n, what)) apply(step, index, what);
    } else if (op == "move") {
      const index = waypoint(step.n, what);
      const point = position({ from: index + 1, ...step }, what);
      if (!point) throw new Error(`${what}: no position to move to`);
      Object.assign(wps[index], { lat: point.lat, lon: point.lon });
      apply({ arc: step.arc }, index, what);
    } else {
      if (step.at !== undefined) {
        if (
          typeof step.at != "number" ||
          !Number.isInteger(step.at) ||
          step.at < 1 ||
          step.at > wps.length + 1
        )
          throw new Error(
            `${what}: at must be a waypoint number from 1 to ${wps.length + 1}`,
          );
        cursor = step.at - 1;
      }
      if (step.pattern) {
        // Each waypoint is numbered as it is added, so later edits can refer
        // to the pattern's points.
        for (const p of pattern(step, what)) add(step, p.point, p.arc, what);
      } else {
        const point = position(step, what);
        if (!point)
          throw new Error(
            `${what}: no position; give lat/lon, north/east or distance/bearing`,
          );
        add(
          step,
          point,
          Math.round(number(step.arc, `${what}: arc`) ?? 0),
          what,
        );
      }
    }
    // No leg leads to the first waypoint, whichever one that has become.
    if (wps[0]) wps[0].arc = 0;
  });
  return wps;
}
