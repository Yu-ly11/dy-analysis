import type { DatabaseSync } from "node:sqlite";
export interface StoreContext {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  transaction<T>(work: () => T): T;
  getSetting(key: string): any;
  setSetting(key: string, value: unknown): void;
  addEvent(
    type: string,
    payload: unknown,
  ): { id: number; type: string; payload: unknown; createdAt: number };
}
