import YAML from "yaml";
import { CBOR } from "../serial/cbor";

// The Targets repository publishes generated target .yaml files and their
// index on two branches: "targets" for releases and master, and
// "targets-develop" for development firmware, as script/pre_script.py in the
// firmware picks them.
export type TargetsBranch = "targets" | "targets-develop";

/** The branch whose targets match the firmware from source and version. */
export function targetsBranch(source: string, version?: string): TargetsBranch {
  if (source === "release") return "targets";
  if (source === "branch" && version === "master") return "targets";
  return "targets-develop";
}

export interface RuntimeTarget {
  name: string;
  target: string;
  manufacturer: string;
  mcu: string;
  vehicles?: string[];
}

export interface TargetIndex {
  targets: RuntimeTarget[];
  manufacturers: Record<string, { name: string }>;
}

function targetUrl(branch: TargetsBranch) {
  return `https://raw.githubusercontent.com/BossHobby/Targets/${branch}/`;
}

export async function fetchTargetIndex(
  branch: TargetsBranch,
): Promise<TargetIndex> {
  const res = await fetch(targetUrl(branch) + "_index.json");
  if (!res.ok) throw new Error(`target index: ${res.status}`);
  return res.json();
}

/** The target's configuration, encoded for injection into firmware. */
export async function fetchRuntimeConfig(
  branch: TargetsBranch,
  target: string,
): Promise<Uint8Array> {
  const res = await fetch(targetUrl(branch) + target + ".yaml");
  if (!res.ok) throw new Error(`target ${target}: ${res.status}`);
  return CBOR.encode(YAML.parse(await res.text()));
}
