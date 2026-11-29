<template>
  <div class="grid items-stretch gap-4 lg:grid-cols-2">
    <Panel v-if="info.quic_semver_gt('0.1.2')" title="Recording Settings">
      <div class="space-y-4">
        <div class="flex items-end gap-2">
          <FieldSelect
            v-model="current_preset"
            class="flex-1"
            label="Preset"
            :options="
              blackboxPresets.map((o) => ({ label: o.text, value: o.value }))
            "
          /><spinner-btn
            :disabled="current_preset === -1"
            @click="load_preset(current_preset)"
            >Load</spinner-btn
          >
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <FieldSelect
            v-model="profile.blackbox.sample_rate_hz"
            label="Log rate"
            :options="
              logRateOptions.map((o) => ({ label: o.text, value: o.value }))
            "
          />
          <FieldSelect
            v-model="debugMode"
            label="Debug mode"
            :options="
              debugModeOptions.map((o) => ({ label: o.text, value: o.value }))
            "
          />
        </div>
        <div>
          <p class="mb-2 text-xs text-muted">Recorded fields</p>
          <div class="flex flex-wrap gap-2">
            <span
              v-for="field in blackboxFields"
              :key="field"
              class="rounded border border-line bg-subtle px-2 py-1 text-xs"
              >{{ field }}</span
            >
          </div>
        </div>
      </div>
    </Panel>
    <Panel v-if="blackbox.list" title="Flight Logs">
      <p class="mb-2 text-xs text-muted">
        {{ humanFileSize(usedSize) }} of
        {{ humanFileSize(blackbox.list.flash_size * 1024) }} used
      </p>
      <progress
        class="h-2 w-full accent-accent"
        :value="usedSize"
        :max="(blackbox.list.flash_size || 1) * 1024"
        aria-label="Blackbox storage used"
      ></progress>
      <div
        v-if="!blackbox.list.files?.length"
        class="py-8 text-center text-sm text-muted"
      >
        No recorded flights on this controller.
      </div>
      <div
        v-for="(file, index) in blackbox.list.files"
        :key="index"
        class="flex flex-wrap items-center gap-2 border-line py-3"
        :class="{
          'border-b':
            index < blackbox.list.files.length - 1 || blackbox.progress,
        }"
      >
        <span class="mr-auto text-sm"
          >Flight {{ index + 1 }} ·
          <template v-if="blackboxFileDate(file)"
            >{{ blackboxFileDate(file)!.toLocaleString() }} ·
          </template>
          {{ humanFileSize(file.size) }}</span
        >
        <template v-if="!serial.radio_link">
          <spinner-btn @click="download_btfl(index)">BTFL</spinner-btn
          ><spinner-btn @click="download_quic(index)">QUIC</spinner-btn>
        </template>
      </div>
      <div v-if="blackbox.progress" class="mt-4 text-xs text-muted">
        Downloading
        <template v-if="downloadAll"
          >flight {{ downloadAll.current + 1 }} of {{ downloadAll.total }} at
        </template>
        {{ humanFileSize(blackbox.speed || 0) }}/s…<progress
          class="w-full accent-accent"
          :value="blackbox.progress"
          max="1"
        ></progress>
      </div>
      <div
        class="mt-4 flex items-center justify-between border-t border-line pt-4"
      >
        <span class="text-xs text-muted"
          >{{ blackbox.list.files?.length || 0 }} files</span
        >
        <div class="flex flex-wrap items-center gap-2">
          <template v-if="!serial.radio_link && blackbox.list.files?.length">
            <spinner-btn @click="download_all('btfl')">All BTFL</spinner-btn
            ><spinner-btn @click="download_all('quic')">All QUIC</spinner-btn>
          </template>
          <spinner-btn @click="reset()">Erase logs</spinner-btn>
        </div>
      </div>
    </Panel>
  </div>
</template>
<script lang="ts">
import Panel from "@/components/ui/Panel.vue";
import FieldSelect from "@/components/ui/Select.vue";
import dayjs from "dayjs";
import { humanFileSize } from "@/mixin/filters";
import { exportFile, exportObjectUrl } from "@/store/util/export";
import {
  useBlackboxStore,
  BlackboxFields,
  blackboxFileDate,
  transformBlackboxFieldFlags,
} from "@/store/blackbox";
import { BlackboxField, BlackboxDebugFlag } from "@/store/constants";
import { useInfoStore } from "@/store/info";
import { useProfileStore } from "@/store/profile";
import { useStateStore } from "@/store/state";
import { useSerialStore } from "@/store/serial";
import { useRootStore } from "@/store/root";
import { $enum } from "ts-enum-util";
import { defineComponent } from "vue";

export default defineComponent({
  name: "Blackbox",
  components: { Panel, FieldSelect },
  setup() {
    return {
      blackbox: useBlackboxStore(),
      profile: useProfileStore(),
      state: useStateStore(),
      info: useInfoStore(),
      serial: useSerialStore(),
      root: useRootStore(),
    };
  },
  data() {
    return {
      current_preset: -1,
      downloadAll: undefined as { current: number; total: number } | undefined,
      BlackboxDebugFlag,
    };
  },
  computed: {
    usedSize() {
      return (this.blackbox?.list?.files || []).reduce((p, c) => p + c.size, 0);
    },
    blackboxFields() {
      const fieldflags = transformBlackboxFieldFlags(
        this.profile.blackbox.field_flags,
        this.info.quic_protocol_semver,
      );
      const fields = $enum(BlackboxField)
        .getEntries()
        .map((key, val) => {
          return {
            val: val,
            title: BlackboxFields[val].title,
            active: (fieldflags & (1 << val)) > 0,
          };
        });
      if (fields.every((p) => p.active)) {
        return ["All"];
      }
      return fields.filter((p) => p.active).map((p) => p.title);
    },
    blackboxPresets() {
      return [
        { value: -1, text: "Choose..." },
        ...this.blackbox.presets.map((p, i) => {
          return {
            value: i,
            text: p.name,
          };
        }),
      ];
    },
    debugMode: {
      get(): number {
        return this.profile.blackbox.debug_flags;
      },
      set(value: number) {
        this.profile.blackbox.debug_flags = value;
        if (value !== 0) {
          this.profile.blackbox.field_flags |=
            1 <<
            (this.info.quic_semver_gte("0.2.10") ? BlackboxField.DEBUG : 13);
          if (
            value === BlackboxDebugFlag.BBOX_DEBUG_NAVIGATION &&
            this.info.quic_semver_gte("0.2.10")
          ) {
            this.profile.blackbox.field_flags |=
              (1 << BlackboxField.POSITION) |
              (1 << BlackboxField.GPS_HOME) |
              (1 << BlackboxField.ALTITUDE) |
              (1 << BlackboxField.ATTITUDE) |
              (1 << BlackboxField.GPS_VEL) |
              (1 << BlackboxField.GPS_FIX) |
              (1 << BlackboxField.VELOCITY);
          }
        }
      },
    },
    debugModeOptions() {
      return [
        { value: 0, text: "None" },
        {
          value: BlackboxDebugFlag.BBOX_DEBUG_DYN_NOTCH,
          text: "Dynamic Notch",
        },
        { value: BlackboxDebugFlag.BBOX_DEBUG_ROVER, text: "Rover" },
        {
          value: BlackboxDebugFlag.BBOX_DEBUG_NAVIGATION,
          text: "Navigation / RTH",
        },
        { value: BlackboxDebugFlag.BBOX_DEBUG_WING, text: "Wing" },
      ];
    },
    logRateOptions() {
      return [
        { value: 200, text: "200 Hz" },
        { value: 250, text: "250 Hz" },
        { value: 500, text: "500 Hz" },
        { value: 1000, text: "1 kHz" },
        { value: 2000, text: "2 kHz" },
        { value: 4000, text: "4 kHz" },
        { value: 8000, text: "8 kHz" },
      ];
    },
  },
  created() {
    this.blackbox.list_blackbox().catch((err) =>
      this.root.append_alert({
        type: "danger",
        msg: "Could not list flight logs: " + err.message,
      }),
    );
    if (this.info.quic_semver_gt("0.1.2")) {
      this.blackbox.fetch_presets();
    }
  },
  methods: {
    humanFileSize,
    blackboxFileDate,
    // The local recording date when the log has one, otherwise today, so
    // the filename matches the time shown in the list.
    fileDateStamp(index: number) {
      const date = blackboxFileDate(this.blackbox.list.files[index]);
      return dayjs(date).format("YYYY-MM-DD");
    },
    reset() {
      return this.blackbox
        .reset_blackbox()
        .then(() => this.blackbox.list_blackbox());
    },
    profileName() {
      return this.profile.meta.name.replace(/\0/g, "");
    },
    logFilename(index: number, format: "btfl" | "quic") {
      const ext = format == "btfl" ? "bfl" : "json";
      return `QUIC_${this.profileName()}_${this.fileDateStamp(index)}_file_${index}.${ext}`;
    },
    fetchLog(index: number, format: "btfl" | "quic") {
      return format == "btfl"
        ? this.blackbox.download_blackbox_btfl(index)
        : this.blackbox.download_blackbox_quic(index);
    },
    download_quic(index) {
      return this.fetchLog(index, "quic").then((url) =>
        exportObjectUrl(this.logFilename(index, "quic"), url),
      );
    },
    download_btfl(index) {
      return this.fetchLog(index, "btfl").then((url) =>
        exportObjectUrl(this.logFilename(index, "btfl"), url),
      );
    },
    // Downloads every log one after another (the port serves one transfer
    // at a time) and saves them as a single zip.
    async download_all(format: "btfl" | "quic") {
      const { BlobReader, BlobWriter, ZipWriter } =
        await import("@zip.js/zip.js");
      const files = this.blackbox.list.files;
      const zip = new ZipWriter(new BlobWriter("application/zip"));
      try {
        for (let index = 0; index < files.length; index++) {
          this.downloadAll = { current: index, total: files.length };
          const url = await this.fetchLog(index, format);
          try {
            const blob = await (await fetch(url)).blob();
            await zip.add(
              this.logFilename(index, format),
              new BlobReader(blob),
            );
          } finally {
            URL.revokeObjectURL(url);
          }
        }
        const date = dayjs().format("YYYY-MM-DD");
        const prefix = format == "btfl" ? "BTFL" : "QUIC";
        await exportFile(
          `QUIC_${this.profileName()}_${date}_${prefix}_logs.zip`,
          await zip.close(),
        );
      } finally {
        this.downloadAll = undefined;
      }
    },
    load_preset(i: number) {
      this.profile.blackbox.field_flags = this.blackbox.presets[i].field_flags;
      this.profile.blackbox.sample_rate_hz =
        this.blackbox.presets[i].sample_rate_hz;
      if (this.profile.blackbox.debug_flags !== 0) {
        this.profile.blackbox.field_flags |=
          1 << (this.info.quic_semver_gte("0.2.10") ? BlackboxField.DEBUG : 13);
      }
      if (
        this.profile.blackbox.debug_flags ===
          BlackboxDebugFlag.BBOX_DEBUG_NAVIGATION &&
        this.info.quic_semver_gte("0.2.10")
      ) {
        this.profile.blackbox.field_flags |=
          (1 << BlackboxField.POSITION) |
          (1 << BlackboxField.GPS_HOME) |
          (1 << BlackboxField.ALTITUDE) |
          (1 << BlackboxField.ATTITUDE) |
          (1 << BlackboxField.GPS_VEL) |
          (1 << BlackboxField.GPS_FIX) |
          (1 << BlackboxField.VELOCITY);
      }
      this.current_preset = -1;
    },
  },
});
</script>

<style>
.blackbox-progress {
  width: 50%;
  margin: 10px;
}
</style>
