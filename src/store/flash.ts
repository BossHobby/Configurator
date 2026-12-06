import { defineStore } from "pinia";
import type { FlashProgress } from "./flash/flash";
import type { FirmwareChoice } from "@/tools/tools";
import { github } from "./util/github";
import {
  fetchRuntimeConfig,
  fetchTargetIndex,
  type RuntimeTarget,
  type TargetsBranch,
} from "./util/targets";

// The running or finished load of the targets of state.targetsBranch.
let targetsLoad: Promise<void> | undefined;

export const useFlashStore = defineStore("flash", {
  state: () => ({
    releases: {},
    branches: {},
    pullRequests: {},
    // The targets of the firmware chosen, from targetsBranch.
    targetsBranch: null as TargetsBranch | null,
    targets: [] as RuntimeTarget[],
    manufacturers: {},
    // The running flash's tasks, from the Flash panel or an AI tool call.
    progress: {} as Record<string, FlashProgress>,
    // The firmware an AI tool call flashes, for the Flash panel to show.
    choice: null as FirmwareChoice | null,
  }),
  actions: {
    update_progress(p: FlashProgress) {
      this.progress = { ...this.progress, [p.task]: p };
    },
    reset_progress() {
      this.progress = {};
    },
    /** Loads the targets of branch, once; callers share a running load. */
    loadTargets(branch: TargetsBranch) {
      if (this.targetsBranch === branch && targetsLoad) return targetsLoad;
      this.targetsBranch = branch;
      const load = fetchTargetIndex(branch)
        .then((res) => {
          // A later choice of firmware may have asked for the other branch.
          if (targetsLoad !== load) return;
          this.targets = res.targets;
          this.manufacturers = res.manufacturers;
        })
        .catch((err) => {
          // The next caller tries again.
          if (targetsLoad === load) targetsLoad = undefined;
          throw err;
        });
      targetsLoad = load;
      return load;
    },
    fetchReleases() {
      return github.fetchReleases().then((r) => (this.releases = r));
    },
    fetchBranches() {
      return github.fetchBranches().then((b) => (this.branches = b));
    },
    fetchPullRequests() {
      return github.fetchPullRequests().then((p) => (this.pullRequests = p));
    },
    async fetch(source: string) {
      switch (source) {
        case "release":
          return this.fetchReleases();
        case "branch":
          return this.fetchBranches();
        case "pull_request":
          return this.fetchPullRequests();
        default:
          break;
      }
    },
    fetchRuntimeConfig(target: string) {
      return fetchRuntimeConfig(this.targetsBranch!, target);
    },
  },
});
