/**
 * stderr-only logger. stdout belongs to MCP stdio framing — writing to it
 * anywhere outside the transport is a build-breaking offense.
 *
 * Format: `[level] component: message`. `[debug]` is gated by the DEBUG env var.
 * Timestamps, when needed, are ISO 8601 (epoch-ms is a wire/store rule only).
 */

type Level = "debug" | "info" | "warn" | "error";

function write(level: Level, component: string, message: string): void {
  if (level === "debug" && !process.env.DEBUG) return;
  process.stderr.write(`[${level}] ${component}: ${message}\n`);
}

export const log = {
  debug: (component: string, message: string) => write("debug", component, message),
  info: (component: string, message: string) => write("info", component, message),
  warn: (component: string, message: string) => write("warn", component, message),
  error: (component: string, message: string) => write("error", component, message),
};
