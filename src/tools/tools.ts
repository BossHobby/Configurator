// The commands the command line, the MCP server and the configurator's tool
// host offer, defined once. Handlers talk to the board through Board and
// never touch files or the console: inputs arrive as text and files leave as
// FileOutput, so each front end decides where they come from and go.
import YAML from "yaml";
import { decodeSemver } from "@/store/util";
import { migrateProfile } from "@/store/util/profile-migrate";
import { profileFilename, profileToYaml } from "@/store/util/profile-yaml";
import { targetFilename, targetToYaml } from "@/store/util/target-yaml";
import {
  exportBlackboxBtfl,
  exportBlackboxJson,
} from "@/store/util/blackbox-export";
import {
  COORD_SCALE,
  MISSION_DEFAULT_LIMITS,
  MULTI_VERTICAL_RATES,
  MissionEndAction,
  SPEED_SCALE,
  WAYPOINT_TYPE_NAMES,
  WING_VERTICAL_RATES,
  WaypointType,
  bearing,
  distance,
  formatDuration,
  hasCoord,
  legRadius,
  localDelta,
  localPoint,
  missionFromFile,
  missionLegs,
  missionPath,
  missionReturns,
  missionRoute,
  missionTime,
  missionToFile,
  validateMission,
  waypointArc,
  wingTurnRadius,
  type GeoPoint,
  type Mission,
  type MissionLeg,
  type MissionLimits,
} from "@/store/util/mission";
import {
  editWaypoints,
  parseCoord,
  type PlanStep,
} from "@/store/util/mission-plan";
import {
  Terrain,
  groundWarn,
  lowestClearance,
  routeSamples,
  sampleRoute,
  takeoffDistance,
  terrainIssues,
  terrainProfile,
  PILOT_HEIGHT,
  landingIssues,
  legSight,
  slopePoints,
  sightAltitude,
  sightPoints,
  type SightSample,
} from "@/store/util/terrain";
import {
  QuicAirspeed,
  QuicBlackbox,
  QuicCmd,
  QuicMission,
  QuicVal,
} from "@/store/serial/quic";
import { DFU } from "@/store/flash/dfu";
import { USB_DEVICE_FILTER } from "@/store/flash/flash";
import { ConfigOffsets, IntelHEX } from "@/store/flash/ihex";
import { fetchFirmware, type FirmwareSource } from "@/store/util/firmware";
import {
  fetchRuntimeConfig,
  fetchTargetIndex,
  targetsBranch,
  type RuntimeTarget,
} from "@/store/util/targets";

export interface Board {
  get(id: QuicVal): Promise<any>;
  set(id: QuicVal, value: any): Promise<any>;
  command(cmd: QuicCmd, ...values: any[]): Promise<any[]>;
  // Sends a command and returns its undecoded reply payload.
  exchange(cmd: QuicCmd, ...values: any[]): Promise<Uint8Array>;
  reboot(): Promise<void>;
  // Restarts into the MCU's DFU bootloader; the connection is gone afterwards.
  rebootToBootloader(): Promise<void>;
}

export interface Param {
  name: string;
  // strings: the remaining positional words; values: path=value pairs;
  // input: the text of a file the caller supplies; json: a JSON value, of
  // schema for MCP clients, read from a file or given inline on the command
  // line.
  type:
    "string" | "integer" | "number" | "strings" | "values" | "input" | "json";
  schema?: object;
  description: string;
  // Taken from positional words on the command line, in order.
  positional?: boolean;
  required?: boolean;
  // The command line option, when it differs from name.
  flag?: string;
  enum?: string[];
}

export interface ToolContext {
  // Delivers one result of a command that produces several, like state samples.
  emit(value: any): void;
  // The front end prints results as they come, so a command may run until
  // interrupted; otherwise results are collected and the count is bounded.
  stream: boolean;
  // Reports progress of a long task such as flashing.
  progress(task: string, current: number, total: number): void;
  // A connected USB device matching one of the filters, if any.
  findUsbDevice(filters: USBDeviceFilter[]): Promise<USBDevice | undefined>;
  // Learns the firmware flash chose, before it downloads it.
  firmwareChosen?(choice: FirmwareChoice): void;
}

export interface FirmwareChoice {
  source: "release" | "branch" | "pull_request" | "file";
  // The release tag, branch or pull request; undefined for the default.
  version?: string;
  vehicle: string | null;
  target?: string;
}

// read: only reads; write: changes settings or calibration; destructive:
// erases data or reboots the board.
export type Access = "read" | "write" | "destructive";

interface ToolBase {
  // The command line command; the MCP name replaces spaces and "-" by "_".
  name: string;
  description: string;
  params: Param[];
  access: Access;
  // Returns a FileOutput, which the front end saves or passes on.
  output?: boolean;
  // Only on the command line.
  cliOnly?: boolean;
}

type Args = Record<string, any>;

// A command needs a connected board, unless it works without one: such a
// command gets the board when one answers and undefined otherwise.
export type Tool = ToolBase &
  (
    | {
        board?: "required";
        run(board: Board, args: Args, ctx: ToolContext): Promise<any>;
      }
    | {
        board: "optional";
        run(
          board: Board | undefined,
          args: Args,
          ctx: ToolContext,
        ): Promise<any>;
      }
  );

/**
 * A file a command produced, with the name the configurator would give it.
 * A result returns it whole, or carries it in a field the front end saves.
 */
export class FileOutput {
  constructor(
    public name: string,
    public data: string | Uint8Array,
  ) {}
}

/**
 * Runs a tool and returns its result, or what it emitted when it returns
 * nothing: one value alone, several as an array.
 */
export async function runCollected(
  tool: Tool,
  board: Board | undefined,
  args: Args,
  ctx: Omit<ToolContext, "emit" | "stream">,
) {
  const emitted: any[] = [];
  const result = await tool.run(board!, args, {
    ...ctx,
    stream: false,
    emit: (v) => emitted.push(v),
  });
  if (result !== undefined) return result;
  return emitted.length === 1 ? emitted[0] : emitted;
}

/** A result as JSON, files included, to cross a process boundary. */
export function encodeResult(result: any) {
  return toJson(
    saveFiles(result, (file) => ({
      $file: { name: file.name, data: file.data },
    })),
  );
}

export function decodeResult(json: any): any {
  const revive = (v: any): any => {
    if (Array.isArray(v)) return v.map(revive);
    if (v && typeof v === "object" && !(v instanceof Uint8Array)) {
      if (v.$file && Object.keys(v).length === 1) {
        return new FileOutput(v.$file.name, v.$file.data);
      }
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, revive(x)]),
      );
    }
    return v;
  };
  return revive(fromJson(json));
}

/** Replaces each FileOutput within a result by what save makes of it. */
export function saveFiles(v: any, save: (file: FileOutput) => any): any {
  if (v instanceof FileOutput) return save(v);
  if (Array.isArray(v)) return v.map((x) => saveFiles(x, save));
  if (v && typeof v === "object" && !(v instanceof Uint8Array)) {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, saveFiles(x, save)]),
    );
  }
  return v;
}

// Collected state samples when the front end does not stream them.
const MAX_SAMPLES = 100;

// ---------------------------------------------------------------- json

function hex(bytes: Uint8Array) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function unhex(s: string) {
  const bytes = new Uint8Array(s.length >> 1);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** Converts a decoded reply to JSON, byte strings as {"$bytes": "<hex>"}. */
export function toJson(v: any): any {
  if (v instanceof Uint8Array) return { $bytes: hex(v) };
  if (Array.isArray(v)) return v.map(toJson);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, toJson(x)]),
    );
  }
  return v;
}

export function fromJson(v: any): any {
  if (Array.isArray(v)) return v.map(fromJson);
  if (v && typeof v === "object") {
    if (typeof v.$bytes === "string" && Object.keys(v).length === 1) {
      return unhex(v.$bytes);
    }
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, fromJson(x)]),
    );
  }
  return v;
}

// ---------------------------------------------------------------- paths

function parsePath(path: string): (string | number)[] {
  const keys: (string | number)[] = [];
  for (const m of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
    keys.push(m[2] !== undefined ? Number(m[2]) : m[1]);
  }
  if (!keys.length) throw new Error(`invalid path "${path}"`);
  return keys;
}

export function getPath(obj: any, path: string) {
  let v = obj;
  for (const k of parsePath(path)) {
    if (v == null || typeof v !== "object" || !(k in v)) {
      throw new Error(`no such path "${path}"`);
    }
    v = v[k];
  }
  return v;
}

function setPath(obj: any, path: string, value: any) {
  const keys = parsePath(path);
  const last = keys.pop()!;
  let parent = obj;
  for (const k of keys) {
    if (parent == null || typeof parent !== "object" || !(k in parent)) {
      throw new Error(`no such path "${path}"`);
    }
    parent = parent[k];
  }
  if (parent == null || typeof parent !== "object" || !(last in parent)) {
    throw new Error(`no such path "${path}"`);
  }
  const old = parent[last];
  if (typeof old !== typeof value && !(old instanceof Uint8Array)) {
    throw new Error(
      `type mismatch at "${path}": have ${typeof old}, got ${typeof value}`,
    );
  }
  parent[last] = value;
}

function select(obj: any, paths: string[] = []) {
  if (!paths.length) return obj;
  if (paths.length === 1) return getPath(obj, paths[0]);
  return Object.fromEntries(paths.map((p) => [p, getPath(obj, p)]));
}

// Merges patch into target in place, refusing keys the profile lacks.
function mergeInto(target: any, patch: any, path = "") {
  for (const [k, v] of Object.entries(patch)) {
    const p = path ? `${path}.${k}` : k;
    if (!(k in target)) throw new Error(`no such path "${p}"`);
    const t = target[k];
    if (
      v &&
      typeof v === "object" &&
      !(v instanceof Uint8Array) &&
      t &&
      typeof t === "object" &&
      !(t instanceof Uint8Array)
    ) {
      mergeInto(t, v, p);
    } else {
      target[k] = v;
    }
  }
}

// ---------------------------------------------------------------- names

function snake(name: string) {
  return name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
}

export function lookupEnum(e: Record<string, any>, name: string, what: string) {
  if (/^\d+$/.test(name)) return Number(name);
  const key = Object.keys(e).find(
    (k) =>
      isNaN(Number(k)) && snake(k) === name.replace(/-/g, "_").toLowerCase(),
  );
  if (key === undefined) throw new Error(`unknown ${what} "${name}"`);
  return e[key] as number;
}

const VALUE_NAMES = Object.keys(QuicVal)
  .filter((k) => isNaN(Number(k)) && k !== "Invalid" && k !== "BLHeliSettings")
  .map(snake);

function trimName(name: string) {
  return name.replace(/\0/g, "").trim();
}

// ---------------------------------------------------------------- mission

// The limits a mission reply reports, as the mission panel reads them.
function missionLimits(res: any): MissionLimits {
  const limits = { ...MISSION_DEFAULT_LIMITS };
  for (const key of Object.keys(limits) as (keyof MissionLimits)[])
    limits[key] = res[key] ?? limits[key];
  return limits;
}

async function readMission(board: Board) {
  return (await board.command(QuicCmd.Mission, QuicMission.Get))[0];
}

const degrees = (p: GeoPoint) => ({
  lat: p.lat / COORD_SCALE,
  lon: p.lon / COORD_SCALE,
});
const round = (x: number, digits = 0) =>
  Number.isFinite(x) ? Number(x.toFixed(digits)) : null;

// What a mission is planned against: the board's limits, vehicle,
// navigation settings and position, or defaults and the arguments without
// a board.
interface MissionSetting {
  stored?: Mission;
  limits: MissionLimits;
  maxWaypoints: number;
  wing: boolean;
  cruiseSpeed: number; // m/s, flown where a waypoint sets no speed
  rthAltitude: number;
  turnRadius?: number; // meters, a wing's tightest turn at cruise speed
  home?: GeoPoint;
  craft?: GeoPoint;
}

const HOME_PARAM: Param = {
  name: "home",
  type: "string",
  description:
    'Home as "lat,lon" in degrees, instead of the board\'s, e.g. to plan at a field before going there',
};

const VEHICLE_PARAM: Param = {
  name: "vehicle",
  type: "string",
  enum: ["multi", "wing"],
  description: "Without a board: the vehicle, multi by default",
};

const CRUISE_SPEED_PARAM: Param = {
  name: "cruise_speed",
  type: "number",
  flag: "cruise-speed",
  description:
    "m/s flown where a waypoint sets no speed, the board's navigation speed by default; without a board, flight times need it",
};

// Keeps terrain_map's tiles and reply small.
const TERRAIN_MAP_RADIUS_MAX = 10_000;
const TERRAIN_MAP_CELLS = 61;

// MISSION_WAYPOINT_MAX, until a board reports it.
const MISSION_WAYPOINT_MAX = 32;

async function missionSetting(
  board: Board | undefined,
  args: Args,
): Promise<MissionSetting> {
  const home = args.home ? parseCoord(args.home, "home") : undefined;
  if (!board) {
    const wing = args.vehicle === "wing";
    return {
      limits: MISSION_DEFAULT_LIMITS,
      maxWaypoints: MISSION_WAYPOINT_MAX,
      wing,
      cruiseSpeed: args.cruise_speed ?? 0,
      rthAltitude: 0,
      home,
    };
  }
  const stored = await readMission(board);
  const info = await board.get(QuicVal.Info);
  const navigation = (await board.get(QuicVal.Profile)).navigation ?? {};
  const state = await board.get(QuicVal.State);
  const wing = (info.vehicle_type & 4) != 0;
  return {
    stored: {
      end_action: stored.end_action,
      waypoints: stored.waypoints ?? [],
    },
    limits: missionLimits(stored),
    maxWaypoints: stored.max_waypoints ?? MISSION_WAYPOINT_MAX,
    wing,
    cruiseSpeed:
      args.cruise_speed ??
      (wing ? navigation.cruise_speed : navigation.travel_speed) ??
      0,
    rthAltitude: navigation.rth_altitude ?? 0,
    turnRadius: wing
      ? wingTurnRadius(
          navigation.cruise_speed ?? 0,
          navigation.max_bank_angle ?? 0,
        )
      : undefined,
    home: home ?? (hasCoord(state.home) ? state.home : undefined),
    craft:
      state.gps_health?.lock && hasCoord(state.position)
        ? state.position
        : undefined,
  };
}

const legJson = (leg: MissionLeg | undefined) =>
  leg && {
    distance_m: round(leg.distance),
    speed_ms: round(leg.speed, 1),
    time_s: round(leg.time),
  };

// The planner's view of a mission: legs, timing, distances from home, the
// errors and warnings the panel shows, and the ground along the route.
async function checkMission(mission: Mission, setting: MissionSetting) {
  const wps = mission.waypoints;
  const home = setting.home;
  const legs = missionLegs(mission, home, setting.cruiseSpeed, !setting.wing);
  const routeDistance = legs.reduce((sum, leg) => sum + leg.distance, 0);
  const route = missionRoute(mission, home);
  const path = missionPath(
    mission,
    home,
    legs,
    setting.wing ? WING_VERTICAL_RATES : MULTI_VERTICAL_RATES,
    setting.rthAltitude,
  );
  const issues = validateMission(mission, {
    maxWaypoints: setting.maxWaypoints,
    limits: setting.limits,
    reference: home ?? setting.craft,
    routeDistance,
    minArcRadius: setting.turnRadius,
  });

  // Elevation tiles: a failure leaves the rest of the check intact.
  const terrain = new Terrain();
  let terrainError: string | undefined;
  let launchElevation = NaN;
  let profile: ReturnType<typeof terrainProfile> = [];
  let sight: SightSample[] = [];
  if (route.length) {
    const samples = routeSamples(route, routeDistance);
    // The pilot stands at home, or at #1 until home is known.
    const pilot = route[0];
    const targets = samples.map((s) => s.point);
    try {
      await terrain.load([
        ...targets,
        ...wps,
        ...wps.flatMap(slopePoints),
        ...sightPoints(pilot, targets),
      ]);
      launchElevation = terrain.elevation(pilot);
      profile = terrainProfile(
        samples.map((s) => ({ d: s.d, elevation: terrain.elevation(s.point) })),
        launchElevation,
        path,
      );
      const eye = launchElevation + PILOT_HEIGHT;
      sight = samples.map((s, i) => ({
        d: s.d,
        need: sightAltitude(terrain, pilot, eye, s.point) - launchElevation,
        flight: profile[i].flight,
      }));
    } catch (err) {
      terrainError = err instanceof Error ? err.message : String(err);
    }
  }
  if (Number.isFinite(launchElevation))
    issues.push(...landingIssues(terrain, wps, launchElevation));
  const takeoff = takeoffDistance(path, wps, hasCoord(home));
  const sightLegs = legSight(sight, legs, takeoff);
  const pilotName = hasCoord(home) ? "home" : "the takeoff";
  sightLegs.forEach((leg, i) => {
    if (!leg) return;
    const index = i + (hasCoord(home) ? 0 : 1);
    const name =
      index < wps.length ? `The leg to #${index + 1}` : "The return home";
    issues.push({
      level: "warning",
      index: index < wps.length ? index : undefined,
      msg: `${name} flies ${Math.round(leg.blocked)} m out of sight of ${pilotName} behind terrain: the radio link and video may drop. It sees over it from ${Math.ceil(leg.need)} m above launch; keep a margin, the data is off by 10 to 15 m.`,
    });
  });
  const sightJson = (i: number) => {
    const leg = sightLegs[i];
    return leg
      ? { blocked_m: round(leg.blocked), alt_needed_m: Math.ceil(leg.need) }
      : null;
  };
  issues.push(
    ...terrainIssues(profile, legs, takeoff, hasCoord(home), wps.length),
  );

  // Distances are from home, or from a Takeoff #1 until home is known.
  const origin = hasCoord(home)
    ? home
    : wps[0]?.type == WaypointType.Takeoff
      ? wps[0]
      : undefined;
  const offset = hasCoord(home) ? 0 : 1;
  let legStart = 0;
  const legStarts = legs.map((leg) => {
    const from = legStart;
    legStart += leg.distance;
    return from;
  });
  const lowest = (i: number) => {
    if (!profile.length || i < 0 || i >= legs.length) return undefined;
    const low = lowestClearance(
      profile,
      legStarts[i],
      legStarts[i] + legs[i].distance,
      takeoff,
    );
    return low && round(low.clearance);
  };
  // As missionLegs adds it.
  const returnLeg = hasCoord(home) && wps.length > 0 && missionReturns(mission);

  return {
    vehicle: setting.wing ? "wing" : "multi",
    home: home ? degrees(home) : null,
    craft: setting.craft ? degrees(setting.craft) : null,
    distances_from: hasCoord(home) ? "home" : origin ? "takeoff" : null,
    cruise_speed_ms: setting.cruiseSpeed,
    rth_altitude_m: setting.rthAltitude,
    wing_turn_radius_m: setting.turnRadius ? round(setting.turnRadius) : null,
    limits: { ...setting.limits, max_waypoints: setting.maxWaypoints },
    errors: issues.filter((i) => i.level == "error").map((i) => i.msg),
    warnings: issues.filter((i) => i.level == "warning").map((i) => i.msg),
    end:
      wps[wps.length - 1]?.type == WaypointType.Land
        ? "lands at the last waypoint"
        : missionReturns(mission)
          ? `returns home and ${setting.wing ? "circles" : "hovers"} there`
          : "holds at the last waypoint",
    route_m: round(routeDistance),
    time_s: round(missionTime(mission, legs)),
    time: formatDuration(missionTime(mission, legs)),
    terrain: terrainError
      ? { error: terrainError }
      : {
          launch_elevation_m: round(launchElevation),
          source:
            "AWS Terrain Tiles, bare ground, ±10-15 m; trees and buildings not included",
        },
    waypoints: wps.map((wp, i) => {
      const arc = waypointArc(wps, i);
      const prev = wps[i - 1];
      const radius = prev && arc ? legRadius(prev, wp, arc) : undefined;
      const above = launchElevation + wp.alt - terrain.elevation(wp);
      return {
        n: i + 1,
        type: WAYPOINT_TYPE_NAMES[wp.type] ?? wp.type,
        ...degrees(wp),
        alt_m: wp.alt,
        speed_ms: wp.speed ? round(wp.speed * SPEED_SCALE, 1) : null,
        hold_s: wp.hold,
        arc_deg: wp.arc,
        arc_radius_m: radius ? round(radius) : null,
        from_origin:
          origin && origin !== wp
            ? {
                distance_m: round(distance(origin, wp)),
                bearing_deg: bearing(origin, wp),
              }
            : null,
        leg_in: legJson(legs[i - offset]),
        leg_in_lowest_clearance_m: lowest(i - offset) ?? null,
        leg_in_out_of_sight: i - offset >= 0 ? sightJson(i - offset) : null,
        above_ground_m: round(above),
        ground_warning: Number.isFinite(above) ? groundWarn(wp, above) : null,
      };
    }),
    return_home: returnLeg
      ? {
          ...legJson(legs[legs.length - 1]),
          lowest_clearance_m: lowest(legs.length - 1) ?? null,
          out_of_sight: sightJson(legs.length - 1),
        }
      : null,
  };
}

// The mission a call names, else the board's.
function givenMission(args: Args, setting: MissionSetting) {
  if (args.mission !== undefined) return missionFromFile(args.mission);
  if (!setting.stored)
    throw new Error("no board answers: pass mission or mission_file");
  return setting.stored;
}

// ---------------------------------------------------------------- flash

// target_info_t vehicle_type bits.
const VEHICLES: Record<number, string> = { 1: "multi", 2: "rover", 4: "wing" };

// Time the board may take to show up as a DFU device after rebooting.
const DFU_WAIT_MS = 10_000;

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** What a connected board reports, unless it does not answer as QUICKSILVER. */
async function readBoard(board: Board | undefined) {
  if (!board) return undefined;
  try {
    return {
      info: await board.get(QuicVal.Info),
      target: await board.get(QuicVal.Target),
      profile: await board.get(QuicVal.Profile),
    };
  } catch {
    return undefined;
  }
}

// Releases and master use the "targets" branch, development builds
// "targets-develop", as the firmware's script/pre_script.py picks them.
/** The named target, else the board's own; undefined when neither is known. */
function findTarget(targets: RuntimeTarget[], name?: string, current?: any) {
  if (name) {
    const target =
      targets.find((t) => t.target === name) ??
      targets.find((t) => t.name === name);
    if (!target) throw new Error(`unknown target "${name}"`);
    return target;
  }
  if (!current) return undefined;
  const boardName = trimName(current.name);
  const target =
    targets.find(
      (t) =>
        t.name === boardName &&
        t.manufacturer === trimName(current.manufacturer ?? ""),
    ) ?? targets.find((t) => t.name === boardName);
  if (!target) {
    throw new Error(
      `the board's target "${boardName}" is not in the Targets repository, pass target`,
    );
  }
  return target;
}

async function waitForDfu(ctx: ToolContext) {
  const deadline = Date.now() + DFU_WAIT_MS;
  while (true) {
    const device = await ctx.findUsbDevice(USB_DEVICE_FILTER);
    if (device) return device;
    if (Date.now() > deadline) {
      throw new Error("the board did not show up as a DFU device");
    }
    await delay(250);
  }
}

// ---------------------------------------------------------------- tools

const PATHS: Param = {
  name: "paths",
  type: "strings",
  positional: true,
  description:
    "Only these fields, as dotted paths with indices, e.g. pid.pid_rates[0].kp",
};

export const TOOLS: Tool[] = [
  {
    name: "info",
    description:
      "Firmware and board info: git_version, mcu, target name, protocol version and features.",
    params: [],
    access: "read",
    run: (board) => board.get(QuicVal.Info),
  },
  {
    name: "get",
    description: "Read a value from the board.",
    params: [
      {
        name: "value",
        type: "string",
        positional: true,
        required: true,
        enum: VALUE_NAMES,
        description: "The value to read",
      },
      PATHS,
    ],
    access: "read",
    run: async (board, args) =>
      select(
        await board.get(lookupEnum(QuicVal, args.value, "value")),
        args.paths,
      ),
  },
  {
    name: "profile",
    description:
      "Read the profile (all settings). It is large: pass paths to read only some fields, e.g. filter, pid.pid_rates[0], rate.rates[0].",
    params: [PATHS],
    access: "read",
    run: async (board, args) =>
      select(await board.get(QuicVal.Profile), args.paths),
  },
  {
    name: "profile-export",
    description:
      "Save the profile as the configurator's .yaml (Profile_<name>_<date>.yaml).",
    params: [],
    access: "read",
    output: true,
    run: async (board) => {
      const profile = await board.get(QuicVal.Profile);
      return new FileOutput(profileFilename(profile), profileToYaml(profile));
    },
  },
  {
    name: "profile-import",
    description:
      "Migrate a profile .yaml (or .json) to the board's firmware and write it, like the configurator's profile import. Replaces all settings and saves them to flash.",
    params: [
      {
        name: "profile",
        type: "input",
        positional: true,
        required: true,
        description: "The profile .yaml or .json",
      },
    ],
    access: "write",
    run: async (board, args) => {
      const profile = YAML.parse(args.profile);
      const defaults = await board.get(QuicVal.DefaultProfile);
      defaults.meta.name = trimName(defaults.meta.name);
      const target = await board.get(QuicVal.Target);
      const written = await board.set(
        QuicVal.Profile,
        migrateProfile(profile, defaults, target),
      );
      return { ok: true, name: trimName(written.meta.name) };
    },
  },
  {
    name: "target-export",
    description:
      "Save the target (board pinout and hardware) as .yaml (Target_<name>_<date>.yaml).",
    params: [],
    access: "read",
    output: true,
    run: async (board) => {
      const target = await board.get(QuicVal.Target);
      const info = await board.get(QuicVal.Info);
      return new FileOutput(
        targetFilename(target),
        targetToYaml(target, info.mcu),
      );
    },
  },
  {
    name: "target-import",
    description:
      "Write a target .yaml (board pinout and hardware). The board saves it and reboots; a wrong target can leave the board without working outputs.",
    params: [
      {
        name: "target",
        type: "input",
        positional: true,
        required: true,
        description: "The target .yaml",
      },
    ],
    access: "destructive",
    run: async (board, args) => {
      await board.set(QuicVal.Target, YAML.parse(args.target));
      return { ok: true, rebooting: true };
    },
  },
  {
    name: "set",
    description:
      "Change profile fields and write the profile back to flash. Refuses unknown paths and type changes. Returns the values the board stored.",
    params: [
      {
        name: "values",
        type: "values",
        positional: true,
        required: true,
        description:
          'Fields to change by dotted path, e.g. {"pid.pid_rates[0].kp[0]": 0.6}; on the command line <path>=<json> words',
      },
    ],
    access: "write",
    run: async (board, args) => {
      const profile = await board.get(QuicVal.Profile);
      const paths = Object.keys(args.values);
      if (!paths.length) throw new Error("set needs fields to change");
      for (const p of paths) setPath(profile, p, args.values[p]);
      const written = await board.set(QuicVal.Profile, profile);
      return Object.fromEntries(paths.map((p) => [p, getPath(written, p)]));
    },
  },
  {
    name: "apply",
    description:
      "Deep-merge a JSON patch into the profile and write it to flash. Refuses keys the profile lacks.",
    params: [
      {
        name: "patch",
        type: "input",
        positional: true,
        required: true,
        description: "The JSON patch",
      },
    ],
    access: "write",
    run: async (board, args) => {
      const patch = fromJson(JSON.parse(args.patch));
      const profile = await board.get(QuicVal.Profile);
      mergeInto(profile, patch);
      await board.set(QuicVal.Profile, profile);
      return { ok: true };
    },
  },
  {
    name: "state",
    description:
      "Read live state (gyro, attitude, rx, vbat_filtered, cpu_load, gps, ...); pass paths to read only some fields. With interval_ms, samples it repeatedly.",
    params: [
      PATHS,
      {
        name: "interval_ms",
        type: "integer",
        flag: "watch",
        description: "Time between samples",
      },
      {
        name: "samples",
        type: "integer",
        flag: "count",
        description: `Number of samples, at most ${MAX_SAMPLES} unless streamed; with interval_ms on the command line, unlimited by default`,
      },
    ],
    access: "read",
    run: async (board, args, ctx) => {
      const interval = args.interval_ms ?? 0;
      let samples = args.samples ?? (interval && ctx.stream ? Infinity : 1);
      if (!ctx.stream) samples = Math.min(samples, MAX_SAMPLES);
      for (let i = 0; i < samples; i++) {
        if (i) await new Promise((r) => setTimeout(r, interval));
        ctx.emit(select(await board.get(QuicVal.State), args.paths));
      }
    },
  },
  {
    name: "cal-imu",
    description:
      "Calibrate the accelerometer. The craft must sit level and still.",
    params: [],
    access: "write",
    run: async (board) => {
      await board.command(QuicCmd.CalImu);
      return { ok: true };
    },
  },
  {
    name: "cal-sticks",
    description:
      "Start stick calibration; the pilot then moves both sticks through their full range.",
    params: [],
    access: "write",
    run: async (board) => {
      await board.command(QuicCmd.CalSticks);
      return { ok: true };
    },
  },
  {
    name: "cal-airspeed",
    description:
      "Measure the wing airspeed sensor's zero again. The wing must be still with the pitot tube out of the wind.",
    params: [],
    access: "write",
    run: async (board) =>
      (await board.command(QuicCmd.Airspeed, QuicAirspeed.ZeroMeasure))[0],
  },
  {
    name: "airspeed-zero",
    description:
      "The airspeed sensor's stored zero ({sensor, zero} in Pa; sensor 0 while unmeasured).",
    params: [],
    access: "read",
    run: async (board) =>
      (await board.command(QuicCmd.Airspeed, QuicAirspeed.ZeroGet))[0],
  },
  {
    name: "blackbox list",
    description:
      "List recorded blackbox (flight log) files and storage usage. Logs are only recorded while armed.",
    params: [],
    access: "read",
    run: async (board) =>
      (await board.command(QuicCmd.Blackbox, QuicBlackbox.List))[0],
  },
  {
    name: "blackbox get",
    description:
      "Download a blackbox file. json is the configurator's export (fields, scaled entries, embedded profile), bbl a Betaflight log for Blackbox Explorer.",
    params: [
      {
        name: "index",
        type: "integer",
        positional: true,
        required: true,
        description: "Index into blackbox list's files, from 0",
      },
      {
        name: "format",
        type: "string",
        enum: ["json", "bbl"],
        description: "File format, json by default",
      },
    ],
    access: "read",
    output: true,
    run: async (board, args) => {
      const index = args.index;
      const format = args.format ?? "json";
      const list = (
        await board.command(QuicCmd.Blackbox, QuicBlackbox.List)
      )[0];
      const file = Number.isInteger(index) ? list.files[index] : undefined;
      if (!file) {
        throw new Error(
          `no blackbox file ${index}, the board has ${list.files.length}`,
        );
      }
      const info = await board.get(QuicVal.Info);
      const firmware = decodeSemver(info.quic_protocol_version);
      // Older recordings lack an embedded profile; take the current one.
      const profile =
        format === "bbl" ? await board.get(QuicVal.Profile) : undefined;

      const payload = await board.exchange(
        QuicCmd.Blackbox,
        QuicBlackbox.Get,
        index,
      );
      const data =
        format === "json"
          ? exportBlackboxJson(payload, file, firmware)
          : exportBlackboxBtfl(payload, file, firmware, profile);
      return new FileOutput(`blackbox-${index}.${format}`, data);
    },
  },
  {
    name: "blackbox reset",
    description: "Erase all blackbox files.",
    params: [],
    access: "destructive",
    run: async (board) => {
      await board.command(QuicCmd.Blackbox, QuicBlackbox.Reset);
      return { ok: true };
    },
  },
  {
    name: "mission get",
    description:
      "Read the stored mission in the firmware's units, with the board's limits (max_waypoints, max_arc, ...).",
    params: [],
    access: "read",
    run: readMission,
  },
  {
    name: "mission export",
    description:
      "Save the mission as the planner's .json (degrees, m/s, arc in degrees on curved legs).",
    params: [],
    access: "read",
    output: true,
    run: async (board) => {
      const profile = await board.get(QuicVal.Profile);
      const name = trimName(profile.meta.name);
      return new FileOutput(
        `${name || "mission"}-mission.json`,
        missionToFile(await readMission(board)) + "\n",
      );
    },
  },
  {
    name: "mission import",
    description:
      "Check a planner mission .json as mission_check does and write it unless it has errors; the board saves it. Returns the warnings: run mission_check first to review them.",
    params: [
      {
        name: "mission",
        type: "input",
        positional: true,
        required: true,
        description: "The mission .json",
      },
    ],
    access: "write",
    run: async (board, args) => {
      const mission = missionFromFile(args.mission);
      const check = await checkMission(
        mission,
        await missionSetting(board, {}),
      );
      if (check.errors.length) throw new Error(check.errors.join("\n"));
      const written = (
        await board.command(QuicCmd.Mission, QuicMission.Set, mission)
      )[0];
      return {
        ok: true,
        waypoints: written.waypoints?.length ?? 0,
        warnings: check.warnings,
        route_m: check.route_m,
        time: check.time,
      };
    },
  },
  {
    name: "mission check",
    description:
      "Check a mission as the planner does, without writing it: errors and warnings against the board's limits, each waypoint's distance and bearing from home (or a Takeoff #1), every leg's distance, speed and time, the total route and flight time, and the ground along the route from elevation data (above_ground_m per waypoint, lowest clearance per leg; Land waypoints in the sea, on a slope or off the ground there; line of sight from the pilot at home or the takeoff, with the legs flown out of sight behind terrain and the altitude that would keep the link (leg_in_out_of_sight); bare ground, trees and buildings not included; the tiles are fetched from AWS, which sees the area). Checks what the Configurator app's planner shows when the app runs the call, else the board's stored mission, unless mission or mission_file is given. Uses the board's home, GPS position and navigation settings when one answers. Speeds are m/s, altitudes meters above launch.",
    params: [
      {
        name: "mission",
        type: "input",
        positional: true,
        description: "The mission .json, the board's stored mission by default",
      },
      HOME_PARAM,
      VEHICLE_PARAM,
      CRUISE_SPEED_PARAM,
    ],
    access: "read",
    board: "optional",
    run: async (board, args) => {
      const setting = await missionSetting(board, args);
      return checkMission(givenMission(args, setting), setting);
    },
  },
  {
    name: "mission edit",
    description:
      "Change a mission and check the result as mission_check does, without writing it to the board. Starts from mission when given, else from what the Configurator app's planner shows when it runs the call, else from the board's stored mission (an empty one without a board). edits apply in order; waypoint numbers count from 1 in the list as it stands at each edit. add (the default op) places a waypoint, or a pattern's waypoints, at the end or before waypoint at: at lat/lon, at north/east meters or distance meters along a compass bearing from home, the previous waypoint (the default; home for the first) or waypoint number n. Patterns: orbit (laps of a circle of radius round the edit's position, home by default, starting at bearing heading), racetrack (straights of length along heading joined by half circles of radius), survey (lines spacing apart along heading across polygon, from the corner nearest the previous waypoint or home). A new waypoint copies the previous one's altitude and speed and flies through. move puts waypoint n at a position, relative to itself by default (e.g. north: 20). set changes fields of waypoints n (a number, a list or \"all\"). remove deletes waypoints n. clear starts empty. Returns the mission file to pass to mission_import or the next mission_edit, and the check. When the app runs the call, the result appears in its planner as unsent edits for the user to review and upload; tell them so.",
    params: [
      {
        name: "edits",
        type: "json",
        positional: true,
        required: true,
        description: "The edits, applied in order",
        schema: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              op: {
                type: "string",
                enum: ["add", "move", "set", "remove", "clear"],
                description: "add by default",
              },
              at: {
                type: "integer",
                description:
                  "add: insert before this waypoint number, at the end by default",
              },
              n: {
                type: ["integer", "array", "string"],
                items: { type: "integer" },
                description:
                  'move: the waypoint number; set, remove: a number, a list of them, or "all" (set)',
              },
              lat: { type: "number", description: "Degrees" },
              lon: { type: "number", description: "Degrees" },
              north: { type: "number", description: "Meters north of from" },
              east: { type: "number", description: "Meters east of from" },
              distance: {
                type: "number",
                description: "Meters from from, along bearing",
              },
              bearing: {
                type: "number",
                description: "Compass degrees from from",
              },
              from: {
                type: ["string", "integer"],
                description:
                  '"home", "previous" (default; home for the first), a waypoint number from 1, or "lat,lon"',
              },
              pattern: {
                type: "string",
                enum: ["orbit", "racetrack", "survey"],
              },
              radius: {
                type: "number",
                description: "orbit, racetrack: meters",
              },
              length: {
                type: "number",
                description: "racetrack: meters of each straight",
              },
              heading: {
                type: "number",
                description:
                  "Compass degrees: orbit start bearing from its center, racetrack straights, survey lines",
              },
              laps: {
                type: "integer",
                description: "orbit, racetrack: 1 by default",
              },
              direction: {
                type: "string",
                enum: ["cw", "ccw"],
                description: "cw by default",
              },
              polygon: {
                type: "array",
                description:
                  'survey: corners in order, "lat,lon" or a position object (from defaults to home)',
                items: { type: ["string", "object"] },
              },
              spacing: {
                type: "number",
                description: "survey: meters between lines",
              },
              alt: {
                type: "number",
                description:
                  "Meters above launch; land: the ground there, 0 by default",
              },
              speed: {
                type: "number",
                description: "m/s, 0 = navigation speed; wings ignore it",
              },
              type: {
                type: "string",
                enum: ["stop", "pass", "takeoff", "land"],
                description:
                  "pass by default; takeoff only first, land only last. Add a land waypoint only when the user asks for one: by default end the mission with a stop waypoint close to launch, at a safe height in sight of the pilot, where it holds for the pilot to take over",
              },
              hold: { type: "number", description: "Seconds, stop only" },
              arc: {
                type: "number",
                description:
                  "Degrees the leg into it turns, positive clockwise, 0 straight",
              },
            },
          },
        },
      },
      {
        name: "mission",
        type: "input",
        description:
          "The mission .json to change, e.g. the previous mission_edit's; the planner's or the board's by default",
      },
      {
        name: "end",
        type: "string",
        enum: ["hold", "rth"],
        description:
          "After the last waypoint: hold there or return home; unchanged by default",
      },
      HOME_PARAM,
      VEHICLE_PARAM,
      CRUISE_SPEED_PARAM,
    ],
    access: "read",
    board: "optional",
    run: async (board, args) => {
      if (!Array.isArray(args.edits)) throw new Error("edits must be a list");
      const setting = await missionSetting(board, args);
      const base = args.mission
        ? missionFromFile(args.mission)
        : setting.stored;
      const mission: Mission = {
        end_action: args.end
          ? args.end === "rth"
            ? MissionEndAction.RTH
            : MissionEndAction.Hold
          : (base?.end_action ?? MissionEndAction.Hold),
        waypoints: editWaypoints(
          args.edits as PlanStep[],
          base?.waypoints ?? [],
          setting.limits,
          setting.home ?? setting.craft,
        ),
      };
      return {
        mission: new FileOutput("mission.json", missionToFile(mission) + "\n"),
        check: await checkMission(mission, setting),
      };
    },
  },
  {
    name: "terrain map",
    description:
      "Map the ground around a point from the elevation data mission_check uses, to find water or open ground before placing waypoints. rows run north to south, west to east, one character a cell: ~ sea (at or below sea level; lakes show as low ground), . below 20 m above sea, + below 100 m, # higher, digits the mission's waypoints (1-9, then * for later ones), o its route between them, H home. Each row starts with its meters north of the center. Bare ground: trees, buildings and recent land reclamation are not in it. The center defaults to the mission's first waypoint (the planner's when the app runs the call), else home or the craft.",
    params: [
      {
        name: "center",
        type: "string",
        description: '"lat,lon" in degrees',
      },
      {
        name: "radius",
        type: "number",
        description: `Meters the map reaches each way, 2000 by default, at most ${TERRAIN_MAP_RADIUS_MAX}`,
      },
      {
        name: "step",
        type: "number",
        description: `Meters a cell covers, so that the map is at most ${TERRAIN_MAP_CELLS} cells across by default`,
      },
      {
        name: "mission",
        type: "input",
        description:
          "A mission .json to draw, the planner's or the board's by default",
      },
      HOME_PARAM,
    ],
    access: "read",
    board: "optional",
    run: async (board, args) => {
      const setting = await missionSetting(board, args);
      const mission = args.mission
        ? missionFromFile(args.mission)
        : setting.stored;
      const wps = mission?.waypoints ?? [];
      const center = args.center
        ? parseCoord(args.center, "center")
        : (wps[0] ?? setting.home ?? setting.craft);
      if (!center) throw new Error("no center: pass center, home or a mission");
      const radius = args.radius ?? 2000;
      if (!(radius > 0 && radius <= TERRAIN_MAP_RADIUS_MAX))
        throw new Error(
          `radius must be above 0 and at most ${TERRAIN_MAP_RADIUS_MAX} m`,
        );
      const step =
        args.step ?? Math.ceil((2 * radius) / (TERRAIN_MAP_CELLS - 1));
      const n = Math.round(radius / step);
      if (!(step > 0) || 2 * n + 1 > TERRAIN_MAP_CELLS)
        throw new Error(
          `step must keep the map within ${TERRAIN_MAP_CELLS} cells across`,
        );

      const cells: GeoPoint[] = [];
      for (let i = n; i >= -n; i--)
        for (let j = -n; j <= n; j++)
          cells.push(localPoint(center, i * step, j * step));
      const terrain = new Terrain();
      await terrain.load(cells);

      // Marks in the cell nearest to them, later ones over earlier ones.
      const marks = new Map<number, string>();
      const mark = (p: GeoPoint, c: string) => {
        const [north, east] = localDelta(center, p);
        const i = n - Math.round(north / step);
        const j = Math.round(east / step) + n;
        if (i >= 0 && i <= 2 * n && j >= 0 && j <= 2 * n)
          marks.set(i * (2 * n + 1) + j, c);
      };
      if (mission)
        for (const { point } of sampleRoute(
          missionRoute(mission, setting.home),
          step / 2,
        ))
          mark(point, "o");
      if (setting.home) mark(setting.home, "H");
      wps.forEach((wp, k) => mark(wp, k < 9 ? String(k + 1) : "*"));

      const rows: string[] = [];
      for (let i = 0; i <= 2 * n; i++) {
        let row = "";
        for (let j = 0; j <= 2 * n; j++) {
          const k = i * (2 * n + 1) + j;
          const e = terrain.elevation(cells[k]);
          row +=
            marks.get(k) ??
            (e <= 0.5 ? "~" : e < 20 ? "." : e < 100 ? "+" : "#");
        }
        rows.push(`${String((n - i) * step).padStart(6)} ${row}`);
      }
      return {
        center: degrees(center),
        center_elevation_m: round(terrain.elevation(center)),
        step_m: step,
        columns: `west to east, ${-n * step} to ${n * step} m east of the center`,
        rows,
      };
    },
  },
  {
    name: "mission clear",
    description: "Erase the stored mission.",
    params: [],
    access: "destructive",
    run: async (board) => {
      await board.command(QuicCmd.Mission, QuicMission.Clear);
      return { ok: true };
    },
  },
  {
    name: "reboot",
    description: "Soft reboot the board.",
    params: [],
    access: "destructive",
    run: async (board) => {
      await board.reboot();
      return { ok: true };
    },
  },
  {
    name: "flash",
    description:
      "Flash firmware over USB DFU. Downloads it from GitHub (the newest stable release by default; a branch or pull request build with source and version) or takes a local .hex, injects the target from the Targets repository (the board's own unless target is given) and reboots the board into its bootloader. New firmware can reset the settings: the profile is backed up first (profile_backup), restore it with profile_import. A board in DFU mode or not running QUICKSILVER needs target, and vehicle unless multi. Takes up to a minute.",
    params: [
      {
        name: "source",
        type: "string",
        enum: ["release", "branch", "pull_request"],
        description: "Where the firmware comes from, release by default",
      },
      {
        name: "version",
        type: "string",
        description:
          "Release tag (newest stable by default), branch (develop by default) or pull request number",
      },
      {
        name: "hex",
        type: "input",
        description:
          "Firmware .hex to flash instead of a download, e.g. a build's .pio/build/<env>/firmware.hex",
      },
      {
        name: "target",
        type: "string",
        description:
          "Target from the Targets repository, e.g. tebs-tbs_lucid_aio; the board's own by default",
      },
      {
        name: "vehicle",
        type: "string",
        enum: ["multi", "rover", "wing"],
        description: "Firmware vehicle, the board's current one by default",
      },
    ],
    access: "destructive",
    board: "optional",
    run: async (board, args, ctx) => {
      const current = await readBoard(board);
      if (args.hex !== undefined && args.source !== undefined) {
        throw new Error("pass hex or source, not both");
      }
      const source =
        args.hex !== undefined ? "file" : (args.source ?? "release");
      const branch = targetsBranch(source, args.version);
      const index = await fetchTargetIndex(branch);
      const target = findTarget(index.targets, args.target, current?.target);
      if (!target && source !== "file") {
        throw new Error(
          "no QUICKSILVER board answers: pass target, and vehicle unless multi",
        );
      }
      if (target && current && target.mcu !== current.info.mcu) {
        throw new Error(
          `target ${target.target} is for ${target.mcu}, the board has ${current.info.mcu}`,
        );
      }

      const vehicle =
        source === "file"
          ? null
          : (args.vehicle ??
            VEHICLES[current?.info.vehicle_type] ??
            target!.vehicles?.[0] ??
            "multi");
      if (vehicle && !(target!.vehicles ?? ["multi"]).includes(vehicle)) {
        throw new Error(`target ${target!.target} has no ${vehicle} support`);
      }
      ctx.firmwareChosen?.({
        source,
        version: args.version,
        vehicle,
        target: target?.target,
      });

      ctx.progress("download", 0, 1);
      const firmware: { hex: string; version: string } =
        source === "file"
          ? { hex: args.hex, version: "file" }
          : await fetchFirmware(
              source as FirmwareSource,
              args.version,
              vehicle!,
              target!.mcu,
            );
      const hex = IntelHEX.parse(firmware.hex);
      if (target) {
        hex.patch(
          ConfigOffsets[target.mcu],
          await fetchRuntimeConfig(branch, target.target),
        );
      }
      ctx.progress("download", 1, 1);

      // Taken while the board still runs the old firmware.
      const backup =
        current &&
        new FileOutput(
          profileFilename(current.profile),
          profileToYaml(current.profile),
        );

      // A connected board goes to its bootloader itself, so that another
      // board waiting in DFU mode is never flashed in its place.
      let device = await ctx.findUsbDevice(USB_DEVICE_FILTER);
      if (board) {
        if (device) {
          throw new Error(
            "another board is in DFU mode: disconnect it, or flash it on its own",
          );
        }
        await board.rebootToBootloader();
        device = await waitForDfu(ctx);
      } else if (!device) {
        throw new Error(
          "no board found: connect it over USB, or hold its boot button while plugging it in",
        );
      }
      const dfu = new DFU(device);
      dfu.onProgress((p) => ctx.progress(p.task, p.current, p.total));
      await dfu.open();
      try {
        await dfu.flash(hex);
      } finally {
        await dfu.close();
      }
      return {
        ok: true,
        firmware: firmware.version,
        vehicle,
        target: target?.target ?? null,
        profile_backup: backup ?? null,
      };
    },
  },
  {
    name: "raw",
    description:
      "Send a QuicCmd (name or number) with CBOR arguments given as JSON.",
    params: [
      {
        name: "cmd",
        type: "string",
        positional: true,
        required: true,
        description: "The command",
      },
      {
        name: "args",
        type: "strings",
        positional: true,
        description: "Arguments as JSON",
      },
    ],
    access: "destructive",
    cliOnly: true,
    run: (board, args) =>
      board.command(
        lookupEnum(QuicCmd, args.cmd, "command"),
        ...(args.args ?? []).map(parseValue),
      ),
  },
];

/** Checks the arguments either front end parsed against the tool's params. */
export function checkArgs(tool: Tool, args: Record<string, any>) {
  for (const p of tool.params) {
    const v = args[p.name];
    if (v === undefined) {
      if (p.required) throw new Error(`${tool.name} needs ${p.name}`);
      continue;
    }
    if (p.enum && !p.enum.includes(v)) {
      throw new Error(
        `unknown ${p.name} "${v}", use one of ${p.enum.join(", ")}`,
      );
    }
    if (p.type === "integer" && !Number.isInteger(v)) {
      throw new Error(`${p.name} must be an integer`);
    }
    if (p.type === "number" && !Number.isFinite(v)) {
      throw new Error(`${p.name} must be a number`);
    }
  }
}

/** A command line or patch value: JSON where it parses, else the text. */
export function parseValue(s: string) {
  try {
    return fromJson(JSON.parse(s));
  } catch {
    return s;
  }
}
