import { createDb, createPoolDb, type Database, type PoolDatabase } from "@repo/db";

let db: Database | null = null;
let poolDb: PoolDatabase | null = null;

export function getDb(): Database {
  if (!db) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error("DATABASE_URL environment variable is not set");
    }
    db = createDb(url);
  }
  return db;
}

/**
 * Get a Pool-based drizzle instance that supports .transaction().
 * Use for operations requiring atomicity (e.g. order + order items insertion).
 */
export function getPoolDb(): PoolDatabase {
  if (!poolDb) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error("DATABASE_URL environment variable is not set");
    }
    poolDb = createPoolDb(url);
  }
  return poolDb;
}
