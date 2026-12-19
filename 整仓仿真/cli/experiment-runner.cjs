#!/usr/bin/env node
// @ts-check
"use strict";

const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const {createHash} = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {performance} = require("node:perf_hooks");
const {parseArgs} = require("node:util");

const {readOrders, auditWorldSnapshot} = require("./scenario-checks.cjs");
const {auditScenario} = require("./scenario-audit.cjs");
const {comparePerOrderDiff, distribution, summarizeWindows} = require("./warehouse-score.cjs");

const SCHEMA_VERSION = "copatrol-experiment-v1";
const SIM_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(SIM_ROOT, "..");
const ENGINE_DIR = path.join(SIM_ROOT, "engine");
const MAPS_DIR = path.join(SIM_ROOT, "maps");
const SCENARIO_DIR = path.join(SIM_ROOT, "\u573a\u666f");
const DEFAULT_NORMAL_CSV = path.join(SIM_ROOT, "\u6570\u636e", "CoPatrol_\u65e5\u5e38600\u79d2\u5305\u88f9\u660e\u7ec6.csv");

const ENGINE_LOAD_ORDER = [
  "map-packs.js",
  "warehouse-data.js",
  "budget-clock.js",
  "motion.js",
  "coordination.js",
  "coordination-parking.js",
  "coordination-score.js",
  "coordination-dispatch.js",
  "coordination-relay.js",
  "coordination-04.js",
  "coordination-eta2b.js",
  "coordination-world.js",
  "static-budget-table.js",
  "simulation.js"
];

const RELOAD_ON_MAP_SWITCH = [
  "motion.js",
  "coordination.js",
  "coordination-parking.js",
  "coordination-score.js",
  "coordination-dispatch.js",
  "coordination-relay.js",
  "coordination-04.js",
  "coordination-eta2b.js",
  "coordination-world.js",
  "simulation.js"
];

let engineLoaded = false;
let activeMapDigest = null;

function loadEngine() {
  if (engineLoaded) return;
  for (const file of ENGINE_LOAD_ORDER) {
    require(path.join(ENGINE_DIR, file));
  }
  engineLoaded = true;
  if (globalThis.WarehouseData?.getMapPack) {
    activeMapDigest = createHash("sha256").update(JSON.stringify(globalThis.WarehouseData.getMapPack())).digest("hex");
  }
}

function loadMapPack(mapSpec) {
  loadEngine();
  const registry = globalThis.WarehouseMapPacks;
  if (!mapSpec) {
    const pack = registry.get();
    return {pack, source: "builtin", mapPath: null};
  }
  if (typeof mapSpec === "object") {
    return {pack: mapSpec, source: "object", mapPath: null};
  }
  const spec = String(mapSpec).trim();
  if (registry?.has(spec)) {
    return {pack: registry.get(spec), source: "builtin", mapPath: null};
  }
  const candidates = [
    path.resolve(spec),
    path.join(MAPS_DIR, spec.endsWith(".json") ? spec : spec + ".json")
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const pack = JSON.parse(fs.readFileSync(candidate, "utf8"));
      return {pack, source: "file", mapPath: path.relative(REPO_ROOT, candidate)};
    }
  }
  const available = registry ? registry.list().join(", ") : "none";
  throw new Error(`Unknown map pack "${spec}" (built-in: ${available}; or pass a JSON file path)`);
}

function reloadEngineForMap(mapSpec) {
  loadEngine();
  const {pack, source, mapPath} = loadMapPack(mapSpec);
  const digest = createHash("sha256").update(JSON.stringify(pack)).digest("hex");
  if (activeMapDigest === digest && globalThis.WarehouseData?.mapId === pack.id) {
    return {mapId: globalThis.WarehouseData.mapId, mapSource: source, mapPath, mapSha256: digest};
  }
  globalThis.WarehouseData.loadMap(pack);
  for (const file of RELOAD_ON_MAP_SWITCH) {
    const full = path.join(ENGINE_DIR, file);
    delete require.cache[require.resolve(full)];
    require(full);
  }
  activeMapDigest = digest;
  return {mapId: globalThis.WarehouseData.mapId, mapSource: source, mapPath, mapSha256: digest};
}

function loadScenario(scenarioId) {
  loadEngine();
  const map = {
    normal: "\u65e5\u5e38.js",
    sustained_peak: "持续高峰.js",
    double11: "\u53cc\u5341\u4e00.js"
  };
  const filename = map[scenarioId];
  assert(filename, `Unsupported scenario "${scenarioId}" (expected normal, double11 or sustained_peak)`);
  const fullPath = path.join(SCENARIO_DIR, filename);
  delete require.cache[require.resolve(fullPath)];
  globalThis.CoPatrolScenarios = [];
  require(fullPath);
  const scenario = globalThis.CoPatrolScenarios.find(s => s.id === scenarioId) ?? globalThis.CoPatrolScenarios[0];
  assert(scenario, `Failed to load scenario "${scenarioId}" from ${fullPath}`);
  return {...scenario};
}

/** @param {Array<EstimateOrder & {dimensionsM?: object, eligibleTypes?: string[]}>} orders */
function cloneOrders(orders) {
  return orders.map(order => ({
    ...order,
    dimensionsM: order.dimensionsM ? {...order.dimensionsM} : order.dimensionsM,
    eligibleTypes: Array.isArray(order.eligibleTypes) ? [...order.eligibleTypes] : order.eligibleTypes
  }));
}

function buildOrders({scenario, ordersCsv, synthetic, seed, durationS, rate}) {
  loadEngine();
  const isDefaultMap = WarehouseData.mapId === "warehouse-l60x38" &&
    JSON.stringify(WarehouseData.getMapPack()) === JSON.stringify(WarehouseMapPacks.get("warehouse-l60x38"));
  assert(!(ordersCsv && synthetic), "Specify either --orders-csv or --synthetic");
  // Never silently cap a longer run or run a seed sweep over the fixed file.
  const useCsv = Boolean(ordersCsv) || (scenario.id === "normal" && !synthetic && isDefaultMap &&
    durationS <= 600 && rate == null && (seed == null || seed === scenario.seed));
  if (useCsv) {
    const csvPath = ordersCsv ? path.resolve(ordersCsv) : DEFAULT_NORMAL_CSV;
    const allOrders = readOrders(csvPath);
    const orders = allOrders.filter(o => o.releaseAtS <= durationS + WarehouseMotion.EPS);
    return {
      source: "csv",
      csvPath: path.relative(REPO_ROOT, csvPath),
      orders,
      orderSha256: createHash("sha256").update(JSON.stringify(orders)).digest("hex")
    };
  }
  const inputRate = rate ?? scenario.inputRate ?? WarehouseData.defaultInputRate;
  const syntheticScenario = {...scenario, seed: seed ?? scenario.seed, durationS, inputRate, orderCutoffS: durationS};
  const generated = WarehouseData.makeScenarioOrders(syntheticScenario)
    .filter(o => o.releaseAtS <= durationS + WarehouseMotion.EPS);
  return {
    source: "synthetic",
    csvPath: null,
    inputRate,
    orders: generated,
    orderSha256: createHash("sha256").update(JSON.stringify(generated)).digest("hex"),
    syntheticScenario
  };
}

function parsePositive(value, name) {
  const n = Number(value);
  assert(Number.isFinite(n) && n > 0, `Invalid ${name}: ${value}`);
  return n;
}

function parseNonNegative(value, name) {
  const n = Number(value);
  assert(Number.isFinite(n) && n >= 0, `Invalid ${name}: ${value}`);
  return n;
}

function parseArmSpec(spec, defaults = {}) {
  const raw = String(spec || defaults.mode || "baseline").trim();
  const tokens = raw.split("+").map(t => t.trim()).filter(Boolean);
  assert(tokens.length > 0, `Empty arm spec "${spec}"`);

  const mode = tokens[0];
  assert(mode === "baseline" || mode === "combined",
    `Invalid arm mode "${mode}" in "${spec}" (must start with baseline or combined)`);

  const combined = mode === "combined";
  const cfg = {
    armSpec: raw,
    coordinationVariant: mode,
    lateRecovery04: combined ? Boolean(defaults.lateRecovery04) : false,
    eta2b: combined ? Boolean(defaults.eta2b) : false,
    old5SecondPenQuote: defaults.noOld5 ? false : undefined,
    coordinationRelay: combined ? Boolean(defaults.relay) : false,
    coordinationTraffic: combined ? (defaults.ltm !== false) : false,
    coordinationLocalGuidance: combined ? (defaults.lllg !== false) : false,
    prefixHorizonS: combined ? (defaults.prefixHorizonS ?? 30) : null,
    coordinationBudgetMs: combined ? (defaults.coordinationBudgetMs ?? 200) : null,
    logicalUnitsPerMs: defaults.logicalUnitsPerMs ?? null
  };

  for (const token of tokens.slice(1)) {
    if (token === "04" || token === "late-recovery-04") {
      assert(combined, `Token "${token}" requires combined mode in "${spec}"`);
      cfg.lateRecovery04 = true;
    } else if (token === "no-04" || token === "no-late-recovery-04") {
      cfg.lateRecovery04 = false;
    } else if (token === "eta2b") {
      assert(combined, `Token "${token}" requires combined mode in "${spec}"`);
      cfg.eta2b = true;
    } else if (token === "no-eta2b") {
      cfg.eta2b = false;
    } else if (token === "no-old5") {
      assert(!combined, `Token "${token}" requires baseline mode in "${spec}"`);
      cfg.old5SecondPenQuote = false;
    } else if (token === "old5") {
      cfg.old5SecondPenQuote = true;
    } else if (token === "relay") {
      assert(combined, `Token "${token}" requires combined mode in "${spec}"`);
      cfg.coordinationRelay = true;
    } else if (token === "no-relay") {
      cfg.coordinationRelay = false;
    } else if (token === "ltm") {
      assert(combined, `Token "${token}" requires combined mode in "${spec}"`);
      cfg.coordinationTraffic = true;
    } else if (token === "no-ltm") {
      cfg.coordinationTraffic = false;
    } else if (token === "lllg") {
      assert(combined, `Token "${token}" requires combined mode in "${spec}"`);
      cfg.coordinationLocalGuidance = true;
    } else if (token === "no-lllg") {
      cfg.coordinationLocalGuidance = false;
    } else if (/^ph\d+(\.\d+)?$/.test(token)) {
      assert(combined, `Token "${token}" requires combined mode in "${spec}"`);
      cfg.prefixHorizonS = parsePositive(token.slice(2), "prefix-horizon");
    } else if (/^budget\d+(\.\d+)?$/.test(token)) {
      assert(combined, `Token "${token}" requires combined mode in "${spec}"`);
      cfg.coordinationBudgetMs = parsePositive(token.slice(6), "coordination-budget-ms");
    } else if (/^units\d+(\.\d+)?$/.test(token)) {
      cfg.logicalUnitsPerMs = parsePositive(token.slice(5), "logical-units-per-ms");
    } else {
      throw new Error(`Unknown arm spec token "${token}" in "${spec}"`);
    }
  }

  return cfg;
}

function requireLogicalTrack(track) {
  if (track !== "logical") throw new Error("Formal experiments require logical clock; wall-clock scheduling is web-demo only");
}
function buildWorldConfig({scenario, orders, durationS, drainS, seed, rate, budgetMode = "logical", armConfig}) {
  requireLogicalTrack(budgetMode);
  const totalS = durationS + drainS;
  const combined = armConfig.coordinationVariant === "combined";
  return {
    ...scenario,
    seed,
    durationS: Math.max(totalS, scenario.durationS ?? totalS),
    orderCutoffS: durationS,
    orderRecords: cloneOrders(orders),
    ...(rate != null ? {inputRate: rate} : {}),
    nearbyDispatch: true,
    spatialVariant: "dstar_lite",
    coordinationVariant: armConfig.coordinationVariant,
    budgetMode,
    ...(armConfig.logicalUnitsPerMs != null ? {logicalUnitsPerMs: armConfig.logicalUnitsPerMs} : {}),
    ...(combined ? {
      prefixHorizonS: armConfig.prefixHorizonS ?? 30,
      coordinationBudgetMs: armConfig.coordinationBudgetMs ?? 200,
      coordinationLocalGuidance: armConfig.coordinationLocalGuidance !== false,
      coordinationTraffic: armConfig.coordinationTraffic !== false,
      coordinationRelay: Boolean(armConfig.coordinationRelay),
      ...(armConfig.lateRecovery04 ? {lateRecovery04: true} : {lateRecovery04: false}),
      ...(armConfig.eta2b ? {eta2b: true, eta2bPreTailReject: true} : {eta2b: false})
    } : {
      ...(armConfig.old5SecondPenQuote === false ? {old5SecondPenQuote: false} : {})
    })
  };
}

function snapshotEngineHashes() {
  const hashes = {};
  const files = fs.readdirSync(ENGINE_DIR).filter(f => f.endsWith(".js")).sort();
  for (const file of files) {
    const content = fs.readFileSync(path.join(ENGINE_DIR, file));
    hashes[file] = createHash("sha256").update(content).digest("hex");
  }
  return hashes;
}

function safeGit(args) {
  try {
    return execFileSync("git", args, {cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]}).trim();
  } catch {
    return null;
  }
}

function collectProvenance(argv = process.argv.slice(2), orderSha256 = null) {
  // An unpacked distribution inside a different repository must never
  // claim that parent's SHA or clean status.
  const top = safeGit(["rev-parse","--show-toplevel"]);
  const isCheckout = Boolean(top && fs.realpathSync(top) === fs.realpathSync(REPO_ROOT));
  const gitHead = isCheckout ? safeGit(["rev-parse", "HEAD"]) : null;
  const gitBranch = isCheckout ? safeGit(["rev-parse", "--abbrev-ref", "HEAD"]) : null;
  const gitStatus = isCheckout ? safeGit(["status", "--porcelain"]) : null;
  const cpus = os.cpus();
  return {
    schemaVersion: SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
    gitHead,
    gitBranch,
    gitDirty: gitStatus === null ? null : gitStatus.length > 0,
    engineSha256: snapshotEngineHashes(),
    cliSha256: Object.fromEntries(fs.readdirSync(__dirname).filter(f => f.endsWith(".cjs")).sort()
      .map(f => [f, createHash("sha256").update(fs.readFileSync(path.join(__dirname, f))).digest("hex")])),
    orderSha256,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: cpus[0]?.model ?? null,
    logicalCpus: cpus.length,
    command: [process.execPath, __filename, ...argv].join(" "),
    argv
  };
}

/** @param {WarehouseInstance} world */
function extractOrderRecords(world) {
  const ledger = world.burstFirstLoadLedger?.firstComplete;
  return world.orders.map(order => {
    const ledgerEntry = ledger?.get(order.id);
    const firstLoadCompleteS = ledgerEntry?.completedAt ??
      (Number.isFinite(order.firstPickupStartS) && Number.isFinite(order.pickupS) &&
        (order.status === "onboard" || order.status === "delivered" ||
         order.firstPickupStartS + order.pickupS <= world.time + WarehouseMotion.EPS)
        ? order.firstPickupStartS + order.pickupS
        : null);
    return {
      id: order.id,
      releaseAtS: order.releaseAtS,
      pickupS: order.pickupS,
      firstPickupStartS: order.firstPickupStartS ?? null,
      firstLoadCompleteS,
      deliveredAtS: order.deliveredAtS ?? null,
      lastStatus: order.status
    };
  });
}

function runSingleExperiment({
  runId,
  track,
  arm = "A",
  armConfig,
  scenario,
  orders,
  durationS,
  drainS = 0,
  seed,
  rate = null,
  audit = false,
  auditStepS = 2
}) {
  loadEngine();
  requireLogicalTrack(track);
  if (track === "wall" && audit) {
    throw new Error("Track B (wall) timed runs must never attach audit instrumentation; use --post-audit instead.");
  }

  assert(Number.isFinite(auditStepS) && auditStepS > 0, "Invalid audit step");
  assert(Number.isFinite(durationS) && durationS >= 0 && Number.isFinite(drainS) && drainS >= 0, "Invalid run duration");
  assert(orders.every(o => o.id && Number.isFinite(o.releaseAtS) && o.releaseAtS >= 0) &&
    new Set(orders.map(o => o.id)).size === orders.length, "Missing, invalid or duplicate order");
  const budgetMode = track === "logical" ? "logical" : "wall";
  const totalS = durationS + drainS;
  const worldConfig = buildWorldConfig({
    scenario, orders, durationS, drainS, seed, rate, budgetMode, armConfig
  });

  if (!audit) {
    // Zero observer effect: no captureTiming, no scenario-audit, no periodic inspect during advance.
    const tInit0 = performance.now();
    const world = new WarehouseSimulation.World(worldConfig);
    const initWallMs = performance.now() - tInit0;
    const tAdv0 = performance.now();
    world.advance(totalS, false);
    const advanceWallMs = performance.now() - tAdv0;
    const totalWallMs = initWallMs + advanceWallMs;

    const orderRecords = extractOrderRecords(world);
    const windows = summarizeWindows(orderRecords, world, {
      timeS: totalS,
      epsilon: WarehouseMotion.EPS,
      skipSnapshotAudit: track === "wall"
    });
    const worldSummary = world.summary();

    return {
      runId,
      status: "completed",
      track,
      arm,
      armSpec: armConfig.armSpec,
      config: {
        scenario: scenario.id,
        seed,
        durationS,
        drainS,
        totalS,
        rate,
        budgetMode,
        ...armConfig,
        logicalUnitsPerMs: track === "logical" ? world.budgetClock.unitsPerMs : null
      },
      timing: {
        initWallMs,
        advanceWallMs,
        totalWallMs,
        instrumented: false
      },
      worldSummary,
      windows,
      coordination: world.coordinationMetrics ? {
        rounds: world.coordinationMetrics.rounds,
        timeouts: world.coordinationMetrics.timeouts,
        committedPlans: world.coordinationMetrics.committedPlans,
        committedPrefixes: world.coordinationMetrics.committedPrefixes,
        budgetMode: world.coordinationMetrics.budgetMode ?? budgetMode,
        logicalUnitsPerMs: track === "logical" ? world.budgetClock.unitsPerMs : null
      } : null,
      orders: orderRecords
    };
  }

  // Audited execution: full scenario-audit + periodic auditWorldSnapshot.
  const agg = {
    auditScope: "actions-and-periodic-snapshots", auditStepS: Math.max(0.5, auditStepS),
    collisions: 0,
    overload: 0,
    lostCargo: 0,
    illegalReservations: 0,
    energyViolations: 0,
    narrowLaneViolations: 0,
    sampledSnapshots: 0,
    violations: []
  };
  /** @type {WarehouseInstance | null} */
  let world = null;
  let actionAuditStats = null;
  let auditError = null;
  const tStart = performance.now();

  try {
    const audited = auditScenario(() => {
      world = new WarehouseSimulation.World(worldConfig);
      const step = Math.max(0.5, auditStepS);
      for (let t = 0; t <= totalS; t += step) {
        const target = Math.min(t, totalS);
        world.advance(target, false);
        const snap = auditWorldSnapshot(world, orders, {collect: true});
        agg.sampledSnapshots++;
        agg.collisions += snap.collisions;
        agg.illegalReservations += snap.illegalReservations;
        agg.overload += snap.overloadViolations;
        agg.lostCargo += snap.lostOrDuplicatedCargo;
        agg.energyViolations += snap.energyViolations;
        agg.narrowLaneViolations += snap.narrowLaneViolations;
        for (const v of snap.violations) {
          if (agg.violations.length < 50) agg.violations.push(v);
        }
        if (target >= totalS - WarehouseMotion.EPS) break;
      }
      if (world.time < totalS - WarehouseMotion.EPS) {
        world.advance(totalS, false);
        const snap = auditWorldSnapshot(world, orders, {collect: true});
        agg.sampledSnapshots++;
        agg.collisions += snap.collisions;
        agg.illegalReservations += snap.illegalReservations;
        agg.overload += snap.overloadViolations;
        agg.lostCargo += snap.lostOrDuplicatedCargo;
        agg.energyViolations += snap.energyViolations;
        agg.narrowLaneViolations += snap.narrowLaneViolations;
        for (const v of snap.violations) {
          if (agg.violations.length < 50) agg.violations.push(v);
        }
      }
      return {};
    });
    actionAuditStats = audited.audit ?? null;
    assert.equal(actionAuditStats.deliveries, world.summary().delivered, "Unload count differs from audited service completions");
  } catch (err) {
    agg.illegalReservations++;
    auditError = err.message;
    if (agg.violations.length < 50) {
      agg.violations.push({kind: "illegalReservation", timeS: world?.time ?? null, message: err.message});
    }
  }
  const auditWallMs = performance.now() - tStart;

  const orderRecords = world ? extractOrderRecords(world) : [];
  const windows = world
    ? summarizeWindows(orderRecords, world, {
        timeS: totalS,
        epsilon: WarehouseMotion.EPS,
        hardConstraints: agg
      })
    : {
        timeS: totalS,
        hardConstraints: {
          collisions: agg.collisions,
          overload: agg.overload,
          lostCargo: agg.lostCargo,
          illegalReservations: agg.illegalReservations,
          energyViolations: agg.energyViolations,
          narrowLaneViolations: agg.narrowLaneViolations,
          totalViolations: agg.collisions + agg.overload + agg.lostCargo + agg.illegalReservations + agg.energyViolations + agg.narrowLaneViolations,
          passed: false,
          audited: true
        }
      };

  return {
    runId,
    status: "completed",
    track,
    arm,
    armSpec: armConfig.armSpec,
    config: {
      scenario: scenario.id,
      seed,
      durationS,
      drainS,
      totalS,
      rate,
      budgetMode,
      ...armConfig,
      logicalUnitsPerMs: world?.budgetClock.unitsPerMs ?? null
    },
    timing: {
      auditWallMs,
      instrumented: true
    },
    worldSummary: world ? world.summary() : null,
    windows,
    audit: {
      ...agg,
      actionAudit: actionAuditStats,
      error: auditError,
      passed: windows.hardConstraints.passed
    },
    orders: orderRecords
  };
}

function summarizeArmRuns(runs) {
  const advanceMs = runs.map(r => r.timing.advanceWallMs).filter(Number.isFinite);
  const totalMs = runs.map(r => r.timing.totalWallMs).filter(Number.isFinite);
  const meanOf = arr => (arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : null);
  const medianOf = arr => {
    if (!arr.length) return null;
    const sorted = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  const last = runs.at(-1);
  return {
    count: runs.length,
    armSpec: last?.armSpec ?? null,
    advanceWallMs: {
      ...distribution(advanceMs, "Ms"),
      medianMs: medianOf(advanceMs),
      meanMs: meanOf(advanceMs),
      minMs: advanceMs.length ? Math.min(...advanceMs) : null
    },
    totalWallMs: {
      ...distribution(totalMs, "Ms"),
      medianMs: medianOf(totalMs),
      meanMs: meanOf(totalMs),
      minMs: totalMs.length ? Math.min(...totalMs) : null
    },
    deliveredMean: meanOf(runs.map(r => r.windows.deliveredCount)),
    deliveredPerMinuteMean: meanOf(runs.map(r => r.windows.deliveredPerMinute).filter(Number.isFinite)),
    window90ViolationsMean: meanOf(runs.map(r => r.windows.window90.violations90)),
    window300WithinMean: meanOf(runs.map(r => r.windows.window300.within300)),
    window300PenaltyMean: meanOf(runs.map(r => r.windows.window300.lateDeliveryPenaltyTotal)),
    window600FirstLoadMean: meanOf(runs.map(r => r.windows.window600.within600)),
    window603AfterMean: meanOf(runs.map(r => r.windows.window603.after603)),
    latencyP50MeanS: meanOf(runs.map(r => r.windows.latency.p50S).filter(Number.isFinite)),
    latencyP95MeanS: meanOf(runs.map(r => r.windows.latency.p95S).filter(Number.isFinite)),
    backlogMean: meanOf(runs.map(r => r.windows.backlog.total))
  };
}

function writeAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, {recursive: true});
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, "utf8");
  fs.renameSync(tmpPath, filePath);
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  const str = String(value);
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

function formatRunsCsv(runs) {
  const headers = [
    "runId", "track", "arm", "armSpec", "scenario", "seed", "durationS", "drainS",
    "budgetMode", "logicalUnitsPerMs", "advanceWallMs", "totalWallMs",
    "releasedCount", "deliveredCount", "deliveredPerMinute",
    "within90", "violations90", "rate90",
    "within300", "lateDeliveryPenaltyTotal",
    "firstLoadWithin600", "firstLoadGrace600To603", "firstLoadAfter603", "finalOutWithin600",
    "latencyP50S", "latencyP95S", "latencyMeanS", "latencyMaxS",
    "unfinishedCount", "unfinishedRatio", "maxWaitingAgeS",
    "pendingUnassigned", "assignedUnpicked", "onboard",
    "audited", "auditScope", "hardConstraintsPassed", "totalViolations", "instrumented"
  ];
  const lines = [headers.join(",")];
  for (const r of runs) {
    const w = r.windows ?? {};
    const row = [
      r.runId, r.track, r.arm, r.armSpec, r.config?.scenario, r.config?.seed,
      r.config?.durationS, r.config?.drainS, r.config?.budgetMode, r.config?.logicalUnitsPerMs,
      r.timing?.advanceWallMs ?? r.timing?.auditWallMs ?? "",
      r.timing?.totalWallMs ?? r.timing?.auditWallMs ?? "",
      w.releasedCount, w.deliveredCount, w.deliveredPerMinute,
      w.window90?.within90, w.window90?.violations90, w.window90?.rate90,
      w.window300?.within300, w.window300?.lateDeliveryPenaltyTotal,
      w.window600?.within600, w.window600?.grace600To603, w.window600?.after603, w.window600?.finalOutWithin600,
      w.latency?.p50S, w.latency?.p95S, w.latency?.meanS, w.latency?.maxS,
      w.unfinishedCount, w.unfinishedRatio, w.backlog?.maxWaitingAgeS,
      w.backlog?.pendingUnassigned, w.backlog?.assignedUnpicked, w.backlog?.onboard,
      w.hardConstraints?.audited, w.hardConstraints?.auditScope,
      w.hardConstraints?.passed, w.hardConstraints?.totalViolations, r.timing?.instrumented
    ];
    lines.push(row.map(csvCell).join(","));
  }
  return lines.join("\n") + "\n";
}

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function resumeKey(report) {
  const {schemaVersion, track, experimentType, workload, settings, provenance: p} = report;
  return digest({schemaVersion, track, experimentType, workload, settings,
    gitHead:p?.gitHead, gitDirty:p?.gitDirty, engine:p?.engineSha256, cli:p?.cliSha256,
    node:p?.nodeVersion, platform:p?.platform, arch:p?.arch, cpu:p?.cpuModel});
}
function runDigest(run) {
  const {runId, status, track, arm, armSpec, config, timing, orders, windows, audit, worldSummary, coordination} = run;
  return digest({runId, status, track, arm, armSpec, config, timing, orders, windows, audit, worldSummary, coordination});
}
function sealReport(report) {
  report.runChecksums = Object.fromEntries([...(report.runs ?? []), ...(report.postAudits ?? [])]
    .map(r => [r.runId, runDigest(r)]));
  return report;
}
function loadResumeState(outPath, expected) {
  if (!outPath || !fs.existsSync(outPath)) return {runsById: new Map(), postAuditsById: new Map()};
  const data = JSON.parse(fs.readFileSync(outPath, "utf8").replace(/^\uFEFF/, ""));
  assert(data.resumeKey === expected.resumeKey && resumeKey(data) === expected.resumeKey,
    "Refusing --resume: workload, arm, revision or engine fingerprint changed. Choose a new --out.");
  const ids = new Set();
  for (const row of [...(data.runs ?? []), ...(data.postAudits ?? [])]) {
    if (row?.status !== "completed") continue;
    assert(row.runId && !ids.has(row.runId) && data.runChecksums?.[row.runId] === runDigest(row),
      "Refusing --resume: duplicate or corrupt checkpoint row");
    ids.add(row.runId);
  }
  const runsById = new Map();
  for (const run of data.runs ?? []) {
    if (run?.runId && run.status === "completed") runsById.set(run.runId, run);
  }
  const postAuditsById = new Map();
  for (const auditRun of data.postAudits ?? []) {
    if (auditRun?.runId && auditRun.status === "completed") postAuditsById.set(auditRun.runId, auditRun);
  }
  return {runsById, postAuditsById};
}

function runTrackAA({scenario, orders, durationS, drainS, seed, rate, armConfig, audit, resumeState, onCheckpoint}) {
  const plan = [
    {runId: `trackA-aa-A1-${armConfig.armSpec}`, arm: "A1"},
    {runId: `trackA-aa-A2-${armConfig.armSpec}`, arm: "A2"}
  ];
  const runs = [];
  for (const item of plan) {
    const cached = resumeState?.runsById?.get(item.runId);
    if (cached) {
      runs.push(cached);
      continue;
    }
    const result = runSingleExperiment({
      runId: item.runId,
      track: "logical",
      arm: item.arm,
      armConfig,
      scenario,
      orders,
      durationS,
      drainS,
      seed,
      rate,
      audit: false
    });
    runs.push(result);
    onCheckpoint?.({runs});
  }
  const aaDiff = comparePerOrderDiff(runs[0], runs[1], {epsilon: 0});
  aaDiff.exactRecords = digest(runs[0].orders) === digest(runs[1].orders);
  const repeatable = aaDiff.identical && aaDiff.exactRecords && aaDiff.totalOrders === orders.length;
  const postAudits = [];
  if (audit) {
    const auditId = `trackA-audit-${armConfig.armSpec}`;
    const cachedAudit = resumeState?.postAuditsById?.get(auditId);
    if (cachedAudit) {
      postAudits.push(cachedAudit);
    } else {
      const auditRun = runSingleExperiment({
        runId: auditId,
        track: "logical",
        arm: "audit",
        armConfig,
        scenario,
        orders,
        durationS,
        drainS,
        seed,
        rate,
        audit: true
      });
      postAudits.push(auditRun);
      onCheckpoint?.({runs, postAudits});
    }
  }
  const auditMatches = audit ? postAudits.length === 1 &&
    digest(postAudits[0].orders) === digest(runs[0].orders) : null;
  const snapshotsClean = runs.every(r => r.windows?.hardConstraints?.passed === true);
  const auditPassed = audit ? auditMatches && postAudits[0].windows?.hardConstraints?.passed === true : null;
  return {
    runs,
    aa: {
      runA: runs[0].runId,
      runB: runs[1].runId,
      ...aaDiff,
      passed: repeatable
    },
    postAudits,
    auditMatches,
    passed: repeatable && snapshotsClean && (!audit || auditPassed)
  };
}

function runTrackWallABBA({
  scenario,
  orders,
  durationS,
  drainS,
  seed,
  rate,
  armAConfig,
  armBConfig,
  sequence = ["A", "B", "B", "A"],
  postAudit = false,
  resumeState,
  onCheckpoint
}) {
  requireLogicalTrack("wall");
  const arms = {A: armAConfig, B: armBConfig};
  const runs = [];
  for (let i = 0; i < sequence.length; i++) {
    const slot = sequence[i];
    assert(slot === "A" || slot === "B", `Invalid sequence entry "${slot}" (expected A or B)`);
    const armConfig = arms[slot];
    const runId = `trackB-seq${String(i + 1).padStart(2, "0")}-${slot}-${armConfig.armSpec}`;
    const cached = resumeState?.runsById?.get(runId);
    if (cached) {
      runs.push(cached);
      continue;
    }
    const result = runSingleExperiment({
      runId,
      track: "wall",
      arm: slot,
      armConfig,
      scenario,
      orders,
      durationS,
      drainS,
      seed,
      rate,
      audit: false
    });
    runs.push(result);
    onCheckpoint?.({runs});
  }

  const runsA = runs.filter(r => r.arm === "A");
  const runsB = runs.filter(r => r.arm === "B");
  const summaryA = summarizeArmRuns(runsA);
  const summaryB = summarizeArmRuns(runsB);

  const postAudits = [];
  if (postAudit) {
    const uniqueArms = [
      {slot: "A", config: armAConfig},
      ...(armBConfig.armSpec !== armAConfig.armSpec ? [{slot: "B", config: armBConfig}] : [])
    ];
    for (const item of uniqueArms) {
      const auditId = `post-audit-${item.slot}-${item.config.armSpec}`;
      const cachedAudit = resumeState?.postAuditsById?.get(auditId);
      if (cachedAudit) {
        postAudits.push(cachedAudit);
        continue;
      }
      // Run post-audit separately AFTER all timed wall-clock runs so Track B wall times stay 100% uncontaminated.
      const auditRun = runSingleExperiment({
        runId: auditId,
        track: "logical",
        arm: `post-audit-${item.slot}`,
        armConfig: item.config,
        scenario,
        orders,
        durationS,
        drainS,
        seed,
        rate,
        audit: true
      });
      postAudits.push(auditRun);
      onCheckpoint?.({runs, postAudits});
    }
  }

  const postAuditPassed = postAudits.length ? postAudits.every(a => a.windows?.hardConstraints?.passed === true) : null;
  return {
    runs,
    abba: {
      sequence,
      armA: summaryA,
      armB: summaryB,
      deltaMedianAdvanceWallMs: (summaryB.advanceWallMs.medianMs != null && summaryA.advanceWallMs.medianMs != null)
        ? summaryB.advanceWallMs.medianMs - summaryA.advanceWallMs.medianMs
        : null,
      deltaDeliveredMean: (summaryB.deliveredMean != null && summaryA.deliveredMean != null)
        ? summaryB.deliveredMean - summaryA.deliveredMean
        : null
    },
    postAudits,
    // Separate logical reruns cannot certify wall-clock trajectories.
    postAuditPassed,
    passed: postAuditPassed === false ? false : null
  };
}

function runPostAudit({scenario, orders, durationS, drainS, seed, rate, armConfig, runId}) {
  return runSingleExperiment({
    runId: runId ?? `post-audit-${armConfig.armSpec}`,
    track: "logical",
    arm: "post-audit",
    armConfig,
    scenario,
    orders,
    durationS,
    drainS,
    seed,
    rate,
    audit: true
  });
}

const USAGE = [
  "CoPatrol Unified Dual-Track Experiment Runner (v1)",
  "",
  "Usage:",
  "  node 整仓仿真/cli/experiment-runner.cjs [options]",
  "",
  "Workload & Scenario:",
  "  --map=<id-or-json-path>            Map pack ID (warehouse-l60x38, warehouse-compact) or JSON file",
  "  --scenario=normal|double11|sustained_peak Scenario preset (default: normal)",
  "  --orders-csv=<file>                Order CSV path (default: CoPatrol_日常600秒包裹明细.csv for normal)",
  "  --synthetic                        Force synthetic order stream even for normal",
  "  --seed=<int>                       Random seed override",
  "  --duration=<sec>                   Arrival/simulation duration in seconds",
  "  --drain=<sec>                      Post-arrival drain seconds (default: 0)",
  "  --rate=<perMin>                    Synthetic arrival rate override",
  "",
  "Algorithm Flags:",
  "  --mode=baseline|combined           Scheduler variant (default: baseline)",
  "  --late-recovery-04 / --no-late-recovery-04",
  "  --eta2b / --no-eta2b",
  "  --no-old5                          Baseline only: disable old5SecondPenQuote",
  "  --relay                            Combined only: enable relay hub",
  "  --ltm / --no-ltm                   Combined only: traffic history (default: on)",
  "  --lllg / --no-lllg                 Combined only: local guidance (default: on)",
  "  --prefix-horizon=<sec>             Combined prefix horizon (default: 30)",
  "  --coordination-budget-ms=<ms>      Combined coordination budget ms (default: 200)",
  "  --logical-units-per-ms=<num>       Logical budget units per ms (Track A)",
  "",
  "Tracks & Experiments:",
  "  --track=logical                    Formal experiments use logical clock only (default)",
  "  --aa                               Track A: run A1 & A2 serially, assert 0.0% per-order diff",
  "  --audit                            Track A: run full action + pose/cargo/energy hard-constraint audit",
  "  --abba / --sequence / --post-audit Historical flags: rejected in this version",
  "  --arm-a=<spec>                     Arm A spec, e.g. baseline or combined (default: baseline)",
  "",
  "Output & Resume:",
  "  --out=<file.json>                  Write versioned JSON report atomically",
  "  --csv=<file.csv>                   Write flat CSV summary atomically",
  "  --resume                           Resume incomplete runs from existing --out JSON",
  "  --help                             Show this help message"
].join("\n");

function parseCliArgs(argv = process.argv.slice(2)) {
  const {values} = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      help: {type: "boolean"},
      map: {type: "string"},
      scenario: {type: "string", default: "normal"},
      "orders-csv": {type: "string"},
      synthetic: {type: "boolean"},
      seed: {type: "string"},
      duration: {type: "string"},
      drain: {type: "string", default: "0"},
      rate: {type: "string"},
      mode: {type: "string"},
      "late-recovery-04": {type: "boolean"},
      "no-late-recovery-04": {type: "boolean"},
      eta2b: {type: "boolean"},
      "no-eta2b": {type: "boolean"},
      "no-old5": {type: "boolean"},
      relay: {type: "boolean"},
      ltm: {type: "boolean"},
      "no-ltm": {type: "boolean"},
      lllg: {type: "boolean"},
      "no-lllg": {type: "boolean"},
      "prefix-horizon": {type: "string"},
      "coordination-budget-ms": {type: "string"},
      "logical-units-per-ms": {type: "string"},
      track: {type: "string"},
      aa: {type: "boolean"},
      audit: {type: "boolean"},
      abba: {type: "boolean"},
      sequence: {type: "string"},
      "arm-a": {type: "string"},
      "arm-b": {type: "string"},
      "post-audit": {type: "boolean"},
      out: {type: "string"},
      csv: {type: "string"},
      resume: {type: "boolean"}
    }
  });
  return values;
}

function main(argv = process.argv.slice(2)) {
  const values = parseCliArgs(argv);
  if (values.help) {
    process.stdout.write(USAGE + "\n");
    return null;
  }

  assert(!(values["late-recovery-04"] && values["no-late-recovery-04"]), "Conflicting --late-recovery-04 flags");
  assert(!(values.eta2b && values["no-eta2b"]), "Conflicting --eta2b flags");
  assert(!(values.ltm && values["no-ltm"]), "Conflicting --ltm / --no-ltm flags");
  assert(!(values.lllg && values["no-lllg"]), "Conflicting --lllg / --no-lllg flags");

  const isAbba = Boolean(values.abba || values.sequence);
  const isAa = Boolean(values.aa);
  assert(!(isAa && isAbba), "Choose either --aa (Track A) or --abba/--sequence (Track B), not both");

  const track = values.track ?? "logical";
  if(isAbba||values["post-audit"])throw new Error("Formal experiments require logical clock; --abba/--sequence/--post-audit are historical only");
  requireLogicalTrack(track);
  assert(track === "logical" || track === "wall", `Invalid --track "${track}" (expected logical or wall)`);
  if (isAa) assert(track === "logical", "--aa requires --track=logical");
  if (isAbba) assert(track === "wall", "--abba / --sequence requires --track=wall");
  if (track === "wall" && values.audit) {
    throw new Error("Do not combine --track=wall with --audit (observer effect); use --post-audit instead.");
  }

  const mapInfo = reloadEngineForMap(values.map);
  const scenario = loadScenario(values.scenario);
  const seed = values.seed !== undefined ? Number(values.seed) : scenario.seed;
  assert(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff, `Invalid --seed: ${values.seed}`);
  const durationS = values.duration !== undefined ? parsePositive(values.duration, "duration") : scenario.durationS;
  const drainS = parseNonNegative(values.drain, "drain");
  const rate = values.rate !== undefined ? parsePositive(values.rate, "rate") : null;

  const orderBundle = buildOrders({
    scenario,
    ordersCsv: values["orders-csv"],
    synthetic: Boolean(values.synthetic),
    seed,
    durationS,
    rate
  });

  const inferredMode = values.mode ?? (
    (values["late-recovery-04"] || values.eta2b || values.relay || values["prefix-horizon"] || values["coordination-budget-ms"])
      ? "combined"
      : "baseline"
  );
  const defaults = {
    mode: inferredMode,
    lateRecovery04: Boolean(values["late-recovery-04"]) && !values["no-late-recovery-04"],
    eta2b: Boolean(values.eta2b) && !values["no-eta2b"],
    noOld5: Boolean(values["no-old5"]),
    relay: Boolean(values.relay),
    ltm: values["no-ltm"] ? false : true,
    lllg: values["no-lllg"] ? false : true,
    prefixHorizonS: values["prefix-horizon"] !== undefined ? parsePositive(values["prefix-horizon"], "prefix-horizon") : 30,
    coordinationBudgetMs: values["coordination-budget-ms"] !== undefined ? parsePositive(values["coordination-budget-ms"], "coordination-budget-ms") : 200,
    logicalUnitsPerMs: values["logical-units-per-ms"] !== undefined ? parsePositive(values["logical-units-per-ms"], "logical-units-per-ms") : null
  };

  const outPath = values.out ? path.resolve(values.out) : null;
  const csvPath = values.csv ? path.resolve(values.csv) : null;
  assert(!values.resume || outPath, "--resume requires --out");
  // Resolve aliases before writing the first checkpoint, including a default input.
  const canonical = p => fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
  const sources = [mapInfo.mapPath, orderBundle.csvPath].filter(Boolean)
    .map(p => canonical(path.resolve(REPO_ROOT, p)));
  assert(!outPath || !csvPath || canonical(outPath) !== canonical(csvPath), "CSV and JSON output paths must differ");
  for (const p of [outPath, csvPath]) if (p) {
    assert(!sources.includes(canonical(p)), "Output would overwrite a map or order input");
  }
  assert(track === "wall" || !values["post-audit"], "--post-audit requires Track B");
  const provenance = collectProvenance(argv, orderBundle.orderSha256);

  const reportBase = {
    schemaVersion: SCHEMA_VERSION,
    track,
    experimentType: isAa ? "trackA-aa" : (isAbba ? "trackB-abba" : `track-${track}-single`),
    settings: {checkpointVersion: 2, defaults, scenario, audit: Boolean(values.audit),
      postAudit: Boolean(values["post-audit"]), armA: values["arm-a"], armB: values["arm-b"],
      sequence: values.sequence},
    workload: {
      mapId: mapInfo.mapId,
      mapSource: mapInfo.mapSource,
      mapPath: mapInfo.mapPath,
      mapSha256: mapInfo.mapSha256,
      scenario: scenario.id,
      seed,
      durationS,
      drainS,
      totalS: durationS + drainS,
      orderSource: orderBundle.source,
      ordersCsv: orderBundle.csvPath,
      orderCount: orderBundle.orders.length,
      orderSha256: orderBundle.orderSha256,
      rate: orderBundle.inputRate ?? null,
      seedControlsOrders: orderBundle.source === "synthetic"
    },
    provenance
  };

  reportBase.resumeKey = resumeKey(reportBase);
  const resumeState = values.resume ? loadResumeState(outPath, reportBase) : null;

  const persistCheckpoint = (partial) => {
    if (!outPath) return;
    writeAtomic(outPath, JSON.stringify(sealReport({...reportBase, ...partial}), null, 2) + "\n");
  };

  let outcome;
  if (isAa) {
    const armSpec = values["arm-a"] ?? defaults.mode;
    const armConfig = parseArmSpec(armSpec, defaults);
    outcome = runTrackAA({
      scenario,
      orders: orderBundle.orders,
      durationS,
      drainS,
      seed,
      rate,
      armConfig,
      audit: Boolean(values.audit),
      resumeState,
      onCheckpoint: persistCheckpoint
    });
  } else if (isAbba) {
    const sequence = (values.sequence ?? "A,B,B,A").split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
    assert(sequence.length >= 2, "Sequence must contain at least 2 entries");
    const armAConfig = parseArmSpec(values["arm-a"] ?? "baseline", defaults);
    const armBConfig = parseArmSpec(values["arm-b"] ?? "combined", defaults);
    outcome = runTrackWallABBA({
      scenario,
      orders: orderBundle.orders,
      durationS,
      drainS,
      seed,
      rate,
      armAConfig,
      armBConfig,
      sequence,
      postAudit: Boolean(values["post-audit"]),
      resumeState,
      onCheckpoint: persistCheckpoint
    });
  } else {
    const armSpec = values["arm-a"] ?? defaults.mode;
    const armConfig = parseArmSpec(armSpec, defaults);
    const runId = `track-${track}-single-${armConfig.armSpec}`;
    const cached = resumeState?.runsById?.get(runId);
    const run = cached ?? runSingleExperiment({
      runId,
      track,
      arm: "A",
      armConfig,
      scenario,
      orders: orderBundle.orders,
      durationS,
      drainS,
      seed,
      rate,
      audit: Boolean(values.audit)
    });
    const postAudits = [];
    if (track === "wall" && values["post-audit"]) {
      const auditId = `post-audit-${armConfig.armSpec}`;
      const cachedAudit = resumeState?.postAuditsById?.get(auditId);
      postAudits.push(cachedAudit ?? runPostAudit({
        runId: auditId,
        scenario,
        orders: orderBundle.orders,
        durationS,
        drainS,
        seed,
        rate,
        armConfig
      }));
    }
    const postAuditPassed = postAudits.length ? postAudits.every(a => a.windows?.hardConstraints?.passed === true) : null;
    const passed = postAuditPassed === false ? false : run.windows.hardConstraints.passed;
    outcome = {runs: [run], postAudits, postAuditPassed, passed};
  }

  const report = sealReport({...reportBase, ...outcome});

  if (outPath) {
    writeAtomic(outPath, JSON.stringify(report, null, 2) + "\n");
  }
  if (csvPath) {
    writeAtomic(csvPath, formatRunsCsv(report.runs));
  }

  if (outPath) {
    const summaryLines = [
      `[${report.experimentType}] map=${mapInfo.mapId} track=${track} scenario=${scenario.id} seed=${seed} duration=${durationS}s+${drainS}s passed=${report.passed}`
    ];
    if (report.aa) {
      summaryLines.push(`  AA diff: diffOrders=${report.aa.diffOrders}/${report.aa.totalOrders} (${report.aa.diffPct.toFixed(4)}%), maxDeltaS=${report.aa.maxDeltaS}`);
    }
    if (report.abba) {
      const fmt = v => (Number.isFinite(v) ? v.toFixed(2) : "n/a");
      summaryLines.push(
        `  Arm A (${report.abba.armA.armSpec}): medianAdvanceWallMs=${fmt(report.abba.armA.advanceWallMs.medianMs)}, deliveredMean=${fmt(report.abba.armA.deliveredMean)}, p95S=${fmt(report.abba.armA.latencyP95MeanS)}`
      );
      summaryLines.push(
        `  Arm B (${report.abba.armB.armSpec}): medianAdvanceWallMs=${fmt(report.abba.armB.advanceWallMs.medianMs)}, deliveredMean=${fmt(report.abba.armB.deliveredMean)}, p95S=${fmt(report.abba.armB.latencyP95MeanS)}`
      );
    }
    if (report.postAudits?.length) {
      for (const a of report.postAudits) {
        summaryLines.push(`  Separate logical audit (${a.armSpec}): passed=${a.windows?.hardConstraints?.passed} violations=${a.windows?.hardConstraints?.totalViolations}`);
      }
    }
    summaryLines.push(`  Report written: ${outPath}`);
    if (csvPath) summaryLines.push(`  CSV written: ${csvPath}`);
    process.stdout.write(summaryLines.join("\n") + "\n");
  } else {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  }

  if (report.passed === false) {
    process.exitCode = 1;
  }
  return report;
}

if (require.main === module) {
  main();
}

module.exports = {
  SCHEMA_VERSION,
  ENGINE_LOAD_ORDER,
  loadEngine,
  loadMapPack,
  reloadEngineForMap,
  loadScenario,
  cloneOrders,
  buildOrders,
  parseArmSpec,
  buildWorldConfig,
  collectProvenance,
  runSingleExperiment,
  runTrackAA,
  runTrackWallABBA,
  runPostAudit,
  summarizeArmRuns,
  formatRunsCsv,
  parseCliArgs,
  main
};
