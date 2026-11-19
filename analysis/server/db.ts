// Backwards-compatible entry. New composition code imports infrastructure/sqlite/store.
export { jobFingerprint } from "./infrastructure/sqlite/encoding.ts";
export { WorkbenchStore, openDatabase } from "./infrastructure/sqlite/store.ts";
