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
  MISSION_DEFAULT_LIMITS,
  missionFromFile,
  missionToFile,
  validateMission,
  type MissionLimits,
} from "@/store/util/mission";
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
  // input: the text of a file the caller supplies.
  type: "string" | "integer" | "strings" | "values" | "input";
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
      "Check a planner mission .json against the board's limits and write it; the board saves it.",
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
      const stored = await readMission(board);
      const errors = validateMission(mission, {
        maxWaypoints: stored.max_waypoints,
        limits: missionLimits(stored),
        routeDistance: 0,
      }).filter((issue) => issue.level == "error");
      if (errors.length)
        throw new Error(errors.map((issue) => issue.msg).join("\n"));
      const written = (
        await board.command(QuicCmd.Mission, QuicMission.Set, mission)
      )[0];
      return { ok: true, waypoints: written.waypoints?.length ?? 0 };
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
