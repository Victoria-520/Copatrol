"use strict";
const assert = require("node:assert/strict");
const {test} = require("node:test");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
require("./warehouse-data.js");
require("./motion.js");
const {findPath} = WarehouseMotion;

for (const variant of ["dstar_lite", "dijkstra_dstar"]) {
  test(variant + " repairs a detour, a moved start and a reopened corridor", () => {
    const from = [8, 7];
    const goal = [8, 1.62];
    const obstacle = [[4.6, 3.8, 5.4, 4.5]];
    const options = {heading: "east", goalHeading: "north"};
    const route = (start, extra = []) => findPath(start, goal, "S", extra, variant, options);
    const direct = route(from);
    assert.deepEqual(direct, [[8, 7], [8, 6.75], [5, 6.75], [5, 1.75], [8, 1.75], goal]);
    assert.deepEqual(route(from, obstacle), [[8, 7], [8, 6.75], [4, 6.75], [4, 1.75], [8, 1.75], goal]);
    const moved = [8.25, 7];
    assert.deepEqual(route(moved, obstacle), [moved, [8.25, 6.75], [4, 6.75], [4, 1.75], [8, 1.75], goal]);
    assert.deepEqual(route(from), direct);
  });
}

test("evicted D* Lite contexts start with fresh search state", () => {
  const from = [8, 7];
  const goal = [8, 1.62];
  const obstacle = [[4.6, 3.8, 5.4, 4.5]];
  const options = {heading: "east", goalHeading: "north", speed: 0.8};
  const route = (extra, config) => findPath(from, goal, "S", extra, "dstar_lite", config);
  const open = route([], options);
  for (let index = 0; index <= 24; index++) {
    assert(route(obstacle, {...options, speed: 0.81 + index * 0.01}));
  }
  assert.deepEqual(route([], options), open);
});

test("An unreachable static field keeps disconnected anchor sets out of the search", () => {
  const fixture = {WarehouseData: {
    ...WarehouseData,
    shelves: [{x: 29, y: 0, w: 2, h: 38}],
    barriers: [],
    terrains: []
  }};
  new Function("globalThis", readFileSync(join(__dirname, "motion.js"), "utf8"))(fixture);
  const findIsolatedPath = fixture.WarehouseMotion.findPath;
  const goal = [38, 20];
  const local = [34, 20];
  for (const variant of ["dstar_lite", "dijkstra_dstar"]) {
    let enteredSearch = false;
    assert.equal(findIsolatedPath([8, 7], goal, "S", [], variant, {}, () => { enteredSearch = true; }), null);
    assert.equal(enteredSearch, false);
    assert.deepEqual(findIsolatedPath(local, goal, "S", [], variant), [local, goal]);
  }
});
