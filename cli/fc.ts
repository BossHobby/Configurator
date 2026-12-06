// Command line access to a QUICKSILVER flight controller for scripts and
// agents. Prints JSON on stdout; diagnostics and firmware log lines go to
// stderr. "fc mcp" serves the same commands as MCP tools instead. Run
// through script/fc.mjs, which bundles this file with esbuild.
import { readFileSync, writeFileSync } from "node:fs";
import { Log, LogLevel } from "@/log";
import {
  DEFAULT_TIMEOUT,
  findUsbDevice,
  listPorts,
  openBoard,
  SIMULATOR_URL,
} from "./board";
import { callApp } from "./host";
import { serveMcp, type ToolSource } from "./mcp";
import * as mcpTools from "./mcp-tools";
import {
  checkArgs,
  FileOutput,
  parseValue,
  saveFiles,
  toJson,
  TOOLS,
  type Param,
  type Tool,
} from "@/tools/tools";

Log.level = LogLevel.Error;

const GLOBAL_OPTIONS = ["port", "timeout"];

function signature(tool: Tool) {
  const words = [tool.name];
  for (const p of tool.params) {
    if (p.positional) {
      if (p.type === "values") words.push("<path>=<json>...");
      else if (p.type === "input") words.push("<file|->");
      else if (p.type === "json") words.push(`<${p.name}.json|->`);
      else if (p.type === "strings") words.push(`[${p.name}...]`);
      else words.push(p.required ? `<${p.name}>` : `[${p.name}]`);
    } else {
      const choice = p.enum ? p.enum.join("|") : p.name;
      words.push(`[--${p.flag ?? p.name} <${choice}>]`);
    }
  }
  if (tool.output) words.push("[--out <file|->]");
  return words.join(" ");
}

function wrap(text: string, indent: string, width = 80) {
  const lines: string[] = [];
  let line = indent;
  for (const word of text.split(" ")) {
    if (line.length + word.length + 1 > width && line.trim()) {
      lines.push(line);
      line = indent;
    }
    line += (line.trim() ? " " : "") + word;
  }
  lines.push(line);
  return lines.join("\n");
}

function usage() {
  const commands = TOOLS.map(
    (t) => `  ${signature(t)}\n${wrap(t.description, "      ")}`,
  ).join("\n");
  return `usage: quicksilver [--port <dev|ws-url|sim>] [--timeout <ms>] <command> [args]

port defaults to $FC_PORT, else the only USB serial device found.
"sim" is the firmware simulator at ${SIMULATOR_URL}.

commands:
  ports
      List candidate serial devices.
  mcp
      Serve these commands as MCP tools on stdin/stdout.
${commands}

paths use dots and indices, e.g. pid.pid_rates[0].kp, rate.rates[0].rate[1].
byte strings are printed as {"$bytes": "<hex>"} and accepted back the same way.
--out - writes a file to stdout; <file|-> reads one from stdin.`;
}

function print(v: any, pretty = true) {
  process.stdout.write(JSON.stringify(toJson(v), null, pretty ? 2 : 0) + "\n");
}

/** The tool whose command words start the positional words, longest first. */
function findTool(words: string[]): [Tool, string[]] {
  let best: Tool | undefined;
  let bestLen = 0;
  for (const tool of TOOLS) {
    const name = tool.name.split(" ");
    if (name.length > bestLen && name.every((w, i) => words[i] === w)) {
      best = tool;
      bestLen = name.length;
    }
  }
  if (best) return [best, words.slice(bestLen)];

  const subs = TOOLS.filter((t) => t.name.startsWith(words[0] + " "));
  if (subs.length) {
    const names = subs.map((t) => t.name.split(" ")[1]);
    const choices =
      names.slice(0, -1).join(", ") + " or " + names[names.length - 1];
    throw new Error(`${words[0]} needs ${choices}`);
  }
  throw new Error(`unknown command "${words[0]}", see --help`);
}

function readInput(src: string) {
  return readFileSync(src === "-" ? 0 : src, "utf8");
}

function parseParam(p: Param, word: string) {
  if (p.type === "integer") {
    const n = Number(word);
    if (!Number.isInteger(n)) throw new Error(`${p.name} must be an integer`);
    return n;
  }
  // Inline JSON, else a file or - for stdin.
  if (p.type === "json") {
    try {
      return JSON.parse(word);
    } catch {
      return JSON.parse(readInput(word));
    }
  }
  if (p.type === "number") {
    const n = Number(word);
    if (!Number.isFinite(n)) throw new Error(`${p.name} must be a number`);
    return n;
  }
  return p.type === "input" ? readInput(word) : word;
}

function parseValues(words: string[]) {
  const values: Record<string, any> = {};
  for (const w of words) {
    const eq = w.indexOf("=");
    if (eq < 1) throw new Error(`expected <path>=<value>, got "${w}"`);
    values[w.slice(0, eq)] = parseValue(w.slice(eq + 1));
  }
  return values;
}

function parseArgs(
  tool: Tool,
  words: string[],
  opts: Record<string, string>,
): Record<string, any> {
  const args: Record<string, any> = {};
  for (const p of tool.params) {
    if (p.positional) {
      if (p.type === "strings" || p.type === "values") {
        if (words.length)
          args[p.name] = p.type === "values" ? parseValues(words) : words;
        words = [];
      } else if (words.length) {
        args[p.name] = parseParam(p, words.shift()!);
      }
    } else {
      const v = opts[p.flag ?? p.name];
      if (v !== undefined) args[p.name] = parseParam(p, v);
    }
  }
  if (words.length) throw new Error(`unexpected arguments: ${words.join(" ")}`);

  const known = [
    ...GLOBAL_OPTIONS,
    ...tool.params.filter((p) => !p.positional).map((p) => p.flag ?? p.name),
    ...(tool.output ? ["out"] : []),
  ];
  for (const o of Object.keys(opts)) {
    if (!known.includes(o)) throw new Error(`${tool.name} has no --${o}`);
  }
  checkArgs(tool, args);
  return args;
}

/** Writes a file a command produced and describes it. */
function save(file: FileOutput, out = file.name) {
  writeFileSync(out, file.data);
  return {
    file: out,
    bytes:
      typeof file.data === "string"
        ? Buffer.byteLength(file.data)
        : file.data.length,
  };
}

/** Prints progress to stderr in steps of 10%. */
function progressPrinter() {
  let last = "";
  return (task: string, current: number, total: number) => {
    const line = `${task} ${Math.floor((current / total) * 10) * 10}%`;
    if (line !== last) process.stderr.write(line + "\n");
    last = line;
  };
}

/** Runs a command over the port, printing samples as they come. */
async function runDirect(
  tool: Tool,
  args: Record<string, any>,
  opts: Record<string, string>,
) {
  const fc = await openBoard(
    tool.board === "optional",
    opts.port,
    Number(opts.timeout ?? DEFAULT_TIMEOUT),
    (msg) => process.stderr.write(`[fc] ${msg}\n`),
  );
  try {
    // Several samples print one compact line each.
    const samples = args.samples ?? (args.interval_ms ? Infinity : 1);
    return await tool.run(fc!, args, {
      stream: true,
      emit: (v) => print(v, samples === 1),
      progress: progressPrinter(),
      findUsbDevice,
    });
  } finally {
    fc?.close();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const opts: Record<string, string> = {};
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      process.stdout.write(usage() + "\n");
      return true;
    }
    const m = a.match(/^--([a-z][a-z-]*)(?:=(.*))?$/);
    if (m) {
      const v = m[2] ?? argv[++i];
      if (v === undefined) throw new Error(`missing value for --${m[1]}`);
      opts[m[1]] = v;
    } else {
      words.push(a);
    }
  }

  if (!words.length) {
    process.stdout.write(usage() + "\n");
    process.exit(2);
  }
  if (words[0] === "ports") {
    print(listPorts());
    return true;
  }

  const timeout = Number(opts.timeout ?? DEFAULT_TIMEOUT);
  if (words[0] === "mcp") {
    // script/fc.mjs offers tools it rebuilds on every change; a bundle
    // serves its own.
    const source: ToolSource = (globalThis as any).__fcToolSource ?? {
      load: async () => mcpTools,
    };
    // Runs until the client closes stdin; then exit, which also stops the
    // tool watcher of script/fc.mjs.
    await serveMcp({ port: opts.port, timeout }, source);
    return true;
  }

  const [tool, rest] = findTool(words);
  const args = parseArgs(tool, rest, opts);

  // A named port is used directly; otherwise the configurator runs the
  // command when it holds the board, and returns its result whole.
  const viaApp = opts.port ? undefined : await callApp(tool, args);
  const result = viaApp ? viaApp.result : await runDirect(tool, args, opts);
  if (result instanceof FileOutput && opts.out === "-") {
    process.stdout.write(result.data);
  } else if (result instanceof FileOutput) {
    print(save(result, opts.out));
  } else if (result !== undefined) {
    print(saveFiles(result, (file) => save(file)));
  }
  return true;
}

// The serial stream keeps the event loop alive, so exit once done.
main().then(
  (done) => done && process.exit(0),
  (err) => {
    process.stderr.write(
      `error: ${err instanceof Error ? err.message : err}\n`,
    );
    process.exit(1);
  },
);
