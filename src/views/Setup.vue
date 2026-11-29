<template>
  <div class="space-y-5">
    <div class="grid items-stretch gap-5 lg:grid-cols-2">
      <GyroModel /><BoardOrientationSettings /><Voltage /><Serial />
      <Airspeed
        v-if="info.is_wing && profile.wing.airspeed_sensor !== undefined"
      />
    </div>
    <VTX
      v-if="profile.serial.smart_audio != 0 || profile.serial.digital_vtx != 0"
    />
    <GPS v-if="profile.profileVersionGt('0.2.6') && profile.serial.gps != 0" />
  </div>
</template>
<script lang="ts">
import { defineComponent } from "vue";
import BoardOrientationSettings from "@/panel/BoardOrientationSettings.vue";
import Voltage from "@/panel/Voltage.vue";
import Serial from "@/panel/Serial.vue";
import Airspeed from "@/panel/Airspeed.vue";
import GPS from "@/panel/GPS.vue";
import VTX from "@/panel/VTX.vue";
import GyroModel from "@/panel/GyroModel.vue";
import { useInfoStore } from "@/store/info";
import { useProfileStore } from "@/store/profile";

export default defineComponent({
  name: "Home",
  components: {
    Airspeed,
    BoardOrientationSettings,
    Voltage,
    Serial,
    GPS,
    VTX,
    GyroModel,
  },
  setup() {
    return {
      info: useInfoStore(),
      profile: useProfileStore(),
    };
  },
});
</script>
