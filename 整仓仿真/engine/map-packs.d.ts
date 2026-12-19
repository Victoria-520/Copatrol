// Public CommonJS surface of the deterministic AJV bundle. Its runtime body
// is checked by scripts/sync-map-packs.cjs against the JSON schema and files.
interface MapRegistry {
  readonly defaultId: string;
  readonly packs: Record<string,Record<string,any>>;
  list(): string[];
  get(id?:string): Record<string,any> | null;
  has(id:string): boolean;
  validateSchema: import("ajv").ValidateFunction;
}
declare const registry: MapRegistry;
export = registry;
