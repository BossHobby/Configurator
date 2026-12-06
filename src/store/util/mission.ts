// Waypoints are kept in the firmware's units so a mission read from the FC is
// uploaded back bit for bit: coordinates in gps_coord_t degrees * 1e7,
// altitudes in whole meters and speeds in 0.1 m/s.
export const COORD_SCALE = 1e7;
export const SPEED_SCALE = 0.1; // m/s per Waypoint.speed unit

// A const object instead of an enum keeps this module runnable under plain
// node for script/mission.test.mjs.
export const MissionEndAction = { Hold: 0, RTH: 1 } as const;
export type MissionEndAction =
  (typeof MissionEndAction)[keyof typeof MissionEndAction];

// How a waypoint is flown, the firmware's mission_waypoint_type_t. A wing
// flies over a Stop waypoint, circling it while it holds, and turns early
// through a Pass one; it takes off with its launch, climbing on along the
// launch track before turning for #2, and lands by hand.
export const WaypointType = { Stop: 0, Pass: 1, Takeoff: 2, Land: 3 } as const;
export type WaypointType = (typeof WaypointType)[keyof typeof WaypointType];

export interface Waypoint {
  lat: number;
  lon: number;
  alt: number; // whole meters above launch, not MSL; Land: the ground there
  speed: number; // 0.1 m/s, 0 = navigation.travel_speed
  type: WaypointType;
  hold: number; // whole seconds to stay on a Stop waypoint, 0 on other types
  // Whole degrees the leg from the previous waypoint turns through on a
  // circle, positive clockwise; 0 flies the straight line.
  arc: number;
}

export interface Mission {
  end_action: MissionEndAction;
  waypoints: Waypoint[];
}

export interface GeoPoint {
  lat: number;
  lon: number;
}

// The firmware rejects uploads outside its limits and reports them with every
// mission reply; these multirotor values apply until the first reply.
export interface MissionLimits {
  min_alt: number; // meters above launch
  max_alt: number;
  min_speed: number; // m/s, the slowest set speed; zero uses the navigation speed
  max_speed: number; // m/s, shown as km/h
  min_ground_alt: number; // meters above launch, the lowest Land ground
  waypoint_types: number; // the vehicle accepts the WaypointType values below this
  max_arc: number; // degrees a leg may turn through either way; 0 without arcs
}
// Waypoint.hold is a uint8 on the firmware.
export const MISSION_HOLD_MAX = 255;
export const MISSION_DEFAULT_LIMITS: MissionLimits = {
  min_alt: 5,
  max_alt: 5000,
  min_speed: 1,
  max_speed: 25.5,
  min_ground_alt: -1000,
  waypoint_types: 4,
  max_arc: 330,
};
// The firmware will not start a mission whose first point is farther away.
export const MISSION_START_MAX = 2000;
// Without a compass, a multirotor learns its heading after a takeoff by flying
// straight along its nose for up to this far.
export const MISSION_HEADING_RUN = 75;
// Warnings only: long routes and far starts are legal but usually mistakes.
export const MISSION_ROUTE_WARN = 5000;
export const MISSION_FIRST_WARN = 1000;

// New waypoints copy the previous altitude, starting here.
export const MISSION_DEFAULT_ALT = 30;

// A new waypoint copies the altitude and speed it follows; a landing's
// altitude is its ground, so it is not copied. It flies through where the
// vehicle can, does not hold and is reached on a straight leg.
export function newWaypoint(
  point: GeoPoint,
  limits: MissionLimits,
  prev?: Waypoint,
): Waypoint {
  const landing = prev?.type == WaypointType.Land;
  return {
    lat: point.lat,
    lon: point.lon,
    alt: prev && !landing ? prev.alt : MISSION_DEFAULT_ALT,
    speed: prev?.speed ?? 0,
    type:
      limits.waypoint_types > WaypointType.Pass
        ? WaypointType.Pass
        : WaypointType.Stop,
    hold: 0,
    arc: 0,
  };
}

// Change a waypoint's type. A landing's altitude is its ground, level with
// the launch unless entered otherwise; a flight altitude would start the slow
// final descent that high up. Back from Land, it flies at the altitude it
// follows again. Only a Stop waypoint holds.
export function setWaypointType(
  waypoints: Waypoint[],
  index: number,
  type: WaypointType,
) {
  const wp = waypoints[index];
  const prev = waypoints[index - 1];
  const wasLanding = wp.type == WaypointType.Land;
  if (type == WaypointType.Land && !wasLanding) wp.alt = 0;
  else if (type != WaypointType.Land && wasLanding)
    wp.alt =
      prev && prev.type != WaypointType.Land ? prev.alt : MISSION_DEFAULT_ALT;
  wp.type = type;
  if (type != WaypointType.Stop) wp.hold = 0;
}

// A mission ending in Land ignores its end action.
export function missionReturns(mission: Mission) {
  const last = mission.waypoints[mission.waypoints.length - 1];
  return (
    mission.end_action == MissionEndAction.RTH &&
    last?.type != WaypointType.Land
  );
}

const EARTH_RADIUS = 6371000;

export function hasCoord(p?: GeoPoint): p is GeoPoint {
  return !!p && (p.lat != 0 || p.lon != 0);
}

// Great-circle distance in meters between two gps_coord_t points.
export function distance(a: GeoPoint, b: GeoPoint) {
  const rad = Math.PI / 180 / COORD_SCALE;
  const dlat = (b.lat - a.lat) * rad;
  const dlon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dlat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dlon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(Math.sqrt(h), 1));
}

// Meters north and east from a to b, as the firmware's nav_position_delta().
export function localDelta(a: GeoPoint, b: GeoPoint): [number, number] {
  const rad = Math.PI / 180 / COORD_SCALE;
  return [
    (b.lat - a.lat) * rad * EARTH_RADIUS,
    (b.lon - a.lon) *
      rad *
      EARTH_RADIUS *
      Math.cos(((a.lat + b.lat) / 2) * rad),
  ];
}

// The point this many meters north and east of a.
export function localPoint(a: GeoPoint, north: number, east: number): GeoPoint {
  const rad = Math.PI / 180 / COORD_SCALE;
  return {
    lat: Math.round(a.lat + north / EARTH_RADIUS / rad),
    lon: Math.round(
      a.lon + east / (EARTH_RADIUS * Math.cos(a.lat * rad)) / rad,
    ),
  };
}

// Compass bearing in whole degrees from a to b, 0 to 359.
export function bearing(a: GeoPoint, b: GeoPoint) {
  const [north, east] = localDelta(a, b);
  return (Math.round((Math.atan2(east, north) * 180) / Math.PI) + 360) % 360;
}

// Meters a wing turns no tighter than at cruise speed, as the firmware banks
// it, at most 40 degrees.
export function wingTurnRadius(cruiseSpeed: number, maxBankAngle: number) {
  const bank = Math.min(maxBankAngle, 40);
  if (!(cruiseSpeed > 0) || !(bank > 0)) return undefined;
  return (
    (cruiseSpeed * cruiseSpeed) / (9.80665 * Math.tan((bank * Math.PI) / 180))
  );
}

// The circle a leg with an arc follows, as the firmware places it: the leg is
// a chord of it, and a clockwise arc of less than a half circle has its
// center to the right of the chord.
interface LegArc {
  center: [number, number]; // meters north and east of the leg's start
  radius: number; // meters
  sweep: number; // radians, positive clockwise
}

function legArc(from: GeoPoint, to: GeoPoint, arc: number): LegArc | undefined {
  const [north, east] = localDelta(from, to);
  const chord = Math.hypot(north, east);
  // Repeated waypoints leave an arc without a chord; the firmware flies straight.
  if (!arc || chord < 1) return undefined;
  const sweep = (arc * Math.PI) / 180;
  const half = Math.abs(sweep) / 2;
  const side = (Math.sign(sweep) * 0.5) / Math.tan(half);
  return {
    center: [north / 2 - east * side, east / 2 + north * side],
    radius: chord / 2 / Math.sin(half),
    sweep,
  };
}

// Radians round the center from the leg's start to a point, in the arc's
// direction, 0 to a full turn.
function arcFlown(circle: LegArc, north: number, east: number) {
  const start = Math.atan2(-circle.center[1], -circle.center[0]);
  const at = Math.atan2(east - circle.center[1], north - circle.center[0]);
  const turn = 2 * Math.PI;
  return ((((at - start) * Math.sign(circle.sweep)) % turn) + turn) % turn;
}

// Radius in meters of the circle a leg's arc follows, undefined for a
// straight leg.
export function legRadius(from: GeoPoint, to: GeoPoint, arc: number) {
  return legArc(from, to, arc)?.radius;
}

// Meters flown from one waypoint to the next, round the arc if there is one.
export function legDistance(from: GeoPoint, to: GeoPoint, arc = 0) {
  const circle = legArc(from, to, arc);
  return circle ? circle.radius * Math.abs(circle.sweep) : distance(from, to);
}

// Points of an arc are at most this far apart round its circle.
const ARC_STEP = (5 * Math.PI) / 180;

// The leg as a polyline, both ends included.
export function legPoints(from: GeoPoint, to: GeoPoint, arc = 0): GeoPoint[] {
  const circle = legArc(from, to, arc);
  if (!circle) return [from, to];
  const start = Math.atan2(-circle.center[1], -circle.center[0]);
  const steps = Math.ceil(Math.abs(circle.sweep) / ARC_STEP);
  const points = [from];
  for (let i = 1; i < steps; i++) {
    const bearing = start + (circle.sweep * i) / steps;
    points.push(
      localPoint(
        from,
        circle.center[0] + circle.radius * Math.cos(bearing),
        circle.center[1] + circle.radius * Math.sin(bearing),
      ),
    );
  }
  points.push(to);
  return points;
}

// Arcs flatter than this snap to the straight line when bent by hand.
const ARC_SNAP = 3;

// The arc whose middle lies as far off the chord as the point does: bending a
// leg by dragging its middle. Whole degrees within the limit.
export function bendArc(
  from: GeoPoint,
  to: GeoPoint,
  point: GeoPoint,
  maxArc: number,
) {
  const [north, east] = localDelta(from, to);
  const chord = Math.hypot(north, east);
  if (chord < 1) return 0;
  const [pn, pe] = localDelta(from, point);
  // A clockwise arc bulges to the left of the chord.
  const left = (east * pn - north * pe) / chord;
  const arc = Math.round((4 * Math.atan((2 * left) / chord) * 180) / Math.PI);
  if (Math.abs(arc) < ARC_SNAP) return 0;
  return Math.min(Math.max(arc, -maxArc), maxArc);
}

// The middle of a leg, on its arc: where bendArc() gives the arc back.
export function legMiddle(from: GeoPoint, to: GeoPoint, arc = 0): GeoPoint {
  const [north, east] = localDelta(from, to);
  const circle = legArc(from, to, arc);
  if (!circle) return localPoint(from, north / 2, east / 2);
  const bearing =
    Math.atan2(-circle.center[1], -circle.center[0]) + circle.sweep / 2;
  return localPoint(
    from,
    circle.center[0] + circle.radius * Math.cos(bearing),
    circle.center[1] + circle.radius * Math.sin(bearing),
  );
}

// A waypoint inserted into a leg at a point: where it lands on the leg's arc,
// and the arcs of the two legs that replace it, which follow the same circle.
export function splitLeg(
  from: GeoPoint,
  to: GeoPoint,
  arc: number,
  point: GeoPoint,
): { point: GeoPoint; arcs: [number, number] } {
  const circle = legArc(from, to, arc);
  if (!circle) return { point, arcs: [0, 0] };
  const [north, east] = localDelta(from, point);
  const sweep = Math.abs(circle.sweep);
  // Off either end of the arc, the nearer end; neither part vanishes.
  let flown = arcFlown(circle, north, east);
  if (flown > sweep) flown = flown - sweep < 2 * Math.PI - flown ? sweep : 0;
  const first = Math.min(
    Math.max(Math.round((arc * flown) / sweep), Math.sign(arc)),
    arc - Math.sign(arc),
  );
  const bearing =
    Math.atan2(-circle.center[1], -circle.center[0]) + (first * Math.PI) / 180;
  return {
    point: localPoint(
      from,
      circle.center[0] + circle.radius * Math.cos(bearing),
      circle.center[1] + circle.radius * Math.sin(bearing),
    ),
    arcs: [first, arc - first],
  };
}

// The fastest a multirotor flies an arc, as the firmware limits it: by the
// acceleration of the turn and by how fast the nose comes round with it.
const ARC_ACCEL = 1.5; // m/s^2
const ARC_YAW_RATE = (22.5 * Math.PI) / 180; // rad/s
const ARC_SPEED_MIN = 1; // m/s

export function arcSpeed(radius: number) {
  return Math.max(
    Math.min(Math.sqrt(ARC_ACCEL * radius), ARC_YAW_RATE * radius),
    ARC_SPEED_MIN,
  );
}

// The arc of the leg into a waypoint as it is flown: the leg from a takeoff
// starts where the craft lifted off and is straight.
export function waypointArc(waypoints: Waypoint[], index: number) {
  const prev = waypoints[index - 1];
  return prev && prev.type != WaypointType.Takeoff ? waypoints[index].arc : 0;
}

export interface MissionLeg {
  distance: number;
  speed: number;
  time: number;
}

// Legs in flight order: home to the first point when home is known, then
// point to point round their arcs, and back home for RTH. Wings ignore
// waypoint speeds and fly every leg at cruise speed; a multirotor slows down
// for a tight arc.
export function missionLegs(
  mission: Mission,
  home: GeoPoint | undefined,
  cruiseSpeed: number,
  waypointSpeeds = true,
): MissionLeg[] {
  const legs: MissionLeg[] = [];
  const leg = (from: GeoPoint, to: GeoPoint, speed: number, arc = 0) => {
    const d = legDistance(from, to, arc);
    const radius = legRadius(from, to, arc);
    let s = waypointSpeeds && speed > 0 ? speed * SPEED_SCALE : cruiseSpeed;
    if (waypointSpeeds && radius) s = Math.min(s, arcSpeed(radius));
    legs.push({ distance: d, speed: s, time: s > 0 ? d / s : NaN });
  };

  const wps = mission.waypoints;
  if (hasCoord(home) && wps.length) leg(home, wps[0], wps[0].speed);
  for (let i = 1; i < wps.length; i++)
    leg(wps[i - 1], wps[i], wps[i].speed, waypointArc(wps, i));
  if (hasCoord(home) && wps.length && missionReturns(mission)) {
    // Speed 0 is the cruise speed, which RTH flies.
    leg(wps[wps.length - 1], home, 0);
  }
  return legs;
}

// Flight time of the legs plus every hold, the last one before the end action.
export function missionTime(mission: Mission, legs: MissionLeg[]) {
  return (
    legs.reduce((sum, leg) => sum + leg.time, 0) +
    mission.waypoints.reduce((sum, wp) => sum + (wp.hold || 0), 0)
  );
}

// The route missionLegs measures as a polyline in flight order, home first
// when known, with arcs drawn out.
export function missionRoute(
  mission: Mission,
  home: GeoPoint | undefined,
): GeoPoint[] {
  const wps = mission.waypoints;
  const route: GeoPoint[] = wps.slice(0, 1);
  for (let i = 1; i < wps.length; i++)
    route.push(...legPoints(wps[i - 1], wps[i], waypointArc(wps, i)).slice(1));
  if (!hasCoord(home) || !wps.length) return route;
  return missionReturns(mission) ? [home, ...route, home] : [home, ...route];
}

export interface PathVertex {
  d: number; // meters along missionRoute
  alt: number; // meters above launch
  index?: number; // waypoint reached here
}

// How the firmware changes altitude. A leg started off the route, such as the
// mission start, first climbs in place (a wing circles) to a target more than
// startMargin higher. Otherwise a leg changes altitude evenly from the
// waypoint it leaves to the one it flies to; a craft that cannot climb or sink
// that steeply arrives short and catches up along the next leg, or while it
// holds. Multirotors also climb in place for RTH, wings on the way home.
export interface VerticalRates {
  climb: number; // m/s
  sink: number;
  startMargin: number; // meters
  rthClimbInPlace: boolean;
}
export const MULTI_VERTICAL_RATES: VerticalRates = {
  climb: 2,
  sink: 2,
  startMargin: 1,
  rthClimbInPlace: true,
};
export const WING_VERTICAL_RATES: VerticalRates = {
  climb: 3,
  sink: 2,
  startMargin: 3,
  rthClimbInPlace: false,
};

// Altitude profile of the planned flight, starting on the ground at home
// when it is known, or below a Takeoff #1. RTH climbs by rthAltitude from
// where the last waypoint was reached and holds it home, without landing; a
// Land waypoint ends the path on its ground.
export function missionPath(
  mission: Mission,
  home: GeoPoint | undefined,
  legs: MissionLeg[],
  rates: VerticalRates,
  rthAltitude: number,
): PathVertex[] {
  const wps = mission.waypoints;
  if (!wps.length) return [];
  const fromHome = hasCoord(home);
  const path: PathVertex[] = [];
  let d = 0;
  let alt = fromHome ? 0 : wps[0].alt;
  path.push({ d, alt, index: fromHome ? undefined : 0 });

  const climbInPlace = (target: number) => {
    if (target <= alt) return;
    alt = target;
    path.push({ d, alt });
  };
  // Along the leg, whose altitude target changes evenly from origin to
  // target. Off that line, the craft chases it at its vertical rate.
  const fly = (leg: MissionLeg, origin: number, target: number) => {
    const length = leg.distance;
    if (!(leg.speed > 0) || !Number.isFinite(leg.time) || !(length > 0)) {
      // Without a speed the timing is unknown; assume it gets there.
      alt = target;
      d += length;
      return;
    }
    // Most altitude change per meter flown, up or down.
    const limit = (dir: number) =>
      (dir > 0 ? rates.climb : rates.sink) / leg.speed;
    const slope = (target - origin) / length;
    let x = 0;
    if (alt != origin) {
      const rate = Math.sign(origin - alt) * limit(origin - alt);
      const meet = rate != slope ? (origin - alt) / (rate - slope) : Infinity;
      if (!(meet > 0 && meet < length)) {
        alt += rate * length;
        d += length;
        return;
      }
      x = meet;
      alt = origin + slope * x;
      path.push({ d: d + x, alt });
    }
    if (Math.abs(slope) <= limit(slope) + 1e-9) alt = target;
    else alt += Math.sign(slope) * limit(slope) * (length - x);
    d += length;
  };
  // At a waypoint: the last one is held at its altitude. A hold on the way
  // catches up toward it for as long as it lasts.
  const arrive = (wp: Waypoint, index: number, last: boolean) => {
    const change = last
      ? wp.alt - alt
      : Math.sign(wp.alt - alt) *
        Math.min(
          Math.abs(wp.alt - alt),
          (wp.alt > alt ? rates.climb : rates.sink) * (wp.hold || 0),
        );
    if (change) {
      path.push({ d, alt });
      alt += change;
    }
    path.push({ d, alt, index });
  };

  const rth = legs.length > (fromHome ? wps.length : wps.length - 1);
  let leg = 0;
  // A landing leg flies level, then descends on the waypoint to its ground.
  const land = (index: number) => {
    if (leg < legs.length) fly(legs[leg++], alt, alt);
    path.push({ d, alt });
    alt = wps[index].alt;
    path.push({ d, alt, index });
  };
  if (fromHome) {
    if (wps[0].type == WaypointType.Land) {
      land(0);
    } else {
      if (wps[0].alt > alt + rates.startMargin) climbInPlace(wps[0].alt);
      fly(legs[leg++], alt, wps[0].alt);
      arrive(wps[0], 0, wps.length == 1 && !rth);
    }
  } else if (wps[0].type == WaypointType.Takeoff) {
    // The takeoff climbs from the ground below #1.
    path[0] = { d, alt: 0 };
    alt = wps[0].alt;
    path.push({ d, alt, index: 0 });
  }
  for (let i = 1; i < wps.length; i++) {
    if (wps[i].type == WaypointType.Land) {
      land(i);
      continue;
    }
    fly(legs[leg++], wps[i - 1].alt, wps[i].alt);
    arrive(wps[i], i, i == wps.length - 1 && !rth);
  }
  if (rth) {
    const target = alt + Math.max(rthAltitude, 0);
    if (rates.rthClimbInPlace) climbInPlace(target);
    fly(legs[leg], target, target);
    path.push({ d, alt });
  }
  return path;
}

// First distance at which the path reaches an altitude, Infinity if never.
export function pathReach(path: PathVertex[], alt: number) {
  for (let i = 0; i < path.length; i++) {
    const b = path[i];
    if (b.alt < alt) continue;
    const a = path[i - 1];
    if (!a || a.alt >= alt || b.d == a.d) return b.d;
    return a.d + ((alt - a.alt) / (b.alt - a.alt)) * (b.d - a.d);
  }
  return Infinity;
}

// Lowest planned altitude at a distance along the route: a climb in place
// passes through every altitude of its vertical segment.
export function pathAltitude(path: PathVertex[], d: number) {
  let lowest = path.length == 1 ? path[0].alt : NaN;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (d < a.d || d > b.d) continue;
    const alt =
      b.d == a.d
        ? Math.min(a.alt, b.alt)
        : a.alt + ((b.alt - a.alt) * (d - a.d)) / (b.d - a.d);
    if (!(alt >= lowest)) lowest = alt;
  }
  return lowest;
}

// After a takeoff a multirotor learns its heading by flying along its nose;
// with the nose pointed at #2 as asked, it flies this line from #1.
export function headingRun(
  waypoints: Waypoint[],
): [GeoPoint, GeoPoint] | undefined {
  const [first, next] = waypoints;
  if (
    first?.type != WaypointType.Takeoff ||
    !hasCoord(first) ||
    !hasCoord(next)
  )
    return undefined;
  const d = distance(first, next);
  if (d < 1) return undefined;
  const scale = MISSION_HEADING_RUN / d;
  return [
    first,
    {
      lat: Math.round(first.lat + (next.lat - first.lat) * scale),
      lon: Math.round(first.lon + (next.lon - first.lon) * scale),
    },
  ];
}

export const WAYPOINT_TYPE_NAMES: Record<WaypointType, string> = {
  [WaypointType.Stop]: "Stop",
  [WaypointType.Pass]: "Fly through",
  [WaypointType.Takeoff]: "Take off",
  [WaypointType.Land]: "Land",
};

export interface MissionIssue {
  level: "error" | "warning";
  msg: string;
  index?: number;
}

export function validateMission(
  mission: Mission,
  opts: {
    maxWaypoints: number;
    limits?: MissionLimits;
    reference?: GeoPoint;
    routeDistance: number;
    // Meters; a wing turns no tighter at cruise speed and flies wide of
    // smaller arcs.
    minArcRadius?: number;
  },
): MissionIssue[] {
  const limits = opts.limits ?? MISSION_DEFAULT_LIMITS;
  const issues: MissionIssue[] = [];
  const wps = mission.waypoints;

  if (!wps.length) {
    issues.push({ level: "error", msg: "Add at least one waypoint." });
  }
  if (opts.maxWaypoints && wps.length > opts.maxWaypoints) {
    issues.push({
      level: "error",
      msg: `The flight controller accepts at most ${opts.maxWaypoints} waypoints.`,
    });
  }

  wps.forEach((wp, index) => {
    const n = index + 1;
    if (
      !Number.isFinite(wp.lat) ||
      !Number.isFinite(wp.lon) ||
      Math.abs(wp.lat) > 90 * COORD_SCALE ||
      Math.abs(wp.lon) > 180 * COORD_SCALE
    ) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: coordinates out of range.`,
      });
    } else if (!hasCoord(wp)) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: coordinates are 0, 0.`,
      });
    }
    if (!(wp.type >= 0 && wp.type < limits.waypoint_types)) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: this flight controller cannot fly "${WAYPOINT_TYPE_NAMES[wp.type] ?? wp.type}" waypoints.`,
      });
    } else if (wp.type == WaypointType.Takeoff && index != 0) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: only the first waypoint can take off.`,
      });
    } else if (wp.type == WaypointType.Land && index != wps.length - 1) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: only the last waypoint can land.`,
      });
    }
    // Negated so a missing value in a file fails too.
    if (wp.type == WaypointType.Land) {
      if (!(wp.alt >= limits.min_ground_alt) || wp.alt > limits.max_alt) {
        issues.push({
          level: "error",
          index,
          msg: `#${n}: ground height must be between ${limits.min_ground_alt} and ${limits.max_alt} m.`,
        });
      }
    } else if (!(wp.alt >= limits.min_alt) || wp.alt > limits.max_alt) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: altitude must be between ${limits.min_alt} and ${limits.max_alt} m.`,
      });
    }
    if (
      !(wp.speed >= 0) ||
      wp.speed * SPEED_SCALE > limits.max_speed + 1e-6 ||
      (wp.speed > 0 && wp.speed * SPEED_SCALE < limits.min_speed - 1e-6)
    ) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: speed must be empty or between ${Math.ceil(limits.min_speed * 3.6)} and ${Math.floor(limits.max_speed * 3.6)} km/h.`,
      });
    }
    if (
      !Number.isInteger(wp.hold) ||
      wp.hold < 0 ||
      wp.hold > MISSION_HOLD_MAX
    ) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: hold must be between 0 and ${MISSION_HOLD_MAX} s.`,
      });
    } else if (wp.hold && wp.type != WaypointType.Stop) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: only Stop waypoints can hold.`,
      });
    }
    const arc = wp.arc;
    const prev = wps[index - 1];
    if (!Number.isInteger(arc)) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: the arc must be whole degrees.`,
      });
    } else if (arc && !limits.max_arc) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: this flight controller cannot fly arcs.`,
      });
    } else if (Math.abs(arc) > limits.max_arc) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: the arc must be between -${limits.max_arc} and ${limits.max_arc} degrees.`,
      });
    } else if (arc && !prev) {
      issues.push({
        level: "error",
        index,
        msg: `#${n}: the first waypoint has no leg to curve.`,
      });
    } else if (arc && prev.type == WaypointType.Takeoff) {
      issues.push({
        level: "warning",
        index,
        msg: `#${n}: the leg from a takeoff is flown straight, from where its climb ends.`,
      });
    } else if (arc) {
      const radius = legRadius(prev, wp, arc);
      if (radius && opts.minArcRadius && radius < opts.minArcRadius) {
        issues.push({
          level: "warning",
          index,
          msg: `#${n}: the arc's radius of ${radius.toFixed(0)} m is tighter than the ${opts.minArcRadius.toFixed(0)} m the wing turns at cruise speed. It will fly wide of it.`,
        });
      }
    }
  });

  if (wps.length && hasCoord(opts.reference) && hasCoord(wps[0])) {
    const d = distance(opts.reference, wps[0]);
    if (d > MISSION_START_MAX) {
      issues.push({
        level: "warning",
        index: 0,
        msg: `#1 is ${formatDistance(d)} from the craft. The mission will not start more than ${formatDistance(MISSION_START_MAX)} from #1.`,
      });
    } else if (d > MISSION_FIRST_WARN) {
      issues.push({
        level: "warning",
        index: 0,
        msg: `#1 is ${formatDistance(d)} from the craft. Check the mission is for this location.`,
      });
    }
  }
  if (opts.routeDistance > MISSION_ROUTE_WARN) {
    issues.push({
      level: "warning",
      msg: `The route is ${formatDistance(opts.routeDistance)} long. Make sure the battery and link can cover it.`,
    });
  }

  return issues;
}

export function formatDistance(meters: number) {
  return meters >= 1000
    ? `${(meters / 1000).toFixed(2)} km`
    : `${meters.toFixed(0)} m`;
}

// Minutes and seconds; the unit stays when the time is unknown, so columns
// line up.
export function formatDuration(seconds: number) {
  if (!Number.isFinite(seconds)) return "– min";
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} min`;
}

// Files store degrees and m/s so they stay readable and editable by hand.
const FILE_FORMAT = "quicksilver-mission";
const FILE_VERSION = 1;

export function missionToFile(mission: Mission) {
  return JSON.stringify(
    {
      format: FILE_FORMAT,
      version: FILE_VERSION,
      end_action: mission.end_action,
      waypoints: mission.waypoints.map((wp) => ({
        lat: wp.lat / COORD_SCALE,
        lon: wp.lon / COORD_SCALE,
        alt: wp.alt,
        speed: Number((wp.speed * SPEED_SCALE).toFixed(1)),
        type: wp.type,
        hold: wp.hold,
        ...(wp.arc ? { arc: wp.arc } : {}),
      })),
    },
    null,
    2,
  );
}

export function missionFromFile(text: string): Mission {
  const file = JSON.parse(text);
  if (file?.format != FILE_FORMAT || !Array.isArray(file.waypoints)) {
    throw new Error("not a mission file");
  }
  if (file.version > FILE_VERSION) {
    throw new Error("mission file is from a newer configurator");
  }
  file.waypoints.forEach((wp, index) => {
    if (
      !Number.isFinite(Number(wp?.lat)) ||
      !Number.isFinite(Number(wp?.lon))
    ) {
      throw new Error(`waypoint ${index + 1} has no valid coordinates`);
    }
  });
  return {
    end_action:
      file.end_action == MissionEndAction.RTH
        ? MissionEndAction.RTH
        : MissionEndAction.Hold,
    waypoints: file.waypoints.map((wp) => ({
      lat: Math.round(Number(wp.lat) * COORD_SCALE),
      lon: Math.round(Number(wp.lon) * COORD_SCALE),
      alt: Math.round(Number(wp.alt)),
      speed: Math.round(Number(wp.speed ?? 0) / SPEED_SCALE),
      type: Number(wp.type) as WaypointType,
      hold: Math.round(Number(wp.hold ?? 0)),
      arc: Math.round(Number(wp.arc ?? 0)),
    })),
  };
}
