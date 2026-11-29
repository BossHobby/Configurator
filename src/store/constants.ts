import { defineStore } from "pinia";
import semver from "semver";
import { useInfoStore } from "./info";
import { useProfileStore } from "./profile";

enum Features {
  BRUSHLESS = 1 << 1,
  OSD = 1 << 2,
  BLACKBOX = 1 << 3,
  DEBUG = 1 << 4,
}

enum GyroRotation {
  ROTATE_NONE = 0x0,
  ROTATE_45_CCW = 0x1,
  ROTATE_45_CW = 0x2,
  ROTATE_90_CW = 0x4,
  ROTATE_90_CCW = 0x8,
  ROTATE_180 = 0x10,
  FLIP_180 = 0x20,
}

enum GyroType {
  INVALID,

  MPU6000,
  MPU6500,

  ICM20601,
  ICM20602,
  ICM20608,
  ICM20649,
  ICM20689,

  ICM42605,
  ICM42688P,

  BMI270,
}

enum GyroTypeV021 {
  INVALID,

  MPU6000,
  MPU6500,

  ICM20601,
  ICM20602,
  ICM20608,
  ICM20689,

  ICM42605,
  ICM42688P,

  BMI270,
  BMI323,

  ICM42622P,
  ICM42686P,

  LSM6DSO,
  LSM6DSV16X,
  LSM6DSK320X,
}

// Indexed by info.baro_id.
export const BARO_NAMES = ["None", "BMP280", "BMP388", "DPS310"];

// Indexed by profile.wing.airspeed_sensor and info.airspeed_id.
export const AIRSPEED_SENSOR_NAMES = ["None", "MS4525DO", "DLVR-L10D"];

enum AuxChannelsLegacy {
  CHANNEL_5,
  CHANNEL_6,
  CHANNEL_7,
  CHANNEL_8,
  CHANNEL_9,
  CHANNEL_10,
  CHANNEL_11,
  CHANNEL_12,
  CHANNEL_13,
  CHANNEL_14,
  CHANNEL_15,
  CHANNEL_16,
  OFF,
  ON,
}

enum RxChannels {
  CHANNEL_1,
  CHANNEL_2,
  CHANNEL_3,
  CHANNEL_4,
  CHANNEL_5,
  CHANNEL_6,
  CHANNEL_7,
  CHANNEL_8,
  CHANNEL_9,
  CHANNEL_10,
  CHANNEL_11,
  CHANNEL_12,
  CHANNEL_13,
  CHANNEL_14,
  CHANNEL_15,
  CHANNEL_16,
  OFF,
  ON,
}

enum AuxFunctionsV010 {
  AUX_ARMING,
  AUX_IDLE_UP,
  AUX_LEVELMODE,
  AUX_RACEMODE,
  AUX_HORIZON,
  AUX_STICK_BOOST_PROFILE,
  _AUX_RATE_PROFILE,
  AUX_BUZZER_ENABLE,
  AUX_TURTLE,
  AUX_MOTOR_TEST,
  AUX_RSSI,
  AUX_FPV_SWITCH,
  AUX_BLACKBOX,
}

enum AuxFunctionsV011 {
  AUX_ARMING,
  AUX_IDLE_UP,
  AUX_LEVELMODE,
  AUX_RACEMODE,
  AUX_HORIZON,
  AUX_STICK_BOOST_PROFILE,
  _AUX_RATE_PROFILE,
  AUX_BUZZER_ENABLE,
  AUX_TURTLE,
  AUX_MOTOR_TEST,
  AUX_RSSI,
  AUX_FPV_SWITCH,
  AUX_BLACKBOX,
  AUX_PREARM,
}

enum AuxFunctionsV025 {
  AUX_ARMING,
  AUX_IDLE_UP,
  AUX_LEVELMODE,
  AUX_RACEMODE,
  AUX_HORIZON,
  AUX_STICK_BOOST_PROFILE,
  _AUX_RATE_PROFILE,
  AUX_BUZZER_ENABLE,
  AUX_TURTLE,
  AUX_MOTOR_TEST,
  AUX_RSSI,
  AUX_FPV_SWITCH,
  AUX_BLACKBOX,
  AUX_PREARM,
  AUX_OSD_PROFILE,
}

enum AuxFunctionsV026 {
  AUX_ARMING,
  AUX_IDLE_UP,
  AUX_LEVELMODE,
  AUX_RACEMODE,
  AUX_HORIZON,
  AUX_STICK_BOOST_PROFILE,
  _AUX_RATE_PROFILE,
  AUX_BUZZER_ENABLE,
  AUX_TURTLE,
  AUX_MOTOR_TEST,
  AUX_RSSI,
  AUX_FPV_SWITCH,
  AUX_BLACKBOX,
  AUX_PREARM,
  AUX_OSD_PROFILE,
  AUX_RETURN_TO_HOME,
}

enum AuxFunctionsV030 {
  AUX_ARMING,
  AUX_IDLE_UP,
  AUX_LEVELMODE,
  AUX_RACEMODE,
  AUX_HORIZON,
  _AUX_STICK_BOOST_PROFILE,
  _AUX_RATE_PROFILE,
  AUX_BUZZER_ENABLE,
  AUX_TURTLE,
  AUX_MOTOR_TEST,
  AUX_RSSI,
  AUX_VTX_PIT_MODE,
  AUX_BLACKBOX,
  AUX_PREARM,
  AUX_OSD_PROFILE,
  AUX_RETURN_TO_HOME,
  AUX_MISSION,
  AUX_POSHOLD,
  AUX_PINIO_1,
  AUX_PINIO_2,
  AUX_PINIO_3,
  AUX_PINIO_4,
}

enum AuxFunctionsV030Rover {
  AUX_ARMING,
  AUX_BUZZER_ENABLE,
  AUX_RSSI,
  AUX_VTX_PIT_MODE,
  AUX_BLACKBOX,
  AUX_PREARM,
  AUX_OSD_PROFILE,
  AUX_RETURN_TO_HOME,
  AUX_RATE_ASSIST,
  AUX_RATE_THROTTLE,
  AUX_PINIO_1,
  AUX_PINIO_2,
  AUX_PINIO_3,
  AUX_PINIO_4,
}

enum AuxFunctionsV030Wing {
  AUX_ARMING,
  AUX_IDLE_UP,
  AUX_LEVELMODE,
  AUX_ACROMODE,
  AUX_BUZZER_ENABLE,
  AUX_RSSI,
  AUX_VTX_PIT_MODE,
  AUX_BLACKBOX,
  AUX_PREARM,
  AUX_OSD_PROFILE,
  AUX_RETURN_TO_HOME,
  AUX_AUTOTRIM,
  AUX_AUTOLAUNCH,
  AUX_LOITER,
  AUX_CRUISE,
  AUX_MISSION,
  AUX_PINIO_1,
  AUX_PINIO_2,
  AUX_PINIO_3,
  AUX_PINIO_4,
}

enum RXProtocolV5 {
  INVALID,
  UNIFIED_SERIAL,
  SBUS,
  CRSF,
  IBUS,
  FPORT,
  DSMX_2048,
  DSM2_1024,
  NRF24_BAYANG_TELEMETRY,
  BAYANG_PROTOCOL_BLE_BEACON,
  BAYANG_PROTOCOL_TELEMETRY_AUTOBIND,
  FRSKY_D8,
  FRSKY_D16,
  REDPINE,
  EXPRESS_LRS,
}

enum RXProtocolV010 {
  INVALID,
  UNIFIED_SERIAL,
  SBUS,
  CRSF,
  IBUS,
  FPORT,
  DSM,
  NRF24_BAYANG_TELEMETRY,
  BAYANG_PROTOCOL_BLE_BEACON,
  BAYANG_PROTOCOL_TELEMETRY_AUTOBIND,
  FRSKY_D8,
  FRSKY_D16,
  REDPINE,
  EXPRESS_LRS,
}

enum RXProtocolV011 {
  INVALID,
  UNIFIED_SERIAL,
  SBUS,
  CRSF,
  IBUS,
  FPORT,
  DSM,
  NRF24_BAYANG_TELEMETRY,
  BAYANG_PROTOCOL_BLE_BEACON,
  BAYANG_PROTOCOL_TELEMETRY_AUTOBIND,
  FRSKY_D8,
  FRSKY_D16_FCC,
  FRSKY_D16_LBT,
  REDPINE,
  EXPRESS_LRS,
  FLYSKY_AFHDS,
  FLYSKY_AFHDS2A,
}

enum RXProtocolV030 {
  INVALID = 0,
  SERIAL_AUTO = 1,
  SBUS = 2,
  CRSF = 3,
  IBUS = 4,
  FPORT = 5,
  DSM = 6,
  REDPINE_SERIAL = 7,
  MAVLINK = 8,
  FRSKY_D8 = 9,
  FRSKY_D16_FCC = 10,
  FRSKY_D16_LBT = 11,
  REDPINE = 12,
  EXPRESS_LRS = 13,
  FLYSKY_AFHDS = 14,
  FLYSKY_AFHDS2A = 15,
}

enum RXSerialProtocol {
  INVALID,
  DSM,
  SBUS,
  IBUS,
  FPORT,
  CRSF,
  REDPINE,
  SBUS_INVERTED,
  FPORT_INVERTED,
  REDPINE_INVERTED,
  MAVLINK,
}

export enum StickWizardState {
  STICK_WIZARD_INACTIVE,
  STICK_WIZARD_SUCCESS,
  STICK_WIZARD_FAILED,
  STICK_WIZARD_START,
  STICK_WIZARD_CAPTURE_STICKS,
  STICK_WIZARD_WAIT_FOR_CONFIRM,
  STICK_WIZARD_CONFIRMED,
  STICK_WIZARD_TIMEOUT,
}

enum Failloop {
  FAILLOOP_NONE = 0,
  FAILLOOP_LOW_BATTERY = 2, // - low battery at powerup - unused
  FAILLOOP_RADIO = 3, // - radio chip not found
  FAILLOOP_GYRO = 4, // - gyro not found
  FAILLOOP_FAULT = 5, // - clock, intterrupts, systick
  FAILLOOP_LOOPTIME = 6, // - loop time issue - if loop time exceeds 20mS
  FAILLOOP_DMA = 7, // - dma error
  FAILLOOP_SPI = 8, // - spi error
  FAILLOOP_VEHICLE = 9, // - vehicle type not supported by target
  FAILLOOP_NO_TARGET = 10, // - no target configured - connect configurator and load target
}

// These should align with 'blackbox_t' and 'blackbox_field_t' in Quicksilver source 'blackbox.h'
export { BlackboxField } from "./blackbox-fields";

export enum LQISource {
  PACKET_RATE,
  CHANNEL,
  DIRECT,
}

export enum BlackboxDebugFlag {
  BBOX_DEBUG_DYN_NOTCH = 0x1 << 0,
  BBOX_DEBUG_ROVER = 0x1 << 1,
  BBOX_DEBUG_NAVIGATION = 0x1 << 2,
  BBOX_DEBUG_WING = 0x1 << 3,
}

export const FailloopMessages = {
  [Failloop.FAILLOOP_NONE]: "",
  [Failloop.FAILLOOP_LOW_BATTERY]: "low battery at powerup - unused",
  [Failloop.FAILLOOP_RADIO]: "radio chip not found",
  [Failloop.FAILLOOP_GYRO]: "gyro not found",
  [Failloop.FAILLOOP_FAULT]: "clock, intterrupts, systick",
  [Failloop.FAILLOOP_LOOPTIME]: "loop time issue",
  [Failloop.FAILLOOP_DMA]: "dma error",
  [Failloop.FAILLOOP_SPI]: "spi error",
  [Failloop.FAILLOOP_VEHICLE]: "vehicle type not supported by target",
  [Failloop.FAILLOOP_NO_TARGET]:
    "no target configured - connect configurator and load target",
};

export const useConstantStore = defineStore("constant", {
  state: () => ({
    Features,
    GyroRotation,
    AuxChannelsLegacy,
    RxChannels,
    RXSerialProtocol,
    StickWizardState,
    Failloop,
    LQISource,
  }),
  getters: {
    RXProtocol() {
      const info = useInfoStore();
      const profile = useProfileStore();

      if (profile.profileVersionGt("0.2.7")) {
        return RXProtocolV030;
      }
      if (semver.gt(info.quic_protocol_semver, "0.1.0")) {
        return RXProtocolV011;
      }
      if (info.quic_protocol_version > 5) {
        return RXProtocolV010;
      }
      return RXProtocolV5;
    },
    AuxFunctions() {
      const profile = useProfileStore();
      const info = useInfoStore();
      if (profile.profileVersionGt("0.2.7")) {
        if (info.is_rover) return AuxFunctionsV030Rover;
        if (info.is_wing) return AuxFunctionsV030Wing;
        return AuxFunctionsV030;
      }
      if (profile.profileVersionGt("0.2.5")) {
        return AuxFunctionsV026;
      }
      if (profile.profileVersionGt("0.2.4")) {
        return AuxFunctionsV025;
      }
      if (semver.gt(info.quic_protocol_semver, "0.1.0")) {
        return AuxFunctionsV011;
      }
      return AuxFunctionsV010;
    },
    AuxChannels() {
      const profile = useProfileStore();
      if (profile.profileVersionGt("0.2.5")) {
        return RxChannels;
      }
      return AuxChannelsLegacy;
    },
    GyroType() {
      const info = useInfoStore();

      if (semver.gt(info.quic_protocol_semver, "0.2.0")) {
        return GyroTypeV021;
      }
      return GyroType;
    },
  },
  actions: {},
});
