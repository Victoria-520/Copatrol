/** Classic scripts and the CLI intentionally load the same global engine.
 * Only type the shared wire contracts here. Optional experimental fields
 * beyond the public boundary are dynamic and checked by runtime audits.
 */
interface EstimateOrder {
  id: string;
  releaseAtS: number;
  pickupS?: number;
  dropoffS?: number;
  firstPickupStartS?: number | null;
  firstLoadCompleteS?: number | null;
  deliveredAtS?: number | null;
  status?: string;
  lastStatus?: string;
}
interface HardEvidence {
  totalViolations?: number | null;
  audited?: boolean;
  passed?: boolean | null;
  auditScope?: string;
  collisions?: number;
  overload?: number;
  overloadViolations?: number;
  lostCargo?: number;
  lostOrDuplicatedCargo?: number;
  illegalReservations?: number;
  energyViolations?: number;
  narrowLaneViolations?: number;
  violations?: unknown[];
  error?: string | null;
}
interface BudgetSettings {
  budgetMode?: "logical" | "wall";
  webWallClock?: boolean;
  logicalUnitsPerMs?: number | null;
  countLogicalWork?: boolean;
}
interface BudgetClock {
  mode: string;
  unitsPerMs: number;
  tick(cost?: number): void;
  now(): number;
  wallNow(): number;
  snapshot(): {mode: string; units: number; logicalMs: number; unitsPerMs: number};
}
interface CalendarRow {
  owner: string;
  keys: string[];
  box: number[] | null;
  t0: number;
  t1: number;
}
interface WorldSummary {
  released:number; delivered:number; backlog:number; pending:number; reserved:number; onboard:number;
  [field:string]: any;
}
interface WarehouseInstance {
  time: number;
  orders: (EstimateOrder & Record<string,any>)[];
  vehicles: Record<string,any>[];
  budgetClock: BudgetClock;
  bookings: {cells: Map<string | symbol,CalendarRow[]>; [field:string]:any};
  summary(): WorldSummary;
  advance(until: number, includeSummary?: true): WorldSummary;
  advance(until: number, includeSummary: false): void;
  [field:string]:any;
}
interface WarehouseMapData {
  mapId: string;
  inputs: Record<string,any>[];
  outputs: Record<string,any>[];
  defaultInputRate: number;
  getMapPack(): Record<string,any>;
  makeOrders(mode: string,seed: number,seconds: number,totalRate?: number): EstimateOrder[];
  makeScenarioOrders(scenario: Record<string,unknown>, generator?:WarehouseMapData["makeOrders"]): EstimateOrder[];
  [field:string]:any;
}
declare var WarehouseData: WarehouseMapData;
declare var WarehouseSimulation: {World:new (config: Record<string,any>)=>WarehouseInstance;[field:string]:any};
declare var WarehouseMotion: {
  EPS: number;
  findPath(from:number[],to:number[],type:string,extra?:unknown[],variant?:string,
    options?:Record<string,any>,reportContext?:(kind:string)=>void): any;
  [field:string]:any;
};
declare var WarehouseMapPacks: typeof import("../engine/map-packs");
declare var CoPatrolScenarios: ({id:string,description?:string,playback?:number,durationS:number} & Record<string,any>)[];
declare var CoPatrolView: {ready:boolean;playing:boolean;loopRunning:boolean;time:number;coordinationVariant:string;
  commitWindowS:number|null;select(id:string):void;[field:string]:any};
interface Window {
  __getWorld?: ()=>WarehouseInstance;
  WarehouseData: WarehouseMapData;
  initWarehouseMotion: ()=>void;
  initWarehouseSimulation: ()=>void;
}

declare function initWarehouseMapPacks():void;
declare function initWarehouseData(pack?: Record<string,unknown> | string):void;
declare function initWarehouseMotion():void;
declare function initWarehouseBudgetClock():void;
declare function initWarehouseCoordination():void;
declare function initWarehouseCoordinationParking():void;
declare function initWarehouseCoordinationScore():void;
declare function initWarehouseCoordinationDispatch():void;
declare function initWarehouseRelay():void;
declare function initWarehouse04():void;
declare function initWarehouseEta2b():void;
declare function initWarehouseCoordinationWorld():void;
declare function initWarehouseSimulation():void;
declare function initWarehouseStaticBudgetTable():void;

declare var WarehouseCoordination: {RollingSearch:new (settings:object)=>Record<string,any>;[key:string]:any};
declare var WarehouseCoordinationParking: {rank:Function;init:Function;auditParking:Function};
declare var WarehouseCoordinationDispatch: {propose:Function;accept:Function;valid:Function};
declare var WarehouseCoordinationScore: {scorePlan:Function;lateDeliveryPenalty:(late:number)=>number};

// Typed lookups of the workbench controls and its dynamic option switches.
interface WorkbenchControls {
  "abCompareDetails": HTMLDetailsElement;
  "abMetricsTable": HTMLTableElement;
  "advancedCoordination": HTMLDetailsElement;
  "algorithmForm": HTMLFormElement;
  "algorithmOptions": HTMLDialogElement;
  "cancelAlgorithmOptions": HTMLButtonElement;
  "clearOrdersCsv": HTMLButtonElement;
  "clock": HTMLOutputElement;
  "compareCurrentB": HTMLButtonElement;
  "enableBatchPriority": HTMLInputElement;
  "enableLllg": HTMLInputElement;
  "enableLtm": HTMLInputElement;
  "exportReportCsv": HTMLButtonElement;
  "exportReportJson": HTMLButtonElement;
  "handoffMode": HTMLSelectElement;
  "heatmapCanvas": HTMLCanvasElement;
  "importMapJson": HTMLInputElement;
  "importOrdersCsv": HTMLInputElement;
  "inputRate": HTMLSelectElement;
  "jumpBurst": HTMLButtonElement;
  "jumpBypass": HTMLButtonElement;
  "jumpLate300": HTMLButtonElement;
  "jumpLate90": HTMLButtonElement;
  "loadReportA": HTMLInputElement;
  "loadReportB": HTMLInputElement;
  "old5Pen": HTMLInputElement;
  "openAlgorithmOptions": HTMLButtonElement;
  "orderFilter": HTMLSelectElement;
  "orderSearch": HTMLInputElement;
  "orderTrackerDetails": HTMLDetailsElement;
  "orderTrackerTable": HTMLTableElement;
  "overlayBattery": HTMLInputElement;
  "overlayBottlenecks": HTMLInputElement;
  "overlayConflictLinks": HTMLInputElement;
  "overlayHeatmap": HTMLInputElement;
  "overlayPortBadges": HTMLInputElement;
  "pinBaselineA": HTMLButtonElement;
  "play": HTMLButtonElement;
  "prefixFixture": HTMLSelectElement;
  "prefixHorizon": HTMLSelectElement;
  "prefixPolicy": HTMLSelectElement;
  "prefixResult": HTMLDetailsElement;
  "restart": HTMLButtonElement;
  "rev1": HTMLInputElement;
  "rev11": HTMLInputElement;
  "rev2": HTMLInputElement;
  "rev4": HTMLInputElement;
  "rev5": HTMLInputElement;
  "rev7": HTMLInputElement;
  "robot": HTMLSelectElement;
  "robotTable": HTMLTableElement;
  "runPrefixTrial": HTMLButtonElement;
  "scale": HTMLSelectElement;
  "scenario": HTMLSelectElement;
  "selectBudgetMode": HTMLSelectElement;
  "selectCommit": HTMLSelectElement;
  "selectCoordination": HTMLSelectElement;
  "selectLegacy": HTMLInputElement;
  "selectMapPack": HTMLSelectElement;
  "selectSpatial": HTMLSelectElement;
  "showLabels": HTMLInputElement;
  "showRoute": HTMLInputElement;
  "step": HTMLButtonElement;
  "stopPrefixTrial": HTMLButtonElement;
  "timelineLive": HTMLButtonElement;
  "timelineNext": HTMLButtonElement;
  "timelinePrev": HTMLButtonElement;
  "timelineScrub": HTMLInputElement;
  "zoomIn": HTMLButtonElement;
  "zoomOut": HTMLButtonElement;
  "zoomReset": HTMLButtonElement;
}
type WorkbenchElement<K extends string> = K extends keyof WorkbenchControls ? WorkbenchControls[K] :
  string extends K ? HTMLElement & {checked?:boolean,disabled?:boolean,value?:string} : HTMLElement;
declare var WarehouseRelay: {Relay:new (world:object)=>Record<string,any>};
declare var WarehouseCoordinationWorld: {Controller:new (world:object)=>Record<string,any>};
interface DeferDecision {
  decision:string; layer:string; reasons?:string[]; nativeCalls?:number;
  lookupStatus?:string; lookupReason?:string; margin?:number; fine?:{margin?:number};
  rough?: {covered?:boolean}; budgetKey?:string; budget?:number; routeKey?:string;
  [key:string]:any;
}
