import type { Context, Next } from "hono";
import { randomUUID } from "crypto";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type LogLevel = "info" | "warn" | "error";

interface LogContext {
  requestId?: string;
  correlationId?: string;
  tenantId?: string;
  userId?: string;
  [key: string]: unknown;
}

interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  correlationId?: string;
  requestId?: string;
  tenantId?: string;
  userId?: string;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const isDev = process.env.NODE_ENV !== "production";

function formatDev(entry: LogEntry): string {
  const { timestamp, level, message, correlationId, requestId, tenantId, userId, ...rest } = entry;
  const time = timestamp.slice(11, 23); // HH:mm:ss.SSS
  const tag = level.toUpperCase().padEnd(5);
  const cid = correlationId ? ` [${correlationId.slice(0, 8)}]` : "";
  const rid = requestId ? ` req=${requestId.slice(0, 8)}` : "";
  const tid = tenantId ? ` tenant=${tenantId}` : "";
  const uid = userId ? ` user=${userId}` : "";
  const extra = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : "";
  return `${time} ${tag}${cid}${rid}${tid}${uid} ${message}${extra}`;
}

function log(level: LogLevel, message: string, context?: LogContext): void {
  const entry: LogEntry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...context,
  };

  const json = JSON.stringify(entry);

  if (level === "error") {
    console.error(isDev ? formatDev(entry) : json);
  } else if (level === "warn") {
    console.warn(isDev ? formatDev(entry) : json);
  } else {
    console.log(isDev ? formatDev(entry) : json);
  }
}

// ---------------------------------------------------------------------------
// Global logger (backward-compatible — used in index.ts error handler, etc.)
// ---------------------------------------------------------------------------

export const logger = {
  info: (message: string, context?: LogContext) => log("info", message, context),
  warn: (message: string, context?: LogContext) => log("warn", message, context),
  error: (message: string, context?: LogContext) => log("error", message, context),
};

// ---------------------------------------------------------------------------
// Scoped logger — creates a logger bound to a specific correlationId
// ---------------------------------------------------------------------------

export interface ScopedLogger {
  info: (message: string, extra?: Record<string, unknown>) => void;
  warn: (message: string, extra?: Record<string, unknown>) => void;
  error: (message: string, extra?: Record<string, unknown>) => void;
}

export function createLogger(correlationId: string): ScopedLogger {
  return {
    info: (message, extra) => log("info", message, { correlationId, ...extra }),
    warn: (message, extra) => log("warn", message, { correlationId, ...extra }),
    error: (message, extra) => log("error", message, { correlationId, ...extra }),
  };
}

// ---------------------------------------------------------------------------
// Hono middleware — generates correlationId and attaches scoped logger
// ---------------------------------------------------------------------------

export function correlationIdMiddleware() {
  return async (c: Context, next: Next) => {
    const correlationId =
      c.req.header("x-correlation-id") || randomUUID();
    c.set("correlationId", correlationId);
    c.set("log", createLogger(correlationId));
    c.header("X-Correlation-Id", correlationId);
    await next();
  };
}
