#!/usr/bin/env node
// @ts-check
"use strict";
/*
 * Reproducible generator & verifier for engine/static-budget-table.js (15A).
 *
 * Usage:
 *   node scripts/build-static-budget.cjs --write   # generate engine/static-budget-table.js
 *   node scripts/build-static-budget.cjs --check   # recompute and verify checked-in table
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const OUTPUT_PATH = path.join(ROOT, "engine", "static-budget-table.js");

require(path.join(ROOT, "engine", "warehouse-data.js"));
require(path.join(ROOT, "engine", "motion.js"));
require(path.join(ROOT, "engine", "coordination-score.js"));
require(path.join(ROOT, "engine", "simulation.js"));

let D = globalThis.WarehouseData;
let M = globalThis.WarehouseMotion;
const PE = globalThis.WarehousePublicEnergy;

const WAIT_S = 210;
const MIN_SPEED_MPS = 0.5;
const FORMULA = "full-load-per-meter; max-per-second; 0.5m/s; two turns; 210s wait";

function sha16(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

function r6(value) {
  return Math.round(value * 1e6) / 1e6;
}

function turnsBetween(fromHeading, toHeading) {
  return Math.abs(((M.ANGLES[toHeading] - M.ANGLES[fromHeading] + 540) % 360) - 180) / 90;
}

function collectAnchorPoints() {
  const points = [];
  const seen = new Set();
  function add(pt) {
    const key = pt.map(v => (Math.round(v * 1e3) / 1e3).toFixed(3)).join("|");
    if (!seen.has(key)) {
      seen.add(key);
      points.push(pt);
    }
  }
  for (const bay of D.stagingBays) add(bay.at);
  for (const car of D.fleet) add([car.x, car.y]);
  for (const zone of D.waitZones) add([zone.x + zone.w / 2, zone.y + zone.h / 2]);
  for (const tow of D.towHomes) add(tow.center);
  for (const [, x, y] of D.routeNodes) add([x, y]);
  return points;
}

// Keep exact preimages for synchronous validation in file:// Workers.
function signature() {
  return {
    mapHash: D.getMapPack(),
    typeHash: D.transportProfiles,
    modelHash: {constants: PE.constants, nativeLimits: PE.nativeLimits, formula: FORMULA, schema: "static-budget-v1"}
  };
}
function computeVersions(generatedAt) {
  return {schema: "copatrol-static-budget-v1", generatedAt,
    ...Object.fromEntries(Object.entries(signature()).map(([k, v]) => [k, sha16(v)]))};
}

function buildStaticBudgetTable(generatedAt = new Date().toISOString()) {
  const c = PE.constants;
  const perMeter = c.meterEnergyPerMeter * (1 + c.cargoWeightFactor) + c.actionEnergyPerSecond / MIN_SPEED_MPS;
  const waitEnergy = WAIT_S * c.idleEnergyPerSecond;
  const points = collectAnchorPoints();
  const types = Object.keys(D.transportProfiles);
  const acc = new Map();

  for (const type of types) {
    const prof = D.transportProfiles[type];
    const turnCost = c.turnEnergyPer90 + c.actionEnergyPerSecond * prof.turn90S;
    const validPoses = [];
    for (const heading of M.DIRECTIONS) {
      for (const pt of points) {
        const body = M.footprint(type, pt, heading);
        if (!M.boxesClear([body]) || M.narrowAreas.some(area => M.intersects(body, area.box))) continue;
        const key = [
          type,
          (Math.round(pt[0] * 1e3) / 1e3).toFixed(3),
          (Math.round(pt[1] * 1e3) / 1e3).toFixed(3),
          heading
        ].join("|");
        const entry = {key, pt, heading, maxB: -Infinity, minB: Infinity, minLB: Infinity, maxDock: null, minDock: null, ok: 0};
        validPoses.push(entry);
        acc.set(key, entry);
      }
    }
    // Outer loop over docks reuses D* Lite spatial contexts across all poses.
    for (const dock of D.charges) {
      for (const entry of validPoses) {
        const pathPts = M.findPath(entry.pt, dock.approach, type, [], "dstar_lite", {
          speed: prof.emptyMps,
          turn90S: prof.turn90S,
          heading: entry.heading,
          goalHeading: dock.heading
        });
        if (!pathPts) continue;
        entry.ok++;
        let dist = 0, turns = 0, h = entry.heading;
        for (let i = 1; i < pathPts.length; i++) {
          const d = M.distance(pathPts[i - 1], pathPts[i]);
          if (d <= M.EPS) continue;
          const dir = M.direction(pathPts[i - 1], pathPts[i]);
          turns += turnsBetween(h, dir);
          h = dir;
          dist += d;
        }
        turns += turnsBetween(h, dock.heading);
        const lb = r6(dist * c.meterEnergyPerMeter);
        const ub = r6(dist * perMeter + turns * turnCost + waitEnergy);
        if (lb < entry.minLB) entry.minLB = lb;
        if (ub < entry.minB) { entry.minB = ub; entry.minDock = dock.id; }
        if (ub >= entry.maxB) { entry.maxB = ub; entry.maxDock = dock.id; }
      }
    }
  }

  const rows = {};
  for (const [key, e] of acc) {
    if (e.ok === 0) continue;
    rows[key] = [WAIT_S, e.maxB, e.minLB, e.minDock, e.minB, e.maxDock, e.ok / D.charges.length];
  }

  return {
    format: "compact-v1",
    versions: computeVersions(generatedAt),
    rows
  };
}

function renderModule(tables, signatures) {
  return [
    '"use strict";',
    "// Generated by scripts/build-static-budget.cjs — do not edit by hand.",
    "// Verify with: node scripts/build-static-budget.cjs --check",
    "function initWarehouseStaticBudgetTable() {",
    "  const tables = " + JSON.stringify(tables) + ";",
    "  const signatures = " + JSON.stringify(signatures) + ";",
    "  for (const table of Object.values(tables)) {",
    "    Object.values(table.rows).forEach(Object.freeze);",
    "    Object.freeze(table.rows); Object.freeze(table.versions); Object.freeze(table);",
    "  }",
    "  Object.freeze(tables);",
    "  const get = id => Object.hasOwn(tables, id) ? tables[id] : null;",
    "  globalThis.WarehouseStaticBudgets = Object.freeze({get, matches(id, key, value, hash) {",
    "    return Boolean(get(id)) && signatures[id][key]?.sha === hash && signatures[id][key]?.json === value;",
    "  }});",
    "  const table = get(globalThis.WarehouseData?.mapId ?? 'warehouse-l60x38');",
    "  globalThis.WarehouseStaticBudgetTable = table;",
    '  if (typeof module === "object" && module.exports) module.exports = table;',
    "}",
    "initWarehouseStaticBudgetTable();",
    ""
  ].join("\n");
}

function compareTables(expected, actual) {
  const diffs = [];
  if (!actual || typeof actual !== "object") return ["checked-in table missing or invalid"];
  if (actual.format !== expected.format) diffs.push(`format mismatch: ${actual.format} !== ${expected.format}`);
  for (const field of ["schema", "mapHash", "typeHash", "modelHash"]) {
    if (actual.versions?.[field] !== expected.versions[field]) {
      diffs.push(`versions.${field} mismatch: ${actual.versions?.[field]} !== ${expected.versions[field]}`);
    }
  }
  const expKeys = Object.keys(expected.rows);
  const actKeys = Object.keys(actual.rows || {});
  if (expKeys.length !== actKeys.length) {
    diffs.push(`row count mismatch: ${actKeys.length} !== ${expKeys.length}`);
  }
  for (const key of expKeys) {
    const a = actual.rows?.[key];
    const e = expected.rows[key];
    if (!a) { diffs.push(`missing key: ${key}`); continue; }
    if (JSON.stringify(a) !== JSON.stringify(e)) {
      diffs.push(`row mismatch at ${key}: ${JSON.stringify(a)} !== ${JSON.stringify(e)}`);
    }
    if (diffs.length >= 20) break;
  }
  for (const key of actKeys) {
    if (!Object.hasOwn(expected.rows, key)) {
      diffs.push(`unexpected key: ${key}`);
      if (diffs.length >= 20) break;
    }
  }
  return diffs;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const write = args.has("--write");
  const check = args.has("--check");
  if (!write && !check) {
    console.error("Usage: node scripts/build-static-budget.cjs [--write | --check]");
    process.exit(2);
  }
  const started = Date.now();
  const tables = Object.create(null), signatures = Object.create(null);
  for (const id of globalThis.WarehouseMapPacks.list()) {
    const existing = globalThis.WarehouseStaticBudgets?.get(id);
    D = globalThis.WarehouseData.loadMap(id);
    globalThis.initWarehouseMotion();
    M = globalThis.WarehouseMotion;
    const table = buildStaticBudgetTable(existing?.versions?.generatedAt);
    const diffs = compareTables(table, existing);
    if (check && diffs.length) throw Error(id + ": " + diffs.join(", "));
    if (diffs.length) table.versions.generatedAt = new Date().toISOString();
    tables[id] = table;
    signatures[id] = Object.fromEntries(Object.entries(signature()).map(([k,v]) => [k,{sha:sha16(v),json:JSON.stringify(v)}]));
    console.log(id, Object.keys(table.rows).length, "rows", signatures[id].mapHash.sha);
  }
  const source = renderModule(tables, signatures);
  if (write) fs.writeFileSync(OUTPUT_PATH, source);
  if (check && fs.readFileSync(OUTPUT_PATH, "utf8") !== source) {
    throw Error("Stale budget bundle. Run build-static-budget.cjs --write");
  }
  console.log("Static budgets OK in", Date.now() - started, "ms");
}

main();
