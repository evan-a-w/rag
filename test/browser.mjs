import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { sample } from "../core/source.mjs";
import { start } from "../backend/main.mjs";

test("shared edits, local-only execution, source and encrypted recovery", async (t) => {
  const service = await start({ mode: process.env.BACKEND, withExample: true });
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
    await page.keyboard.press("e");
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
  await b.keyboard.press("v");
  await b.keyboard.press("ArrowDown");
  await b.keyboard.press("Enter");
  await edit(a, "Invoice B2", "100");
  await wait(a, "Invoice D2", "300");
  await wait(b, "Totals B1", "300");
  await edit(b, "Totals B2", "Int.add Orders.amount Orders.Invoice.B2");
  await wait(b, "Totals B2", "400");
  await a.keyboard.press("v");
  await a.getByRole("button", { name: "Overview", exact: true }).click();
  await wait(a, "Totals B2", "400");
  await a.keyboard.press("v");
  await a.getByRole("button", { name: "Orders", exact: true }).click();
  await edit(a, "Invoice C2", "Int.add 1 3");
  await wait(b, "Totals B2", "500");
  assert.equal((await fetch(service.origin + "/sync")).status, 401);
  assert.equal((await fetch(service.origin + "/language", { method: "POST" })).status, 401);
  await b.keyboard.press("Alt+e");
  await b.keyboard.press("Control+End");
  for (let i = 0; i < 5; i++) await b.keyboard.press("ArrowLeft");
  await b.keyboard.press("F12");
  await b.waitForFunction(() => document.querySelector("#sourceView").value === "orders");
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
  await edit(b, "Invoice B2", "salary");
  await wait(b, "Invoice B2", "#NAME");
  await wait(a, "Invoice D2", "#NAME");
  assert.equal(await cell(a, "Invoice D2").getAttribute("title"), "Unknown binding salary");
  await cell(b, "Invoice B2").dblclick();
  assert.equal(await b.inputValue("#entry"), "salary");
  await b.getByText("Unknown binding salary", { exact: true }).waitFor();
  await b.keyboard.press("Escape");
  await b.keyboard.press("Alt+e");
  await b.keyboard.press("Control+Home");
  await b.keyboard.insertText("let salary = 7\n");
  await b.click("#apply");
  await wait(b, "Invoice B2", "7");
  await wait(a, "Invoice D2", "28");
  const p = await open(service.origin);
  assert.equal(await cell(p, "Invoice D2").textContent(), "36");
  const split = await open(service.origin);
  await split.keyboard.press("Meta+e");
  await split.keyboard.press("Control+Home");
  await split.keyboard.insertText("let salary = 7\n");
  const source = split.locator("#source .view-lines");
  await cell(split, "Invoice B2").dblclick();
  await split.fill("#entry", "5");
  await split.press("#entry", "Enter");
  await wait(split, "Invoice D2", "15");
  assert.match(await source.textContent(), /salary/);
  await split.keyboard.press("ArrowRight");
  await split.keyboard.press("e");
  assert.equal(await split.inputValue("#entry"), "3");
  await split.fill("#entry", "4");
  await split.press("#entry", "Enter");
  await wait(split, "Invoice D2", "20");
  await split.keyboard.press("Delete");
  await wait(split, "Invoice D2", "15");
  await cell(split, "Invoice A3").click();
  await split.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "salary\tInt.add price count");
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
  });
  await wait(split, "Invoice A3", "#NAME");
  await wait(split, "Invoice B3", "8");
  await cell(split, "Invoice D2").dblclick();
  await split.click("#saveCell");
  assert.ok(await split.evaluate(() => document.activeElement.closest("#source") !== null));
  assert.match(await source.textContent(), /salary/);
  await split.click("#apply");
  await wait(split, "Invoice A3", "7");
  await wait(split, "Invoice D2", "15");
  await split.close();
  const calls = [];
  p.on("request", (r) => calls.push(r.url()));
  assert.equal(await p.locator("header,nav,#bar").count(), 0);
  await p.keyboard.press("?");
  await p.locator("#shortcuts[open]").waitFor();
  await p.getByRole("button", { name: /Edit cell/ }).click();
  assert.equal(await p.locator("#entry").isEditable(), false);
  await p.keyboard.press("Escape");
  await cell(p, "Invoice B2").dblclick();
  assert.equal(await p.evaluate(() => document.activeElement.id), "entry");
  await p.fill("#entry", "e");
  await p.keyboard.type("v?");
  assert.equal(await p.inputValue("#entry"), "ev?");
  await p.press("#entry", "Enter");
  await wait(p, "Invoice B2", "#PARSE");
  await wait(p, "Invoice D2", "#PARSE");
  await cell(p, "Invoice B2").dblclick();
  assert.equal(await p.inputValue("#entry"), "ev?");
  await p.fill("#entry", "");
  await p.press("#entry", "Enter");
  await wait(p, "Invoice D2", "36");
  await edit(p, "Invoice A3", "Int.add price count");
  await wait(p, "Invoice A3", "15");
  const password = "a long test passphrase";
  async function save(kind) {
    await p.keyboard.press("Alt+f");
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
    await p.keyboard.press("Alt+f");
    await p.fill("#password", password);
    await p.setInputFiles("#file", path);
    await p.click('button[value="open"]');
    await p.waitForSelector("#files", { state: "hidden" });
  }
  p.once("dialog", (d) => d.accept());
  await load(snap);
  await wait(p, "Invoice A3", "15");
  await load(changes);
  await wait(p, "Invoice A3", "19");
  await p.keyboard.press("Alt+p");
  const search = p.getByRole("combobox", { name: "Search source files" });
  await search.fill("unknown");
  await search.press("Enter");
  await p.getByText("No matching files").waitFor();
  await search.fill("ovw");
  await search.press("Enter");
  assert.equal(await p.inputValue("#sourceView"), "overview");
  await p.keyboard.press("Meta+p");
  await search.press("ArrowUp");
  await search.press("Enter");
  assert.equal(await p.inputValue("#sourceView"), "orders");
  await p.keyboard.press("Alt+p");
  await search.press("Escape");
  assert.ok(await p.evaluate(() => document.activeElement.closest("#source") !== null));
  async function replace(source) {
    await p.keyboard.press("Control+a");
    await p.keyboard.insertText(source);
  }
  await p.waitForSelector("#source .view-lines .view-line span span");
  await replace("let view = unsupported");
  await p.waitForSelector("#feedback:not(:empty)");
  await p.keyboard.press("Alt+p");
  await search.fill("ord");
  await search.press("Enter");
  assert.match(await p.locator("#source .view-lines").textContent(), /unsupported/);
  await p.keyboard.press("Meta+p");
  p.once("dialog", (d) => d.dismiss());
  await p
    .getByRole("listbox", { name: "Source files" })
    .getByRole("option", { name: "Overview" })
    .click();
  assert.equal(await p.inputValue("#sourceView"), "orders");
  p.once("dialog", (d) => d.dismiss());
  await p.keyboard.press("Meta+e");
  assert.ok(await p.locator("aside").isVisible());
  p.once("dialog", (d) => d.dismiss());
  await p.selectOption("#sourceView", "overview");
  assert.equal(await p.inputValue("#sourceView"), "orders");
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
  await p.keyboard.press("v");
  await p.fill("#name", "Forecast");
  await p.press("#name", "Enter");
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
  await p.keyboard.press("v");
  p.once("dialog", (d) => d.accept("Forecast 2"));
  await p.getByRole("button", { name: "Rename Forecast" }).click();
  await p.waitForSelector("#views", { state: "hidden" });
  await p.keyboard.press("Meta+e");
  for (const key of ["Meta+e", "Alt+e"]) {
    assert.ok(await p.evaluate(() => document.activeElement.closest("#source") !== null));
    await p.keyboard.press(key);
    await p.locator("aside").waitFor({ state: "hidden" });
    await p.keyboard.press(key);
    await p.locator("aside").waitFor({ state: "visible" });
  }
  const forecast = await p.inputValue("#sourceView");
  assert.equal(await p.locator("#sourceView option:checked").textContent(), "Forecast 2");
  await p.selectOption("#sourceView", "orders");
  await p.waitForSelector('td[aria-label="Invoice A3"]');
  await p.selectOption("#sourceView", forecast);
  p.once("dialog", (d) => d.accept());
  await p.click("#remove");
  await wait(p, "Invoice A3", "19");
  assert.deepEqual(
    calls.filter((url) => url !== service.origin + "/vendor/editor/worker.js"),
    [],
  );
  assert.deepEqual(errors, []);
});
