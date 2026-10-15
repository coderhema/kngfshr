import type { Logger } from "./types.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

const RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export function createLogger(level: LogLevel): Logger {
  const threshold = RANK[level];
  const write = (kind: LogLevel, message: string) => {
    if (RANK[kind] < threshold) return;
    const line = `${new Date().toISOString()} ${kind} ${message}`;
    if (kind === "error" || kind === "warn") {
      console.error(line);
      return;
    }
    console.log(line);
  };
  return {
    info(message) {
      write("info", message);
    },
    warn(message) {
      write("warn", message);
    },
    error(message) {
      write("error", message);
    },
  };
}
