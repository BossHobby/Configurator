// Runs tools for the command line and its MCP server over the configurator's
// own connection, when the user turns on AI access in the desktop app.
// Electron's main process (electron/main/tool-host.ts) receives the calls
// and hands each one here. The AI client asks the user before each call, so
// the app does not ask again; it refreshes the stores, so the pages show what
// the AI changed.
import { ref, watch } from "vue";
import { crsfKey, serial } from "@/store/serial/serial";
import { WebSerial } from "@/store/serial/webserial";
import { useSerialStore } from "@/store/serial";
import { useConnectionStore } from "@/store/connection";
import { Log } from "@/log";
import { useRootStore } from "@/store/root";
import { useProfileStore } from "@/store/profile";
import { useMissionStore } from "@/store/mission";
import { useBlackboxStore } from "@/store/blackbox";
import { useFlashStore } from "@/store/flash";
import router from "@/router";
import { missionFromFile, missionToFile } from "@/store/util/mission";
import {
  checkArgs,
  encodeResult,
  fromJson,
  runCollected,
  TOOLS,
  type Board,
} from "./tools";

const STORAGE_KEY = "ai-access";

type ToolReply =
  | { status: "ok"; result: any }
  | { status: "error"; message: string }
  | { status: "unavailable" };

// Whether the app serves tools; off until the user turns it on.
export const aiAccess = ref(localStorage.getItem(STORAGE_KEY) === "true");

const board: Board = {
  get: (id) => serial.get(id),
  set: (id, value) => serial.set(id, value),
  command: async (cmd, ...values) =>
    (await serial.command(cmd, ...values)).payload,
  exchange: async (cmd, ...values) =>
    (await serial.commandProgressRaw(cmd, () => {}, ...values)).payload,
  reboot: () => useSerialStore().soft_reboot(),
  rebootToBootloader: async () => {
    // QUICKSILVER is gone before the bl line goes out.
    await serial.enterBootloader().catch(() => {});
    await useSerialStore()
      .disconnect()
      .catch(() => {});
  },
};

// The DFU devices the app may open, as the Flash panel's picker offers them.
async function findUsbDevice(filters: USBDeviceFilter[]) {
  const devices = await navigator.usb.getDevices();
  return devices.find((d) =>
    filters.some(
      (f) => f.vendorId === d.vendorId && f.productId === d.productId,
    ),
  );
}

// Flashing shows its progress in the Flash panel, which the app opens once
// the board is in its bootloader.
function showProgress(task: string, current: number, total: number) {
  useFlashStore().update_progress({ task, current, total });
}

// Refusal of a write while the user has edits in the app.
const UNAPPLIED =
  "the user has changes in the Configurator not yet applied: ask them to apply or discard them first";

// Tools that write the profile, and so replace edits not yet applied.
const PROFILE_WRITES = ["set", "apply", "profile-import"];
const MISSION_WRITES = ["mission import", "mission clear"];
// Shown in the planner as unsent edits for the user to review and upload.
const MISSION_DRAFTS = ["mission edit"];
// Run on the planner's mission even without a board.
const PLANNING = ["mission edit", "mission check", "terrain map"];

// The page showing each part of the profile, by path prefix; the longest
// matching prefix wins.
const PAGES: [string, string][] = [
  ["rate", "/control"],
  ["pid", "/control"],
  ["filter", "/control"],
  ["navigation", "/control"],
  ["wing", "/control"],
  ["rover", "/control"],
  ["motor.throttle_boost", "/control"],
  ["motor.torque_boost", "/control"],
  ["motor", "/outputs"],
  ["mixer", "/outputs"],
  ["outputs", "/outputs"],
  ["servo", "/outputs"],
  ["motor.gyro_orientation", "/setup"],
  ["wing.airspeed", "/setup"],
  ["serial", "/setup"],
  ["voltage", "/setup"],
  ["gps", "/setup"],
  ["vtx", "/setup"],
  ["receiver", "/receiver"],
  ["osd", "/osd"],
  ["blackbox", "/blackbox"],
];

function pageOf(path: string) {
  let best: [string, string] | undefined;
  for (const entry of PAGES) {
    const [prefix] = entry;
    const matches =
      path === prefix ||
      path.startsWith(prefix + ".") ||
      path.startsWith(prefix + "[") ||
      path.startsWith(prefix + "_");
    if (matches && (!best || prefix.length > best[0].length)) best = entry;
  }
  return best?.[1] ?? "/profile";
}

// The dotted paths of a patch's leaves.
function leafPaths(value: any, prefix = ""): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [prefix];
  }
  return Object.entries(value).flatMap(([k, v]) =>
    leafPaths(v, prefix ? `${prefix}.${k}` : k),
  );
}

/** The page showing most of what a change touched, if one does. */
function pageFor(name: string, args: Record<string, any>) {
  if (MISSION_WRITES.includes(name) || MISSION_DRAFTS.includes(name))
    return "/mission";
  if (name === "blackbox reset") return "/blackbox";
  let paths: string[] = [];
  if (name === "set") paths = Object.keys(args.values);
  else if (name === "apply") paths = leafPaths(JSON.parse(args.patch));
  else if (name === "profile-import") return "/profile";
  if (!paths.length) return undefined;
  const counts = new Map<string, number>();
  for (const p of paths) {
    const page = pageOf(p);
    counts.set(page, (counts.get(page) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

// Reloads what a change touched, so the pages show the board's state.
async function refresh(name: string) {
  if (PROFILE_WRITES.includes(name)) {
    await useProfileStore().fetch_profile();
    useRootStore().reset_needs_apply();
  } else if (MISSION_WRITES.includes(name)) {
    await useMissionStore().fetch();
    useMissionStore().shown++;
  } else if (name === "blackbox reset") {
    await useBlackboxStore().list_blackbox();
  }
}

async function release(): Promise<ToolReply> {
  const store = useSerialStore();
  if (useRootStore().needs_apply) {
    return {
      status: "error",
      message: UNAPPLIED,
    };
  }
  if (store.is_connected) await store.disconnect();
  return { status: "unavailable" };
}

// How long a call waits for a connection the user started.
const CONNECTING_WAIT_MS = 30_000;
// How long to keep trying a port that does not open or answer yet, as
// right after the board started.
const CONNECT_RETRY_MS = 10_000;
// How long a flashed board takes to start and show up as a serial port.
const BOOT_WAIT_MS = 15_000;

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Opens the port the user granted before and loads the board, as the
 * Connect button would. A port that fails is tried again until the
 * deadline without the button's error alert; the caller then falls back.
 */
async function connect(deadline: number) {
  const store = useSerialStore();
  const onError = (err: any) => {
    Log.error("serial", err);
    return store.disconnect(false);
  };
  while (true) {
    store.is_connecting = true;
    let info: any;
    try {
      info = await serial.reconnect(onError);
    } catch (err) {
      Log.warn("tools", "connecting to the board failed", err);
      await serial.close().catch(() => {});
      store.is_connecting = false;
      if (Date.now() > deadline) return false;
      await delay(500);
      continue;
    }
    await store.connect(Promise.resolve(info));
    return store.is_connected;
  }
}

/**
 * Connects to the board the user connected before, unless it is connected
 * already. A radio link needs the user to pick the module, so it is left to
 * them.
 */
async function ensureConnected() {
  const store = useSerialStore();
  const deadline = Date.now() + CONNECTING_WAIT_MS;
  while (store.is_connecting && Date.now() < deadline) await delay(100);
  if (store.is_connected || store.is_connecting) return store.is_connected;
  if (crsfKey(useConnectionStore().target)) return false;
  // Only ports the user granted before; asking for one needs a click.
  if (!(await WebSerial.getPorts()).length) return false;
  return connect(Date.now() + CONNECT_RETRY_MS);
}

/**
 * Connects again once the flashed board has started, so the app shows it
 * and the next call does not race its start.
 */
async function reconnectAfterFlash() {
  const deadline = Date.now() + BOOT_WAIT_MS;
  while (!(await WebSerial.getPorts()).length) {
    if (Date.now() > deadline) return;
    await delay(250);
  }
  await connect(Date.now() + CONNECT_RETRY_MS);
}

async function handle(request: {
  tool: string;
  args: any;
}): Promise<ToolReply> {
  const tool = TOOLS.find((t) => t.name === request.tool);
  if (!tool) {
    return { status: "error", message: `unknown tool "${request.tool}"` };
  }
  // Raw commands need the port itself: the app lets go of the board, and the
  // caller runs them. The next call connects again.
  if (tool.cliOnly) return release();
  // The caller opens the port itself when the app cannot reach the board.
  // Planning works on the planner's mission without a board, as the page
  // does; other calls go back to the caller, which opens the port itself.
  const connected = await ensureConnected();
  if (!connected && !PLANNING.includes(tool.name))
    return { status: "unavailable" };
  if (useRootStore().in_flight) {
    return { status: "error", message: "the craft is armed" };
  }
  const args = fromJson(request.args ?? {});
  checkArgs(tool, args);
  // Writing the profile would drop the user's edits in the app.
  if (PROFILE_WRITES.includes(tool.name) && useRootStore().needs_apply) {
    return {
      status: "error",
      message: UNAPPLIED,
    };
  }
  // Writes replace the planner's mission: an AI client's own draft may go,
  // the user's edits may not. Edits build on them instead.
  if (MISSION_WRITES.includes(tool.name) && useMissionStore().edited) {
    return {
      status: "error",
      message:
        "the user has mission edits in the Configurator not yet uploaded: ask them to upload or discard them first",
    };
  }
  // Planning starts from what the planner shows, unsent changes included.
  if (PLANNING.includes(tool.name) && args.mission === undefined)
    args.mission = missionToFile(useMissionStore().mission);
  let result: any;
  try {
    result = await runCollected(tool, connected ? board : undefined, args, {
      progress: showProgress,
      findUsbDevice,
      firmwareChosen: (choice) => (useFlashStore().choice = choice),
    });
  } finally {
    useFlashStore().reset_progress();
    useFlashStore().choice = null;
  }
  if (tool.name === "flash") await reconnectAfterFlash();
  if (MISSION_DRAFTS.includes(tool.name))
    useMissionStore().show_draft(missionFromFile(result.mission.data));
  await refresh(tool.name);
  // Shows the user what changed.
  const page = pageFor(tool.name, args);
  if (page && router.currentRoute.value.path !== page) {
    await router.push(page);
  }
  return { status: "ok", result: encodeResult(result) };
}

/** Serves tool calls in the desktop app while AI access is on. */
export function setupToolHost() {
  const ipc = window.electron?.ipcRenderer;
  if (!ipc) return;

  // A hot reload sets up again, possibly before the previous App unmounts:
  // only the newest listener runs calls.
  ipc.removeAllListeners("tool-call");
  ipc.on("tool-call", (_event, id: number, request) => {
    handle(request)
      .catch((err): ToolReply => ({
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      }))
      .then((reply) => ipc.send("tool-result", id, reply));
  });

  watch(
    aiAccess,
    (enabled) => {
      localStorage.setItem(STORAGE_KEY, String(enabled));
      ipc.send("tool-host", enabled);
    },
    { immediate: true },
  );
}
