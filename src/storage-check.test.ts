import { describe, expect, it } from "vitest";

import { mountFor, readMountPoints, storageStatus, storageWarning } from "./storage-check.js";

const MOUNTINFO = [
  "22 1 0:21 / / rw,relatime - overlay overlay rw",
  "30 22 8:16 / /var/data rw,relatime - ext4 /dev/sdb rw",
  "31 22 0:22 / /proc rw - proc proc rw",
].join("\n");

describe("storage check", () => {
  it("reads mount points and finds the deepest one", () => {
    const mounts = readMountPoints(() => MOUNTINFO);
    expect(mounts).toEqual(["/", "/var/data", "/proc"]);
    expect(mountFor("/var/data/auth", mounts)).toBe("/var/data");
    expect(mountFor("/opt/render/project/src/data/auth", mounts)).toBe("/");
    expect(mountFor("/var/database", mounts)).toBe("/");
  });

  it("is quiet when auth is on the Render disk", () => {
    const status = storageStatus({ RENDER: "true", DATA_DIR: "/var/data" }, "/var/data/auth", ["/", "/var/data"]);
    expect(status).toMatchObject({ onRender: true, dataDirSet: true, authMount: "/var/data", persistent: true });
    expect(storageWarning(status)).toBe("");
  });

  it("warns when DATA_DIR is set but no disk is mounted", () => {
    const status = storageStatus({ RENDER: "true", DATA_DIR: "/var/data" }, "/var/data/auth", ["/"]);
    expect(status.persistent).toBe(false);
    expect(storageWarning(status)).toContain("no disk is mounted there");
    expect(storageWarning(status)).toContain("DATA_DIR=/var/data");
  });

  it("warns when DATA_DIR is missing on Render", () => {
    const status = storageStatus({ RENDER: "true" }, "./data/auth", ["/"]);
    expect(storageWarning(status)).toContain("DATA_DIR is not set");
  });

  it("stays quiet off Render", () => {
    expect(storageWarning(storageStatus({}, "./data/auth", ["/"]))).toBe("");
  });
});
