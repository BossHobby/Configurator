#!/usr/bin/env node
// Bundles cli/fc.ts with the configurator's protocol code and runs it.
// Usage: node script/fc.mjs --help
//
// "fc.mjs mcp" also watches the MCP tools (cli/mcp-tools.ts and everything
// it imports) and rebuilds them on every change. The running server loads
// each new build for the next call and tells the client its tool list
// changed, so editing a tool needs no reconnect; only a change to the server
// itself (cli/mcp.ts) does.
import { build, context } from "esbuild";
import { copyFileSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const cache = root + "node_modules/.cache/fc/";
const outfile = cache + "fc.mjs";

const options = {
  absWorkingDir: root,
  bundle: true,
  // Load npm packages from node_modules; some are CommonJS.
  packages: "external",
  platform: "node",
  format: "esm",
  target: "node22",
  alias: { "@": root + "src" },
  define: { "import.meta.env.DEV": "false", "import.meta.hot": "undefined" },
  logLevel: "error",
};

// The command is the first word that is not an option or its value.
function command(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      if (!argv[i].includes("=")) i++;
      continue;
    }
    return argv[i];
  }
}

async function watchTools() {
  // Per process: Claude Code and Claude Desktop may each run a server.
  const toolsFile = cache + `mcp-tools-${process.pid}.mjs`;
  const listeners = [];
  let current;
  let version = 0;
  let ready;
  const first = new Promise((resolve) => (ready = resolve));

  const ctx = await context({
    ...options,
    entryPoints: ["cli/mcp-tools.ts"],
    outfile: toolsFile,
    plugins: [
      {
        name: "reload",
        setup(build) {
          build.onEnd((result) => {
            // A broken edit keeps the last good build.
            if (result.errors.length) return;
            // ESM caches modules by URL, so each build gets its own file.
            const previous = current;
            current = cache + `mcp-tools-${process.pid}-${++version}.mjs`;
            copyFileSync(toolsFile, current);
            if (previous) rmSync(previous, { force: true });
            if (version === 1) ready();
            else for (const listener of listeners) listener();
          });
        },
      },
    ],
  });
  await ctx.watch();
  await first;
  process.on("exit", () => {
    rmSync(toolsFile, { force: true });
    rmSync(current, { force: true });
  });
  // Clients stop their servers with a signal, which skips "exit" otherwise.
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(signal, () => process.exit(0));
  }

  globalThis.__fcToolSource = {
    load: () => import(pathToFileURL(current).href),
    onChange: (listener) => listeners.push(listener),
  };
}

if (command(process.argv.slice(2)) === "mcp") await watchTools();

await build({ ...options, entryPoints: ["cli/fc.ts"], outfile });

await import(pathToFileURL(outfile).href);
