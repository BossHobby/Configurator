// Serves the command line's commands as MCP tools over stdin/stdout, for AI
// clients that start local servers. The tools themselves are in
// cli/mcp-tools.ts, loaded through a ToolSource so that a development server
// can swap in a new build of them while it runs.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { version } from "../package.json";
import type { McpOptions, Progress } from "./mcp-tools";

const INSTRUCTIONS = `Tools for a QUICKSILVER flight controller connected over USB.
- The board only answers while disarmed. When the QUICKSILVER Configurator desktop app is connected to the board with AI access on, calls run through it, and it refuses changes while the user has unapplied edits there. Otherwise each call opens the port and closes it again.
- The profile holds all settings and is large: read the fields you need by path, e.g. profile with paths ["pid.pid_rates[0]"].
- Writes (set, apply, profile_import, ...) save to flash. Read and report the current values first, say what you change, and keep the old values so the user can restore them.
- Calibration needs the user's help: the craft level and still for cal_imu, the sticks moved through their range for cal_sticks.
- flash backs up the profile (profile_backup) before flashing. Once the board is back, check info and the profile; when the settings were reset, offer to restore the backup with profile_import's profile_file.`;

export type McpTools = typeof import("./mcp-tools");

export interface ToolSource {
  // The current build of the tools.
  load(): Promise<McpTools>;
  // Calls listener after each new build.
  onChange?(listener: () => void): void;
}

export async function serveMcp(opts: McpOptions, source: ToolSource) {
  const server = new Server(
    { name: "quicksilver", version },
    {
      capabilities: { tools: { listChanged: !!source.onChange } },
      instructions: INSTRUCTIONS,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await source.load()).listTools(),
  }));

  // One call at a time: they share the port.
  let queue: Promise<unknown> = Promise.resolve();
  server.setRequestHandler(CallToolRequestSchema, (req, extra) => {
    // Progress notifications, when the client asked for them.
    const token = req.params._meta?.progressToken;
    let step = 0;
    const progress: Progress = (task, current, total) => {
      if (token === undefined) return;
      extra
        .sendNotification({
          method: "notifications/progress",
          params: {
            progressToken: token,
            // Must increase across tasks; the message names the task.
            progress: ++step,
            message: `${task} ${Math.round((current / total) * 100)}%`,
          },
        })
        // Progress is advisory; a closed client fails the call itself.
        .catch(() => {});
    };
    const run = async (): Promise<CallToolResult> => {
      const { name, arguments: input = {} } = req.params;
      return (await source.load()).callTool(opts, name, input, progress);
    };
    const result = queue.then(run);
    queue = result;
    return result;
  });

  // New tools or descriptions reach the client without a reconnect.
  source.onChange?.(() => {
    server.sendToolListChanged().catch(() => {});
  });

  const closed = new Promise<void>((resolve) => (server.onclose = resolve));
  await server.connect(new StdioServerTransport());
  await closed;
}
