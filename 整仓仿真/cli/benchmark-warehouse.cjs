"use strict";

const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {performance} = require("node:perf_hooks");
const {parseArgs} = require("node:util");
const {readOrders, inspect, verifyOrderState} = require("./scenario-checks.cjs");
const {compareRuns, distribution, observationWindows, scoreOrders} = require("./warehouse-score.cjs");

const recordedCutoffS = 600;
const sampleFile = path.join(__dirname, "..", "\u6570\u636e", "CoPatrol_\u65e5\u5e38600\u79d2\u5305\u88f9\u660e\u7ec6.csv");
const sampleName = path.basename(sampleFile);
const usage = [
  "node cli/benchmark-warehouse.cjs <baseline|combined> [--checkpoints=600,650,900]",
  "  [--curve-step=10] [--prefix-horizon=30] [--coordination-budget-ms=200] [--budget-mode=wall|logical] [--logical-units-per-ms=N]",
  "  [--no-lllg] [--no-ltm] [--certified-homes] [--joint-tree | --no-joint-tree] [--commit-tree-anchors] [--batch-priority] [--safe-take-send]",
  "  [--late-recovery-04] [--eta2b] [--no-timing]",
  "  [--arrival-mode=frozen|continuous] [--tail-seed=20261111] [--tail-rate=12] [--audit] [--label=...] [--output=file]",
  "  [--no-anchor-group-override, requires --commit-tree-anchors]",
  "  [--direct-two-order-swap --direct-two-order-out-limit=S --direct-two-order-slack=S --direct-two-order-budget-ms=MS] (baseline only)",
  "  [--online-dispatch] [--relay] [--parking-repair, requires --commit-tree-anchors]",
  "  [--direct-pickup-eta] [--no-old5] (baseline only)",
  "  [--stable-straight] (combined only)",
  "  [--known-blocker-memo] (combined only)",
  "  [--legal-charge-hold] (combined only)",
  "  [--experimental-urgent-slot, combined only]",
  "node cli/benchmark-warehouse.cjs --compare <results.json> <results.json> [...] [--output=file]"
].join("\n");

function captureTiming(run) {
  const samples = {};
  const restore = [];
  function wrap(target, name, sample = name) {
    const original = target[name];
    if (typeof original !== "function") return;
    const times = samples[sample] = [];
    target[name] = function(...args) {
      const start = performance.now();
      try {
        return original.apply(this, args);
      } finally {
        times.push(performance.now() - start);
      }
    };
    restore.push(() => { target[name] = original; });
  }
  const world = WarehouseSimulation.World.prototype;
  for (const method of ["schedule", "dispatch", "dispatchCombined", "resumeDeliveryPrefix", "commitDeliveryPrefix", "findBooking"]) {
    wrap(world, method);
  }
  wrap(WarehouseMotion, "findPath");
  wrap(WarehouseMotion.Reservations.prototype, "earliest", "reservationEarliest");
  const start = performance.now();
  try {
    const result = run();
    const summarize = (times) => ({
      ...distribution(times, "Ms"),
      totalMs: times.reduce((sum, time) => sum + time, 0)
    });
    return {...result, timing: {
      wallMs: performance.now() - start,
      ...Object.fromEntries(Object.entries(samples).map(([name, times]) => [name, summarize(times)]))
    }};
  } finally {
    restore.forEach(reset => reset());
  }
}

function simulate(config, orders, auditEnabled) {
  const scenario = globalThis.CoPatrolScenarios[0];
  // Set the duration once so extending observations cannot alter the preceding run.
  const world = new WarehouseSimulation.World({
    ...scenario, durationS: Infinity,
    orderRecords: orders, orderCutoffS: config.arrivalCutoffS, nearbyDispatch: true,
    spatialVariant: config.spatialVariant, coordinationVariant: config.coordinationVariant,
    prefixHorizonS: config.prefixHorizonS, coordinationBudgetMs: config.coordinationBudgetMs,
    coordinationCertifiedHomes: config.coordinationCertifiedHomes,
    coordinationJointTree: config.coordinationJointTree,
    coordinationCommitAnchors: config.coordinationCommitAnchors,
    coordinationAnchorGroupOverrides: config.coordinationAnchorGroupOverrides,
    coordinationBatchPriority: config.coordinationBatchPriority,
    ...(config.coordinationSafeTakeSend===true?{coordinationSafeTakeSend:true}:{}),
    coordinationOnlineDispatch: config.coordinationOnlineDispatch,
    ...(config.directTwoOrderSwap ? {directTwoOrderSwap:config.directTwoOrderSwap} : {}),
    ...(config.coordinationStableStraight===true ? {coordinationStableStraight:true} : {}),
    ...(config.coordinationKnownBlockerMemo===true ? {coordinationKnownBlockerMemo:true} : {}),
    ...(config.experimentalSinglePendingPickupEta===true ? {experimentalSinglePendingPickupEta:true} : {}),
    ...(config.legalChargeHold===true ? {legalChargeHold:true} : {}),
    ...(config.old5SecondPenQuote===false ? {old5SecondPenQuote:false} : {}),
    ...(config.lateRecovery04===true ? {lateRecovery04:true} : {}),
    ...(config.eta2b===true ? {eta2b:true, eta2bPreTailReject:true} : {}),
    ...(config.budgetMode ? {budgetMode:config.budgetMode} : {}),
    ...(config.logicalUnitsPerMs != null ? {logicalUnitsPerMs:config.logicalUnitsPerMs} : {}),
    experimentalUrgentSlot: config.experimentalUrgentSlot===true,
    coordinationJointParkingRepair: config.coordinationJointParkingRepair,
    coordinationRelay: config.coordinationRelay,
    coordinationLocalGuidance: config.coordinationLocalGuidance, coordinationTraffic: config.coordinationTraffic
  });
  const activeVariant = world.coordinationVariant ?? "baseline";
  assert.equal(activeVariant, config.coordinationVariant, "Requested variant is unavailable in the warehouse engine");
  if (activeVariant === "combined") {
    assert.equal(world.coordinationMetrics.certifiedHomes, Boolean(config.coordinationCertifiedHomes));
    assert.equal(world.coordinationMetrics.jointTreeLimit>0, config.coordinationJointTree);
    assert.equal(world.coordinationMetrics.jointCommitAnchors, config.coordinationCommitAnchors);
    assert.equal(world.coordinationMetrics.jointAnchorGroupOverrides, config.coordinationAnchorGroupOverrides);
    assert.equal(world.coordinationMetrics.batchPriority, config.coordinationBatchPriority);
    assert.equal(world.coordinationMetrics.localGuidance, config.coordinationLocalGuidance);
    assert.equal(world.coordinationMetrics.traffic, config.coordinationTraffic);
  }
  const curveTimes = new Set([0, ...config.checkpoints]);
  const inspectTimes = new Set([0]);
  const untilS = config.checkpoints.at(-1);
  for (let timeS = config.curveStepS; timeS < untilS; timeS += config.curveStepS) curveTimes.add(timeS);
  for (let timeS = config.safetySampleStepS; timeS < untilS; timeS += config.safetySampleStepS) inspectTimes.add(timeS);
  inspectTimes.add(untilS);
  const observeTimes = [...new Set([...curveTimes, ...inspectTimes])].sort((a, b) => a - b);
  const checkpoints = [], curve = [];
  let sampled = 0;
  for (const timeS of observeTimes) {
    world.advance(timeS, false);
    if (inspectTimes.has(timeS)) {
      inspect(world);
      sampled++;
    }
    if (!curveTimes.has(timeS)) continue;
    const score = scoreOrders(world.orders, timeS, config.epsilon);
    const {pending, onboard, reserved} = verifyOrderState(world, score);
    curve.push({
      timeS, released: score.released, delivered: score.delivered, backlog: score.backlog,
      pending, reserved, onboard, pickupViolations: score.firstPickup.violations
    });
    if (config.checkpoints.includes(timeS)) {
      const worldMetrics = world.summary();
      const coordination = structuredClone(world.coordinationMetrics ?? null);
      if (coordination) {
        coordination.roundTiming = distribution(coordination.roundMs, "Ms");
        coordination.firstCommitTiming = distribution(coordination.firstCommitMs, "Ms");
        coordination.timeoutRate = coordination.rounds ? coordination.timeouts / coordination.rounds : null;
      }
      checkpoints.push({
        timeS, ...score, pending, reserved, onboard, waitingToDepart: worldMetrics.waitingToDepart,
        emptyAfterDeliveryM: worldMetrics.emptyAfterDeliveryM, charges: worldMetrics.charges,
        activeRobots: worldMetrics.activeRobots, servedRobots: worldMetrics.servedRobots,
        totalRobotMeters: world.robots.reduce((sum, vehicle) => sum + vehicle.meters, 0),
        coordination
      });
    }
  }
  assert.equal(world.orders.length, orders.length, "Recorded arrivals changed during the run");
  return {
    checkpoints, windows: observationWindows(checkpoints), curve, memory: {maxRssKiB: process.resourceUsage().maxRSS, heapUsedBytes: process.memoryUsage().heapUsed},
    safety: {status: "passed", sampledPoses: sampled, checkedOrderStates: curve.length, fullActionAudit: auditEnabled},
    orders: world.orders.map(order => ({
      id: order.id, releaseAtS: order.releaseAtS,
      firstPickupStartS: order.firstPickupStartS ?? null, deliveredAtS: order.deliveredAtS ?? null,
      lastStatus: order.status
    }))
  };
}

function main() {
  const {positionals, values} = parseArgs({
    allowPositionals: true,
    options: {
      compare: {type: "boolean"}, audit: {type: "boolean"}, help: {type: "boolean"}, output: {type: "string"},
      checkpoints: {type: "string", default: "600,650,900"}, label: {type: "string"},
      "curve-step": {type: "string", default: "10"}, "prefix-horizon": {type: "string", default: "30"},
      "coordination-budget-ms": {type: "string", default: "200"},
      "budget-mode": {type: "string"},
      "logical-units-per-ms": {type: "string"},
      "late-recovery-04": {type: "boolean"},
      "eta2b": {type: "boolean"},
      "no-timing": {type: "boolean"},
      "certified-homes": {type: "boolean"}, "batch-priority": {type: "boolean"}, "joint-tree": {type: "boolean"}, "no-joint-tree": {type: "boolean"}, "no-lllg": {type: "boolean"}, "no-ltm": {type: "boolean"},
      "commit-tree-anchors": {type: "boolean"},
      "safe-take-send": {type: "boolean"},
      "online-dispatch": {type: "boolean"},
      "direct-two-order-swap": {type: "boolean"},
      "direct-two-order-out-limit": {type: "string"}, "direct-two-order-slack": {type: "string"},
      "direct-two-order-budget-ms": {type: "string"},
      "stable-straight": {type: "boolean"},
      "known-blocker-memo": {type: "boolean"},
      "direct-pickup-eta": {type: "boolean"},
      "no-old5": {type: "boolean"},
      "legal-charge-hold": {type: "boolean"},
      "experimental-urgent-slot": {type: "boolean"},
      "parking-repair": {type: "boolean"},
      "relay": {type: "boolean"},
      "no-anchor-group-override": {type: "boolean"},
      "arrival-mode": {type: "string", default: "frozen"}, "tail-seed": {type: "string"}, "tail-rate": {type: "string"}
    }
  });
  if (values.help || !positionals.length) {
    process.stdout.write(usage + "\n");
    return;
  }
  const pairEnabled=Boolean(values["direct-two-order-swap"]);
  const pairArgs=["direct-two-order-out-limit","direct-two-order-slack","direct-two-order-budget-ms"];
  assert(pairEnabled?pairArgs.every(key=>values[key]?.trim()):pairArgs.every(key=>values[key]===undefined),
    "Provide all three explicit direct-two-order settings with --direct-two-order-swap");
  assert(!values.compare||!pairEnabled,"--direct-two-order-swap requires a baseline run");
  let result;
  if (values.compare) {
    assert(!values["safe-take-send"], "--safe-take-send requires a combined run");
    assert(!values["no-old5"], "--no-old5 requires a baseline run");
    const runs = positionals.map(file => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")));
    result = compareRuns(runs);
  } else {
    const [coordinationVariant] = positionals;
    assert(positionals.length === 1 && ["baseline", "combined"].includes(coordinationVariant), usage);
    const positive = (value, name) => {
      const number = Number(value);
      assert(Number.isFinite(number) && number > 0, "Invalid " + name);
      return number;
    };
    const checkpoints = values.checkpoints.split(",").map(value => positive(value, "checkpoint"));
    assert(checkpoints.every((timeS, index) => index === 0 || timeS > checkpoints[index - 1]),
      "Checkpoints must strictly increase");
    require("../engine/warehouse-data.js");
    require("../engine/budget-clock.js");
    require("../engine/motion.js");
    if (coordinationVariant === "combined") {
      require("../engine/coordination.js");
      require("../engine/coordination-parking.js");
      require("../engine/coordination-score.js");
      require("../engine/coordination-dispatch.js");
      require("../engine/coordination-relay.js");
      require("../engine/coordination-04.js");
      require("../engine/coordination-eta2b.js");
      require("../engine/coordination-world.js");
    }
    require("../engine/static-budget-table.js");
    require("../engine/simulation.js");
    globalThis.CoPatrolScenarios = [];
    require("../\u573a\u666f/\u65e5\u5e38.js");
    const seed = globalThis.CoPatrolScenarios[0].seed;
    const arrivalMode = values["arrival-mode"];
    assert(["frozen", "continuous"].includes(arrivalMode), "Invalid arrival mode");
    const continuous = arrivalMode === "continuous";
    assert(continuous || (values["tail-seed"] === undefined && values["tail-rate"] === undefined),
      "Provide tail options with --arrival-mode=continuous");
    const tailSeed = continuous ? Number(values["tail-seed"] ?? seed) : null;
    assert(tailSeed === null || (Number.isInteger(tailSeed) && tailSeed >= 0 && tailSeed <= 0xffffffff),
      "Invalid synthetic tail seed");
    const tailRate = continuous ? positive(values["tail-rate"] ?? WarehouseData.defaultInputRate, "tail rate") : null;
    const untilS = checkpoints.at(-1);
    const arrivalCutoffS = continuous ? Math.max(recordedCutoffS, untilS) : recordedCutoffS;
    const recorded = readOrders(sampleFile).filter(order => order.releaseAtS <= recordedCutoffS);
    assert.equal(recorded.length, 146, "Expected the 146-order recorded workload");
    const tail = continuous ? WarehouseData.makeOrders("normal", tailSeed, arrivalCutoffS - recordedCutoffS, tailRate)
      .map(order => ({...order, id: "tail-" + order.id, releaseAtS: recordedCutoffS + order.releaseAtS}))
      .filter(order => order.releaseAtS > recordedCutoffS && order.releaseAtS <= arrivalCutoffS) : [];
    const orders = [...recorded, ...tail];
    const combined = coordinationVariant === "combined";
    assert(!pairEnabled||!combined,"--direct-two-order-swap requires baseline");
    let directTwoOrderSwap;
    if(pairEnabled){
      const minSlackS=Number(values["direct-two-order-slack"]);
      assert(Number.isFinite(minSlackS)&&minSlackS>=0,"Invalid direct-two-order slack");
      directTwoOrderSwap={minSlackS,finalOutLimitS:positive(values["direct-two-order-out-limit"],"direct-two-order OUT limit"),
        budgetMs:positive(values["direct-two-order-budget-ms"],"direct-two-order budget")};
    }
    assert(!values["safe-take-send"] || combined, "--safe-take-send requires combined");
    assert(combined || !values["no-lllg"] && !values["no-ltm"] && !values["certified-homes"] && !values["batch-priority"] && !values["joint-tree"] && !values["no-joint-tree"], "Coordination options apply to the combined scheduler");
    assert(!(values["joint-tree"] && values["no-joint-tree"]), "Choose a single joint-tree setting");
    assert(!values["commit-tree-anchors"] || combined && values["joint-tree"], "--commit-tree-anchors requires combined --joint-tree");
    assert(!values["no-anchor-group-override"] || values["commit-tree-anchors"], "--no-anchor-group-override requires --commit-tree-anchors");
    const coordinationLocalGuidance = combined && !values["no-lllg"];
    assert(!values["parking-repair"] || values["commit-tree-anchors"], "--parking-repair requires --commit-tree-anchors");
    assert(combined || !(values["online-dispatch"] || values.relay), "Online dispatch and relay require combined");
    assert(combined || !values["stable-straight"], "--stable-straight requires combined");
    assert(combined || !values["known-blocker-memo"], "--known-blocker-memo requires combined");
    assert(!combined || !values["direct-pickup-eta"], "--direct-pickup-eta requires baseline");
    assert(!combined || !values["no-old5"], "--no-old5 requires baseline");
    assert(combined || !values["legal-charge-hold"], "--legal-charge-hold requires combined");
    assert(combined || !values["experimental-urgent-slot"], "--experimental-urgent-slot requires combined");
    assert(combined || !values["late-recovery-04"], "--late-recovery-04 requires combined");
    assert(combined || !values["eta2b"], "--eta2b requires combined");
    const budgetMode = values["budget-mode"] ?? null;
    if (budgetMode !== null) {
      assert(["wall", "logical"].includes(budgetMode), "Invalid --budget-mode (use wall or logical)");
    }
    const logicalUnitsPerMs = values["logical-units-per-ms"] !== undefined
      ? positive(values["logical-units-per-ms"], "logical-units-per-ms")
      : null;
    const coordinationTraffic = combined && !values["no-ltm"];
    const config = {
      scenario: "normal", seed, orderSource: sampleName, arrivalMode, recordedCutoffS,
      recordedOrders: recorded.length, syntheticTailOrders: tail.length, tailSeed, tailRate,
      orderSha256: createHash("sha256").update(JSON.stringify(orders)).digest("hex"),
      arrivalCutoffS, checkpoints, coordinationVariant, spatialVariant: "dstar_lite", postDeliveryPolicy: "nearby",
      coordinationLocalGuidance, coordinationTraffic,
      coordinationOnlineDispatch: Boolean(values["online-dispatch"]),
      ...(directTwoOrderSwap ? {directTwoOrderSwap} : {}),
      ...(values["stable-straight"] ? {coordinationStableStraight: true} : {}),
      ...(values["known-blocker-memo"] ? {coordinationKnownBlockerMemo: true} : {}),
      ...(values["direct-pickup-eta"] ? {experimentalSinglePendingPickupEta: true} : {}),
      ...(values["no-old5"] ? {old5SecondPenQuote: false} : {}),
      ...(values["legal-charge-hold"] ? {legalChargeHold: true} : {}),
      ...(values["experimental-urgent-slot"] ? {experimentalUrgentSlot: true} : {}),
      ...(values["late-recovery-04"] ? {lateRecovery04: true} : {}),
      ...(values["eta2b"] ? {eta2b: true, eta2bPreTailReject: true} : {}),
      ...(budgetMode ? {budgetMode} : {}),
      ...(logicalUnitsPerMs != null ? {logicalUnitsPerMs} : {}),
      coordinationJointParkingRepair: Boolean(values["parking-repair"]),
      coordinationRelay: Boolean(values["relay"]),
      coordinationJointTree: combined && Boolean(values["joint-tree"]),
      coordinationCommitAnchors: combined && Boolean(values["commit-tree-anchors"]),
      coordinationAnchorGroupOverrides: Boolean(values["commit-tree-anchors"] && !values["no-anchor-group-override"]),
      coordinationBatchPriority: combined && Boolean(values["batch-priority"]),
      ...(values["safe-take-send"]?{coordinationSafeTakeSend:true}:{}),
      coordinationCertifiedHomes: combined && Boolean(values['certified-homes']),
      curveStepS: positive(values["curve-step"], "curve step"),
      prefixHorizonS: combined ? positive(values["prefix-horizon"], "prefix horizon") : null,
      coordinationBudgetMs: combined ? positive(values["coordination-budget-ms"], "coordination budget") : null,
      safetySampleStepS: 2, epsilon: WarehouseMotion.EPS
    };
    const auditEnabled = Boolean(values.audit);
    const noTiming = Boolean(values["no-timing"]);
    const run = () => simulate(config, orders, auditEnabled);
    let measured;
    if (auditEnabled) {
      measured = require("./scenario-audit.cjs").auditScenario(run);
    } else if (noTiming) {
      const started = performance.now();
      const simResult = run();
      measured = {...simResult, timing: {wallMs: performance.now() - started, uninstrumented: true}};
    } else {
      measured = captureTiming(run);
    }
    const defaultLabel = [
      coordinationVariant,
      ...(pairEnabled ? [
        "direct-two-order-swap",
        "out" + directTwoOrderSwap.finalOutLimitS,
        "slack" + directTwoOrderSwap.minSlackS,
        "pairbudget" + directTwoOrderSwap.budgetMs
      ] : []),
      ...[
        "batch-priority",
        "joint-tree",
        "commit-tree-anchors",
        "no-anchor-group-override",
        "no-joint-tree",
        "certified-homes",
        "no-lllg",
        "no-ltm",
        "online-dispatch",
        "parking-repair",
        "relay",
        "safe-take-send",
        "stable-straight",
        "known-blocker-memo",
        "direct-pickup-eta",
        "legal-charge-hold",
        "experimental-urgent-slot",
        "late-recovery-04",
        "eta2b",
        "no-old5"
      ].filter(key => values[key]),
      ...(budgetMode === "logical" ? ["logical"] : []),
      ...(combined && config.prefixHorizonS !== 30 ? ["ph" + config.prefixHorizonS] : []),
      ...(combined && config.coordinationBudgetMs !== 200 ? ["budget" + config.coordinationBudgetMs] : [])
    ].join("-");
    result = {
      schemaVersion: 1, label: values.label ?? defaultLabel, config, ...measured,
      environment: {
        node: process.version, platform: process.platform, osRelease: os.release(), arch: process.arch,
        cpu: os.cpus()[0]?.model ?? null, logicalCpus: os.cpus().length
      }
    };
    if (measured.audit) {
      result.safety.actionAudit = measured.audit;
      delete result.audit;
    }
  }
  const json = JSON.stringify(result, null, 2) + "\n";
  if (values.output) fs.writeFileSync(values.output, json);
  else process.stdout.write(json);
}
if (require.main === module) main();
module.exports = {verifyOrderState};
