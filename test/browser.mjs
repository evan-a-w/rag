import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { sample } from "../core/source.mjs";
import { start } from "../backend/main.mjs";

test("shared edits, local-only execution, source and encrypted recovery", async (t) => {
  const service = await start({ mode: process.env.BACKEND });
  t.after(service.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  async function open(url) {
    const p = await browser.newPage();
    p.setDefaultTimeout(12000);
    p.on("pageerror", (e) => {
      console.log(e);
      errors.push(e.message);
    });
    p.on("console", (msg) => {
      if (msg.type() === "error") console.log(msg.text());
    });
    await p.goto(url);
    await p.waitForSelector("#grids td");
    return p;
  }
  const cell = (page, ref) => page.locator('td[aria-label="' + ref + '"]');
  const edit = async (page, ref, value) => {
    await cell(page, ref).click();
    await page.fill("#entry", value);
    await page.press("#entry", "Enter");
  };
  const wait = async (page, key, value) =>
    page.waitForFunction(
      ([key, value]) => document.querySelector('td[aria-label="' + key + '"]')?.textContent === value,
      [key, value],
    );
  const a = await open(service.url),
    b = await open(service.url);
  await b.getByText("Overview", { exact: true }).click();
  await edit(a, "Invoice B2", "100");
  await wait(a, "Invoice D2", "300");
  await wait(b, "Totals B1", "300");
  await edit(b, "Totals B2", "Int.add Orders.amount Orders.Invoice.B2");
  await wait(b, "Totals B2", "400");
  await a.waitForFunction(() => document.getElementById("rev").textContent === "Revision 2");
  await edit(a, "Invoice C2", "Int.add 1 3");
  await wait(b, "Totals B2", "500");
  assert.equal((await fetch(service.origin + "/sync")).status, 401);
  assert.equal((await fetch(service.origin + "/language", { method: "POST" })).status, 401);
  await b.click("#code");
  await b.keyboard.press("Control+End");
  for (let i = 0; i < 5; i++) await b.keyboard.press("ArrowLeft");
  await b.keyboard.press("F12");
  await b.waitForFunction(() => document.querySelector("#name").value === "Orders");
  if (process.env.RAG_LSP) {
    await b.getByText("Stag checked", { exact: true }).waitFor();
    await b.locator("#source .view-lines").getByText("price", { exact: true }).nth(1).hover();
    await b
      .locator(".monaco-hover")
      .filter({ hasText: /expression.*int/ })
      .waitFor();
    await b.mouse.move(0, 0);
    await b.keyboard.press("Control+a");
    await b.keyboard.insertText(sample.replace("Int.mul price count", 'Int.mul price "wrong"'));
    await b
      .locator("#feedback")
      .filter({ hasText: /type string/ })
      .waitFor();
    await b.waitForSelector("#source .squiggly-error");
    b.once("dialog", (d) => d.accept());
  }
  await b.click("#close");
  const p = await open(service.origin);
  assert.equal(await cell(p, "Invoice D2").textContent(), "36");
  const calls = [];
  p.on("request", (r) => calls.push(r.url()));
  await cell(p, "Invoice B2").dblclick();
  assert.equal(await p.evaluate(() => document.activeElement.id), "entry");
  await p.press("#entry", "Escape");
  await edit(p, "Invoice A3", "Int.add price count");
  await wait(p, "Invoice A3", "15");
  const password = "a long test passphrase";
  async function save(kind) {
    await p.click("#files");
    await p.fill("#password", password);
    await p.fill("#confirm", password);
    const download = p.waitForEvent("download");
    await p.click('button[value="' + kind + '"]');
    return (await download).path();
  }
  const snap = await save("snapshot");
  await edit(p, "Invoice C2", "7");
  await wait(p, "Invoice A3", "19");
  const changes = await save("changes");
  async function load(path) {
    await p.click("#files");
    await p.fill("#password", password);
    await p.setInputFiles("#file", path);
    await p.click('button[value="open"]');
    await p.waitForSelector("dialog", { state: "hidden" });
  }
  p.once("dialog", (d) => d.accept());
  await load(snap);
  await wait(p, "Invoice A3", "15");
  await load(changes);
  await wait(p, "Invoice A3", "19");
  await p.click("#code");
  async function replace(source) {
    await p.keyboard.press("Control+a");
    await p.keyboard.insertText(source);
  }
  await p.waitForSelector("#source .view-lines .view-line span span");
  await replace("let view = unsupported");
  await p.waitForSelector("#feedback:not(:empty)");
  await p.click("#apply");
  await p.waitForSelector("#status.error");
  assert.equal(await cell(p, "Invoice D2").textContent(), "84");
  assert.match(await p.locator("#source .view-lines").textContent(), /unsupported/);
  await p.click("#source .view-line");
  await replace("let x = Orders.");
  await p.keyboard.press("Control+Space");
  await p.locator(".suggest-widget").getByText("amount", { exact: true }).waitFor();
  await p.keyboard.press("Escape");
  await replace(sample.replace("Int.mul", "Int.add"));
  await p.click("#apply");
  await wait(p, "Invoice D2", "19");
  await edit(p, "Notes A2", '"☘ café"');
  await wait(p, "Notes A2", "☘ café");
  p.once("dialog", (d) => d.accept("Forecast"));
  await p.click("#add");
  await cell(p, "Sheet A1").click();
  await p.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "4\t5\tInt.add A1 B1");
    document.activeElement.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
    );
  });
  await wait(p, "Sheet C1", "9");
  await edit(p, "Sheet B2", "true");
  await wait(p, "Sheet B2", "true");
  await p.keyboard.press("Control+e");
  await p.fill("#name", "Forecast 2");
  await p.click("#apply");
  await p.getByText("Forecast 2", { exact: true }).waitFor();
  await p.click("#code");
  p.once("dialog", (d) => d.accept());
  await p.click("#remove");
  await wait(p, "Invoice A3", "19");
  assert.deepEqual(
    calls.filter((url) => url !== service.origin + "/vendor/editor/worker.js"),
    [],
  );
  assert.deepEqual(errors, []);
});
