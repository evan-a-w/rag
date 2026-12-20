import test from "node:test";
import { createServer, request } from "node:http";
import { once } from "node:events";

// Disconnect the phone's loopback proxy. WebKit's synthetic offline mode
// fails navigation before the service worker receives it.
async function phoneLink(t, server) {
  const target = new URL(server.url);
  const gateway = createServer((req, res) => {
    const headers = { ...req.headers, host: target.host };
    if (headers.origin) headers.origin = target.origin;
    const proxy = request(server.origin + req.url, { method: req.method, headers }, (upstream) => {
      res.writeHead(upstream.statusCode, upstream.headers);
      upstream.pipe(res);
    });
    proxy.on("error", () => res.destroy());
    req.pipe(proxy);
  });
  let port = 0;
  async function online() {
    gateway.listen(port, "127.0.0.1");
    await once(gateway, "listening");
    port = gateway.address().port;
  }
  function offline() {
    if (!gateway.listening) return;
    const closed = once(gateway, "close");
    gateway.close();
    gateway.closeAllConnections();
    return closed;
  }
  await online();
  t.after(offline);
  return { url: "http://127.0.0.1:" + port + "/" + target.hash, online, offline };
}
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { start } from "../backend/main.mjs";
import { unlock } from "../storage/vault.mjs";

const pass = "test mobile unlock abc";
const cell = (p, addr) => p.locator('td[aria-label="Invoice ' + addr + '"]');
const wait = (p, addr, value) =>
  cell(p, addr)
    .filter({ hasText: new RegExp("^" + value + "$") })
    .waitFor();
async function enter(p, value) {
  await p.fill("#entry", value);
  await p.tap("#saveCell");
  await p.waitForSelector("#cell", { state: "hidden" });
}
async function login(p, resume = false, keep = false) {
  await p.fill("#secret", pass);
  if (!resume) await p.fill("#repeatSecret", pass);
  if (keep) await p.check("#keep");
  await p.click("#login .primary");
  await p.waitForSelector("td");
}
async function files(p) {
  await p.tap("#help");
  await p.getByRole("button", { name: /^Files/ }).tap();
}
for (const [sealed, direct] of [[false, false], [true, false], [false, true]])
  test(
    (direct ? "direct shared workbook" : sealed ? "encrypted relay" : "trusted backend") + " phone edits offline and syncs with desktop",
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "rag-mobile-"));
      t.after(() => rm(root, { recursive: true, force: true }));
      const path = join(root, "shared.rag");
      const server = await start({ relayFile: sealed ? path : null, direct, withExample: true });
      if (direct) assert.equal(server.url, server.origin);
      t.after(server.close);
      const b = await (process.env.WEBKIT ? webkit : chromium).launch();
      t.after(() => b.close());
      const p = await b.newPage({
        viewport: { width: 390, height: 760 },
        isMobile: true,
        hasTouch: true,
      });
      const desktop = await b.newPage();
      const errors = [],
        requests = [];
      for (const page of [p, desktop]) {
        page.setDefaultTimeout(12000);
        page.on("pageerror", (err) => {
          errors.push(err.message);
          console.log(err.message);
        });
        page.on("request", (req) => {
          if (req.method() !== "GET") requests.push(req);
        });
      }
      const gateway = await phoneLink(t, server);
      await p.goto(gateway.url);
      if (sealed) await login(p, false, true);
      else {
        await p.waitForSelector("td");
        await files(p);
        await p.fill("#password", pass);
        await p.fill("#confirm", pass);
        await p.tap("#remember");
        await p.waitForSelector("#files", { state: "hidden" });
      }
      await p.waitForFunction(() => !!navigator.serviceWorker?.controller);
      await desktop.goto(server.url);
      if (sealed) await login(desktop);
      await wait(desktop, "D2", "36");
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 390);
      await cell(p, "B2").tap();
      await p.tap("#touchEdit");
      await enter(p, "5");
      await wait(desktop, "D2", "15");
      await gateway.offline();
      await cell(p, "B2").tap();
      await cell(p, "B2").tap();
      await enter(p, "Int.add 50 17");
      await wait(p, "D2", "201");
      await p.reload();
      await login(p, true);
      await wait(p, "D2", "201");
      await p.tap("#touchView");
      await p.getByRole("button", { name: "Overview", exact: true }).tap();
      await p.locator('td[aria-label="Totals B1"]').filter({ hasText: "201" }).waitFor();
      await gateway.online();
      await wait(desktop, "D2", "201");
      await p.tap("#help");
      await p.getByRole("button", { name: /View source/ }).tap();
      await p.locator(".view-line").first().waitFor();
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 390);
      await p.tap("#close");
      if (sealed) {
        const file = await readFile(path);
        assert.ok(!file.includes("Int.add 50 17"));
        const book = await unlock(file, pass);
        assert.ok(JSON.stringify(book).includes("Int.add 50 17"));
        for (const req of requests) {
          assert.equal(new URL(req.url()).pathname, "/relay");
          assert.equal(req.method(), "PUT");
          assert.ok(!req.postDataBuffer().includes(pass));
          assert.ok(!req.postDataBuffer().includes("Int.add 50 17"));
        }
        assert.equal((await fetch(server.origin + "/sync")).status, 404);
        assert.equal((await fetch(server.origin + "/relay")).status, 401);
      }
      // Both devices edit the same starting revision. Preserve the local version
      // until the user explicitly takes the other copy.
      await gateway.offline();
      await p.tap("#touchView");
      await p.getByRole("button", { name: "Orders", exact: true }).tap();
      await cell(p, "B2").tap();
      await p.tap("#touchEdit");
      await enter(p, "8");
      await cell(desktop, "B2").dblclick();
      await desktop.fill("#entry", "9");
      await desktop.click("#saveCell");
      await wait(desktop, "D2", "27");
      await gateway.online();
      await p.locator("#syncState").filter({ hasText: "Conflict" }).waitFor();
      await wait(p, "D2", "24");
      await files(p);
      p.once("dialog", (d) => d.accept());
      await p.tap("#useServer");
      await wait(p, "D2", "27");
      await wait(desktop, "D2", "27");
      assert.deepEqual(errors, []);
    },
  );
