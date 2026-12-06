#!/usr/bin/env node
// Builds the npm package @bosshobby/quicksilver into dist-cli: the command
// line and its MCP server as one bundle, run as "quicksilver". Only the usb
// package stays a dependency, for its prebuilt native binaries.
// Usage: node script/package-cli.mjs, then npm pack or npm publish in dist-cli.
import { build } from "esbuild";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = root + "dist-cli/";
const app = JSON.parse(readFileSync(root + "package.json", "utf8"));

rmSync(out, { recursive: true, force: true });
mkdirSync(out);

await build({
  absWorkingDir: root,
  entryPoints: ["cli/fc.ts"],
  outfile: out + "quicksilver.mjs",
  bundle: true,
  external: ["usb"],
  platform: "node",
  format: "esm",
  target: "node22",
  alias: { "@": root + "src" },
  define: { "import.meta.env.DEV": "false", "import.meta.hot": "undefined" },
  // Bundled CommonJS packages call require.
  banner: {
    js: [
      "#!/usr/bin/env node",
      'import { createRequire } from "node:module";',
      "const require = createRequire(import.meta.url);",
    ].join("\n"),
  },
  legalComments: "linked",
  logLevel: "warning",
});

writeFileSync(
  out + "package.json",
  JSON.stringify(
    {
      name: "@bosshobby/quicksilver",
      version: app.version,
      description:
        "Command line and MCP server for QUICKSILVER flight controllers",
      license: "MIT",
      repository: {
        type: "git",
        url: "git+https://github.com/BossHobby/Configurator.git",
      },
      homepage: "https://github.com/BossHobby/Configurator",
      keywords: ["quicksilver", "flight-controller", "fpv", "mcp"],
      type: "module",
      bin: { quicksilver: "quicksilver.mjs" },
      engines: { node: ">=22" },
      dependencies: { usb: app.devDependencies.usb },
      publishConfig: { access: "public" },
    },
    null,
    2,
  ) + "\n",
);
copyFileSync(root + "LICENSE", out + "LICENSE");
copyFileSync(root + "cli/README.md", out + "README.md");
