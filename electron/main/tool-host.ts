// Lets the command line and its MCP server run tools through the
// configurator while it holds the board. Serves one call at a time on
// 127.0.0.1 with a random token and hands it to the window, which runs it
// over its own connection and asks the user before changes. A discovery file
// in the user data folder tells clients the port and token while it runs.
import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, ipcMain, type BrowserWindow } from "electron";

// The command line reads it from the same place: cli/host.ts.
const DISCOVERY_FILE = "tool-host.json";

// Requests carry profiles, missions, targets and firmware .hex files.
const MAX_REQUEST = 16 * 1024 * 1024;

export type ToolReply =
  | { status: "ok"; result: any }
  | { status: "error"; message: string }
  // The configurator is not connected to a board, so the caller can open
  // the port itself.
  | { status: "unavailable" };

let server: Server | undefined;
let nextId = 0;
const pending = new Map<number, (reply: ToolReply) => void>();

function discoveryPath() {
  return join(app.getPath("userData"), DISCOVERY_FILE);
}

function readBody(req: import("node:http").IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > MAX_REQUEST) {
        reject(new Error("request too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function call(window: BrowserWindow, request: any) {
  return new Promise<ToolReply>((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    window.webContents.send("tool-call", id, request);
  });
}

function onResult(_event: Electron.IpcMainEvent, id: number, reply: ToolReply) {
  pending.get(id)?.(reply);
  pending.delete(id);
}

function failPending(message: string) {
  for (const resolve of pending.values()) resolve({ status: "error", message });
  pending.clear();
}

// A reloading window drops the calls it was running and those still on
// their way to it. Only a new document in the window itself counts: frames
// and in-page navigation, as the router does, keep the calls.
function onReload(
  details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
) {
  if (!details.isMainFrame || details.isSameDocument) return;
  failPending("the configurator reloaded");
}

let hosted: BrowserWindow | undefined;

export function stopToolHost() {
  if (!server) return;
  server.close();
  server = undefined;
  rmSync(discoveryPath(), { force: true });
  ipcMain.removeListener("tool-result", onResult);
  if (hosted && !hosted.isDestroyed()) {
    hosted.webContents.removeListener("did-start-navigation", onReload);
  }
  hosted = undefined;
  failPending("the configurator stopped AI access");
}

export function startToolHost(window: BrowserWindow) {
  // A reloaded window turns it on again; calls on their way keep going.
  if (server && hosted === window) return;
  stopToolHost();
  const token = randomBytes(24).toString("hex");
  // One call at a time: a second waits for the first, as on the port.
  let queue: Promise<unknown> = Promise.resolve();

  server = createServer(async (req, res) => {
    const reply = (code: number, body: any) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${token}`) {
      return reply(401, { status: "error", message: "unauthorized" });
    }
    if (req.method !== "POST" || req.url !== "/call") {
      return reply(404, { status: "error", message: "not found" });
    }
    try {
      const request = JSON.parse(await readBody(req));
      const result = queue.then(() =>
        window.isDestroyed()
          ? ({ status: "unavailable" } as ToolReply)
          : call(window, request),
      );
      queue = result;
      reply(200, await result);
    } catch (err) {
      reply(400, { status: "error", message: String(err) });
    }
  });

  ipcMain.on("tool-result", onResult);
  hosted = window;
  window.webContents.on("did-start-navigation", onReload);
  server.listen(0, "127.0.0.1", () => {
    const address = server?.address();
    if (!address || typeof address === "string") return;
    writeFileSync(
      discoveryPath(),
      JSON.stringify({ port: address.port, token, pid: process.pid }),
      { mode: 0o600 },
    );
  });
}
