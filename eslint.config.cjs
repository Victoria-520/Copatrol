"use strict";
const globals=require("globals");
// Classic browser <script> / Blob worker entry points are shared by name.
// Keep the allow-list explicit: extra implicit globals should fail the build.
const exposed=[
  "WarehouseBudgetClock","WarehouseCoordination","WarehouseCoordination04","WarehouseCoordinationDispatch",
  "WarehouseCoordinationEta2b","WarehouseCoordinationParking","WarehouseCoordinationScore",
  "WarehouseCoordinationWorld","WarehouseData","WarehouseMapPacks","WarehouseMotion","WarehousePublicEnergy",
  "WarehouseRelay","WarehouseSimulation","WarehouseStaticBudgetTable","WarehouseStaticBudgets","CoPatrolPrefixOptions",
  "initPrefixParking","runPrefixTrial","transitGuidance",
  "CoPatrolScenarios","CoPatrolView","CoPatrolViewHelpers","initWarehouse04","initWarehouseBudgetClock",
  "initWarehouseCoordination","initWarehouseCoordinationDispatch","initWarehouseCoordinationParking",
  "initWarehouseCoordinationScore","initWarehouseCoordinationWorld","initWarehouseData","initWarehouseEta2b",
  "initWarehouseMapPacks","initWarehouseMotion","initWarehouseRelay","initWarehouseSimulation",
  "initWarehouseStaticBudgetTable","createWarehouseWorker","loadLegacyWarehouse"
];
module.exports=[
  {
    files:["**/*.{cjs,mjs,js}"],
    languageOptions:{
      ecmaVersion:"latest",
      globals:{...globals.node,...Object.fromEntries(exposed.map(name=>[name,"readonly"]))}
    },
    rules:{
      "no-undef":"error","no-const-assign":"error","no-unreachable":"error",
      "no-func-assign":"error","no-class-assign":"error","no-duplicate-case":"error",
      "no-dupe-keys":"error","no-dupe-class-members":"error","no-dupe-args":"error",
      "no-dupe-else-if":"error","no-cond-assign":"error","no-async-promise-executor":"error",
      "no-fallthrough":"error","no-self-assign":"error","no-unsafe-finally":"error",
      "no-sparse-arrays":"error","no-unsafe-negation":"error","no-unsafe-optional-chaining":"error",
      "no-promise-executor-return":"error","no-loss-of-precision":"error","no-obj-calls":"error",
      "getter-return":"error","use-isnan":"error","valid-typeof":"error"
    }
  },
  {
    files:["**/*.js","**/e2e-workbench.cjs"],
    languageOptions:{globals:{...globals.browser,...globals.worker}}
  },
  {files:["**/*.js"],languageOptions:{sourceType:"script"}}
];
