// Runs a tool through the configurator when its desktop app serves tools
// (AI access on) and holds a board; electron/main/tool-host.ts is the other
// end. Otherwise the caller opens the port itself.
import { request } from "node:http";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { decodeResult, toJson, type Tool } from "@/tools/tools";

// Electron's userData folder for the app, as electron/main/index.ts sets it.
function userDataDir() {
  const home = homedir();
  switch (process.platform) {
    case "darwin":
      return join(home, "Library", "Application Support", "quic-config");
    case "win32":
      return join(
        process.env.APPDATA ?? join(home, "AppData", "Roaming"),
        "quic-config",
      );
    default:
      return join(
        process.env.XDG_CONFIG_HOME ?? join(home, ".config"),
        "quic-config",
      );
  }
}

interface Discovery {
  port: number;
  token: string;
}

function discover(): Discovery | undefined {
  try {
    const file = join(userDataDir(), "tool-host.json");
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

class AppGone extends Error {}

function post(host: Discovery, body: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: host.port,
        path: "/call",
        method: "POST",
        headers: {
          authorization: `Bearer ${host.token}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: data }),
        );
        res.on("error", reject);
      },
    );
    // The app left a stale file behind: nothing listens there any more.
    req.on("error", (err: any) =>
      reject(err?.code === "ECONNREFUSED" ? new AppGone() : err),
    );
    // No timeout: the app may first connect to the board, or calibrate.
    req.end(body);
  });
}

/**
 * Runs a tool in the configurator. Returns undefined when it does not serve
 * tools or has no board, so the caller should open the port itself; once a
 * call reached the app, its failure is reported instead, so that a change is
 * never made twice.
 */
export async function callApp(
  tool: Tool,
  args: Record<string, any>,
): Promise<{ result: any } | undefined> {
  const host = discover();
  if (!host) return undefined;
  let res: { status: number; body: string };
  try {
    res = await post(
      host,
      JSON.stringify({ tool: tool.name, args: toJson(args) }),
    );
  } catch (err) {
    if (err instanceof AppGone) return undefined;
    throw err;
  }
  // Another program took the port of a stale file.
  if (res.status === 401) return undefined;
  const reply = JSON.parse(res.body);
  if (reply.status === "unavailable") return undefined;
  if (reply.status !== "ok") {
    throw new Error(`Configurator: ${reply.message ?? res.status}`);
  }
  return { result: decodeResult(reply.result) };
}
