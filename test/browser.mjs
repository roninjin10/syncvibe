import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
fs.mkdirSync("docs/evidence", { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 920 },
    deviceScaleFactor: 2,
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error") {
      errors.push(m.text());
      console.error(m.text());
    }
  });
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e);
  });
  await page.goto(
    new URL("../dist/examples/kanban.sync.html", import.meta.url).href,
  );
  const panes = page.locator("article"),
    a = panes.first(),
    b = panes.last();
  const snapshots = () =>
    panes.evaluateAll((nodes) =>
      nodes.map((n) => JSON.parse(n.dataset.snapshot)),
    );
  const shot = (name) =>
    page.screenshot({ path: "docs/evidence/" + name + ".png", fullPage: true });
  for (const p of [a, b]) await p.getByLabel("Toggle offline").click();
  assert.equal(await page.locator(".off").count(), 2);
  assert.equal(await page.getByRole("button", { pressed: true }).count(), 2);
  await page.context().setOffline(true);
  async function enter(p, label, value) {
    const el = p.getByRole("textbox", { name: label, exact: true });
    await el.fill(value);
    await el.press("Enter");
  }
  const draft = a.getByLabel("Title");
  await draft.fill("Polish offline onboarding");
  await a.getByText("+1", { exact: true }).click();
  assert.equal(await draft.inputValue(), "Polish offline onboarding");
  await draft.press("Enter");
  await a.getByText("Mobile ×").click();
  await enter(a, "Add label", "UX");
  await a.getByText("Assign me").click();
  await enter(b, "Title", "Launch offline mode");
  await b.getByText("+3", { exact: true }).click();
  await b.getByText("Design ×").click();
  await enter(b, "Add label", "Mobile");
  await enter(b, "Add label", "Beta");
  await b.getByText("Assign me").click();
  const diverged = await snapshots();
  console.log("offline", diverged);
  assert.deepEqual(
    diverged.map((x) => [x.title, x.votes, x.labels]),
    [
      ["Polish offline onboarding", 1, ["Design", "UX"]],
      ["Launch offline mode", 3, ["Beta", "Mobile"]],
    ],
  );
  await page.mouse.move(0, 0);
  await shot("offline-diverged");
  await page.context().setOffline(false);
  await page.getByText("Reconnect & Sync").click();
  const joined = await snapshots();
  console.log("healed", joined, "console errors", errors.length);
  assert.deepEqual(joined[0], joined[1]);
  assert.deepEqual(joined[0], {
    title: "Launch offline mode",
    votes: 4,
    labels: ["Beta", "Mobile", "UX"],
    assignee: ["Ada", "Ben"],
    status: "In progress",
  });
  assert.equal(await page.locator(".off").count(), 0);
  await page.mouse.move(0, 0);
  await shot("converged");
  await a.getByText("Assign me").click();
  assert.deepEqual(
    (await snapshots()).map((x) => x.assignee),
    [["Ada"], ["Ada"]],
  );
  await page.setViewportSize({ width: 320, height: 800 });
  const longLabel = "LongLabel".repeat(8);
  await enter(a, "Add label", longLabel);
  for (const p of [a, b]) {
    await p.getByRole("button", { name: "Remove label " + longLabel }).waitFor();
    assert.ok(await p.evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await a.getByRole("button", { name: "Remove label " + longLabel }).click();
  assert.equal(await b.getByText(longLabel, { exact: false }).count(), 0);
  await page.goto(new URL("../dist/examples/cart.sync.html", import.meta.url).href);
  const hint = await page.locator("#hint").innerText();
  assert.match(hint, /coupon.*item.*Enter/);
  assert.doesNotMatch(hint, /title|label/i);
  await enter(a, "Coupon", "SPRING");
  await enter(b, "Add item", "Pears");
  for (const p of [a, b]) {
    assert.equal(await p.getByLabel("Coupon").inputValue(), "SPRING");
    await p.getByRole("button", { name: "Remove item Pears" }).waitFor();
  }
  const cart = await snapshots();
  assert.deepEqual(cart[0], cart[1]);
  assert.equal(cart[0].coupon, "SPRING");
  assert.deepEqual(cart[0].items, ["Apples", "Pears"]);

  const dir = fs.mkdtempSync("syncvibe-browser-");
  try {
    const file = dir + "/cart.sync";
    fs.writeFileSync(
      file,
      [
        "document Cart {",
        "  quantities: counter",
        "}",
        "mutation increase(by: number) on Cart {",
        '  return inc("quantities", by)',
        "}",
        "",
      ].join("\n"),
    );
    execFileSync(process.execPath, ["bin/syncvibe.mjs", "build", file]);
    await page.goto(new URL("../dist/" + file + ".html", import.meta.url).href);
    assert.equal(await panes.locator("pre").count(), 2);
    await enter(a, "JSON operation", JSON.stringify({ _tag: "inc$quantities", value: 3 }));
    assert.deepEqual(await snapshots(), [{ quantities: 3 }, { quantities: 3 }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync("dist/" + dir, { recursive: true, force: true });
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
