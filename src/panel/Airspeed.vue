<template>
  <Panel title="Airspeed Sensor" :description="reading">
    <div class="mb-4 flex flex-wrap gap-x-6 gap-y-3">
      <label class="inline-flex items-center gap-3 text-sm">
        <input v-model="airspeedUse" type="checkbox" class="form-switch" />
        Use for control
        <tooltip entry="wing.airspeed_use" />
      </label>
    </div>
    <div class="form-grid grid-cols-1 sm:grid-cols-2">
      <div class="form-row">
        <label for="airspeed-sensor" class="form-label"
          >Sensor <tooltip entry="wing.airspeed_sensor"
        /></label>
        <div class="relative">
          <select
            id="airspeed-sensor"
            v-model.number="profile.wing.airspeed_sensor"
            class="form-select"
          >
            <option
              v-for="(name, id) in AIRSPEED_SENSOR_NAMES"
              :key="id"
              :value="id"
            >
              {{ name }}
            </option>
          </select>
        </div>
        <p v-if="airspeedDetection" class="mt-1 text-xs text-muted">
          {{ airspeedDetection }}
        </p>
      </div>
      <div class="form-row">
        <label for="airspeed-scale" class="form-label"
          >Scale <tooltip entry="wing.airspeed_scale"
        /></label>
        <input
          id="airspeed-scale"
          v-model.number="profile.wing.airspeed_scale"
          class="form-input"
          type="number"
          step="0.01"
          min="0.25"
          max="4"
        />
      </div>
      <div v-if="info.airspeed_id" class="form-row">
        <span class="form-label"
          >Zero <tooltip entry="wing.airspeed_zero"
        /></span>
        <div class="flex items-center gap-3">
          <span class="text-sm">{{ airspeedZero }}</span>
          <SpinnerBtn :disabled="!info.airspeed_id" @click="measureZero()">
            Measure again
          </SpinnerBtn>
        </div>
      </div>
    </div>
  </Panel>
</template>
<script lang="ts">
import Panel from "@/components/ui/Panel.vue";
import SpinnerBtn from "@/components/SpinnerBtn.vue";
import { defineComponent } from "vue";
import { AIRSPEED_SENSOR_NAMES } from "@/store/constants";
import { useInfoStore } from "@/store/info";
import { useProfileStore } from "@/store/profile";
import { useRootStore } from "@/store/root";
import { useStateStore } from "@/store/state";
import { QuicAirspeed, QuicCmd, QuicVal } from "@/store/serial/quic";
import { serial } from "@/store/serial/serial";

export default defineComponent({
  name: "Airspeed",
  components: { Panel, SpinnerBtn },
  setup() {
    return {
      info: useInfoStore(),
      profile: useProfileStore(),
      root: useRootStore(),
      state: useStateStore(),
      AIRSPEED_SENSOR_NAMES,
    };
  },
  data() {
    // The board's stored zero, from QuicCmd.Airspeed: it is not in the profile.
    return {
      zero: undefined as { sensor: number; zero: number } | undefined,
      detecting: false,
    };
  },
  computed: {
    // The sensor's own reading, as the PITOT OSD element shows it.
    reading(): string {
      if (!this.info.airspeed_id) return "";
      return `${Math.round((this.state.pitot_airspeed || 0) * 3.6)} km/h`;
    },
    // The board detects the selected type at boot and again once a changed
    // selection is applied; info.airspeed_id is its latest result.
    detectionPending(): boolean {
      const selected = this.profile.wing.airspeed_sensor;
      return (
        !!selected &&
        !this.root.needs_apply &&
        this.info.airspeed_id !== undefined &&
        this.info.airspeed_id !== selected
      );
    },
    airspeedDetection(): string {
      const selected = this.profile.wing.airspeed_sensor;
      const detected = this.info.airspeed_id;
      if (!selected || detected === undefined) return "";
      if (detected === selected) return "Detected";
      if (this.root.needs_apply) return "Detected once applied";
      return this.detecting ? "Detecting…" : "Not detected";
    },
    airspeedZero(): string {
      if (!this.zero) return "";
      if (!this.zero.sensor) return "Not measured";
      return `${this.zero.zero.toFixed(1)} Pa`;
    },
    airspeedUse: {
      get(): boolean {
        return !!this.profile.wing.airspeed_use;
      },
      set(val: boolean) {
        this.profile.wing.airspeed_use = val ? 1 : 0;
      },
    },
  },
  watch: {
    detectionPending: {
      handler(pending: boolean) {
        if (pending) this.refreshDetection().catch(() => undefined);
      },
      immediate: true,
    },
    "info.airspeed_id"(id: number) {
      if (id) this.readZero().catch(() => undefined);
    },
  },
  mounted() {
    if (this.info.airspeed_id) this.readZero().catch(() => undefined);
  },
  methods: {
    // Detection takes up to half a second after the profile write.
    async refreshDetection() {
      this.detecting = true;
      try {
        for (let i = 0; i < 3 && this.detectionPending; i++) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          this.info.airspeed_id = (await serial.get(QuicVal.Info)).airspeed_id;
        }
      } finally {
        this.detecting = false;
      }
    },
    async zeroCommand(cmd: QuicAirspeed): Promise<boolean> {
      const res = await serial.command(QuicCmd.Airspeed, cmd);
      this.zero = res.payload[0];
      return !!this.zero?.sensor;
    },
    readZero(): Promise<boolean> {
      return this.zeroCommand(QuicAirspeed.ZeroGet);
    },
    // The board takes the next still two seconds as its zero.
    async measureZero() {
      await this.zeroCommand(QuicAirspeed.ZeroMeasure);
      for (let i = 0; i < 10; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (await this.readZero()) return;
      }
    },
  },
});
</script>
