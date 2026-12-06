# @bosshobby/quicksilver

Lets AI assistants such as Claude, ChatGPT, Cursor or Codex work with a
[QUICKSILVER](https://github.com/BossHobby/QUICKSILVER) flight controller:
read and change settings, watch live values, calibrate, manage missions,
download blackbox logs and flash firmware. It is an
[MCP](https://modelcontextprotocol.io) server and a command line in one.

Needs [Node.js](https://nodejs.org) 22 or newer. The board must be disarmed
and connected over USB.

## Use it from an AI assistant

Add it as an MCP server that runs this command:

```
npx -y @bosshobby/quicksilver mcp
```

Claude Code:

```
claude mcp add quicksilver -- npx -y @bosshobby/quicksilver mcp
```

Claude Desktop, Cursor and other clients take the same command in their MCP
configuration, for example:

```json
{
  "mcpServers": {
    "quicksilver": {
      "command": "npx",
      "args": ["-y", "@bosshobby/quicksilver", "mcp"]
    }
  }
}
```

Your AI client asks before each change it makes. Writes save to the board's
flash; the assistant reads and reports the old values first, so you can ask
it to restore them.

## With the Configurator

When the QUICKSILVER Configurator desktop app is open with **AI access**
turned on, calls run through it: it connects to the board you connected
before, shows each change on its page and flashes with its own progress.
Otherwise the board's USB port is used directly. The app refuses changes
while you have edits there that are not applied yet.

## Command line

```
npx @bosshobby/quicksilver --help
npx @bosshobby/quicksilver info
npx @bosshobby/quicksilver profile rate
npx @bosshobby/quicksilver set rate.rates[0].rate[0][0]=700
```

The port defaults to the only USB serial device found; pass `--port` when
several are attached. Without the Configurator, the command line supports
macOS and Linux.
