// The MCP tools: their schemas and how a call runs. cli/mcp.ts serves them;
// when run from source, script/fc.mjs rebuilds this module on every change
// and the server loads the new build, so tools change without a restart.
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  CallToolResult,
  Tool as McpTool,
} from "@modelcontextprotocol/sdk/types.js";
import { findUsbDevice, listPorts, openBoard } from "./board";
import { callApp } from "./host";
import {
  checkArgs,
  FileOutput,
  fromJson,
  runCollected,
  saveFiles,
  toJson,
  TOOLS,
  type Param,
  type Tool,
} from "@/tools/tools";

export interface McpOptions {
  port?: string;
  timeout: number;
}

export type Progress = (task: string, current: number, total: number) => void;

// Text files up to this size come back in the reply instead of a path.
const INLINE_FILE_MAX = 100_000;

function mcpName(tool: Tool) {
  return tool.name.replace(/[ -]/g, "_");
}

function paramSchema(p: Param): [string, any][] {
  const description = p.description;
  switch (p.type) {
    case "string":
      return [[p.name, { type: "string", description, enum: p.enum }]];
    case "integer":
      return [[p.name, { type: "integer", description }]];
    case "number":
      return [[p.name, { type: "number", description }]];
    case "json":
      return [[p.name, { ...p.schema, description }]];
    case "strings":
      return [
        [p.name, { type: "array", items: { type: "string" }, description }],
      ];
    case "values":
      return [[p.name, { type: "object", description }]];
    case "input":
      // The text itself, or a path to read it from.
      return [
        [p.name, { type: "string", description: `${description}, as text` }],
        [
          p.name + "_file",
          {
            type: "string",
            description: `Path of a file to read ${p.name} from, instead of the text`,
          },
        ],
      ];
  }
}

function toolSchema(tool: Tool): McpTool {
  const properties = Object.fromEntries(tool.params.flatMap(paramSchema));
  if (tool.output) {
    properties.out = {
      type: "string",
      description: `Save the file to this path. Without it, text files up to ${INLINE_FILE_MAX / 1000} kB come back in the reply and others are saved to a temporary folder.`,
    };
  }
  const required = tool.params
    .filter((p) => p.required && p.type !== "input")
    .map((p) => p.name);
  return {
    name: mcpName(tool),
    description: tool.description,
    inputSchema: { type: "object", properties, required },
    annotations: {
      readOnlyHint: tool.access === "read",
      destructiveHint: tool.access === "destructive",
      openWorldHint: false,
    },
  };
}

const PORTS_TOOL: McpTool = {
  name: "ports",
  description:
    "List the USB serial devices that may be a flight controller. Set FC_PORT in the server's environment when there are several.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

function parseArgs(tool: Tool, input: Record<string, any>) {
  const args: Record<string, any> = {};
  for (const p of tool.params) {
    if (p.type === "input") {
      const file = input[p.name + "_file"];
      const text = input[p.name];
      if (text !== undefined && file !== undefined)
        throw new Error(`pass ${p.name} or ${p.name}_file, not both`);
      if (file !== undefined) args[p.name] = readFileSync(file, "utf8");
      else if (text !== undefined) args[p.name] = String(text);
      else if (p.required)
        throw new Error(`${mcpName(tool)} needs ${p.name} or ${p.name}_file`);
    } else if (input[p.name] !== undefined) {
      args[p.name] =
        p.type === "values" ? fromJson(input[p.name]) : input[p.name];
    }
  }
  checkArgs(tool, args);
  return args;
}

function fileBytes(file: FileOutput) {
  return typeof file.data === "string"
    ? Buffer.byteLength(file.data)
    : file.data.length;
}

/** Saves a file to out, or to the temp folder by its own name. */
function save(file: FileOutput, out?: string) {
  const path = resolve(out ?? join(tmpdir(), file.name));
  writeFileSync(path, file.data);
  return { file: path, bytes: fileBytes(file) };
}

/** A command's file: small text inline unless out is given, else saved. */
function deliver(file: FileOutput, out: string | undefined) {
  if (
    out === undefined &&
    typeof file.data === "string" &&
    fileBytes(file) <= INLINE_FILE_MAX
  ) {
    return { name: file.name, content: file.data };
  }
  return save(file, out);
}

function text(value: any) {
  return JSON.stringify(toJson(value), null, 2);
}

async function call(
  opts: McpOptions,
  tool: Tool,
  input: Record<string, any>,
  progress: Progress,
): Promise<CallToolResult> {
  const args = parseArgs(tool, input);
  const log: string[] = [];
  // A named port is used directly; otherwise the configurator runs the call
  // when it holds the board.
  const viaApp = opts.port ? undefined : await callApp(tool, args);
  let result = viaApp?.result;
  if (!viaApp) {
    const board = await openBoard(
      tool.board === "optional",
      opts.port,
      opts.timeout,
      (msg) => log.push(msg),
    );
    try {
      result = await runCollected(tool, board, args, {
        progress,
        findUsbDevice,
      });
    } finally {
      board?.close();
    }
  }

  if (result instanceof FileOutput) result = deliver(result, input.out);
  // Files within a result, like a backup, are saved for later calls to read.
  else result = saveFiles(result, (file) => save(file));

  const content: CallToolResult["content"] = [
    { type: "text", text: text(result) },
  ];
  if (log.length) {
    content.push({ type: "text", text: "firmware log:\n" + log.join("\n") });
  }
  return { content };
}

const tools = TOOLS.filter((t) => !t.cliOnly);

export function listTools(): McpTool[] {
  return [PORTS_TOOL, ...tools.map(toolSchema)];
}

/** Runs a tool call; failures come back as an error result. */
export async function callTool(
  opts: McpOptions,
  name: string,
  input: Record<string, any>,
  progress: Progress,
): Promise<CallToolResult> {
  try {
    if (name === PORTS_TOOL.name) {
      return { content: [{ type: "text", text: text(listPorts()) }] };
    }
    const tool = tools.find((t) => mcpName(t) === name);
    if (!tool) throw new Error(`unknown tool "${name}"`);
    return await call(opts, tool, input, progress);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: msg }], isError: true };
  }
}
