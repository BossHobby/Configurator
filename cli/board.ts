// A QUIC connection to a flight controller over a serial device or the
// simulator's websocket, for the command line and the MCP server.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  openSync,
  readdirSync,
  writeSync,
} from "node:fs";
import { ReadStream } from "node:tty";
import { usb } from "usb";
import { CBOR } from "@/store/serial/cbor";
import { lzssDecode } from "@/store/serial/lzss";
import {
  QuicCmd,
  QuicFlag,
  QuicVal,
  QUIC_HEADER_CMD_MASK,
  QUIC_HEADER_COMPRESSED,
  QUIC_HEADER_FLAG_MASK,
  QUIC_HEADER_FLAG_SHIFT,
  QUIC_MAGIC,
} from "@/store/serial/quic";
import type { Board } from "@/tools/tools";

export const SIMULATOR_URL = "ws://localhost:3000/websocket";
export const DEFAULT_TIMEOUT = 5_000;

const SOFT_REBOOT_MAGIC = "S";
const HARD_REBOOT_MAGIC = "R";

interface Link {
  write(data: Uint8Array): void;
  close(): void;
}

interface LinkEvents {
  data(d: Uint8Array): void;
  error(e: Error): void;
}

export function listPorts(): string[] {
  const patterns =
    process.platform === "darwin"
      ? [/^cu\.usbmodem/]
      : [/^ttyACM\d+$/, /^ttyUSB\d+$/];
  try {
    return readdirSync("/dev")
      .filter((f) => patterns.some((p) => p.test(f)))
      .map((f) => "/dev/" + f)
      .sort();
  } catch {
    return [];
  }
}

/** A connected USB device matching one of the filters, as WebUSB sees it. */
export async function findUsbDevice(
  filters: USBDeviceFilter[],
): Promise<USBDevice | undefined> {
  for (const f of filters) {
    const device = await usb.findDeviceByIds(f.vendorId!, f.productId!);
    if (device) return device as USBDevice;
  }
  return undefined;
}

export function resolvePort(port: string | undefined): string {
  port ??= process.env.FC_PORT;
  if (port === "sim" || port === "simulator") return SIMULATOR_URL;
  if (port) return port;
  const ports = listPorts();
  if (ports.length === 1) return ports[0];
  if (!ports.length) throw new Error("no flight controller found, pass --port");
  throw new Error(`several ports found (${ports.join(", ")}), pass --port`);
}

function openSerial(path: string, on: LinkEvents): Link {
  const flags = constants.O_RDWR | constants.O_NOCTTY;
  let readFd: number;
  try {
    readFd = openSync(path, flags);
  } catch (err: any) {
    // On macOS the configurator claims the device over WebUSB, which no
    // process listing shows.
    if (err?.code === "EBUSY") {
      throw new Error(
        `${path} is busy; disconnect the configurator or other serial tool`,
      );
    }
    throw err;
  }
  const writeFd = openSync(path, flags);

  // Raw mode: no echo, no line discipline and no output post-processing.
  const stty = spawnSync("stty", ["raw", "-echo"], {
    stdio: [readFd, "ignore", "pipe"],
  });
  if (stty.status !== 0) {
    closeSync(readFd);
    closeSync(writeFd);
    throw new Error("stty failed: " + stty.stderr.toString().trim());
  }

  const stream = new ReadStream(readFd);
  stream.on("data", (d: Buffer) => on.data(new Uint8Array(d)));
  stream.on("error", (e) => on.error(e));

  return {
    write(data) {
      let off = 0;
      while (off < data.length) off += writeSync(writeFd, data, off);
    },
    close() {
      // libuv reads the tty through a descriptor of its own on macOS and
      // closes only that one, so ours would stay open and keep the port
      // busy in a long-running server. Close it once the stream let go; where
      // libuv used ours, it is closed already.
      stream.once("close", () => {
        try {
          closeSync(readFd);
        } catch {}
      });
      stream.destroy();
      // The device may be gone already, after a reboot into the bootloader.
      try {
        closeSync(writeFd);
      } catch {}
    },
  };
}

async function openWebSocket(url: string, on: LinkEvents): Promise<Link> {
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error(`cannot connect to ${url}`));
  });
  ws.onmessage = (e) => on.data(new Uint8Array(e.data as ArrayBuffer));
  ws.onclose = () => on.error(new Error("websocket closed"));
  return {
    write: (data) => ws.send(data as Uint8Array<ArrayBuffer>),
    close() {
      ws.onclose = null;
      ws.close();
    },
  };
}

export class QuicError extends Error {}

interface Packet {
  cmd: number;
  flag: number;
  payload: Uint8Array;
}

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export class Quic implements Board {
  private link?: Link;
  private buf = new Uint8Array(0);
  private packets: Packet[] = [];
  private error?: Error;
  private waiter?: () => void;

  constructor(
    private timeout: number,
    // Receives the firmware's log lines.
    private onLog: (msg: string) => void,
  ) {}

  static async open(
    port: string,
    timeout: number,
    onLog: (msg: string) => void,
  ): Promise<Quic> {
    const fc = new Quic(timeout, onLog);
    const on: LinkEvents = {
      data: (d) => fc.receive(d),
      error: (e) => {
        fc.error = e;
        fc.waiter?.();
      },
    };
    fc.link = /^wss?:\/\//.test(port)
      ? await openWebSocket(port, on)
      : openSerial(port, on);
    // Discard whatever the board sent before we were listening.
    await delay(100);
    fc.buf = new Uint8Array(0);
    fc.packets = [];
    return fc;
  }

  close() {
    this.link?.close();
    this.link = undefined;
  }

  private receive(data: Uint8Array) {
    const buf = new Uint8Array(this.buf.length + data.length);
    buf.set(this.buf);
    buf.set(data, this.buf.length);

    let off = 0;
    while (true) {
      while (off < buf.length && buf[off] !== QUIC_MAGIC) off++;
      if (buf.length - off < 4) break;
      const len = (buf[off + 2] << 8) | buf[off + 3];
      if (buf.length - off - 4 < len) break;
      const header = buf[off + 1];
      const payload = buf.slice(off + 4, off + 4 + len);
      this.packets.push({
        cmd: header & QUIC_HEADER_CMD_MASK,
        flag: (header & QUIC_HEADER_FLAG_MASK) >> QUIC_HEADER_FLAG_SHIFT,
        payload:
          header & QUIC_HEADER_COMPRESSED ? lzssDecode(payload) : payload,
      });
      off += 4 + len;
    }
    this.buf = buf.slice(off);
    this.waiter?.();
  }

  private async next(): Promise<Packet> {
    const deadline = Date.now() + this.timeout;
    while (!this.packets.length) {
      if (this.error) throw this.error;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("timeout waiting for the board");
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left);
        this.waiter = () => {
          clearTimeout(t);
          resolve();
        };
      });
      this.waiter = undefined;
    }
    return this.packets.shift()!;
  }

  private write(data: Uint8Array) {
    if (!this.link) throw new Error("not connected");
    this.link.write(data);
  }

  async command(cmd: QuicCmd, ...values: any[]): Promise<any[]> {
    return CBOR.decode(await this.exchange(cmd, ...values));
  }

  async exchange(cmd: QuicCmd, ...values: any[]): Promise<Uint8Array> {
    const parts = values.map((v) => CBOR.encode(v));
    const len = parts.reduce((n, p) => n + p.length, 0);
    const req = new Uint8Array(4 + len);
    req.set([QUIC_MAGIC, cmd, (len >> 8) & 0xff, len & 0xff]);
    let off = 4;
    for (const p of parts) {
      req.set(p, off);
      off += p.length;
    }
    this.write(req);

    let packet = await this.next();
    while (packet.cmd === QuicCmd.Log) {
      this.onLog(String(CBOR.decode(packet.payload)[0]));
      packet = await this.next();
    }
    if (packet.cmd !== cmd) {
      throw new Error(`unexpected reply cmd ${packet.cmd} to ${cmd}`);
    }

    let payload = packet.payload;
    if (packet.flag === QuicFlag.Streaming) {
      const chunks = [payload];
      while (true) {
        const p = await this.next();
        if (p.cmd !== cmd || p.flag !== QuicFlag.Streaming) {
          throw new Error("broken stream");
        }
        if (!p.payload.length) break;
        chunks.push(p.payload);
      }
      payload = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let o = 0;
      for (const c of chunks) {
        payload.set(c, o);
        o += c.length;
      }
    }

    if (packet.flag === QuicFlag.Error) {
      throw new QuicError(String(CBOR.decode(payload)[0]));
    }
    return payload;
  }

  private unwrap(id: QuicVal, reply: any[]) {
    if (reply[0] !== id) throw new Error("invalid value in reply");
    if (reply.length < 2) throw new Error("no payload");
    return reply.length === 2 ? reply[1] : reply.slice(1);
  }

  async get(id: QuicVal) {
    return this.unwrap(id, await this.command(QuicCmd.Get, id));
  }

  async set(id: QuicVal, value: any) {
    return this.unwrap(id, await this.command(QuicCmd.Set, id, value));
  }

  async reboot() {
    this.write(new TextEncoder().encode(SOFT_REBOOT_MAGIC));
    await delay(100);
  }

  // The configurator's sequence: QUICKSILVER reboots on the magic byte, and
  // the bl command covers a board still running Betaflight's CLI.
  async rebootToBootloader() {
    this.write(new TextEncoder().encode(HARD_REBOOT_MAGIC));
    await delay(100);
    try {
      this.write(new TextEncoder().encode("\r\nbl\r\n"));
    } catch {}
  }
}

/**
 * Opens the board's port. A command that works without a board gets
 * undefined when no port is found or it cannot be opened.
 */
export async function openBoard(
  optional: boolean,
  port: string | undefined,
  timeout: number,
  onLog: (msg: string) => void,
): Promise<Quic | undefined> {
  if (!optional) return Quic.open(resolvePort(port), timeout, onLog);
  try {
    return await Quic.open(resolvePort(port), timeout, onLog);
  } catch {
    return undefined;
  }
}
