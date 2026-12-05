<template>
  <div class="space-y-4">
    <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <FieldSelect
        v-model="osdProfile"
        label="OSD profile"
        :options="
          osdProfileOptions.map((o) => ({ label: o.text, value: o.value }))
        "
      />
      <div>
        <FieldSelect
          v-if="!is_hd"
          v-model="preview"
          label="Preview format"
          :disabled="!!boardFormat"
          :options="[
            { label: 'NTSC', value: 'NTSC' },
            { label: 'PAL', value: 'PAL' },
          ]"
        />
        <template v-else>
          <p class="mb-1.5 text-xs text-muted">
            Display <tooltip entry="osd.display" />
          </p>
          <p class="rounded-md border border-line bg-subtle px-3 py-2 text-sm">
            Digital · {{ limits.width }} × {{ limits.height }}
          </p>
        </template>
        <p
          v-if="displayState"
          class="mt-1.5 text-xs"
          :class="displayState.ok ? 'text-accent' : 'text-warning'"
        >
          {{ displayState.text }}
        </p>
      </div>
      <FieldSelect
        v-if="hasElementOptions"
        v-model="units"
        label="Units"
        :options="[
          { label: 'Metric', value: 0 },
          { label: 'Imperial', value: 1 },
        ]"
      />
      <label class="text-xs text-muted"
        >Callsign<input
          v-model="callsign"
          maxlength="36"
          class="mt-1.5 min-h-9 w-full rounded-md border border-line bg-subtle px-3 py-2 text-sm text-ink"
      /></label>
    </div>
    <div class="grid items-stretch gap-4 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <Panel
        title="Preview"
        description="Simulated OSD · drag an element to reposition it"
        class="flex flex-col"
      >
        <template v-if="is_hd" #actions>
          <Toggle v-model="showDjiGuides" label="DJI guides" />
        </template>
        <div class="flex flex-1 items-center justify-center min-h-0">
          <div class="osd-preview" :style="previewStyle">
            <canvas
              ref="canvas"
              :width="canvasWidth"
              :height="canvasHeight"
              class="osd-canvas"
              aria-label="OSD layout preview; use the position fields to move elements with the keyboard"
              @mousedown="drag_start"
              @mousemove="drag_move"
              @mouseup="drag_drop"
              @mouseleave="drag_drop"
            ></canvas>
          </div>
        </div>
      </Panel>
      <Panel
        title="Elements"
        :description="`${availableElements.length} available · ${availableElements.filter((el) => el.active).length} visible`"
      >
        <div
          class="grid grid-cols-1 gap-x-2 gap-y-0 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-2"
        >
          <div
            v-for="el in availableElements"
            :key="el.index"
            class="flex items-center gap-2 rounded px-2 py-1"
            :class="selectedIndex === el.index ? 'bg-active' : ''"
          >
            <input
              type="checkbox"
              :checked="el.active === 1"
              :aria-label="'Show ' + el.name"
              class="size-4 accent-accent"
              @change="osd_set(el.index, 'active', !el.active)"
            />
            <button
              type="button"
              class="min-h-7 flex-1 text-left text-xs"
              :aria-pressed="selectedIndex === el.index"
              @click="selectedIndex = el.index"
            >
              {{ elementLabel(el.name) }}
            </button>
          </div>
        </div>
        <div
          v-if="selectedElement"
          class="mt-4 space-y-3 border-t border-line pt-4"
        >
          <h3 class="text-sm font-semibold">
            {{ elementLabel(selectedElement.name) }}
          </h3>
          <div class="grid grid-cols-2 gap-3">
            <label class="text-xs text-muted"
              >Position X<input
                type="number"
                min="0"
                :max="limits.width - 1"
                step="1"
                :value="selectedElement.pos.x"
                class="mt-1 min-h-9 w-full rounded-md border border-line bg-subtle px-2 text-sm text-ink"
                @change="setPosition('x', $event)"
            /></label>
            <label class="text-xs text-muted"
              >Position Y<input
                type="number"
                min="0"
                :max="limits.height - 1"
                step="1"
                :value="selectedElement.pos.y"
                class="mt-1 min-h-9 w-full rounded-md border border-line bg-subtle px-2 text-sm text-ink"
                @change="setPosition('y', $event)"
            /></label>
          </div>
          <FieldSelect
            v-if="selectedElement.options"
            :model-value="selectedElement.option"
            label="Display"
            :options="
              selectedElement.options.map((o, value) => ({
                label: o.label,
                value,
              }))
            "
            @update:model-value="osd_set(selectedIndex, 'option', $event)"
          />
          <Toggle
            :model-value="selectedElement.invert === 1"
            label="Invert text"
            @update:model-value="osd_set(selectedIndex, 'invert', $event)"
          />
        </div>
      </Panel>
    </div>
  </div>
</template>

<script lang="ts">
import Panel from "@/components/ui/Panel.vue";
import FieldSelect from "@/components/ui/Select.vue";
import Toggle from "@/components/ui/Toggle.vue";
import { defineComponent } from "vue";
import { OSD } from "@/store/util/osd";
import { useInfoStore } from "@/store/info";
import { useProfileStore } from "@/store/profile";
import { useOSDStore } from "@/store/osd";

interface Coord2D {
  x: number;
  y: number;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  if (w < 2 * r) r = w / 2;
  if (h < 2 * r) r = h / 2;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  return ctx;
}

const DJI_GUIDES_KEY = "osd-dji-guides";

interface ElementOption {
  label: string;
  text: string;
  // Cells from the drawing's top left to the element position, for elements
  // drawn around their position; rows are separated by newlines.
  origin?: Coord2D;
}

const VOLTS_SOURCES: ElementOption[] = [
  { label: "Cell", text: " 4.2\x06" },
  { label: "Cell, sag compensated", text: " 4.2\x70" },
  { label: "Pack", text: "16.8\x06" },
  { label: "Pack, sag compensated", text: "16.8\x70" },
];

const COORDINATES_ROWS = "\x89  47.1234567\n\x98   8.7654321";

// The horizon draws 9 rows and 9 columns around its position, 15 on HD;
// sidebars stand 7 columns out over 7 rows, 12 on HD. A stepped line carries
// its pitch beside an end where it fits; the altitude tape marks a navigation
// target.
function horizonPreview(
  hd: boolean,
  sidebars: boolean,
  steps = false,
): { text: string; origin: { x: number; y: number } } {
  const half = hd ? 7 : 4;
  // SD's sidebars leave no room for it.
  const label = steps && (hd || !sidebars) ? "20" : "";
  const bars = "\x84".repeat(2 * half + 1);
  if (!sidebars) {
    return {
      text: ["", "", "", "", bars + label, "", "", "", ""].join("\n"),
      origin: { x: half, y: 4 },
    };
  }
  const offset = hd ? 12 : 7;
  const inner = " ".repeat(2 * offset - 1);
  const gap = " ".repeat(offset - half - 2);
  const side = "\x13" + inner + "\x13";
  return {
    text: [
      "",
      side,
      "\x13" + inner + "\x6c",
      side,
      "\x13\x03" + gap + bars + (label + gap).slice(0, gap.length) + "\x02\x13",
      side,
      side,
      side,
      "",
    ].join("\n"),
    origin: { x: offset, y: 4 },
  };
}

// Element options and units are stored from profile 0.3.0; option order
// matches the firmware's option enums.
const OSD_UNITS_IMPERIAL = 1;

function loadDjiGuides() {
  try {
    return JSON.parse(localStorage.getItem(DJI_GUIDES_KEY) ?? "false") === true;
  } catch {
    return false;
  }
}

// Areas DJI goggles cover with their own native overlay, as fractions of the
// screen. Taken from the INAV configurator's 53x20 DJI guides (636x360 px).
const DJI_GUIDE_AREAS = [
  // flight time, battery and link status, bottom right
  { x: 450 / 636, y: 290 / 360, w: 186 / 636, h: 70 / 360 },
  // recording / storage indicator, right edge
  { x: 556 / 636, y: 115 / 360, w: 80 / 636, h: 55 / 360 },
];

export default defineComponent({
  name: "OSDElements",
  components: { Panel, FieldSelect, Toggle },
  setup() {
    return {
      info: useInfoStore(),
      profile: useProfileStore(),
      osd: useOSDStore(),
    };
  },
  data() {
    return {
      selectedIndex: 0,
      // for firmware whose profile cannot store the canvas
      localPreview: "NTSC",
      osdProfile: 0,
      showDjiGuides: loadDjiGuides(),
      osdProfileOptions: [
        { text: "Profile 1", value: 0 },
        { text: "Profile 2", value: 1 },
      ],
      drag: {
        element: -1,
        colOffset: 0,
        rowOffset: 0,
        coord: { x: 0, y: 0 } as Coord2D,
      },
    };
  },
  computed: {
    availableElements() {
      return this.elements.filter((el) => el.enabled);
    },
    selectedElement() {
      return this.elements.find((el) => el.index === this.selectedIndex);
    },
    // The screen the board sees, else the one last stored in the profile,
    // else the board's idle default.
    display() {
      const { connected, cols, rows } = this.osd.screen;
      if (connected && cols) return { cols, rows };
      const canvas = this.profile.osd.canvas;
      if (canvas?.cols) return { cols: canvas.cols, rows: canvas.rows };
      return cols ? { cols, rows } : undefined;
    },
    is_hd() {
      // Analog OSDs can speak DisplayPort too, so prefer what the board reports.
      if (this.display) {
        return this.display.cols > 30;
      }
      return this.profile.serial.digital_vtx > 0;
    },
    // The camera the board detected on an analog screen.
    boardFormat() {
      const { connected, cols, rows } = this.osd.screen;
      if (!connected || !cols || this.is_hd) return undefined;
      return rows < 16 ? "NTSC" : "PAL";
    },
    preview: {
      get(): string {
        if (this.display) return this.display.rows < 16 ? "NTSC" : "PAL";
        return this.localPreview;
      },
      set(format: string) {
        if (!this.profile.osd.canvas) {
          this.localPreview = format;
          return;
        }
        this.store_canvas(30, format == "PAL" ? 16 : 13);
      },
    },
    // What the board sees on its OSD link, where it reports that.
    displayState() {
      if (!this.osd.screen.cols) return undefined;
      if (this.is_hd) {
        return this.osd.screen.connected
          ? { ok: true, text: "Goggles connected" }
          : { ok: false, text: "Waiting for goggles" };
      }
      return this.boardFormat
        ? { ok: true, text: `${this.boardFormat} camera detected` }
        : { ok: false, text: "No camera signal" };
    },
    currentProfile() {
      return this.profile.osd.profiles[this.osdProfile];
    },
    limits() {
      if (!this.is_hd) {
        return { width: 30, height: 15 };
      }
      // The goggle's canvas, or firmware that does not report one draws 50x18.
      return this.display
        ? { width: this.display.cols, height: this.display.rows }
        : { width: 50, height: 18 };
    },
    screen() {
      const screen = { ...this.limits };
      if (!this.is_hd && this.preview == "NTSC") {
        // NTSC has less lines
        screen.height -= 2;
      }
      return screen;
    },
    canvas() {
      return this.$refs.canvas as HTMLCanvasElement;
    },
    canvasScale() {
      return this.is_hd ? 2 : 1;
    },
    canvasWidth() {
      return this.screen.width * OSD.CHAR_WIDTH * this.canvasScale;
    },
    canvasHeight() {
      return this.screen.height * OSD.CHAR_HEIGHT * this.canvasScale;
    },
    hasElementOptions() {
      return this.profile.profileVersionGt("0.2.7");
    },
    units: {
      get() {
        return this.profile.osd.units ?? 0;
      },
      set(units: number) {
        this.profile.osd = { ...this.profile.osd, units };
      },
    },
    elementOptions() {
      const options = this.hasElementOptions;
      const unit = (metric: string, imperial: string) =>
        this.units === OSD_UNITS_IMPERIAL ? imperial : metric;
      const elements: {
        name: string;
        enabled: boolean;
        text: string;
        origin?: Coord2D;
        options?: ElementOption[];
      }[] = [
        { name: "CALLSIGN", enabled: true, text: this.callsign },
        { name: "CELL COUNT", enabled: true, text: "1S" },
      ];
      if (options) {
        elements.push({
          name: "VOLTS",
          enabled: true,
          text: " 4.2\x06",
          // The gauge options follow the four sources in the same order.
          options: VOLTS_SOURCES.concat(
            VOLTS_SOURCES.map((o) => ({
              label: o.label + ", with battery gauge",
              text: "\x92" + o.text,
            })),
          ),
        });
      } else {
        elements.push(
          { name: "FUELGAUGE VOLTS", enabled: true, text: " 4.3\x70" },
          { name: "FILTERED VOLTS", enabled: true, text: " 4.3\x06" },
        );
      }
      elements.push(
        options
          ? {
              name: "TEMP",
              enabled: true,
              text: unit("  40\x0e", " 104\x0d"),
              options: [
                { label: "Gyro", text: unit("  40\x0e", " 104\x0d") },
                { label: "CPU", text: unit("  55\x0e", " 131\x0d") },
              ],
            }
          : { name: "GYRO TEMP", enabled: true, text: "  40\x0e" },
        { name: "FLIGHT MODE", enabled: true, text: "   ACRO   " },
        { name: "RSSI", enabled: true, text: "\x7b  90" },
        {
          name: "STOPWATCH",
          enabled: true,
          text: options ? "\x9c01:20" : "01:20",
        },
        {
          name: "SYSTEM STATUS",
          enabled: true,
          text: "     **FAILSAFE**     ",
        },
        { name: "THROTTLE", enabled: true, text: "\x04  50" },
        { name: "VTX CHANNEL", enabled: true, text: "R:7:1" },
        { name: "CURRENT", enabled: true, text: "0.00\x9a" },
      );
      if (this.profile.profileVersionGt("0.2.2")) {
        elements.push({
          name: "CROSSHAIR",
          enabled: true,
          text: "\x72\x73\x74",
        });
      }
      if (this.profile.profileVersionGt("0.2.3")) {
        elements.push({
          name: "CURRENT DRAWN",
          enabled: true,
          text: "0.00\x07",
          ...(options && {
            options: [
              { label: "mAh", text: " 650\x07" },
              { label: "Wh", text: "9.50WH" },
            ],
          }),
        });
      }
      if (this.profile.profileVersionGt("0.2.6")) {
        elements.push({
          name: "WATTS",
          enabled: true,
          text: " 0.0\x57",
        });
      }
      elements.push(
        { name: "GPS SATS", enabled: true, text: "\x1e\x1f 12" },
        {
          name: "GPS SPEED",
          enabled: true,
          text: unit("\x70  45\x9e", "\x70  28\x9d"),
        },
      );
      elements.push({
        name: "INCLINOMETER",
        enabled: true,
        text: options ? "\x14  12\x15  18" : "R 12P 18",
      });
      if (this.profile.profileVersionGt("0.2.7")) {
        elements.push({
          name: "CRSF TX POWER",
          enabled: true,
          text: "\x01250MW",
        });
      }
      elements.push(
        {
          name: "ALTITUDE",
          enabled: true,
          text: unit("\x7f 12.3\x0c", "\x7f   40\x0f"),
        },
        {
          name: "GPS HOME",
          enabled: true,
          text: unit("\x05 42.0\x0c", "\x05  138\x0f"),
        },
      );
      if (this.profile.profileVersionGt("0.2.7")) {
        elements.push(
          {
            name: "VARIO",
            enabled: true,
            text: unit("\x75  1.2\x9f", "\x75  3.9\x99"),
          },
          {
            name: "AIRSPEED",
            enabled: this.info.is_wing,
            text: unit("\x70A 54\x9e", "\x70A 34\x9d"),
            options: [
              {
                label: "Flown airspeed",
                text: unit("\x70A 54\x9e", "\x70A 34\x9d"),
              },
              {
                label: "Pitot sensor",
                text: unit("\x70P 52\x9e", "\x70P 32\x9d"),
              },
            ],
          },
          {
            name: "WIND",
            enabled: this.info.is_wing,
            text: unit("\x60  18\x9e", "\x60  11\x9d"),
          },
          { name: "RSSI DBM", enabled: true, text: "\x01 98" },
          { name: "SNR", enabled: true, text: "\x01 -7" },
          {
            name: "HORIZON",
            enabled: true,
            ...horizonPreview(this.is_hd, false),
            options: [
              { label: "Horizon", ...horizonPreview(this.is_hd, false) },
              {
                label: "Horizon with sidebars",
                ...horizonPreview(this.is_hd, true, false),
              },
              {
                label: "Pitch steps",
                ...horizonPreview(this.is_hd, false, true),
              },
              {
                label: "Pitch steps with sidebars",
                ...horizonPreview(this.is_hd, true, true),
              },
            ],
          },
          {
            name: "HEADING",
            enabled: true,
            text: "\x64087",
            options: [
              { label: "Degrees", text: "\x64087" },
              {
                label: "Compass bar",
                text: "\x18\x1d\x1c\x1d\x1a\x1d\x1c\x1d\x19",
              },
            ],
          },
          {
            name: "DISTANCE FLOWN",
            enabled: true,
            text: unit("\x71  4.2\x7d", "\x71  2.6\x7e"),
          },
          {
            name: "EFFICIENCY",
            enabled: true,
            text: unit(" 310\x07/\x7d", " 499\x07/\x7e"),
          },
          {
            name: "GPS COORDINATES",
            enabled: true,
            text: COORDINATES_ROWS,
            options: [
              { label: "Two rows", text: COORDINATES_ROWS },
              {
                label: "One line",
                text: COORDINATES_ROWS.replace("\n", " "),
              },
            ],
          },
        );
      }
      return elements;
    },
    elements() {
      return this.currentProfile.elements
        .filter((el, i) => {
          return this.elementOptions[i];
        })
        .map((el, i) => {
          const element = this.elementOptions[i];
          const option = OSD.elementDecode(el, "option");
          return {
            index: i,
            ...element,
            text: element.options?.[option]?.text ?? element.text,
            origin: element.options?.[option]?.origin ??
              element.origin ?? { x: 0, y: 0 },
            option,
            active: OSD.elementDecode(el, "active"),
            invert: OSD.elementDecode(el, "invert"),
            pos: {
              x: OSD.elementDecode(el, this.is_hd ? "pos_hd_x" : "pos_sd_x"),
              y: OSD.elementDecode(el, this.is_hd ? "pos_hd_y" : "pos_sd_y"),
            } as Coord2D,
            value: el,
          };
        });
    },
    elementColumns() {
      const enabled = this.elements.filter((el) => el.enabled);
      const middle = Math.ceil(enabled.length / 2);
      return [enabled.slice(0, middle), enabled.slice(middle)];
    },
    callsign: {
      set(val) {
        let str = val.toUpperCase();
        for (let i = val.length; i < 36; i++) {
          str += "\0";
        }
        this.profile.osd.profiles[this.osdProfile].callsign = str;
      },
      get() {
        return this.profile.osd.profiles[this.osdProfile].callsign.replace(
          /\0/g,
          "",
        );
      },
    },
    previewStyle() {
      const ratio = this.canvasWidth / this.canvasHeight;
      return {
        aspectRatio: `${this.canvasWidth} / ${this.canvasHeight}`,
        maxWidth: `min(100%, calc(min(45dvh, 420px) * ${ratio}))`,
      };
    },
  },
  watch: {
    "osd.screen": {
      immediate: true,
      handler(screen) {
        // remember the camera or goggles the board sees for when it does not
        if (screen.connected && screen.cols) {
          this.store_canvas(screen.cols, screen.rows);
        }
      },
    },
    elements() {
      this.draw_canvas();
    },
    drag() {
      this.draw_canvas();
    },
    showDjiGuides(value: boolean) {
      try {
        localStorage.setItem(DJI_GUIDES_KEY, JSON.stringify(value));
      } catch {
        // storage unavailable, keep the in-memory value
      }
      this.draw_canvas();
    },
    canvasWidth() {
      this.$nextTick(() => {
        this.draw_canvas();
      });
    },
    canvasHeight() {
      this.$nextTick(() => {
        this.draw_canvas();
      });
    },
    "osd.font_bitmap"() {
      this.$nextTick(() => {
        this.draw_canvas();
      });
    },
  },
  mounted() {
    Promise.resolve(this.osd.update_screen())
      .then(() => {
        // Without a MAX7456 there is no board font to read, analog
        // DisplayPort included, so preview with the bundled one.
        if (this.profile.serial.digital_vtx > 0) {
          return this.osd.fetch_hd_osd_font();
        }
      })
      .then((_) => this.draw_canvas());
  },
  methods: {
    store_canvas(cols: number, rows: number) {
      const canvas = this.profile.osd.canvas;
      if (!canvas || (canvas.cols == cols && canvas.rows == rows)) return;
      this.profile.osd = { ...this.profile.osd, canvas: { cols, rows } };
    },
    elementLabel(name: string) {
      const label = name
        .toLowerCase()
        .replace(/\b(rssi|gps|crsf|vtx|osd|snr|tx)\b/g, (acronym) =>
          acronym.toUpperCase(),
        )
        .replace(/\bdbm\b/g, "dBm");
      return label.charAt(0).toUpperCase() + label.slice(1);
    },
    translateMouse(evt: MouseEvent): Coord2D {
      return {
        x:
          evt.offsetX *
          (this.canvasWidth / this.canvas.clientWidth / this.canvasScale),
        y:
          evt.offsetY *
          (this.canvasHeight / this.canvas.clientHeight / this.canvasScale),
      };
    },
    translateElemement(coord: Coord2D): Coord2D {
      if (!this.is_hd && this.preview == "NTSC") {
        if (coord.y > 12) {
          coord.y -= 2;
        }
      }
      return {
        x: coord.x * OSD.CHAR_WIDTH,
        // simulate almost cut-off 0-th line
        y: OSD.CHAR_HEIGHT - 2 + (coord.y - 1) * OSD.CHAR_HEIGHT,
      };
    },
    // The dragged element's position, keeping the grabbed point under the mouse.
    dragPosition(mouse: Coord2D): Coord2D {
      return {
        x: Math.min(
          Math.max(
            Math.floor((mouse.x - this.drag.colOffset) / OSD.CHAR_WIDTH),
            0,
          ),
          this.limits.width - 1,
        ),
        y: Math.min(
          Math.max(
            Math.floor(mouse.y / OSD.CHAR_HEIGHT) - this.drag.rowOffset,
            0,
          ),
          this.limits.height - 1,
        ),
      };
    },
    drag_start(evt: MouseEvent) {
      evt.preventDefault();
      evt.stopPropagation();

      const mouse = this.translateMouse(evt);

      const el = this.findElement(mouse);
      if (el != null) {
        this.selectedIndex = el.index;
        this.drag = {
          element: el.index,
          colOffset: mouse.x - el.pos.x * OSD.CHAR_WIDTH,
          rowOffset: Math.floor(mouse.y / OSD.CHAR_HEIGHT) - el.pos.y,
          coord: { ...el.pos },
        };
        this.canvas.style.cursor = "grab";
      }
    },
    drag_move(evt: MouseEvent) {
      evt.preventDefault();
      evt.stopPropagation();

      const mouse = this.translateMouse(evt);
      if (this.drag.element == -1) {
        const el = this.findElement(mouse);
        this.canvas.style.cursor = el != null ? "pointer" : "initial";
        return;
      }

      this.drag = {
        ...this.drag,
        coord: this.dragPosition(mouse),
      };
    },
    drag_drop(evt: MouseEvent) {
      evt.preventDefault();
      evt.stopPropagation();

      const mouse = this.translateMouse(evt);
      if (this.drag.element == -1) {
        return;
      }

      const coord = this.dragPosition(mouse);
      this.osd_set(
        this.drag.element,
        this.is_hd ? "pos_hd_x" : "pos_sd_x",
        coord.x,
      );
      this.osd_set(
        this.drag.element,
        this.is_hd ? "pos_hd_y" : "pos_sd_y",
        coord.y,
      );
      this.canvas.style.cursor = "initial";
      this.drag = {
        element: -1,
        colOffset: 0,
        rowOffset: 0,
        coord: { x: 0, y: 0 } as Coord2D,
      };
    },
    setPosition(axis: "x" | "y", event: Event) {
      const value = (event.target as HTMLInputElement).valueAsNumber;
      if (!Number.isFinite(value)) return;
      const max = (axis === "x" ? this.limits.width : this.limits.height) - 1;
      this.osd_set(
        this.selectedIndex,
        `pos_${this.is_hd ? "hd" : "sd"}_${axis}`,
        Math.max(0, Math.min(max, Math.round(value))),
      );
    },
    osd_set(i, attr, val) {
      const elements = this.currentProfile.elements;

      const copy: any[] = [...elements];
      copy[i] = OSD.elementEncode(elements[i], attr, val);

      this.profile.osd.profiles[this.osdProfile] = {
        ...this.profile.osd.profiles[this.osdProfile],
        elements: copy,
      };
    },
    draw_canvas_text(
      ctx: CanvasRenderingContext2D,
      coord: Coord2D,
      text: string,
      inverted: boolean,
    ) {
      const lines = text.split("\n");
      let length = 0;
      for (const [row, line] of lines.entries()) {
        length = Math.max(
          length,
          this.draw_canvas_line(ctx, coord, row, line, inverted),
        );
      }

      // Element outline on the always-dark OSD canvas.
      ctx.strokeStyle = "#526563";
      ctx.lineWidth = 1;
      roundRect(
        ctx,
        coord.x + 0.5,
        coord.y + 0.5,
        length * OSD.CHAR_WIDTH,
        lines.length * OSD.CHAR_HEIGHT,
        1.5,
      );
      ctx.stroke();
    },
    // Draw one row of an element and return its length. Spaces are left
    // undrawn so a multi-row element does not cover the elements under it.
    draw_canvas_line(
      ctx: CanvasRenderingContext2D,
      coord: Coord2D,
      row: number,
      text: string,
      inverted: boolean,
    ): number {
      let length = 0;
      for (let i = 0; i < text.length; i++) {
        const char = text.charCodeAt(i);
        if (char == 0) {
          break;
        }

        const charX = OSD.pixelsWidth(Math.floor(char % 16));
        const charY = OSD.pixelsHeight(Math.floor(char / 16));

        let bitmap: any = undefined;
        if (this.is_hd) {
          bitmap = this.osd.font_bitmap;
        } else {
          // the bundled font has no inverted variant
          bitmap = inverted
            ? (this.osd.font_bitmap_inverted ?? this.osd.font_bitmap)
            : this.osd.font_bitmap;
        }

        if (bitmap && char != 0x20) {
          ctx.drawImage(
            bitmap,
            charX,
            charY,
            OSD.CHAR_WIDTH,
            OSD.CHAR_HEIGHT,
            coord.x + i * OSD.CHAR_WIDTH,
            coord.y + row * OSD.CHAR_HEIGHT,
            OSD.CHAR_WIDTH,
            OSD.CHAR_HEIGHT,
          );
        }

        length++;
      }
      return length;
    },
    // The canvas coordinate of an element's top left corner.
    elementCorner(el: { pos: Coord2D; origin: Coord2D }, pos = el.pos) {
      return this.translateElemement({
        x: pos.x - el.origin.x,
        y: pos.y - el.origin.y,
      });
    },
    draw_dji_guides(ctx: CanvasRenderingContext2D) {
      const width = this.screen.width * OSD.CHAR_WIDTH;
      const height = this.screen.height * OSD.CHAR_HEIGHT;

      ctx.save();
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.font = "8px sans-serif";
      ctx.textBaseline = "top";
      for (const area of DJI_GUIDE_AREAS) {
        const x = Math.round(area.x * width) + 0.5;
        const y = Math.round(area.y * height) + 0.5;
        const w = Math.round(area.w * width) - 1;
        const h = Math.round(area.h * height) - 1;
        ctx.fillStyle = "rgba(168, 85, 247, 0.15)";
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = "rgba(168, 85, 247, 0.8)";
        ctx.strokeRect(x, y, w, h);
        ctx.fillStyle = "rgba(168, 85, 247, 0.9)";
        ctx.fillText("DJI", x + 3, y + 3);
      }
      ctx.restore();
    },
    draw_canvas() {
      const ctx = this.canvas.getContext("2d");
      if (!ctx) {
        return;
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.setTransform(this.canvasScale, 0, 0, this.canvasScale, 0, 0);
      ctx.imageSmoothingEnabled = false;

      if (this.is_hd && this.showDjiGuides) {
        this.draw_dji_guides(ctx);
      }

      for (const [index, el] of this.elements.entries()) {
        if (!el.enabled || !el.active) {
          continue;
        }

        let pos = { ...el.pos };
        if (index == this.drag.element) {
          pos = { ...this.drag.coord };
        }

        this.draw_canvas_text(
          ctx,
          this.elementCorner(el, pos),
          el.text,
          el.invert == 1,
        );
      }
    },
    findElement(mouse: Coord2D) {
      for (const el of this.elements) {
        if (!el.enabled || !el.active) {
          continue;
        }

        const coord = this.elementCorner(el);
        const lines = el.text.split("\n");
        if (
          mouse.y < coord.y ||
          mouse.y > coord.y + lines.length * OSD.CHAR_HEIGHT
        ) {
          continue;
        }

        const length = Math.max(
          ...lines.map((line) => {
            const end = line.indexOf("\0");
            return end == -1 ? line.length : end;
          }),
        );
        if (mouse.x < coord.x || mouse.x > coord.x + length * OSD.CHAR_WIDTH) {
          continue;
        }

        return el;
      }

      return null;
    },
  },
});
</script>

<style scoped>
.osd-canvas {
  display: block;
  width: 100%;
  height: 100%;
  margin-inline: auto;
  background: #101a1c;
  border: 1px solid var(--ui-line);
  border-radius: 4px;
}
.osd-preview {
  width: 100%;
  margin-inline: auto;
}
</style>
