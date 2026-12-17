"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");

require("../engine/warehouse-data.js");
require("../engine/budget-clock.js");
require("../engine/motion.js");

const D = WarehouseData;
const M = WarehouseMotion;

// Independent reference Dijkstra over the exact WarehouseMotion grid, inflated
// vehicle footprint mask, directional rules (including G-上坡 forbidWestbound),
// terrain speed factors, and turn costs.
const STEP = 0.25;
const COLS = 241;
const ROWS = 153;
const COUNT = COLS * ROWS;
const POSES = 4 * COUNT;
const MICROS = 1e6;
const DIRS = ["north", "east", "south", "west"];
const DIR_INDEX = {north: 0, east: 1, south: 2, west: 3};
const dirId = name => (Object.hasOwn(DIR_INDEX, name) ? DIR_INDEX[name] : -1);
const DX = [0, 1, 0, -1];
const DY = [-1, 0, 1, 0];

function cellXY(id) {
  return [(id % COLS) * STEP, Math.floor(id / COLS) * STEP];
}

function turnCount(fromDir, toDir) {
  const diff = Math.abs(fromDir - toDir);
  return Math.min(diff, 4 - diff);
}

class MinHeap {
  constructor() {
    this.items = [];
  }
  push(cost, node) {
    const arr = this.items;
    let i = arr.length;
    arr.push([cost, node]);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (arr[p][0] <= cost) break;
      arr[i] = arr[p];
      i = p;
    }
    arr[i] = [cost, node];
  }
  pop() {
    const arr = this.items;
    const top = arr[0];
    const last = arr.pop();
    if (arr.length > 0) {
      let i = 0;
      const n = arr.length;
      while (true) {
        const l = i * 2 + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && arr[r][0] < arr[l][0] ? r : l;
        if (last[0] <= arr[c][0]) break;
        arr[i] = arr[c];
        i = c;
      }
      arr[i] = last;
    }
    return top;
  }
  get size() {
    return this.items.length;
  }
}

// Precompute static geometric + directional graph independently of DStarLite.
const refLegalNext = new Int32Array(POSES).fill(-1);
const refStepWeight = new Float64Array(POSES);
for (let id = 0; id < COUNT; id++) {
  const col = id % COLS;
  const row = Math.floor(id / COLS);
  const p0 = cellXY(id);
  for (let dir = 0; dir < 4; dir++) {
    const nc = col + DX[dir];
    const nr = row + DY[dir];
    if (nc < 0 || nc >= COLS || nr < 0 || nr >= ROWS) continue;
    const nid = nc + nr * COLS;
    const p1 = cellXY(nid);
    if (!D.movementAllowed(p0, p1)) continue;
    refLegalNext[id * 4 + dir] = nid;
    const mid = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5];
    refStepWeight[id * 4 + dir] = STEP / M.terrainSpeed(mid, DIRS[dir]);
  }
}

const refBaseMasks = new Map();
function getRefBaseMask(type) {
  let mask = refBaseMasks.get(type);
  if (mask) return mask;
  mask = new Uint8Array(COUNT);
  const r = M.radius(type);
  for (let id = 0; id < COUNT; id++) {
    mask[id] = M.boxesClear([M.footprint(type, cellXY(id), "east", r)]) ? 1 : 0;
  }
  refBaseMasks.set(type, mask);
  return mask;
}

function getRefAllowed(type, extra = []) {
  const allowed = getRefBaseMask(type).slice();
  const r = M.radius(type);
  for (const box of extra) {
    const x0 = Math.max(0, Math.ceil((box[0] - r) / STEP));
    const x1 = Math.min(COLS - 1, Math.floor((box[2] + r) / STEP));
    const y0 = Math.max(0, Math.ceil((box[1] - r) / STEP));
    const y1 = Math.min(ROWS - 1, Math.floor((box[3] + r) / STEP));
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        allowed[x + y * COLS] = 0;
      }
    }
  }
  return allowed;
}

function refConnectorCost(path, startHeading, speed, turn90S, goalHeading = -1) {
  let heading = startHeading;
  let seconds = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const dirName = M.direction(a, b);
    const nextHeading = dirId(dirName);
    if (heading >= 0) seconds += turnCount(heading, nextHeading) * turn90S;
    const span = M.distance(a, b);
    const steps = Math.ceil(span / 0.55);
    for (let j = 0; j < steps; j++) {
      const mid = M.interpolate(a, b, (j + 0.5) / steps);
      seconds += (span / steps) / (speed * M.terrainSpeed(mid, dirName));
    }
    heading = nextHeading;
  }
  if (goalHeading >= 0 && heading >= 0) {
    seconds += turnCount(heading, goalHeading) * turn90S;
  }
  return {heading, costMicros: Math.ceil(seconds * MICROS)};
}

function refAnchors(point, type, allowed, extra, mode) {
  const x0 = Math.round(point[0] / STEP);
  const y0 = Math.round(point[1] / STEP);
  const r = M.radius(type);
  const out = [];
  for (let x = Math.max(0, x0 - 2); x <= Math.min(COLS - 1, x0 + 2); x++) {
    for (let y = Math.max(0, y0 - 2); y <= Math.min(ROWS - 1, y0 + 2); y++) {
      const id = x + y * COLS;
      if (!allowed[id]) continue;
      const to = cellXY(id);
      const bends = [[to[0], point[1]]];
      if (to[0] !== point[0] && to[1] !== point[1]) bends.push([point[0], to[1]]);
      for (const mid of bends) {
        const path = [point, mid, to].filter((p, i, arr) => !i || !M.same(p, arr[i - 1]));
        const travel = mode === "in" ? path.slice().reverse() : path;
        if (!travel.slice(1).every((pt, i) => D.movementAllowed(travel[i], pt))) continue;
        const swept = path.slice(1).map((p, i) =>
          M.union(M.footprint(type, p, "east", r), M.footprint(type, path[i], "east", r)));
        if (M.boxesClear(swept, extra)) out.push({id, path});
      }
    }
  }
  return out;
}

function referenceDijkstra(from, to, type, extra = [], options = {}) {
  if (M.same(from, to)) return {reachable: true, costS: 0};
  const profile = D.transportProfiles[type];
  const tow = D.towProfiles[type];
  const speed = options.speed ?? (profile ? D.movementSpeed(type, []) : tow.uncoupledMps);
  const turn90S = options.turn90S ?? (profile?.turn90S ?? tow.uncoupledTurn90S);
  const startHeading = dirId(options.heading);
  const goalHeading = dirId(options.goalHeading);

  const allowed = getRefAllowed(type, extra);
  const starts = refAnchors(from, type, allowed, extra, "out");
  const goals = refAnchors(to, type, allowed, extra, "in");
  if (!starts.length || !goals.length) return {reachable: false, costS: Infinity};

  const dist = new Float64Array(POSES).fill(Infinity);
  const heap = new MinHeap();
  for (const {id, path} of starts) {
    const edge = refConnectorCost(path, startHeading, speed, turn90S);
    if (edge.heading >= 0) {
      const pose = id * 4 + edge.heading;
      if (edge.costMicros < dist[pose]) {
        dist[pose] = edge.costMicros;
        heap.push(edge.costMicros, pose);
      }
    } else {
      for (let dir = 0; dir < 4; dir++) {
        const pose = id * 4 + dir;
        if (edge.costMicros < dist[pose]) {
          dist[pose] = edge.costMicros;
          heap.push(edge.costMicros, pose);
        }
      }
    }
  }

  const goalCost = new Map();
  for (const {id, path} of goals) {
    const rev = path.slice().reverse();
    for (let dir = 0; dir < 4; dir++) {
      const pose = id * 4 + dir;
      const edge = refConnectorCost(rev, dir, speed, turn90S, goalHeading);
      if (!goalCost.has(pose) || edge.costMicros < goalCost.get(pose)) {
        goalCost.set(pose, edge.costMicros);
      }
    }
  }

  const speedScale = MICROS / speed;
  const turnScale = MICROS * turn90S;
  let bestGoal = Infinity;

  while (heap.size > 0) {
    const [d, pose] = heap.pop();
    if (d !== dist[pose]) continue;
    if (d >= bestGoal) break;

    const gAdd = goalCost.get(pose);
    if (gAdd !== undefined && d + gAdd < bestGoal) {
      bestGoal = d + gAdd;
    }

    const cell = pose >> 2;
    const heading = pose & 3;
    for (let dir = 0; dir < 4; dir++) {
      const next = refLegalNext[cell * 4 + dir];
      if (next < 0 || !allowed[next]) continue;
      const stepMicros = Math.ceil(refStepWeight[cell * 4 + dir] * speedScale + turnCount(heading, dir) * turnScale);
      const nd = d + stepMicros;
      const nextPose = next * 4 + dir;
      if (nd < dist[nextPose]) {
        dist[nextPose] = nd;
        heap.push(nd, nextPose);
      }
    }
  }

  return Number.isFinite(bestGoal)
    ? {reachable: true, costS: bestGoal / MICROS}
    : {reachable: false, costS: Infinity};
}

// Verify geometric clearance, axis alignment, directional legality (no westbound
// ramp violation), and compute grid-model travel time of a returned polyline.
function verifyAndMeasurePath(path, from, to, type, extra, options) {
  assert(Array.isArray(path) && path.length >= 1, "Path must be a non-empty point array");
  assert(M.same(path[0], from), `Path start ${path[0]} differs from ${from}`);
  assert(M.same(path.at(-1), to), `Path end ${path.at(-1)} differs from ${to}`);

  const profile = D.transportProfiles[type];
  const tow = D.towProfiles[type];
  const speed = options.speed ?? (profile ? D.movementSpeed(type, []) : tow.uncoupledMps);
  const turn90S = options.turn90S ?? (profile?.turn90S ?? tow.uncoupledTurn90S);
  const r = M.radius(type);
  const speedScale = MICROS / speed;
  const turnScale = MICROS * turn90S;
  const ramp = D.terrains.find(t => t.id === "G-上坡");
  assert(ramp && ramp.forbidWestbound === true);

  let heading = dirId(options.heading);
  let totalMicros = 0;

  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const span = Math.hypot(dx, dy);
    if (span < M.EPS) continue;

    // Must be axis-aligned
    assert(Math.abs(dx) < M.EPS || Math.abs(dy) < M.EPS, `Non-axis-aligned segment ${a} -> ${b}`);
    // Legal direction check (no westbound ramp violation)
    assert(D.movementAllowed(a, b), `Prohibited direction segment ${a} -> ${b}`);
    if (dx < -M.EPS) {
      // Explicit ramp check: cannot enter G-上坡 heading west
      const yOverlap = Math.min(a[1], b[1]) < ramp.y + ramp.h - M.EPS && Math.max(a[1], b[1]) >= ramp.y - M.EPS;
      const xOverlap = Math.min(a[0], b[0]) < ramp.x + ramp.w - M.EPS && Math.max(a[0], b[0]) > ramp.x + M.EPS;
      assert(!(xOverlap && yOverlap), `Westbound violation across G-上坡 on ${a} -> ${b}`);
    }
    // Swept clearance check
    const swept = M.union(M.footprint(type, a, "east", r), M.footprint(type, b, "east", r));
    assert(M.boxesClear([swept], extra), `Swept footprint intersects obstacle/extra on ${a} -> ${b}`);

    const dirName = M.direction(a, b);
    const nextHeading = dirId(dirName);
    const turnMicros = heading >= 0 ? turnCount(heading, nextHeading) * turnScale : 0;

    // Step along 0.25m grid increments when segment endpoints are on-grid, else connector substeps
    const onGrid = Math.abs(a[0] / STEP - Math.round(a[0] / STEP)) < 1e-6 &&
      Math.abs(a[1] / STEP - Math.round(a[1] / STEP)) < 1e-6 &&
      Math.abs(b[0] / STEP - Math.round(b[0] / STEP)) < 1e-6 &&
      Math.abs(b[1] / STEP - Math.round(b[1] / STEP)) < 1e-6;
    if (onGrid) {
      const steps = Math.round(span / STEP);
      for (let k = 0; k < steps; k++) {
        const p0 = M.interpolate(a, b, k / steps);
        const p1 = M.interpolate(a, b, (k + 1) / steps);
        const mid = M.interpolate(p0, p1, 0.5);
        const w = STEP / M.terrainSpeed(mid, dirName);
        totalMicros += Math.ceil(w * speedScale + (k === 0 ? turnMicros : 0));
      }
    } else {
      const steps = Math.ceil(span / 0.55);
      let segS = heading >= 0 ? turnCount(heading, nextHeading) * turn90S : 0;
      for (let k = 0; k < steps; k++) {
        const mid = M.interpolate(a, b, (k + 0.5) / steps);
        segS += (span / steps) / (speed * M.terrainSpeed(mid, dirName));
      }
      totalMicros += Math.ceil(segS * MICROS);
    }
    heading = nextHeading;
  }

  const goalHeading = dirId(options.goalHeading);
  if (goalHeading >= 0 && heading >= 0) {
    totalMicros += Math.ceil(turnCount(heading, goalHeading) * turnScale);
  }
  return totalMicros / MICROS;
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let v = Math.imul(state ^ (state >>> 15), state | 1);
    v ^= v + Math.imul(v ^ (v >>> 7), v | 61);
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  };
}

function samplePassableGridPoints(type, count, rng) {
  const mask = getRefBaseMask(type);
  const valid = [];
  for (let id = 0; id < COUNT; id++) {
    if (mask[id]) valid.push(id);
  }
  const pts = [];
  for (let i = 0; i < count; i++) {
    const id = valid[Math.floor(rng() * valid.length)];
    pts.push(cellXY(id));
  }
  return pts;
}

test("D* Lite and dijkstra_dstar match independent reference Dijkstra across 36 seeded random pairs (S, M, L, towSmall, towLarge, ramp & slow zone)", () => {
  const rng = makeRng(20261217);
  const cases = [];

  // 1. Targeted ramp (G-上坡) & slow-zone (G-慢速地面) cases
  // Eastbound through G-上坡 (allowed, 0.5x speed)
  cases.push({from: [42.0, 10.75], to: [58.0, 10.75], type: "S", speed: 1.45, heading: "east", goalHeading: "east", label: "ramp-east-S"});
  cases.push({from: [42.0, 10.75], to: [58.0, 10.75], type: "L", speed: 0.72, heading: "south", goalHeading: "east", label: "ramp-east-L"});
  // Westbound from east of G-上坡 to west of G-上坡 (forbidWestbound -> must detour!)
  cases.push({from: [58.0, 10.75], to: [42.0, 10.75], type: "S", speed: 1.25, heading: "west", goalHeading: "west", label: "ramp-west-detour-S"});
  cases.push({from: [58.0, 10.75], to: [42.0, 10.75], type: "M", speed: 0.95, heading: "north", goalHeading: "west", label: "ramp-west-detour-M"});
  cases.push({from: [58.0, 10.75], to: [42.0, 10.75], type: "towSmall", speed: 0.55, heading: "west", goalHeading: undefined, label: "ramp-west-detour-towSmall"});
  // Through G-慢速地面 (x=3.6..20, y=21..24, 0.7x speed)
  cases.push({from: [1.75, 22.5], to: [29.75, 22.5], type: "M", speed: 1.1, heading: "east", goalHeading: "east", label: "slow-zone-M"});
  cases.push({from: [29.75, 22.5], to: [1.75, 22.5], type: "L", speed: 0.85, heading: "west", goalHeading: "west", label: "slow-zone-L"});

  // 2. 29 seeded random (start, goal, vehicleType, speed, heading) pairs across S, M, L, towSmall, towLarge
  const vehicleSpecs = [
    {type: "S", minSpeed: 0.95, maxSpeed: 1.45, n: 8},
    {type: "M", minSpeed: 0.78, maxSpeed: 1.20, n: 7},
    {type: "L", minSpeed: 0.60, maxSpeed: 0.95, n: 7},
    {type: "towSmall", minSpeed: 0.36, maxSpeed: 0.55, n: 4},
    {type: "towLarge", minSpeed: 0.28, maxSpeed: 0.45, n: 3}
  ];
  for (const spec of vehicleSpecs) {
    const pts = samplePassableGridPoints(spec.type, spec.n * 2, rng);
    for (let i = 0; i < spec.n; i++) {
      const speed = Number((spec.minSpeed + (spec.maxSpeed - spec.minSpeed) * rng()).toFixed(3));
      const heading = DIRS[Math.floor(rng() * 4)];
      const goalHeading = rng() < 0.5 ? DIRS[Math.floor(rng() * 4)] : undefined;
      cases.push({
        from: pts[i * 2],
        to: pts[i * 2 + 1],
        type: spec.type,
        speed,
        heading,
        goalHeading,
        label: `rand-${spec.type}-${i}`
      });
    }
  }
  assert(cases.length >= 36, `Expected >= 36 cases, got ${cases.length}`);

  let reachableCount = 0;
  for (const c of cases) {
    const opts = {speed: c.speed, heading: c.heading, ...(c.goalHeading ? {goalHeading: c.goalHeading} : {})};
    const ref = referenceDijkstra(c.from, c.to, c.type, [], opts);
    for (const variant of ["dstar_lite", "dijkstra_dstar"]) {
      const path = M.findPath(c.from, c.to, c.type, [], variant, {...opts, contextCache: new Map()});
      assert.equal(Boolean(path), ref.reachable, `${c.label} (${variant}): reachability mismatch`);
      if (ref.reachable) {
        if (variant === "dstar_lite") reachableCount++;
        const actualCostS = verifyAndMeasurePath(path, c.from, c.to, c.type, [], opts);
        assert(Math.abs(actualCostS - ref.costS) <= 1e-4,
          `${c.label} (${variant}): cost mismatch actual=${actualCostS.toFixed(6)}s vs dijkstra=${ref.costS.toFixed(6)}s`);
      }
    }
  }
  assert(reachableCount >= 30, `Expected >= 30 reachable pairs, got ${reachableCount}`);
});

test("Road closure triggers legal detour matching Dijkstra and road reopening recovers original optimal route on cached D* Lite context", () => {
  // Corridor tests on wide roads where blocking the direct corridor forces an alternate corridor.
  const scenarios = [
    {
      name: "W01-top-corridor-S",
      type: "S",
      from: [6.0, 1.75],
      to: [38.0, 1.75],
      blockBox: [20.0, 0.0, 22.0, 3.6], // Completely blocks W01
      opts: {heading: "east", goalHeading: "east"}
    },
    {
      name: "W03-south-corridor-L",
      type: "L",
      from: [12.0, 36.25],
      to: [44.0, 36.25],
      blockBox: [26.0, 34.4, 28.0, 38.0], // Completely blocks W03 west of W07
      opts: {heading: "east", goalHeading: "east"}
    },
    {
      name: "W07-center-corridor-towSmall",
      type: "towSmall",
      from: [30.0, 6.0],
      to: [30.0, 32.0],
      blockBox: [28.2, 16.0, 31.8, 18.0], // Completely blocks W07 mid-section
      opts: {heading: "south", goalHeading: "south"}
    }
  ];

  for (const variant of ["dstar_lite", "dijkstra_dstar"]) {
    for (const sc of scenarios) {
      const cache = new Map();
      const contexts = [];
      const report = kind => contexts.push(kind);

      // Phase 1: Open road (cold search)
      const refOpen = referenceDijkstra(sc.from, sc.to, sc.type, [], sc.opts);
      assert.equal(refOpen.reachable, true, `${sc.name}: open road must be reachable`);
      const pathOpen = M.findPath(sc.from, sc.to, sc.type, [], variant, {...sc.opts, contextCache: cache}, report);
      assert(pathOpen, `${sc.name} (${variant}): open path missing`);
      const costOpen = verifyAndMeasurePath(pathOpen, sc.from, sc.to, sc.type, [], sc.opts);
      assert(Math.abs(costOpen - refOpen.costS) <= 1e-4,
        `${sc.name} (${variant}) open: cost ${costOpen} vs dijkstra ${refOpen.costS}`);
      assert.equal(contexts[0], "findPathCold");

      // Phase 2: Confirmed static closure placed across shortest corridor (incremental repair!)
      const refClosed = referenceDijkstra(sc.from, sc.to, sc.type, [sc.blockBox], sc.opts);
      assert.equal(refClosed.reachable, true, `${sc.name}: detour must be reachable`);
      assert(refClosed.costS > refOpen.costS + 1.0,
        `${sc.name}: closure must force a strictly longer detour (${refClosed.costS} vs ${refOpen.costS})`);

      const pathClosed = M.findPath(sc.from, sc.to, sc.type, [sc.blockBox], variant, {...sc.opts, contextCache: cache}, report);
      assert(pathClosed, `${sc.name} (${variant}): detour path missing`);
      const costClosed = verifyAndMeasurePath(pathClosed, sc.from, sc.to, sc.type, [sc.blockBox], sc.opts);
      assert.equal(contexts[1], "findPathRepair", `${sc.name} (${variant}): closure must reuse cached D* context`);
      assert(costClosed > costOpen + 1.0, `${sc.name} (${variant}): detour cost must strictly exceed open cost`);
      assert(Math.abs(costClosed - refClosed.costS) <= 1e-4,
        `${sc.name} (${variant}) closed: cost ${costClosed} vs dijkstra ${refClosed.costS}`);

      // Phase 3: Obstruction removed -> road reopens -> cached context must recover original shorter path!
      const pathReopened = M.findPath(sc.from, sc.to, sc.type, [], variant, {...sc.opts, contextCache: cache}, report);
      assert(pathReopened, `${sc.name} (${variant}): reopened path missing`);
      const costReopened = verifyAndMeasurePath(pathReopened, sc.from, sc.to, sc.type, [], sc.opts);
      assert.equal(contexts[2], "findPathRepair", `${sc.name} (${variant}): reopening must reuse cached D* context`);
      assert(costReopened < costClosed - 1.0,
        `${sc.name} (${variant}): reopened road must recover shorter route (${costReopened} vs detour ${costClosed})`);
      assert(Math.abs(costReopened - costOpen) <= 1e-4,
        `${sc.name} (${variant}): reopened cost (${costReopened}) must match original open cost (${costOpen})`);
    }
  }
});

test("Westbound ramp (G-上坡) forbids direct westbound travel and forces legal detour", () => {
  const from = [57.0, 10.75];
  const to = [43.0, 10.75];
  assert.equal(D.movementAllowed(from, to), false, "Direct westbound move across G-上坡 must be forbidden");
  assert.equal(D.movementAllowed(to, from), true, "Direct eastbound move across G-上坡 must be allowed");

  const opts = {heading: "west", goalHeading: "west"};
  const ref = referenceDijkstra(from, to, "S", [], opts);
  assert.equal(ref.reachable, true);
  // Direct westbound travel (if erroneously permitted) would take 14 / 1.45 = 9.655s; detour outside G-上坡 takes strictly longer
  const directUnrestrictedS = 14 / D.transportProfiles.S.emptyMps;
  assert(ref.costS > directUnrestrictedS + 3, `Expected detour around one-way ramp (> ${directUnrestrictedS + 3}s), got ${ref.costS}s`);

  const path = M.findPath(from, to, "S", [], "dstar_lite", {...opts, contextCache: new Map()});
  assert(path);
  const ramp = D.terrains.find(t => t.id === "G-上坡");
  assert(path.some(p => p[1] >= ramp.y + ramp.h), "Westbound detour must route outside G-上坡");
  const cost = verifyAndMeasurePath(path, from, to, "S", [], opts);
  assert(Math.abs(cost - ref.costS) <= 1e-4, `Ramp detour cost ${cost} vs dijkstra ${ref.costS}`);
});
