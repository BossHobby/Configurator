import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COORD_SCALE,
  MULTI_VERTICAL_RATES,
  MissionEndAction,
  SPEED_SCALE,
  WING_VERTICAL_RATES,
  WaypointType,
  missionLegs,
  missionPath,
  missionRoute,
  pathAltitude,
  pathReach,
} from "../src/store/util/mission.ts";
import {
  PILOT_HEIGHT,
  Terrain,
  landingIssues,
  legSight,
  slopePoints,
  sightAltitude,
  sightPoints,
  decodeTerrarium,
  lowestClearance,
  sampleRoute,
  terrainProfile,
  worldPixel,
} from "../src/store/util/terrain.ts";

const at = (lat, lon) => ({
  lat: Math.round(lat * COORD_SCALE),
  lon: Math.round(lon * COORD_SCALE),
});
// Speeds in m/s, stored as the firmware's 0.1 m/s.
const wp = (lat, lon, alt = 30, speed = 0, hold = 0) => ({
  ...at(lat, lon),
  alt,
  speed: Math.round(speed / SPEED_SCALE),
  type: WaypointType.Stop,
  hold,
});

test("terrarium pixels decode to metres", () => {
  // 32768 + 512.5 = 128 * 256 + 2 * 256 + 0 + 128 / 256
  assert.deepEqual(
    [...decodeTerrarium([130, 0, 128, 255, 128, 0, 0, 255])],
    [512.5, 0],
  );
});

test("world pixels follow web mercator", () => {
  const size = 256 * 2 ** 13;
  const origin = worldPixel(at(0, 0));
  assert.equal(origin.x, size / 2);
  assert.ok(Math.abs(origin.y - size / 2) < 1e-6);
  assert.ok(worldPixel(at(48, 11)).y < size / 2);
});

test("elevation interpolates across tile edges", async () => {
  // Every pixel holds its world x, so bilinear sampling returns the sampled x
  // exactly, also on the seam between two tiles.
  const loaded = [];
  const terrain = new Terrain(async (z, x, y) => {
    loaded.push(`${x}/${y}`);
    const tile = new Float32Array(256 * 256);
    for (let i = 0; i < tile.length; i++) tile[i] = x * 256 + (i % 256);
    return tile;
  });
  const p = at(48, 11);
  assert.ok(Number.isNaN(terrain.elevation(p)));
  const { x } = worldPixel(p);
  const seam = { lat: p.lat, lon: p.lon };
  // Move onto the seam: the last pixel centre of the tile, plus a quarter.
  const target = (Math.floor(x / 256) + 1) * 256 - 0.25;
  seam.lon = Math.round(((target / (256 * 2 ** 13)) * 360 - 180) * COORD_SCALE);
  await terrain.load([p, seam]);
  assert.ok(Math.abs(terrain.elevation(p) - (x - 0.5)) < 1e-3);
  const sx = worldPixel(seam).x;
  assert.ok(Math.floor(sx - 0.5) % 256 == 255, "sample straddles the seam");
  assert.ok(Math.abs(terrain.elevation(seam) - (sx - 0.5)) < 1e-2);
  await terrain.load([p, seam]);
  assert.equal(new Set(loaded).size, loaded.length, "tiles load once");
});

test("failed tiles are retried", async () => {
  let fail = true;
  const terrain = new Terrain(async () => {
    if (fail) throw new Error("offline");
    return new Float32Array(256 * 256).fill(7);
  });
  await assert.rejects(terrain.load([at(48, 11)]));
  fail = false;
  await terrain.load([at(48, 11)]);
  assert.equal(terrain.elevation(at(48, 11)), 7);
});

test("route samples include every vertex at their distance", () => {
  const route = [at(48, 11), at(48.001, 11), at(48.001, 11.002)];
  const samples = sampleRoute(route, 25);
  assert.deepEqual(samples[0].point, route[0]);
  assert.deepEqual(samples[samples.length - 1].point, route[2]);
  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i].d - samples[i - 1].d <= 25 + 1e-6);
  }
});

const rates = (mission, home, r, rth = 0) =>
  missionPath(mission, home, missionLegs(mission, home, 10), r, rth);

test("legs climb in place only to start the mission, then evenly", () => {
  const home = at(48, 11);
  const mission = {
    end_action: MissionEndAction.Hold,
    waypoints: [
      wp(48.001, 11, 50, 10),
      wp(48.002, 11, 30, 10),
      wp(48.003, 11, 50, 10),
    ],
  };
  for (const r of [MULTI_VERTICAL_RATES, WING_VERTICAL_RATES]) {
    const path = rates(mission, home, r);
    assert.deepEqual(path.slice(0, 2), [
      { d: 0, alt: 0, index: undefined },
      { d: 0, alt: 50 },
    ]);
    // 20 m over 111 m at 10 m/s needs 1.8 m/s, spread over the whole leg.
    assert.deepEqual(
      path.slice(2).map((v) => [v.alt, v.index]),
      [
        [50, 0],
        [30, 1],
        [50, 2],
      ],
    );
    const first = path[2].d;
    const second = path[3].d;
    assert.ok(Math.abs(pathAltitude(path, (first + second) / 2) - 40) < 1e-6);
    assert.equal(pathAltitude(path, 0), 0);
    assert.equal(pathAltitude(path, first / 2), 50);
  }
});

test("a leg too steep arrives short and catches up on the next", () => {
  const mission = {
    end_action: MissionEndAction.Hold,
    waypoints: [
      wp(48, 11, 30, 10),
      wp(48.001, 11, 130, 10),
      wp(48.002, 11, 130, 10),
    ],
  };
  for (const r of [MULTI_VERTICAL_RATES, WING_VERTICAL_RATES]) {
    const path = rates(mission, undefined, r);
    const mid = path.find((v) => v.index == 1);
    // 111 m at 10 m/s climbs 22 m at 2 m/s, or 33 m at 3 m/s.
    assert.ok(Math.abs(mid.alt - (30 + (r.climb * mid.d) / 10)) < 1e-6);
    assert.equal(
      path.filter((v) => v.d == mid.d).length,
      1,
      "no climb or circle at the waypoint",
    );
    // The last waypoint is held at its altitude.
    const last = path[path.length - 1];
    assert.equal(last.index, 2);
    assert.equal(last.alt, 130);
    assert.ok(path[path.length - 2].alt < 130);
  }
});

test("a hold catches up toward the waypoint altitude", () => {
  const mission = {
    end_action: MissionEndAction.Hold,
    waypoints: [
      wp(48, 11, 30, 10),
      wp(48.001, 11, 130, 10, 5),
      wp(48.002, 11, 130, 10),
    ],
  };
  const path = rates(mission, undefined, MULTI_VERTICAL_RATES);
  const mid = path.find((v) => v.index == 1);
  const before = path[path.indexOf(mid) - 1];
  assert.equal(before.d, mid.d);
  // Hovering 5 s climbs 10 m at 2 m/s.
  assert.ok(Math.abs(mid.alt - before.alt - 10) < 1e-6);
});

test("wings climb on the way home, multirotors before", () => {
  const home = at(48, 11);
  const mission = {
    end_action: MissionEndAction.RTH,
    waypoints: [wp(48.001, 11, 30, 10)],
  };
  const path = rates(mission, home, WING_VERTICAL_RATES, 20);
  const at1 = path.find((v) => v.index == 0).d;
  // 20 m at 3 m/s while flying 10 m/s takes about 67 m.
  assert.deepEqual(path.slice(-2), [
    { d: at1 + 200 / 3, alt: 50 },
    { d: path[path.length - 1].d, alt: 50 },
  ]);
});

test("rth climbs by the rth altitude in place and flies home", () => {
  const home = at(48, 11);
  const mission = {
    end_action: MissionEndAction.RTH,
    waypoints: [wp(48.001, 11, 30, 10)],
  };
  assert.equal(missionRoute(mission, home).length, 3);
  const path = rates(mission, home, MULTI_VERTICAL_RATES, 20);
  const at1 = path.find((v) => v.index == 0).d;
  assert.deepEqual(path.slice(-2), [
    { d: at1, alt: 50 },
    { d: path[path.length - 1].d, alt: 50 },
  ]);
});

test("path reach interpolates along a slope", () => {
  const path = [
    { d: 0, alt: 0 },
    { d: 100, alt: 40 },
  ];
  assert.equal(pathReach(path, 10), 25);
  assert.equal(pathReach(path, 50), Infinity);
  assert.equal(
    pathReach(
      [
        { d: 0, alt: 0 },
        { d: 0, alt: 40 },
      ],
      10,
    ),
    0,
  );
});

test("clearance skips the takeoff and finds the lowest point", () => {
  const path = [
    { d: 0, alt: 0 },
    { d: 0, alt: 40 },
    { d: 300, alt: 40, index: 0 },
  ];
  const ground = [0, 100, 200, 300].map((d) => ({
    d,
    elevation: 500 + (d == 200 ? 30 : 0),
  }));
  const profile = terrainProfile(ground, 500, path);
  assert.deepEqual(profile[2], { d: 200, ground: 30, flight: 40 });
  assert.deepEqual(lowestClearance(profile, 0, 300, 0), {
    d: 200,
    clearance: 10,
  });
  assert.equal(lowestClearance(profile, 0, 100, 100), undefined);
});

test("line of sight clears ridges and the earth's curve", async () => {
  const pilot = at(48, 11);
  const target = at(48, 11.054); // 4 km east
  const middle = worldPixel(at(48, 11.027)).x;
  // A 100 m ridge three pixels wide halfway, on flat ground at sea level.
  const terrain = (ridge) =>
    new Terrain(async (z, x) => {
      const tile = new Float32Array(256 * 256);
      for (let i = 0; i < tile.length; i++) {
        const px = x * 256 + (i % 256);
        tile[i] = ridge && Math.abs(px - Math.floor(middle)) <= 1 ? 100 : 0;
      }
      return tile;
    });
  const eye = PILOT_HEIGHT;

  const flat = terrain(false);
  await flat.load(sightPoints(pilot, [target]));
  // Over flat ground 4 km off, the earth's curve hides nothing above it.
  const open = sightAltitude(flat, pilot, eye, target);
  assert.ok(open < 1, `flat: ${open}`);

  const hill = terrain(true);
  await hill.load(sightPoints(pilot, [target]));
  // Seen over a 100 m ridge halfway, the craft needs about twice its height.
  const ridge = sightAltitude(hill, pilot, eye, target);
  assert.ok(ridge > 195 && ridge < 205, `ridge: ${ridge}`);
});

test("legs report how far they fly out of sight", () => {
  const samples = [
    { d: 0, need: 50, flight: 0 }, // the climb out is not checked
    { d: 100, need: 50, flight: 30 },
    { d: 150, need: 60, flight: 30 },
    { d: 200, need: 10, flight: 30 },
    { d: 300, need: 10, flight: 30 },
  ];
  assert.deepEqual(
    legSight(samples, [{ distance: 250 }, { distance: 50 }], 10),
    [{ blocked: 50, need: 60 }, undefined],
  );
});

test("landings in the sea, on slopes or off the ground are warned about", async () => {
  // Ground rising eastward by `rise` meters a pixel, from `base`.
  const ground = (base, rise) =>
    new Terrain(async (z, x) => {
      const tile = new Float32Array(256 * 256);
      for (let i = 0; i < tile.length; i++)
        tile[i] = base + rise * (x * 256 + (i % 256));
      return tile;
    });
  const spot = at(48, 11);
  const land = (alt) => [
    { ...spot, alt: 30, speed: 0, type: WaypointType.Takeoff, hold: 0, arc: 0 },
    { ...spot, alt, speed: 0, type: WaypointType.Land, hold: 0, arc: 0 },
  ];
  const issues = async (terrain, alt, launch) => {
    await terrain.load([spot, ...slopePoints(spot)]);
    return landingIssues(terrain, land(alt), launch).map((i) => i.msg);
  };

  assert.deepEqual(await issues(ground(0, 0), 0, 0), ["#2 lands in the sea."]);
  assert.deepEqual(await issues(ground(100, 0), 0, 100), []);
  assert.match(
    (await issues(ground(100, 0), -30, 100))[0],
    /30 m below the terrain/,
  );
  assert.match(
    (await issues(ground(100, 0), 20, 100))[0],
    /20 m above the terrain/,
  );
  // About 12.8 m a pixel here: 5 m a pixel is a slope of about 21 degrees.
  const flat = 100 - 5 * worldPixel(spot).x;
  assert.match((await issues(ground(flat, 5), 0, 100))[0], /sloping about 21/);
});
