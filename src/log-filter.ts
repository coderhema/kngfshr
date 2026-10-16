/**
 * libsignal prints whole session records (private keys) with console.log/info/warn.
 * Drop those lines; every other console line passes through untouched.
 */
const DUMP = /Closing session|Closing open session|Removing old closed session|SessionEntry|privKey|rootKey|chainKey|ephemeralKeyPair|baseKey/;

export function isKeyDump(args: readonly unknown[]): boolean {
  return args.some((arg) => {
    if (typeof arg === "string") return DUMP.test(arg);
    if (arg && typeof arg === "object") {
      const name = (arg as object).constructor?.name ?? "";
      if (name === "SessionEntry" || name === "SessionRecord") return true;
      return ["privKey", "rootKey", "chainKey", "ephemeralKeyPair", "baseKey", "currentRatchet", "indexInfo"].some((key) => key in (arg as object));
    }
    return false;
  });
}

export function installLogFilter(target: Console = console): void {
  for (const level of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    const original = target[level].bind(target);
    target[level] = (...args: unknown[]) => {
      if (isKeyDump(args)) return;
      original(...args);
    };
  }
}

installLogFilter();
