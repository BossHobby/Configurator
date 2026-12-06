import { github } from "./github";

// Firmware builds on GitHub. CI uploads one artifact per environment, named
// "<vehicle>-<mcu>"; releases attach them as quicksilver.<vehicle>-<mcu>.hex,
// and releases before vehicle builds as quicksilver.<mcu>.hex (multirotor).

export type FirmwareSource = "release" | "branch" | "pull_request";

export interface Firmware {
  hex: string;
  // The release tag, or branch and commit.
  version: string;
}

function isStable(tag: string) {
  return !tag.endsWith("-dev") && !tag.includes("-rc");
}

function pick<T extends { name: string }>(
  items: T[],
  names: string[],
): T | undefined {
  for (const name of names) {
    const item = items.find((i) => i.name === name);
    if (item) return item;
  }
  return undefined;
}

async function fetchRelease(tag: string | undefined, env: string, mcu: string) {
  const releases = await github.fetchReleases();
  tag ??= Object.keys(releases).find(isStable);
  if (!tag || !releases[tag]) throw new Error(`no release "${tag}"`);
  const names = [`quicksilver.${env}.hex`];
  if (env.startsWith("multi-")) names.push(`quicksilver.${mcu}.hex`);
  const asset = pick(releases[tag], names);
  if (!asset) throw new Error(`release ${tag} has no ${env} firmware`);
  const res = await github.fetchAsset(asset);
  if (!res.ok) throw new Error(`download ${asset.name}: ${res.status}`);
  return { hex: await res.text(), version: tag };
}

async function fetchBuild(branch: string, env: string, mcu: string) {
  const artifacts: any[] = await github.fetchArtifacts(branch);
  const names = [env];
  if (env.startsWith("multi-")) names.push(mcu);
  const artifact = pick(artifacts, names);
  if (!artifact) throw new Error(`no ${env} build on ${branch}`);
  const hex = await github.fetchArtifact(artifact);
  if (!hex) throw new Error(`empty ${env} build on ${branch}`);
  const commit = artifact.workflow_run?.head_sha?.slice(0, 8);
  return { hex, version: commit ? `${branch}@${commit}` : branch };
}

async function pullRequestBranch(number: number) {
  const kit = await github.kit();
  const pr = await kit.rest.pulls.get({
    owner: "BossHobby",
    repo: "QUICKSILVER",
    pull_number: number,
  });
  return pr.data.head.ref;
}

/**
 * Downloads firmware for a vehicle and MCU. version is a release tag (the
 * newest stable release by default), a branch name (develop by default) or
 * a pull request number.
 */
export async function fetchFirmware(
  source: FirmwareSource,
  version: string | undefined,
  vehicle: string,
  mcu: string,
): Promise<Firmware> {
  const env = `${vehicle}-${mcu}`;
  switch (source) {
    case "release":
      return fetchRelease(version, env, mcu);
    case "branch":
      return fetchBuild(version ?? "develop", env, mcu);
    case "pull_request": {
      const number = Number(version);
      if (!Number.isInteger(number)) {
        throw new Error("pull_request needs the pull request number");
      }
      return fetchBuild(await pullRequestBranch(number), env, mcu);
    }
  }
}
