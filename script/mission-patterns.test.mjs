import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import {
  COORD_SCALE,
  MISSION_DEFAULT_LIMITS,
  WaypointType,
  bearing,
  distance,
  legDistance,
  legRadius,
} from "../src/store/util/mission.ts";
import {
  orbit,
  racetrack,
  survey,
} from "../src/store/util/mission-patterns.ts";
import { editWaypoints } from "../src/store/util/mission-plan.ts";
import { decodePng } from "../src/store/util/png.ts";

const at = (lat, lon) => ({
  lat: Math.round(lat * COORD_SCALE),
  lon: Math.round(lon * COORD_SCALE),
});
const center = at(47.7, 12.7);
const near = (a, b, tol = 1) => assert.ok(distance(a, b) < tol);

test("an orbit flies arcs round its center and closes each lap", () => {
  const points = orbit(center, 80, 2, true, 90, 330);
  // Start plus two half circles a lap.
  assert.equal(points.length, 5);
  assert.equal(bearing(center, points[0].point), 90);
  assert.deepEqual(
    points.map((p) => p.arc),
    [0, 180, 180, 180, 180],
  );
  for (const p of points)
    assert.ok(Math.abs(distance(center, p.point) - 80) < 1);
  near(points[0].point, points[4].point);
  const length = points
    .slice(1)
    .reduce(
      (sum, p, i) => sum + legDistance(points[i].point, p.point, p.arc),
      0,
    );
  assert.ok(Math.abs(length - 4 * Math.PI * 80) < 2);
});

test("an orbit without arcs flies chords, counterclockwise when asked", () => {
  const points = orbit(center, 80, 1, false, 0, 0);
  assert.equal(points.length, 13);
  assert.ok(points.every((p) => p.arc == 0));
  // Counterclockwise from north goes west first.
  assert.equal(bearing(center, points[1].point), 330);
  near(points[0].point, points[12].point);
});

test("a racetrack turns its half circles toward its center", () => {
  const points = racetrack(center, 200, 50, 45, 1, true, 330);
  assert.deepEqual(
    points.map((p) => p.arc),
    [0, 0, 180, 0, 180],
  );
  // Outbound along the heading, to the left of the center when clockwise.
  assert.equal(bearing(points[0].point, points[1].point), 45);
  assert.ok(Math.abs(distance(points[0].point, points[1].point) - 200) < 1);
  // Behind the center and to its left: 225 + atan(50 / 100).
  assert.equal(bearing(center, points[0].point), 252);
  assert.ok(
    Math.abs(legRadius(points[1].point, points[2].point, 180) - 50) < 1,
  );
  assert.equal(bearing(points[2].point, points[3].point), 225);
  near(points[0].point, points[4].point);
});

test("a survey covers its polygon back and forth from the nearest corner", () => {
  // 400 m east-west by 200 m north-south.
  const sw = at(47.7, 12.7);
  const ne = at(
    47.7 + 200 / 111195,
    12.7 + 400 / (111195 * Math.cos((47.7 * Math.PI) / 180)),
  );
  const polygon = [
    sw,
    { lat: ne.lat, lon: sw.lon },
    ne,
    { lat: sw.lat, lon: ne.lon },
  ];
  const points = survey(polygon, 40, 90, sw).map((p) => p.point);
  assert.equal(points.length, 10);
  // Starts at the southwest corner, half a spacing in, flying east.
  assert.ok(Math.abs(distance(sw, points[0]) - 20) < 1);
  assert.equal(bearing(points[0], points[1]), 90);
  assert.equal(bearing(points[2], points[3]), 270);
  assert.ok(Math.abs(distance(points[0], points[1]) - 400) < 2);
  assert.ok(Math.abs(distance(points[1], points[2]) - 40) < 1);
  // From the far corner, it starts there instead.
  const back = survey(polygon, 40, 90, ne).map((p) => p.point);
  assert.ok(Math.abs(distance(ne, back[0]) - 20) < 1);
});

// A PNG of the rows, each written with its own filter.
function png(width, channels, rows, filters) {
  const stride = width * channels;
  const raw = [];
  rows.forEach((row, y) => {
    const up = rows[y - 1];
    const f = filters[y];
    raw.push(f);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0;
      const b = up ? up[x] : 0;
      const c = up && x >= channels ? up[x - channels] : 0;
      const p = a + b - c;
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      const predict = [0, a, b, (a + b) >> 1, paeth][f];
      raw.push((row[x] - predict) & 0xff);
    }
  });
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "ascii");
    data.copy(out, 8);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(rows.length, 4);
  ihdr[8] = 8;
  ihdr[9] = channels == 3 ? 2 : 6;
  const idat = deflateSync(Buffer.from(raw));
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", ihdr),
      // Split image data, as encoders may write it.
      chunk("IDAT", idat.subarray(0, 5)),
      chunk("IDAT", idat.subarray(5)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

test("PNG rows decode through every filter", async () => {
  const width = 4;
  const rows = Array.from({ length: 5 }, (_, y) =>
    Array.from(
      { length: width * 3 },
      (_, x) => (x * 37 + y * 91 + x * y * 13) & 0xff,
    ),
  );
  const image = await decodePng(png(width, 3, rows, [0, 1, 2, 3, 4]));
  assert.equal(image.width, width);
  assert.equal(image.height, 5);
  rows.forEach((row, y) =>
    row.forEach((v, x) => {
      const i = (y * width + Math.floor(x / 3)) * 4 + (x % 3);
      assert.equal(image.rgba[i], v);
    }),
  );
  assert.equal(image.rgba[3], 255);

  const rgba = [[1, 2, 3, 4, 250, 251, 252, 253]];
  assert.deepEqual([...(await decodePng(png(2, 4, rgba, [4]))).rgba], rgba[0]);
});

const limits = MISSION_DEFAULT_LIMITS;
const home = at(47.7, 12.7);

test("steps place waypoints from home, the previous one or a number", () => {
  const wps = editWaypoints(
    [
      { distance: 100, bearing: 90, alt: 40, type: "takeoff" },
      { north: 200 },
      { distance: 50, bearing: 180, from: 1, speed: 5, type: "stop", hold: 10 },
      { lat: 47.701, lon: 12.701, arc: 90 },
      { from: "home", type: "land" },
    ],
    [],
    limits,
    home,
  );
  assert.equal(wps.length, 5);
  assert.ok(Math.abs(distance(home, wps[0]) - 100) < 1);
  assert.equal(bearing(home, wps[0]), 90);
  assert.equal(wps[0].type, WaypointType.Takeoff);
  // Copies the altitude it follows.
  assert.equal(wps[1].alt, 40);
  assert.ok(Math.abs(distance(wps[0], wps[1]) - 200) < 1);
  assert.equal(bearing(wps[0], wps[1]), 0);
  assert.ok(Math.abs(distance(wps[0], wps[2]) - 50) < 1);
  assert.equal(wps[2].speed, 50);
  assert.equal(wps[2].hold, 10);
  assert.deepEqual(wps[3], {
    ...at(47.701, 12.701),
    alt: 40,
    speed: 50,
    type: WaypointType.Pass,
    hold: 0,
    arc: 90,
  });
  // A landing sits on the ground at home.
  assert.deepEqual(
    [wps[4].lat, wps[4].lon, wps[4].alt],
    [home.lat, home.lon, 0],
  );
});

test("pattern steps append their waypoints to a base mission", () => {
  const base = [
    {
      ...at(47.701, 12.7),
      alt: 50,
      speed: 0,
      type: WaypointType.Pass,
      hold: 0,
      arc: 0,
    },
  ];
  const wps = editWaypoints(
    [
      { pattern: "orbit", radius: 80, from: 1 },
      { north: 100, from: "home" },
    ],
    base,
    limits,
    home,
  );
  assert.equal(wps.length, 1 + 3 + 1);
  assert.ok(Math.abs(distance(base[0], wps[1]) - 80) < 1);
  assert.equal(wps[2].arc, 180);
  assert.equal(wps[3].alt, 50);
});

test("steps with mistakes are refused with their number", () => {
  const plan =
    (steps, h = home) =>
    () =>
      editWaypoints(steps, [], limits, h);
  assert.throws(
    plan([{ north: 10 }, { altitude: 30 }]),
    /edit 2 \(add\): unknown field "altitude"/,
  );
  assert.throws(
    () => editWaypoints([{ north: 10 }], [], limits, undefined),
    /edit 1: no home/,
  );
  assert.throws(
    plan([{ distance: 10 }]),
    /edit 1: needs both distance and bearing/,
  );
  assert.throws(plan([{ lat: 47, lon: 12, north: 5 }]), /not several/);
  assert.throws(
    plan([{ north: 5, from: 3 }]),
    /there is no waypoint 3, the mission has 0/,
  );
  assert.throws(plan([{ alt: 30 }]), /edit 1: no position/);
  assert.throws(plan([{ pattern: "orbit" }]), /radius must be above 0/);
});

test("edits insert, move, change and remove waypoints by number", () => {
  const base = editWaypoints(
    [{ north: 100, alt: 40 }, { north: 100 }, { north: 100, arc: 90 }],
    [],
    limits,
    home,
  );
  const wps = editWaypoints(
    [
      // Before #2, placed from the waypoint before it.
      { at: 2, east: 50 },
      { op: "move", n: 1, north: 20 },
      { op: "set", n: [2, 3], alt: 70, type: "stop", hold: 5 },
      { op: "set", n: "all", speed: 4 },
      { op: "remove", n: 1 },
    ],
    base,
    limits,
    home,
  );
  assert.equal(wps.length, 3);
  // The inserted waypoint, 50 m east of #1 as it was, is first now.
  assert.equal(bearing(base[0], wps[0]), 90);
  assert.ok(Math.abs(distance(base[0], wps[0]) - 50) < 1);
  assert.equal(wps[0].alt, 70);
  assert.equal(wps[0].hold, 5);
  assert.equal(wps[1].lat, base[1].lat);
  assert.equal(wps[1].type, WaypointType.Stop);
  assert.ok(wps.every((wp) => wp.speed == 40));
  // The first waypoint has no leg to curve; the last keeps its arc.
  assert.equal(wps[0].arc, 0);
  assert.equal(wps[2].arc, 90);
  // The base is left as it was.
  assert.equal(base.length, 3);

  assert.deepEqual(editWaypoints([{ op: "clear" }], base, limits, home), []);
  assert.throws(
    () => editWaypoints([{ op: "move", n: 4, north: 5 }], base, limits, home),
    /edit 1: there is no waypoint 4, the mission has 3/,
  );
  assert.throws(
    () => editWaypoints([{ op: "remove", n: 1, alt: 5 }], base, limits, home),
    /edit 1 \(remove\): unknown field "alt"/,
  );
});
