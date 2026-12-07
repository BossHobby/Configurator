export enum rate_modes_t {
  RATE_MODE_SILVERWARE,
  RATE_MODE_BETAFLIGHT,
  RATE_MODE_ACTUAL,
}

export enum silverware_rates_t {
  SILVERWARE_MAX_RATE,
  SILVERWARE_ACRO_EXPO,
  SILVERWARE_ANGLE_EXPO,
}

export enum betaflight_rates_t {
  BETAFLIGHT_RC_RATE,
  BETAFLIGHT_SUPER_RATE,
  BETAFLIGHT_EXPO,
}

export enum actual_rates_t {
  ACTUAL_CENTER_SENSITIVITY,
  ACTUAL_MAX_RATE,
  ACTUAL_EXPO,
}

export enum rate_profiles_t {
  STICK_RATE_PROFILE_1,
  STICK_RATE_PROFILE_2,
  STICK_RATE_PROFILE_MAX,
}

export enum gyro_rotation_t {
  GYRO_ROTATE_NONE = 0x0,
  GYRO_ROTATE_45_CCW = 0x1,
  GYRO_ROTATE_45_CW = 0x2,
  GYRO_ROTATE_90_CW = 0x4,
  GYRO_ROTATE_90_CCW = 0x8,
  GYRO_ROTATE_180 = 0x10,
  GYRO_FLIP_180 = 0x20,
}

export enum dshot_time_t {
  DSHOT_TIME_150 = 150,
  DSHOT_TIME_300 = 300,
  DSHOT_TIME_600 = 600,
}

export enum stick_profile_t {
  STICK_PROFILE_OFF,
  STICK_PROFILE_ON,
  STICK_PROFILE_MAX,
}

export enum tda_active_t {
  THROTTLE_D_ATTENTUATION_NONE,
  THROTTLE_D_ATTENUATION_ACTIVE,
  THROTTLE_D_ATTENUATION_MAX,
}

export enum pid_profile_t {
  PID_PROFILE_1,
  PID_PROFILE_2,
  PID_PROFILE_MAX,
}

export enum pid_voltage_compensation_t {
  PID_VOLTAGE_COMPENSATION_NONE,
  PID_VOLTAGE_COMPENSATION_ACTIVE,
}

export enum battery_chemistry_t {
  BATTERY_CHEMISTRY_LIPO,
  BATTERY_CHEMISTRY_LIHV,
  BATTERY_CHEMISTRY_LIION,
}

export type vec3_t = number[];

export interface rate_t {
  mode: rate_modes_t;
  rate: vec3_t[];
}

export interface profile_rate_t {
  profile: rate_profiles_t;
  rates: rate_t[];
  level_max_angle: number;
  sticks_deadband: number;
  throttle_mid: number;
  throttle_expo: number;
  low_rate_mulitplier?: number;
}

export interface pid_rate_t {
  kp: vec3_t;
  ki: vec3_t;
  kd: vec3_t;
  kff: vec3_t;
}

export interface angle_pid_rate_t {
  kp: number;
  kd: number;
}

export interface pid_rate_preset_t {
  index: number;
  name: string;
  rate: pid_rate_t;
}

export interface stick_rate_t {
  accelerator: vec3_t;
  transition: vec3_t;
}

export interface throttle_dterm_attenuation_t {
  tda_active: tda_active_t;
  tda_breakpoint: number;
  tda_percent: number;
}

export interface profile_pid_t {
  pid_profile: pid_profile_t;
  pid_rates: pid_rate_t[];
  // Profiles up to 0.2.7 only.
  stick_profile?: stick_profile_t;
  stick_rates?: stick_rate_t[];
  big_angle: angle_pid_rate_t;
  small_angle: angle_pid_rate_t;
  throttle_dterm_attenuation: throttle_dterm_attenuation_t;
}

export interface profile_motor_t {
  digital_idle: number;
  motor_limit: number;
  dshot_time: dshot_time_t;
  gyro_orientation: number;
  // Absent from profile 0.3.0 onwards.
  torque_boost?: number;
  throttle_boost?: number;
  turtle_throttle_percent: number;
}

export interface profile_voltage_t {
  lipo_cell_count: number;
  chemistry?: battery_chemistry_t;
  pid_voltage_compensation: pid_voltage_compensation_t;
  vbattlow: number;
  actual_battery_voltage: number;
  reported_telemetry_voltage: number;
  use_filtered_voltage_for_warnings: number;
  vbat_scale: number;
  ibat_scale: number;
}

export interface rx_role_map_t {
  channel: number;
  min: number;
  center: number;
  max: number;
}

export interface aux_function_map_t {
  channel: number;
  range_min: number;
  range_max: number;
}

export interface profile_receiver_bind_t {
  bind_saved?: number; // profiles before 0.3.0
  raw: Uint8Array;
}

export interface profile_receiver_t {
  protocol: number;
  invert?: number; // 0.3.0+: serial receivers invert the RX line
  bind: profile_receiver_bind_t;
  aux: aux_function_map_t[];
  lqi_source: number;
  role_map: rx_role_map_t[];
}

export interface vtx_power_table_t {
  levels: number;
  labels: string[];
  values: number[];
}

export interface profile_vtx_t {
  protocol: number;
  band: number;
  channel: number;
  pit_mode: number;
  power_level: number;
  power_table: vtx_power_table_t;
}

export interface vtx_status_t extends profile_vtx_t {}

export interface profile_serial_t {
  rx: number;
  smart_audio: number;
  digital_vtx: number;
  gps: number;
}

export interface profile_osd_profile_t {
  callsign: string;
  elements: number[];
}

export interface profile_osd_canvas_t {
  cols: number;
  rows: number;
}

export interface profile_osd_t {
  guac_mode: number;
  // 0 metric, 1 imperial; absent before profile 0.3.0
  units?: number;
  // the screen last seen connected; zero until then, absent on older firmware
  canvas?: profile_osd_canvas_t;
  profiles: profile_osd_profile_t[];
  callsign?: string;
  elements?: number[];
  elements_hd?: number[];
}

export interface profile_filter_parameter_t {
  type: number;
  cutoff_freq: number;
}

export interface rover_pid_rate_t {
  kp: number;
  ki: number;
  kd: number;
}

export interface profile_filter_t {
  gyro: profile_filter_parameter_t[];
  dterm: profile_filter_parameter_t[];
  dterm_dynamic_type: number;
  dterm_dynamic_min: number;
  dterm_dynamic_max: number;
}

export interface profile_blackbox_t {
  field_flags: number;
  debug_flags: number;
  sample_rate_hz: number;
}

export interface profile_wing_autolaunch_t {
  accel_threshold: number;
  velocity_threshold: number;
  max_altitude: number;
  idle_throttle: number;
  throttle: number;
  pitch_angle: number;
  stick_deadband: number;
  spinup_ms: number;
  min_time_ms: number;
  timeout_ms: number;
  finish_ms: number;
}

export interface profile_wing_t {
  autolaunch: profile_wing_autolaunch_t;
  turn_coordination?: number;
  airspeed_sensor?: number;
  airspeed_use?: number;
  airspeed_scale?: number;
}

export interface profile_navigation_t {
  rth_altitude: number;
  rth_on_failsafe: boolean;
  mission_on_failsafe?: boolean;
  travel_speed: number;
  throttle_min: number;
  throttle_hover: number;
  throttle_max: number;
  cruise_throttle?: number;
  cruise_speed?: number;
  max_bank_angle?: number;
  loiter_radius?: number;
  loiter_direction?: number;
}

export interface blackbox_preset_t {
  field_flags: number;
  sample_rate_hz: number;
  name: string;
  name_osd: string;
}

export interface profile_metadata_t {
  version: number;
  name: string;
  datetime: number;
  firmware?: string; // build that encoded the profile, from 0.3.0; read-only
}

export enum output_protocol_t {
  OUTPUT_PROTOCOL_NONE,
  OUTPUT_PROTOCOL_DSHOT,
  OUTPUT_PROTOCOL_BRUSHED,
  OUTPUT_PROTOCOL_PWM,
}

export enum output_source_t {
  OUTPUT_SOURCE_NONE = 0,
  OUTPUT_SOURCE_THROTTLE = 1,
  OUTPUT_SOURCE_ROLL = 2,
  OUTPUT_SOURCE_PITCH = 3,
  OUTPUT_SOURCE_YAW = 4,
  OUTPUT_SOURCE_RX_CHANNEL = 5,
}

export interface profile_output_t {
  target_output: number;
  protocol: number;
  invert: number;
  trim: number;
  min: number;
  max: number;
}

export interface profile_mixer_rule_t {
  output_index: number;
  source: number;
  source_index: number;
  weight: number;
}

export enum vehicle_type_t {
  VEHICLE_TYPE_MULTI = 1 << 0,
  VEHICLE_TYPE_ROVER = 1 << 1,
  VEHICLE_TYPE_WING = 1 << 2,
}

export interface profile_rover_t {
  center_deadband: number;
  yaw_rate: number;
  pid: rover_pid_rate_t;
  throttle_scale_breakpoint: number;
  throttle_scale_factor: number;
  reversible: number;
}

export interface profile_t {
  meta: profile_metadata_t;
  servo: { pwm_rate_hz: number };
  outputs: profile_output_t[];
  mixer: profile_mixer_rule_t[];
  motor: profile_motor_t;
  serial: profile_serial_t;
  gps: { constellations: number };
  filter: profile_filter_t;
  osd: profile_osd_t;
  rate: profile_rate_t;
  receiver: profile_receiver_t;
  pid: profile_pid_t;
  voltage: profile_voltage_t;
  blackbox: profile_blackbox_t;
  vtx: profile_vtx_t;
  rover: profile_rover_t;
  wing: profile_wing_t;
  navigation: profile_navigation_t;
}

export type gpio_pins_t = string;

export interface target_led_t {
  pin: gpio_pins_t;
  invert: boolean;
}

export interface target_pinio_t {
  pin: gpio_pins_t;
  label: string;
  description?: string;
  invert?: boolean;
}

export interface target_invert_pin_t {
  pin: gpio_pins_t;
  invert: boolean;
}

export interface target_serial_port_t {
  index: number;
  rx: gpio_pins_t;
  tx: gpio_pins_t;
  inverter: gpio_pins_t;
}

export interface target_spi_port_t {
  index: number;
  miso: gpio_pins_t;
  mosi: gpio_pins_t;
  sck: gpio_pins_t;
}

export interface target_spi_device_t {
  port: number;
  nss: gpio_pins_t;
}

export interface target_sdio_port_t {
  index: number;
  clk: gpio_pins_t;
  cmd: gpio_pins_t;
  d0: gpio_pins_t;
  d1: gpio_pins_t;
  d2: gpio_pins_t;
  d3: gpio_pins_t;
}

export interface target_sdcard_t {
  port?: number;
  nss?: gpio_pins_t;
  sdio?: number;
}

export interface target_rx_spi_device_t {
  port: number;
  nss: gpio_pins_t;
  exti?: gpio_pins_t;
  ant_sel?: gpio_pins_t;
  lna_en?: gpio_pins_t;
  tx_en?: gpio_pins_t;
  busy?: gpio_pins_t;
  busy_exti?: boolean;
  reset?: gpio_pins_t;
}

export interface target_output_t {
  pin: gpio_pins_t;
  caps: string[];
}

export interface target_serial_defaults_t {
  rx?: number;
  smart_audio?: number;
  digital_vtx?: number;
  gps?: number;
}

export interface target_receiver_defaults_t {
  protocol: "crsf" | "sbus";
}

export interface target_vtx_defaults_t {
  protocol: "smart_audio" | "tramp";
}

export interface target_defaults_t {
  serial?: target_serial_defaults_t;
  receiver?: target_receiver_defaults_t;
  vtx?: target_vtx_defaults_t;
}

export interface target_t {
  name: string;

  leds: target_led_t[];
  serial_ports: target_serial_port_t[];
  serial_soft_ports: target_serial_port_t[];
  spi_ports: target_spi_port_t[];
  sdio_ports?: target_sdio_port_t[];

  gyro?: target_spi_device_t;
  gyro_orientation: number;
  osd?: target_spi_device_t;
  flash?: target_spi_device_t;
  sdcard?: target_sdcard_t;
  rx_spi?: target_rx_spi_device_t;

  usb_detect?: gpio_pins_t;
  pinio?: target_pinio_t[];
  fpv?: gpio_pins_t;
  vbat?: gpio_pins_t;
  ibat?: gpio_pins_t;

  sdcard_detect?: target_invert_pin_t;
  buzzer?: target_invert_pin_t;
  motor_pins: gpio_pins_t[];
  outputs: target_output_t[];
  vehicles?: number;

  defaults?: target_defaults_t;
}

export enum target_feature_t {
  FEATURE_BRUSHLESS = 1 << 1,
  FEATURE_OSD = 1 << 2,
  FEATURE_BLACKBOX = 1 << 3,
  FEATURE_DEBUG = 1 << 4,
}

export interface target_info_t {
  target_name: string;
  mcu: string;
  git_version: string;

  features: number;
  rx_protocols: number[];
  quic_protocol_version: number;

  motor_pins: string[];
  usart_ports: string[];

  gyro_id: number;
  // Sensors found at boot, zero for none; from protocol 0.2.10.
  baro_id?: number;
  airspeed_id?: number;
  vehicle_type: number;

  // A stable chip id, from protocol 0.2.10.
  uid?: Uint8Array;
}
