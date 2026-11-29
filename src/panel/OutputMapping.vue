<template>
  <Panel title="Outputs"
    ><template #actions
      ><tooltip
        class="shrink-0 text-muted"
        text="Configure output routing. Multirotors use fixed motor sources; rovers and wings can map motors, servos, and RX channels."
    /></template>
    <div class="space-y-4">
      <div v-if="info.is_multi" class="grid grid-cols-12 gap-4">
        <div class="min-w-0 text-center col-span-12 md:col-span-5">
          <h3 class="text-sm font-semibold">
            Props {{ propsOut ? "out" : "in" }}
          </h3>

          <svg
            class="prop-direction-graphic"
            viewBox="0 0 135.46665 135.46665"
            role="img"
            :aria-label="propsOut ? 'Props out' : 'Props in'"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path class="frame" d="M 108.49869,108.49869 26.967982,26.967982" />
            <path class="frame" d="M 26.967982,108.49869 108.49869,26.967982" />

            <g
              v-for="prop in propDirectionMarkers"
              :key="prop.label"
              class="prop-marker"
              :transform="prop.transform"
            >
              <circle cx="33.959526" cy="101.60001" r="13.229167" />
              <path :d="prop.arrowA" />
              <path :d="prop.arrowB" />
            </g>

            <text
              v-for="label in motorOutputLabels"
              :key="label.motor"
              class="motor-label"
              :x="label.x"
              :y="label.y"
            >
              {{ label.text }}
            </text>
          </svg>
        </div>

        <div class="min-w-0 col-span-12 md:col-span-7">
          <div class="form-grid sm:grid-cols-2">
            <div class="form-row col-span-full">
              <label for="invert-yaw" class="form-label">
                Prop Direction <tooltip entry="motor.invert_yaw" />
              </label>
              <UiSelect
                id="invert-yaw"
                v-model.number="propDirectionMode"
                class="w-full"
                :options="invertYawModes"
              />
            </div>

            <div
              v-for="row in motorOutputRows"
              :key="'motor-output-' + row.motor"
              class="form-row"
            >
              <label class="form-label" :for="'motor-output-' + row.motor"
                >M{{ row.motor }} ({{ row.position }})</label
              >
              <UiSelect
                :id="'motor-output-' + row.motor"
                v-model.number="row.output.target_output"
                class="w-full"
                :options="outputOptionsFor(row.output)"
                @update:model-value="setMotorOutput(row, $event)"
              ></UiSelect>
            </div>
          </div>
        </div>
      </div>

      <div v-else>
        <div
          v-for="(mapping, index) in mappedOutputs"
          :key="'output-mapping-' + mapping.outputIndex"
          class="output-row"
        >
          <div class="min-w-0 output-settings-column">
            <div class="output-fields">
              <div class="min-w-0">
                <label class="form-label" :for="'output-target-' + index"
                  >Output</label
                >
                <UiSelect
                  :id="'output-target-' + index"
                  v-model.number="mapping.output.target_output"
                  class="w-full"
                  :options="outputOptionsFor(mapping.output)"
                ></UiSelect>
              </div>
              <div class="min-w-0">
                <label class="form-label" :for="'output-protocol-' + index"
                  >Protocol</label
                >
                <UiSelect
                  :id="'output-protocol-' + index"
                  v-model.number="mapping.output.protocol"
                  class="w-full"
                  :options="protocolOptionsForOutput(mapping.output)"
                  @update:model-value="onProtocolChange(mapping.output, $event)"
                ></UiSelect>
              </div>
              <div v-if="hasCenter(mapping)" class="min-w-0 center-column">
                <label class="form-label" :for="'output-center-' + index"
                  >Center µs
                  <tooltip
                    text="Servo pulse the mixes move around, or the fixed pulse without mixes. Applied after invert and kept while disarmed; wing autotrim adjusts it."
                /></label>
                <input
                  :id="'output-center-' + index"
                  class="form-input"
                  type="number"
                  step="1"
                  min="1000"
                  max="2000"
                  :value="centerUs(mapping.output)"
                  @change="setCenterUs(mapping.output, $event)"
                />
              </div>
            </div>
            <div class="output-actions">
              <div
                v-if="hasConfigurablePwm(mapping.output)"
                class="min-w-0 invert-column"
              >
                <input
                  :id="'output-invert-' + index"
                  type="checkbox"
                  class="form-switch text-xs"
                  :checked="!!mapping.output.invert"
                  @change="
                    mapping.output.invert = mapping.output.invert ? 0 : 1
                  "
                />
                <label class="py-0" :for="'output-invert-' + index">
                  Invert
                </label>
              </div>
              <button
                class="form-button text-xs"
                type="button"
                @click="removeMapping(mapping)"
              >
                Remove Output
              </button>
            </div>
          </div>
          <div class="min-w-0">
            <span class="form-label mb-2"
              >Mixes
              <tooltip
                text="Weights are in percent. Fixed holds the output at its center without mixing."
            /></span>
            <div
              v-for="rule in mapping.rules"
              :key="ruleKey(rule)"
              class="mix-fields"
            >
              <div class="min-w-0">
                <input
                  class="form-input"
                  type="number"
                  step="1"
                  min="-100"
                  max="100"
                  :value="rule.weight"
                  @change="setRuleWeight(rule, $event)"
                />
              </div>
              <div class="min-w-0">
                <UiSelect
                  :model-value="rule.source"
                  class="w-full"
                  :options="sourceOptionsFor(mapping, rule)"
                  @update:model-value="
                    setMixerRuleSource(mapping, rule, $event)
                  "
                ></UiSelect>
              </div>
              <div v-if="usesSourceIndex(rule)" class="min-w-0">
                <UiSelect
                  v-model.number="rule.source_index"
                  class="w-full"
                  :options="rxChannelOptions"
                ></UiSelect>
              </div>
              <div class="min-w-0 mix-remove-column">
                <button
                  class="form-button text-xs"
                  type="button"
                  @click="removeMixerRule(rule)"
                >
                  Remove
                </button>
              </div>
            </div>
            <UiSelect
              v-if="mapping.rules.length === 0"
              :model-value="hasFixed(mapping.output) ? fixedSource : noneSource"
              class="w-full"
              :options="sourceOptionsWithFixed(mapping.output)"
              @update:model-value="addSource(mapping, $event)"
            ></UiSelect>
            <button
              v-if="mapping.rules.length > 0"
              class="form-button text-xs"
              type="button"
              @click="addMixerRuleToOutput(mapping)"
            >
              Add Source
            </button>
          </div>
        </div>

        <button
          class="form-button text-xs"
          type="button"
          :disabled="outputOptionsFor().length === 0"
          @click="addMapping"
        >
          Add Output
        </button>
      </div>

      <div class="grid grid-cols-12 gap-4 settings-grid">
        <div class="min-w-0 col-span-12 md:col-span-12 lg:col-span-6">
          <div class="form-row">
            <label for="digital-idle" class="form-label">
              Digital Idle
              <tooltip entry="motor.digital_idle"
            /></label>
            <input
              id="digital-idle"
              v-model.number="profile.motor.digital_idle"
              class="form-input"
              type="number"
              step="0.5"
              min="0"
              max="100"
            />
          </div>
        </div>

        <div
          v-if="
            !info.is_rover &&
            info.quic_protocol_version > 1 &&
            info.has_feature(constants.Features.BRUSHLESS)
          "
          class="min-w-0 col-span-12 md:col-span-12 lg:col-span-6"
        >
          <div class="form-row">
            <label for="dshot-time" class="form-label">
              DShot Time
              <tooltip entry="motor.dshot_time"
            /></label>
            <UiSelect
              id="dshot-time"
              v-model="profile.motor.dshot_time"
              class="w-full"
              :options="dshotTimes"
            ></UiSelect>
          </div>
        </div>

        <div
          v-if="info.is_multi"
          class="min-w-0 col-span-12 md:col-span-12 lg:col-span-6"
        >
          <div class="form-row">
            <label for="turtle-throttle-percent" class="form-label">
              Turtle Throttle Percent
              <tooltip entry="motor.turtle_throttle_percent"
            /></label>
            <input
              id="turtle-throttle-percent"
              v-model.number="profile.motor.turtle_throttle_percent"
              class="form-input"
              type="number"
              step="1"
              min="0"
              max="100"
            />
          </div>
        </div>

        <div
          v-if="profile.profileVersionGt('0.2.0')"
          class="min-w-0 col-span-12 md:col-span-12 lg:col-span-6"
        >
          <div class="form-row">
            <label for="motor-limit-percent" class="form-label">
              Motor Limit Percent
              <tooltip entry="motor.motor_limit"
            /></label>
            <input
              id="motor-limit-percent"
              v-model.number="profile.motor.motor_limit"
              class="form-input"
              type="number"
              step="1"
              min="0"
              max="100"
            />
          </div>
        </div>
        <div
          v-if="!info.is_multi && profile.profileVersionGt('0.2.7')"
          class="min-w-0 col-span-12 md:col-span-12 lg:col-span-6"
        >
          <div class="form-row">
            <label class="form-label" for="servo-pwm-frequency">
              Servo PWM Frequency <tooltip entry="rover.servo_pwm_hz" />
            </label>
            <UiSelect
              id="servo-pwm-frequency"
              v-model.number="profile.servo.pwm_rate_hz"
              class="w-full"
              :options="pwmOptions"
            />
          </div>
        </div>
      </div></div
  ></Panel>
</template>

<script lang="ts">
import Panel from "@/components/ui/Panel.vue";
import { defineComponent, toRaw } from "vue";
import { useConstantStore } from "@/store/constants";
import { useInfoStore } from "@/store/info";
import { mergeFixedMotorMixer, useProfileStore } from "@/store/profile";
import { useTargetStore } from "@/store/target";
import { output_protocol_t, output_source_t } from "@/store/types";

function sameMixerRules(a, b) {
  const key = (rule) =>
    [rule.output_index, rule.source, rule.source_index, rule.weight].join(",");
  const keys = b.map(key).sort();
  return (
    a.length === b.length &&
    a
      .map(key)
      .sort()
      .every((k, i) => k === keys[i])
  );
}

// Fixed is an output without mixer rules, which holds a PWM output at its
// center; it uses a value outside output_source_t.
const FIXED_SOURCE = -1;

// Stable row keys for mixer rules, which have no id of their own.
const ruleKeys = new WeakMap<object, number>();
let nextRuleKey = 0;

export default defineComponent({
  name: "OutputMapping",
  components: { Panel },
  setup() {
    return {
      constants: useConstantStore(),
      info: useInfoStore(),
      profile: useProfileStore(),
      target: useTargetStore(),
    };
  },
  data() {
    return {
      invertYawModes: [
        { value: 0, text: "Props In" },
        { value: 1, text: "Props Out" },
      ],
      dshotTimes: [
        { value: 150, text: "150" },
        { value: 300, text: "300" },
        { value: 600, text: "600" },
      ],
    };
  },
  computed: {
    // Rules point at profile.outputs slots, so the cards follow slot order.
    mappedOutputs() {
      return this.profile.outputs
        .map((output, outputIndex) => ({
          output,
          outputIndex,
          rules: this.profile.mixer.filter(
            (rule) =>
              rule.output_index === outputIndex &&
              rule.source !== output_source_t.OUTPUT_SOURCE_NONE,
          ),
        }))
        .filter((mapping) => this.isOutputConfigured(mapping.output));
    },
    motorOutputRows() {
      return this.motorOutputSources.map((row) => ({
        ...row,
        output: this.motorOutput(row.motor - 1),
      }));
    },
    motorOutputSources() {
      return [
        {
          motor: 1,
          position: "Back Left",
        },
        {
          motor: 2,
          position: "Front Left",
        },
        {
          motor: 3,
          position: "Back Right",
        },
        {
          motor: 4,
          position: "Front Right",
        },
      ];
    },
    motorOutputLabels() {
      return [
        {
          motor: 1,
          x: 42,
          y: 96,
        },
        {
          motor: 2,
          x: 42,
          y: 40,
        },
        {
          motor: 3,
          x: 94,
          y: 96,
        },
        {
          motor: 4,
          x: 94,
          y: 40,
        },
      ].map((label) => ({
        ...label,
        text: `M${label.motor} / ${this.motorTargetOutputLabel(
          label.motor - 1,
        )}`,
      }));
    },
    outputOptions() {
      return this.target.motor_pin_names
        .map((name: string, i: number) => ({
          index: i,
          name,
        }))
        .filter((p) => p.name && p.name !== "NONE")
        .map((p) => ({
          value: p.index,
          text: `S${p.index + 1}`,
        }));
    },
    propDirectionMarkers() {
      const propsIn = [
        {
          label: "props-in-bl",
          transform: "matrix(1.2037011,0,0,1.2037011,-13.909145,-13.640148)",
        },
        {
          label: "props-in-fr",
          transform: "matrix(-1.2037011,0,0,-1.2037011,149.37581,149.26403)",
        },
        {
          label: "props-in-br",
          transform: "matrix(-1.2037013,0,0,1.2037013,149.37582,-13.797383)",
        },
        {
          label: "props-in-fl",
          transform: "matrix(1.2037013,0,0,-1.2037013,-13.829304,149.26404)",
        },
      ];
      const propsOut = [
        {
          label: "props-out-fl",
          transform: "matrix(1.2037013,0,0,-1.2037013,-13.909145,149.65895)",
        },
        {
          label: "props-out-fr",
          transform: "matrix(-1.2037011,0,0,-1.2037011,149.37581,149.26403)",
        },
        {
          label: "props-out-br",
          transform: "matrix(-1.2037013,0,0,1.2037013,149.37582,-13.988638)",
        },
        {
          label: "props-out-bl",
          transform: "matrix(1.2037011,0,0,1.2037011,-13.909145,-13.842473)",
        },
      ];

      const clockwiseArrow = {
        arrowA: "m 25.42414,111.81499 0.346888,-6.75997",
        arrowB: "m 25.42414,111.81499 -6.759978,0.34689",
      };
      const counterClockwiseArrow = {
        arrowA: "m 22.533776,108.2281 -0.34689,6.75997",
        arrowB: "m 22.533776,108.2281 6.75997,-0.34689",
      };

      return (this.propsOut ? propsOut : propsIn).map((prop) => ({
        ...prop,
        ...(this.propsOut ? counterClockwiseArrow : clockwiseArrow),
      }));
    },
    propDirectionMode: {
      get() {
        return Number(this.propsOut);
      },
      set(value) {
        this.propsOut = Number(value) === 1;
      },
    },
    propsOut: {
      get() {
        return this.profile.has_legacy_motor_outputs
          ? Boolean(this.profile.motor?.invert_yaw)
          : this.profile.mixer.some(
              (rule) =>
                rule.output_index === 0 &&
                rule.source === output_source_t.OUTPUT_SOURCE_YAW &&
                rule.weight < 0,
            );
      },
      set(propsOut) {
        if (this.profile.has_legacy_motor_outputs) {
          this.profile.motor.invert_yaw = propsOut ? 1 : 0;
        } else {
          this.profile.mixer = mergeFixedMotorMixer(
            this.profile.mixer,
            propsOut,
          );
        }
      },
    },
    pwmOptions() {
      return [
        { value: 50, text: "50 Hz" },
        { value: 60, text: "60 Hz" },
        { value: 125, text: "125 Hz" },
        { value: 150, text: "150 Hz" },
        { value: 250, text: "250 Hz" },
        { value: 333, text: "333 Hz" },
      ];
    },
    rxChannelOptions() {
      return Array.from({ length: 16 }, (_, i) => ({
        value: i,
        text: `CH${i + 1}`,
      }));
    },
    rxSource() {
      return output_source_t.OUTPUT_SOURCE_RX_CHANNEL;
    },
    noneSource() {
      return output_source_t.OUTPUT_SOURCE_NONE;
    },
    fixedSource() {
      return FIXED_SOURCE;
    },
    mixSourceOptions() {
      return this.sourceOptions.filter(
        (option) => option.value !== output_source_t.OUTPUT_SOURCE_NONE,
      );
    },
    sourceOptions() {
      if (this.info.is_wing) {
        return [
          { value: output_source_t.OUTPUT_SOURCE_NONE, text: "None" },
          { value: output_source_t.OUTPUT_SOURCE_THROTTLE, text: "Throttle" },
          { value: output_source_t.OUTPUT_SOURCE_ROLL, text: "Roll" },
          { value: output_source_t.OUTPUT_SOURCE_PITCH, text: "Pitch" },
          { value: output_source_t.OUTPUT_SOURCE_YAW, text: "Yaw" },
          { value: this.rxSource, text: "RX Channel" },
        ];
      }
      return [
        { value: output_source_t.OUTPUT_SOURCE_THROTTLE, text: "Throttle" },
        { value: output_source_t.OUTPUT_SOURCE_YAW, text: "Steering" },
        { value: this.rxSource, text: "RX Channel" },
      ];
    },
  },
  created() {
    if (this.info.is_multi) {
      if (this.profile.has_legacy_motor_outputs) {
        return;
      }
      this.motorOutputSources.forEach((row) => {
        this.fixedMotorOutput(row.motor - 1);
      });
      // Assigning marks the profile for apply, so only write a changed mixer.
      const mixer = mergeFixedMotorMixer(this.profile.mixer, this.propsOut);
      if (!sameMixerRules(mixer, this.profile.mixer)) {
        this.profile.mixer = mixer;
      }
    } else {
      this.profile.outputs.forEach((output) => this.normalizeOutput(output));
    }
  },
  methods: {
    outputOptionsFor(currentOutput = undefined) {
      const used = new Set(
        this.profile.outputs
          .filter(
            (output) =>
              output !== currentOutput && this.isOutputConfigured(output),
          )
          .map((output) => output.target_output),
      );
      return this.outputOptions.filter(
        (option) =>
          option.value === currentOutput?.target_output ||
          !used.has(option.value),
      );
    },
    // New outputs go after the last configured slot; disabled slots and
    // rules left past it are dropped so the new output starts without mixes.
    addMapping() {
      const available = this.outputOptionsFor()[0];
      if (!available) return;
      const index = this.profile.outputs.reduce(
        (end, output, i) => (this.isOutputConfigured(output) ? i + 1 : end),
        0,
      );
      this.profile.mixer = this.profile.mixer.filter(
        (rule) => rule.output_index < index,
      );
      this.profile.outputs = [
        ...this.profile.outputs.slice(0, index),
        this.newOutput(available.value),
      ];
    },
    addMixerRuleToOutput(mapping) {
      const usedSources = mapping.rules.map((rule) => rule.source);
      const source =
        this.mixSourceOptions.find(
          (option) => !usedSources.includes(option.value),
        )?.value ?? this.rxSource;
      this.addMixerRule(mapping, source);
    },
    addMixerRule(mapping, source) {
      this.profile.mixer.push(
        this.newMixerRule({
          output_index: mapping.outputIndex,
          source,
        }),
      );
      this.clearHiddenCenter(mapping.output, mapping.outputIndex);
    },
    addSource(mapping, source) {
      if (source !== FIXED_SOURCE) {
        this.addMixerRule(mapping, source);
      }
    },
    hasFixed(output) {
      return output.protocol === output_protocol_t.OUTPUT_PROTOCOL_PWM;
    },
    sourceOptionsWithFixed(output) {
      return this.hasFixed(output)
        ? [...this.mixSourceOptions, { value: FIXED_SOURCE, text: "Fixed" }]
        : this.mixSourceOptions;
    },
    // PWM maps -1..+1 to 1000..2000 µs and trim is in thousandths of that
    // range, so one trim step is 0.5 µs; the field shows whole µs.
    centerUs(output) {
      return Math.round(1500 + (output.trim ?? 0) / 2);
    },
    setCenterUs(output, event) {
      const target = event.target as HTMLInputElement;
      const us = Number(target.value);
      if (target.value.trim() !== "" && Number.isFinite(us)) {
        const trim = Math.round(us - 1500) * 2;
        output.trim = Math.min(Math.max(trim, -1000), 1000);
      }
      target.value = String(this.centerUs(output));
    },
    ruleKey(rule) {
      const raw = toRaw(rule);
      if (!ruleKeys.has(raw)) {
        ruleKeys.set(raw, nextRuleKey++);
      }
      return ruleKeys.get(raw);
    },
    newMixerRule(overrides = {}) {
      return {
        output_index: 0,
        source: output_source_t.OUTPUT_SOURCE_RX_CHANNEL,
        source_index: 0,
        weight: 100,
        ...overrides,
      };
    },
    newOutput(fallbackIndex, overrides = {}) {
      return {
        target_output: fallbackIndex,
        protocol: output_protocol_t.OUTPUT_PROTOCOL_PWM,
        invert: 0,
        trim: 0,
        min: -1000,
        max: 1000,
        ...overrides,
      };
    },
    isOutputConfigured(output) {
      return (
        !!output && output.protocol !== output_protocol_t.OUTPUT_PROTOCOL_NONE
      );
    },
    outputSupportsProtocol(targetOutput, protocol) {
      const caps = this.target.outputs?.[targetOutput]?.caps ?? [];
      if (protocol === output_protocol_t.OUTPUT_PROTOCOL_DSHOT) {
        return caps.includes("dshot");
      }
      if (protocol === output_protocol_t.OUTPUT_PROTOCOL_BRUSHED) {
        return caps.includes("brushed");
      }
      if (protocol === output_protocol_t.OUTPUT_PROTOCOL_PWM) {
        return caps.includes("pwm");
      }
      return true;
    },
    outputForIndex(outputIndex) {
      let output = this.profile.outputs[outputIndex];
      if (!output) {
        output = this.newOutput(outputIndex);
        this.profile.outputs[outputIndex] = output;
      }
      return output;
    },
    fixedMotorOutput(fallbackIndex) {
      const output = this.outputForIndex(fallbackIndex);
      output.target_output ??= fallbackIndex;
      output.protocol = this.outputSupportsProtocol(
        output.target_output,
        output_protocol_t.OUTPUT_PROTOCOL_DSHOT,
      )
        ? output_protocol_t.OUTPUT_PROTOCOL_DSHOT
        : output_protocol_t.OUTPUT_PROTOCOL_BRUSHED;
      output.invert = 0;
      output.min = 0;
      output.max = 1000;
      return output;
    },
    legacyMotorPins() {
      return Array.isArray(this.profile.motor?.motor_pins)
        ? this.profile.motor.motor_pins
        : [];
    },
    legacyMotorOutput(motorIndex) {
      return {
        target_output: this.legacyMotorPins()[motorIndex],
      };
    },
    motorOutput(motorIndex) {
      return this.profile.has_legacy_motor_outputs
        ? this.legacyMotorOutput(motorIndex)
        : this.profile.outputs[motorIndex];
    },
    motorTargetOutput(motorIndex) {
      return this.profile.has_legacy_motor_outputs
        ? this.legacyMotorPins()[motorIndex]
        : this.profile.outputs[motorIndex]?.target_output;
    },
    motorTargetOutputLabel(motorIndex) {
      const targetOutput = this.motorTargetOutput(motorIndex);
      return Number.isFinite(targetOutput) ? `S${targetOutput + 1}` : "S?";
    },
    hasConfigurablePwm(output) {
      return output.protocol !== output_protocol_t.OUTPUT_PROTOCOL_DSHOT;
    },
    normalizeOutput(output) {
      const protocols = this.protocolOptionsForOutput(output).map(
        (option) => option.value,
      );
      if (!protocols.includes(output.protocol)) {
        output.protocol = protocols.includes(
          output_protocol_t.OUTPUT_PROTOCOL_DSHOT,
        )
          ? output_protocol_t.OUTPUT_PROTOCOL_DSHOT
          : (protocols[1] ?? output_protocol_t.OUTPUT_PROTOCOL_NONE);
      }
      if (output.protocol === output_protocol_t.OUTPUT_PROTOCOL_DSHOT) {
        output.invert = 0;
      }
    },
    // Throttle PWM outputs stop at their low end, so only surfaces have a center.
    hasCenter(mapping) {
      return (
        mapping.output.protocol === output_protocol_t.OUTPUT_PROTOCOL_PWM &&
        !this.outputHasThrottle(mapping.outputIndex)
      );
    },
    outputHasThrottle(outputIndex) {
      return this.profile.mixer.some(
        (rule) =>
          rule.output_index === outputIndex &&
          rule.source === output_source_t.OUTPUT_SOURCE_THROTTLE,
      );
    },
    // The firmware still applies trim to a throttle output, so it may not
    // stay set once the field is hidden.
    clearHiddenCenter(output, outputIndex) {
      if (this.outputHasThrottle(outputIndex)) {
        output.trim = 0;
      }
    },
    onProtocolChange(output, protocol) {
      output.protocol = protocol;
      this.normalizeOutput(output);
      if (output.protocol !== output_protocol_t.OUTPUT_PROTOCOL_PWM) {
        output.trim = 0;
      }
    },
    // Applied on change, not per keystroke, so a lone "-" or a cleared field
    // is not written back as 0 while typing. Weights are int8 percent.
    setRuleWeight(rule, event) {
      const target = event.target as HTMLInputElement;
      const weight = Number(target.value);
      if (target.value.trim() !== "" && Number.isFinite(weight)) {
        rule.weight = Math.min(Math.max(Math.round(weight), -100), 100);
      }
      target.value = String(rule.weight);
    },
    protocolOptionsForOutput(output) {
      return [
        { value: output_protocol_t.OUTPUT_PROTOCOL_NONE, text: "Disabled" },
        ...(this.outputSupportsProtocol(
          output.target_output,
          output_protocol_t.OUTPUT_PROTOCOL_DSHOT,
        )
          ? [{ value: output_protocol_t.OUTPUT_PROTOCOL_DSHOT, text: "DShot" }]
          : []),
        ...(this.outputSupportsProtocol(
          output.target_output,
          output_protocol_t.OUTPUT_PROTOCOL_PWM,
        )
          ? [{ value: output_protocol_t.OUTPUT_PROTOCOL_PWM, text: "PWM" }]
          : []),
        ...(this.outputSupportsProtocol(
          output.target_output,
          output_protocol_t.OUTPUT_PROTOCOL_BRUSHED,
        )
          ? [
              {
                value: output_protocol_t.OUTPUT_PROTOCOL_BRUSHED,
                text: "Brushed",
              },
            ]
          : []),
      ];
    },
    // Removing a slot shifts the later outputs down, so their rules follow.
    removeMapping(mapping) {
      const removed = mapping.outputIndex;
      const mixer = this.profile.mixer.filter(
        (rule) => rule.output_index !== removed,
      );
      mixer.forEach((rule) => {
        if (rule.output_index > removed) {
          rule.output_index--;
        }
      });
      this.profile.mixer = mixer;
      this.profile.outputs = this.profile.outputs.filter(
        (_, index) => index !== removed,
      );
    },
    removeMixerRule(rule) {
      this.profile.mixer = this.profile.mixer.filter((r) => r !== rule);
    },
    setMixerRuleSource(mapping, rule, source) {
      if (source === FIXED_SOURCE) {
        this.profile.mixer = this.profile.mixer.filter(
          (r) => r.output_index !== mapping.outputIndex,
        );
        return;
      }
      rule.source = source;
      if (rule.source !== this.rxSource) {
        rule.source_index = 0;
      }
      this.clearHiddenCenter(mapping.output, mapping.outputIndex);
    },
    // A rule from a source this vehicle does not drive stays visible so it can
    // be changed or removed.
    sourceOptionsFor(mapping, rule) {
      const options = this.sourceOptionsWithFixed(mapping.output);
      if (options.some((option) => option.value === rule.source)) {
        return options;
      }
      const name = (output_source_t[rule.source] ?? `Source ${rule.source}`)
        .replace("OUTPUT_SOURCE_", "")
        .toLowerCase()
        .replace(
          /(^|_)(\w)/g,
          (_, sep, c) => (sep ? " " : "") + c.toUpperCase(),
        );
      return [{ value: rule.source, text: `${name} (unused)` }, ...options];
    },
    setMotorOutput(row, targetOutput) {
      if (this.profile.has_legacy_motor_outputs) {
        const pins = [...this.legacyMotorPins()];
        pins[row.motor - 1] = targetOutput;
        this.profile.motor.motor_pins = pins;
        return;
      }
      row.output.target_output = targetOutput;
      this.fixedMotorOutput(row.motor - 1);
    },
    usesSourceIndex(rule) {
      return rule.source === this.rxSource;
    },
  },
});
</script>

<style scoped>
.output-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 2rem;
  padding-bottom: 1.5rem;
  margin-bottom: 1.5rem;
  border-bottom: 1px solid var(--ui-line);
}

.output-row > div,
.output-fields > div,
.mix-fields > div {
  padding: 0;
  width: auto;
  min-width: 0;
}

.output-fields {
  display: flex;
  gap: 1rem;
  margin-bottom: 0.75rem;
}

.output-fields > div {
  flex: 1 1 0;
}

.output-fields > .center-column {
  flex: 0 0 6rem;
}

.output-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-height: 2rem;
}

.output-actions > button {
  margin-left: auto;
}

.output-row label {
  margin-bottom: 0.5rem;
}

.output-settings-column .invert-column {
  padding: 0;
}

.mix-fields {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
}

.mix-fields > :first-child {
  flex: 0 0 5rem;
}

.mix-fields > .mix-remove-column {
  flex: none;
}

.prop-direction-graphic {
  display: block;
  margin-inline: auto;
  max-width: 260px;
  width: 100%;
}

.frame {
  fill: none;
  stroke: var(--ui-muted);
  stroke-linecap: round;
  stroke-width: 11.1468;
}

.prop-marker {
  fill: none;
  stroke-width: 2.64583;
}

.prop-marker circle {
  stroke: var(--ui-accent);
}

.prop-marker path {
  stroke: var(--ui-muted);
  stroke-linecap: round;
}

.motor-label {
  fill: var(--ui-ink);
  font-size: 8px;
  font-weight: 700;
  paint-order: stroke;
  stroke: var(--ui-panel);
  stroke-linejoin: round;
  stroke-width: 3px;
  text-anchor: middle;
}

.settings-grid {
  margin-top: 1rem;
}

@media (max-width: 1023px) {
  .output-row {
    grid-template-columns: 1fr;
    gap: 0.75rem;
  }
}
</style>
