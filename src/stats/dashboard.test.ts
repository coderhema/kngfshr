import { describe, expect, it } from "vitest";

import { startCvHost } from "../cv/host.js";
import { Store } from "../store.js";

describe("dashboard", () => {
  it("serves aggregate counts only when the token matches", async () => {
    const store = Store.open(":memory:");
    const phone = "2348023008587@s.whatsapp.net";
    const at = Date.UTC(2026, 9, 14, 15);
    store.recordTraffic({ senderJid: phone, isGroup: true, community: true, at });
    const hosted = await startCvHost({
      host: "127.0.0.1",
      port: 0,
      dashboardToken: "dash-secret",
      dashboard: () => store.trafficSnapshot(at),
      resolve: () => null,
    });
    try {
      const hidden = await fetch(`http://127.0.0.1:${hosted.port}/dashboard`);
      expect(hidden.status).toBe(401);
      expect(await hidden.text()).not.toContain("data-metric");

      const wrong = await fetch(`http://127.0.0.1:${hosted.port}/dashboard.json?token=nope`);
      expect(wrong.status).toBe(401);
      expect(await wrong.text()).not.toContain(phone);

      const page = await fetch(`http://127.0.0.1:${hosted.port}/dashboard?token=dash-secret`);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('http-equiv="refresh" content="30"');
      expect(html).toContain('data-metric="users">1');
      expect(html).toContain('data-metric="community">1');
      expect(html).toContain('data-metric="today-groups">1');
      expect(html).not.toContain(phone);
      expect(html).not.toContain("dash-secret");
      expect(html).not.toContain("@g.us");

      const json = await fetch(`http://127.0.0.1:${hosted.port}/dashboard.json`, {
        headers: { authorization: "Bearer dash-secret" },
      });
      expect(json.status).toBe(200);
      expect(json.headers.get("content-type")).toContain("application/json");
      const body = await json.text();
      expect(JSON.parse(body)).toMatchObject({
        users: 1,
        messages: 1,
        dms: 0,
        groups: 1,
        community: 1,
        today: { messages: 1, groups: 1, community: 1 },
        week: { messages: 1, community: 1 },
      });
      expect(body).not.toContain(phone);
      expect(body).not.toContain("dash-secret");

      const stats = await fetch(`http://127.0.0.1:${hosted.port}/stats.json`);
      expect(stats.status).toBe(200);
      expect(stats.headers.get("cache-control")).toContain("max-age=60");
      const publicBody = await stats.text();
      expect(JSON.parse(publicBody)).toEqual({ users: 1, messages: 1, dms: 0, groups: 1, community: 1 });
      expect(publicBody).not.toContain("today");
      expect(publicBody).not.toContain("week");
      expect(publicBody).not.toContain(phone);
      expect(publicBody).not.toContain("hash");
    } finally {
      await closeServer(hosted.server);
      store.close();
    }

    const closed = await startCvHost({
      host: "127.0.0.1",
      port: 0,
      resolve: () => null,
    });
    try {
      expect((await fetch(`http://127.0.0.1:${closed.port}/dashboard`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${closed.port}/dashboard.json`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${closed.port}/stats.json`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${closed.port}/healthz`)).status).toBe(200);
    } finally {
      await closeServer(closed.server);
    }
  });
});

function closeServer(server: { close: (callback: (error?: Error) => void) => void }): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
