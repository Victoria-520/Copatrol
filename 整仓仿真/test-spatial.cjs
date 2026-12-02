"use strict";
const assert = require("node:assert/strict");
const {test} = require("node:test");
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
