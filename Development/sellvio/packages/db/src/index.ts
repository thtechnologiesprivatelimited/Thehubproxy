import { neon, Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { drizzle as drizzleWs } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";

export function createDb(databaseUrl: string) {
  const sql = neon(databaseUrl);
  return drizzle(sql, { schema });
}

export type Database = ReturnType<typeof createDb>;

/**
 * Create a Pool-based drizzle instance that supports .transaction().
 * Use this when you need atomic multi-statement transactions (e.g. webhook order creation).
 * The neon HTTP driver does not support transactions, so this uses the websocket Pool driver.
 */
export function createPoolDb(databaseUrl: string) {
  const pool = new Pool({ connectionString: databaseUrl });
  return drizzleWs(pool, { schema });
}

export type PoolDatabase = ReturnType<typeof createPoolDb>;

export * from "./schema";
export { schema };
