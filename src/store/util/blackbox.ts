import { Log } from "@/log";
import { ArrayWriter } from ".";
import {
  BLACKBOX_SCALE,
  blackboxFileDate,
  transformBlackboxFieldFlags,
  type BlackboxFile,
} from "./blackbox-shared";
import { BlackboxField } from "../blackbox-fields";
import type { profile_t } from "../types";

export interface FieldDefinition {
  // The Betaflight field name, with its index for an array element.
  name: string;
  array_index?: number;
  blackbox_field: BlackboxField;
  signed: boolean;
  convert?: (v: number, scale: number) => number;
}

function convertToDeg(flip: number): (v: number, scale: number) => number {
  return (val, scale) => {
    return (((flip * val * 1) / scale) * 180) / Math.PI;
  };
}

function convertOffset(offset: number): (v: number) => number {
  return (val) => {
    return offset + val;
  };
}

const BLACKBOX_OUTPUT_MAX = 16;

export const DefaultFields: FieldDefinition[] = [
  {
    name: "loopIteration",
    blackbox_field: BlackboxField.LOOP,
    signed: false,
  },
  {
    name: "time",
    blackbox_field: BlackboxField.TIME,
    signed: false,
  },

  {
    name: "axisP[0]",
    array_index: 0,
    blackbox_field: BlackboxField.PID_P_TERM,
    signed: true,
  },
  {
    name: "axisP[1]",
    array_index: 1,
    blackbox_field: BlackboxField.PID_P_TERM,
    signed: true,
  },
  {
    name: "axisP[2]",
    array_index: 2,
    blackbox_field: BlackboxField.PID_P_TERM,
    signed: true,
  },

  {
    name: "axisI[0]",
    array_index: 0,
    blackbox_field: BlackboxField.PID_I_TERM,
    signed: true,
  },
  {
    name: "axisI[1]",
    array_index: 1,
    blackbox_field: BlackboxField.PID_I_TERM,
    signed: true,
  },
  {
    name: "axisI[2]",
    array_index: 2,
    blackbox_field: BlackboxField.PID_I_TERM,
    signed: true,
  },

  {
    name: "axisD[0]",
    array_index: 0,
    blackbox_field: BlackboxField.PID_D_TERM,
    signed: true,
  },
  {
    name: "axisD[1]",
    array_index: 1,
    blackbox_field: BlackboxField.PID_D_TERM,
    signed: true,
  },
  {
    name: "axisD[2]",
    array_index: 2,
    blackbox_field: BlackboxField.PID_D_TERM,
    signed: true,
  },

  //"axisF[0]"
  //"axisF[1]"
  //"axisF[2]"

  {
    name: "rcCommand[0]",
    array_index: 0,
    signed: true,
    blackbox_field: BlackboxField.RX,
    convert: (val: number) => {
      return val / 2;
    },
  },
  {
    name: "rcCommand[1]",
    array_index: 1,
    signed: true,
    blackbox_field: BlackboxField.RX,
    convert: (val: number) => {
      return val / 2;
    },
  },
  {
    name: "rcCommand[2]",
    array_index: 2,
    signed: true,
    blackbox_field: BlackboxField.RX,
    convert: (val: number) => {
      return -val / 2;
    },
  },
  {
    name: "rcCommand[3]",
    array_index: 3,
    signed: true,
    blackbox_field: BlackboxField.RX,
    convert: convertOffset(1000),
  },

  {
    name: "setpoint[0]",
    array_index: 0,
    blackbox_field: BlackboxField.SETPOINT,
    signed: true,
    convert: convertToDeg(1),
  },
  {
    name: "setpoint[1]",
    array_index: 1,
    blackbox_field: BlackboxField.SETPOINT,
    signed: true,
    convert: convertToDeg(1),
  },
  {
    name: "setpoint[2]",
    array_index: 2,
    blackbox_field: BlackboxField.SETPOINT,
    signed: true,
    convert: convertToDeg(-1),
  },
  {
    name: "setpoint[3]",
    array_index: 3,
    blackbox_field: BlackboxField.SETPOINT,
    signed: true,
  },

  // Betaflight's units: 0.01 V and 0.01 A.
  {
    name: "vbatLatest",
    array_index: 0,
    blackbox_field: BlackboxField.BATTERY,
    signed: false,
  },
  {
    name: "amperageLatest",
    array_index: 1,
    blackbox_field: BlackboxField.BATTERY,
    signed: true,
  },

  {
    name: "accRaw[0]",
    array_index: 0,
    blackbox_field: BlackboxField.ACCEL_RAW,
    signed: true,
  },
  {
    name: "accRaw[1]",
    array_index: 1,
    blackbox_field: BlackboxField.ACCEL_RAW,
    signed: true,
  },
  {
    name: "accRaw[2]",
    array_index: 2,
    blackbox_field: BlackboxField.ACCEL_RAW,
    signed: true,
    convert: convertOffset(1000),
  },

  {
    name: "accSmooth[0]",
    array_index: 0,
    blackbox_field: BlackboxField.ACCEL_FILTER,
    signed: true,
  },
  {
    name: "accSmooth[1]",
    array_index: 1,
    blackbox_field: BlackboxField.ACCEL_FILTER,
    signed: true,
  },
  {
    name: "accSmooth[2]",
    array_index: 2,
    blackbox_field: BlackboxField.ACCEL_FILTER,
    signed: true,
    convert: convertOffset(1000),
  },

  {
    name: "gyroRaw[0]",
    array_index: 0,
    blackbox_field: BlackboxField.GYRO_RAW,
    signed: true,
    convert: convertToDeg(1),
  },
  {
    name: "gyroRaw[1]",
    array_index: 1,
    blackbox_field: BlackboxField.GYRO_RAW,
    signed: true,
    convert: convertToDeg(1),
  },
  {
    name: "gyroRaw[2]",
    array_index: 2,
    blackbox_field: BlackboxField.GYRO_RAW,
    signed: true,
    convert: convertToDeg(-1),
  },

  {
    name: "gyroADC[0]",
    array_index: 0,
    blackbox_field: BlackboxField.GYRO_FILTER,
    signed: true,
    convert: convertToDeg(1),
  },
  {
    name: "gyroADC[1]",
    array_index: 1,
    blackbox_field: BlackboxField.GYRO_FILTER,
    signed: true,
    convert: convertToDeg(1),
  },
  {
    name: "gyroADC[2]",
    array_index: 2,
    blackbox_field: BlackboxField.GYRO_FILTER,
    signed: true,
    convert: convertToDeg(-1),
  },

  // One entry per output; the writer keeps those its log carries.
  ...Array.from({ length: BLACKBOX_OUTPUT_MAX }, (_, i) => ({
    name: `output[${i}]`,
    array_index: i,
    blackbox_field: BlackboxField.OUTPUT,
    signed: true,
  })),

  {
    name: "cpuload",
    blackbox_field: BlackboxField.CPU_LOAD,
    signed: false,
  },

  {
    name: "GPS_coord[0]",
    array_index: 0,
    blackbox_field: BlackboxField.POSITION,
    signed: true,
  },
  {
    name: "GPS_coord[1]",
    array_index: 1,
    blackbox_field: BlackboxField.POSITION,
    signed: true,
  },
  {
    name: "GPS_home[0]",
    array_index: 0,
    blackbox_field: BlackboxField.GPS_HOME,
    signed: true,
  },
  {
    name: "GPS_home[1]",
    array_index: 1,
    blackbox_field: BlackboxField.GPS_HOME,
    signed: true,
  },
  {
    name: "BaroAlt",
    blackbox_field: BlackboxField.ALTITUDE,
    signed: true,
    convert: (value) => value * 10,
  },
  {
    name: "debug[0]",
    array_index: 0,
    blackbox_field: BlackboxField.DEBUG,
    signed: true,
  },
  {
    name: "debug[1]",
    array_index: 1,
    blackbox_field: BlackboxField.DEBUG,
    signed: true,
  },
  {
    name: "debug[2]",
    array_index: 2,
    blackbox_field: BlackboxField.DEBUG,
    signed: true,
  },
  {
    name: "debug[3]",
    array_index: 3,
    blackbox_field: BlackboxField.DEBUG,
    signed: true,
  },
];

export class Blackbox {
  private buffer = new ArrayWriter();

  private defs: (FieldDefinition & { entry_index: number })[];
  private fieldflags: number;

  // outputCount is the length of the log's output field: 8 before firmware
  // grew it to 16.
  constructor(
    private file: BlackboxFile,
    private scale = BLACKBOX_SCALE,
    outputCount = 8,
  ) {
    this.fieldflags = transformBlackboxFieldFlags(file.field_flags);
    // An entry holds the enabled fields in field order, so a field sits
    // behind the enabled ones below it.
    const enabledBelow = (field: BlackboxField) => {
      let count = 0;
      for (let bit = 0; bit < field; bit++) {
        if (this.fieldflags & (1 << bit)) count++;
      }
      return count;
    };
    this.defs = DefaultFields.filter(
      (d) =>
        this.fieldflags & (1 << d.blackbox_field) &&
        (d.blackbox_field !== BlackboxField.OUTPUT ||
          d.array_index! < outputCount),
    ).map((d) => ({ ...d, entry_index: enabledBelow(d.blackbox_field) }));
  }

  public writeHeaders(profile: profile_t) {
    this.writeHeaderRaw(
      "Product",
      "Blackbox flight data recorder by Nicholas Sherlock",
    );
    this.writeHeaderRaw("Data version", "2");

    this.writeHeaderRaw("Firmware type", "Cleanflight");
    this.writeHeaderRaw("Firmware revision", "Betaflight 4.3.0");

    this.writeHeaderRaw("gyro_scale", "0x3f800000");
    this.writeHeaderRaw("acc_1G", "1000");
    this.writeHeaderRaw("motorOutput", "0,1000");

    this.writeHeaderRaw("looptime", this.file.looptime.toString()); // for FFT Hz scaling
    this.writeHeaderRaw("gyro_sync_denom", "1"); // for FFT Hz scaling
    this.writeHeaderRaw("pid_process_denom", "1"); // for FFT Hz scaling

    // this.writeHeaderRaw("debug_mode", "3")

    this.writeHeaderRaw("rates", "78,78,78");
    this.writeHeaderRaw("rates_type", "3");

    this.writeHeaderRaw("minthrottle", "1000");
    this.writeHeaderRaw("maxthrottle", "2000");

    this.writeHeaderRaw("gyro_notch_hz", "0,0");
    this.writeHeaderRaw("gyro_notch_cutoff", "0,0");

    const start = blackboxFileDate(this.file);
    if (start) {
      // Betaflight's ISO 8601 form with an explicit UTC offset.
      this.writeHeaderRaw(
        "Log start datetime",
        start.toISOString().replace("Z", "+00:00"),
      );
    }
    this.writeHeaderRaw("Craft name", profile.meta.name.replace(/\0/g, ""));

    this.writeHeaderRaw(
      "rollPID",
      [
        profile.pid.pid_rates[profile.pid.pid_profile].kp[0],
        profile.pid.pid_rates[profile.pid.pid_profile].ki[0],
        profile.pid.pid_rates[profile.pid.pid_profile].kd[0],
      ].join(","),
    );

    this.writeHeaderRaw(
      "pitchPID",
      [
        profile.pid.pid_rates[profile.pid.pid_profile].kp[1],
        profile.pid.pid_rates[profile.pid.pid_profile].ki[1],
        profile.pid.pid_rates[profile.pid.pid_profile].kd[1],
      ].join(","),
    );

    this.writeHeaderRaw(
      "yawPID",
      [
        profile.pid.pid_rates[profile.pid.pid_profile].kp[2],
        profile.pid.pid_rates[profile.pid.pid_profile].ki[2],
        profile.pid.pid_rates[profile.pid.pid_profile].kd[2],
      ].join(","),
    );

    // BT: PT1, BIQUAD, PT2, PT3
    const filterMap = {
      1: 0,
      2: 2,
      3: 3,
    };

    if (profile.filter.gyro[0].type > 0) {
      this.writeHeaderRaw(
        "gyro_lpf1_type",
        filterMap[profile.filter.gyro[0].type].toString(),
      );
      this.writeHeaderRaw(
        "gyro_lpf1_static_hz",
        profile.filter.gyro[0].cutoff_freq.toString(),
      );
    }
    if (profile.filter.gyro[1].type > 0) {
      this.writeHeaderRaw(
        "gyro_lpf2_type",
        filterMap[profile.filter.gyro[1].type].toString(),
      );
      this.writeHeaderRaw(
        "gyro_lpf2_static_hz",
        profile.filter.gyro[1].cutoff_freq.toString(),
      );
    }

    if (profile.filter.dterm[0].type > 0) {
      this.writeHeaderRaw(
        "dterm_lpf1_type",
        filterMap[profile.filter.dterm[0].type].toString(),
      );
      this.writeHeaderRaw(
        "dterm_lpf1_static_hz",
        profile.filter.dterm[0].cutoff_freq.toString(),
      );
    }
    if (
      profile.filter.dterm_dynamic_enable ||
      profile.filter.dterm_dynamic_type
    ) {
      this.writeHeaderRaw(
        "dterm_lpf1_dyn_hz",
        [
          profile.filter.dterm_dynamic_min,
          profile.filter.dterm_dynamic_max,
        ].join(","),
      );
    }

    if (profile.filter.dterm[1].type > 0) {
      this.writeHeaderRaw(
        "dterm_lpf2_type",
        filterMap[profile.filter.dterm[1].type].toString(),
      );
      this.writeHeaderRaw(
        "dterm_lpf2_static_hz",
        profile.filter.dterm[1].cutoff_freq.toString(),
      );
    }

    this.writeHeaderRaw("I interval", "" + this.file.blackbox_rate);
    this.writeHeaderRaw("P interval", "1/" + this.file.blackbox_rate);

    this.writeHeaderJoin("Field I name", (d: FieldDefinition) => {
      return d.name;
    });

    this.writeHeaderJoin("Field I signed", (d: FieldDefinition) => {
      if (d.signed) {
        return "1";
      }
      return "0";
    });
    this.writeHeaderJoin("Field I predictor", (d: FieldDefinition) => {
      return "0";
    });
    this.writeHeaderJoin("Field I encoding", (d: FieldDefinition) => {
      if (d.signed) {
        return "0";
      }
      return "1";
    });

    this.writeHeaderJoin("Field P predictor", (d: FieldDefinition) => {
      return "0";
    });
    this.writeHeaderJoin("Field P encoding", (d: FieldDefinition) => {
      if (d.signed) {
        return "0";
      }
      return "1";
    });
  }

  public writeValue(val: any[]) {
    if (!val[0]) {
      Log.warn("blackbox", "skipping blackbox entry");
      return;
    }

    this.buffer.writeUint8("I".charCodeAt(0));
    for (const d of this.defs) {
      let v = val[d.entry_index];
      if (v == undefined) {
        Log.warn("blackbox", "skipping blackbox entry");
        continue;
      }
      if (d.array_index != undefined) {
        v = v[d.array_index];
      }
      if (d.convert) {
        v = d.convert(v, this.scale);
      }
      if (d.signed) {
        this.writeSigned(v);
      } else {
        this.writeUnsigned(v);
      }
    }
  }

  public toUrl() {
    const blob = new Blob([this.array()], { type: "octet/stream" });
    return window.URL.createObjectURL(blob);
  }

  public array() {
    return this.buffer.array();
  }

  private writeHeaderJoin(key: string, fn: (d: FieldDefinition) => string) {
    const val = this.defs.map(fn).join(",");
    return this.writeHeaderRaw(key, val);
  }

  private writeHeaderRaw(key: string, value: string) {
    const str = `H ${key}:${value}\n`;
    for (let i = 0; i < str.length; i++) {
      this.buffer.writeUint8(str.charCodeAt(i));
    }
  }

  private writeUnsigned(val: number) {
    while (val > 127) {
      this.buffer.writeUint8(((val & 0xff) | 0x80) & 0xff);
      val >>>= 7;
    }
    this.buffer.writeUint8(val);
  }

  private writeSigned(val: number) {
    const unsigned = ((val << 1) ^ (val >> 31)) >>> 0;
    return this.writeUnsigned(unsigned);
  }
}
