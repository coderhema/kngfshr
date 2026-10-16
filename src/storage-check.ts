import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Where the WhatsApp login lives, and whether it survives a redeploy. No paths beyond the auth folder. */
export interface StorageStatus {
  onRender: boolean;
  dataDirSet: boolean;
  /** The mount that holds the auth folder. "/" is the container's own disk, which a deploy throws away. */
  authMount: string;
  persistent: boolean;
}

/** Mount points from /proc/self/mountinfo (field 5). Empty off Linux. */
export function readMountPoints(read: (path: string) => string = (path) => readFileSync(path, "utf8")): string[] {
  try {
    return read("/proc/self/mountinfo")
      .split("\n")
      .map((line) => line.split(" ")[4] ?? "")
      .filter((point) => point.startsWith("/"))
      .map((point) => point.replace(/\\040/g, " "));
  } catch {
    return [];
  }
}

/** The deepest mount point that contains path. */
export function mountFor(path: string, mounts: readonly string[]): string {
  const full = resolve(path);
  let best = "/";
  for (const mount of mounts) {
    const prefix = mount === "/" ? "/" : `${mount.replace(/\/+$/, "")}/`;
    if ((full === mount || full.startsWith(prefix)) && mount.length > best.length) best = mount;
  }
  return best;
}

const EPHEMERAL = new Set(["/", "/app", "/opt/render", "/opt/render/project", "/opt/render/project/src", "/tmp"]);

export function storageStatus(env: NodeJS.ProcessEnv, authDir: string, mounts: readonly string[]): StorageStatus {
  const authMount = mountFor(authDir, mounts);
  return {
    onRender: Boolean((env.RENDER ?? "").trim()),
    dataDirSet: Boolean((env.DATA_DIR ?? "").trim()),
    authMount,
    persistent: !EPHEMERAL.has(authMount),
  };
}

/** A loud boot line when a Render deploy would wipe the WhatsApp login. Empty when it is fine. */
export function storageWarning(status: StorageStatus): string {
  if (!status.onRender || status.persistent) return "";
  const why = status.dataDirSet
    ? "DATA_DIR is set, but no disk is mounted there"
    : "DATA_DIR is not set, so auth is inside the build folder";
  return `WhatsApp auth is not on a persistent disk (${why}). Every deploy will ask for a new pairing code. Attach a Render disk at /var/data and set DATA_DIR=/var/data.`;
}
