"use strict";

// Exercise the real renderer and backend together. These checks are optional on
// machines without a browser; no browser package is needed to run the other tests.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createServer } = require("./harness/server");
const { makeJpeg, makeMovie, tmpDir, setMtime, readTags } = require("./helpers");

function browserTools() {
  let chromium;
  for (const name of ["playwright", "playwright-core", "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core"]) {
    try {
      chromium = require(name).chromium;
      break;
    } catch (err) {
      if (err.code !== "MODULE_NOT_FOUND") throw err;
    }
  }
  if (!chromium) return { reason: "Playwright is not installed; browser regression checks are optional." };
  const executablePath = [process.env.MYFILE_TEST_CHROMIUM, chromium.executablePath(), "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((p) => p && fs.existsSync(p));
  if (!executablePath) return { reason: "Chromium is not installed; browser regression checks are optional." };
  return { chromium, executablePath };
}

async function dropPaths(page, paths) {
  // Electron supplies native paths for dropped File objects. In a browser the
  // component's text/plain fallback accepts the same native paths.
  await page.locator(".view .drop:visible").first().evaluate((el, paths) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", paths.join("\n"));
    el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  }, paths);
}

async function manageInputs(page) {
  const button = page.getByRole("button", { name: /Manage inputs|Hide inputs/ });
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
}

async function currentFile(page, name) {
  await page.locator(".stage .fname").filter({ hasText: name }).waitFor({ state: "visible" });
  await page.getByText("What should win?", { exact: true }).waitFor({ state: "visible" });
}

async function detailedEditor(page) {
  await page.locator(".kvh").filter({ hasText: /^Time zone/ }).waitFor({ state: "visible" });
  for (const text of ["What should win?", "What will change", "Change just one"]) {
    await page.getByText(text, { exact: true }).waitFor({ state: "visible" });
  }
  assert.equal(await page.locator(".bt-field").count() >= 2, true);
}

test("Modify reviews loose files and folders with the detailed per-file editor", { timeout: 120000 }, async (t) => {
  const available = browserTools();
  if (available.reason) return t.skip(available.reason);
  const harness = createServer({ dataDir: tmpDir("modify-ui-data") });
  await new Promise((resolve) => harness.server.listen(0, "127.0.0.1", resolve));
  t.after(() => harness.close());
  const browser = await available.chromium.launch({ executablePath: available.executablePath, headless: true, args: ["--no-sandbox"] });
  t.after(() => browser.close());
  const url = `http://127.0.0.1:${harness.server.address().port}`;
  const errors = [];

  async function pageFor(t) {
    require("../src/main/features/review-session").clear(harness.ctx);
    const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (err) => errors.push(err.message));
    t.after(() => page.close());
    await page.goto(url);
    // The shell exists while its initial settings request is still pending.
    // Wait for initial navigation before choosing the screen under test.
    await page.locator(".header h1").filter({ hasText: /\S/ }).waitFor();
    assert.equal(await page.locator(".nav-item").filter({ hasText: "Batch Modify" }).count(), 0);
    await page.evaluate(() => MF.go("exif-modify", { mode: "self" }));
    await page.locator(".view .drop:visible").first().waitFor();
    return page;
  }

  async function photo(root, name, { date = "2023:05:01 12:00:00", offset = "+08:00", modified = "2024-06-01T01:02:03Z" } = {}) {
    const file = makeJpeg(path.join(root, name));
    const tags = [];
    if (date) tags.push(["DateTimeOriginal", date]);
    if (offset) tags.push(["OffsetTimeOriginal", offset]);
    if (tags.length) await harness.ctx.et.write(file, tags);
    setMtime(file, Date.parse(modified));
    return file;
  }

  await t.test("the empty date editor resizes and leaves the copy pane unmounted", async (t) => {
    const page = await pageFor(t);
    const tabs = page.locator(".modify-modes");
    const dropArea = page.locator(".self-editor .drop-area");
    let large;
    for (const [width, height] of [[1714, 1000], [1024, 660]]) {
      await page.setViewportSize({ width, height });
      await page.getByRole("radio", { name: "Copy from a reference", exact: true }).click();
      const copyTabs = await tabs.boundingBox();
      await page.getByRole("radio", { name: "Use each file's own date", exact: true }).click();
      assert.deepEqual(await tabs.boundingBox(), copyTabs);
      assert.equal(await page.locator(".copy-options").count(), 0);
      const resized = await dropArea.boundingBox();
      if (large) {
        assert.ok(resized.height < large.height);
        assert.ok(resized.width < large.width);
      }
      large = resized;
    }
  });

  await t.test("one loose file keeps its detailed editor", async (t) => {
    const root = tmpDir("modify-ui-single");
    const file = await photo(root, "single.jpg");
    const page = await pageFor(t);
    await dropPaths(page, [file]);
    await currentFile(page, "single.jpg");
    await detailedEditor(page);
    assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isVisible(), true);
    assert.equal(await page.getByTitle("Next", { exact: true }).isVisible(), false);
    assert.equal(await page.locator(".bt-list").isVisible(), false);
  });

  await t.test("Show to single-file Save to a larger selection keeps Saved status, resume and shared Undo", async (t) => {
    const root = tmpDir("saved-single-expands");
    const a = await photo(root, "a-saved.jpg");
    const b = await photo(root, "b-new.jpg");
    const before = [a, b].map(file => fs.statSync(file).mtimeMs);
    const page = await pageFor(t);
    const scans = [];
    page.on("request", req => {
      if (req.url().endsWith("/task") && req.postDataJSON().name === "exif.batchScan") scans.push(req.postDataJSON().payload);
    });
    await page.evaluate(file => MF.go("exif-show", { paths: [file] }), a);
    await page.getByRole("button", { name: "Use for file dates", exact: true }).click();
    await currentFile(page, "a-saved.jpg");
    await page.getByRole("button", { name: "Everything follows the EXIF date", exact: false }).click();
    const saved = page.waitForResponse(res => res.url().endsWith("/task") && res.request().postDataJSON().name === "exif.batchApply");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const first = (await (await saved).json()).result;
    await page.getByRole("button", { name: "Undo", exact: true }).waitFor();
    assert.equal(first.ok, 1);
    assert.equal(scans.length, 1, "saving a single file must not discard its review through a fresh scan");
    await dropPaths(page, [b]);
    await currentFile(page, "b-new.jpg");
    assert.equal(scans.length, 2);
    assert.ok(scans[1].scanId, "adding a file continues the existing review");
    assert.deepEqual(await page.locator(".bt-name").allTextContents(), ["b-new.jpg"]);
    const savedTab = page.locator(".bt-list .tab").filter({ hasText: /^Saved/ });
    assert.match(await savedTab.textContent(), /Saved\s*1/);
    await savedTab.click();
    await currentFile(page, "a-saved.jpg");
    assert.deepEqual(await page.locator(".bt-name").allTextContents(), ["a-saved.jpg"]);
    await page.locator(".bt-list .tab").filter({ hasText: /^To do/ }).click();
    await currentFile(page, "b-new.jpg");
    const persisted = page.waitForResponse(res => res.url().endsWith("/task") && res.request().postDataJSON().name === "exif.reviewSave");
    await page.getByRole("button", { name: "Save session", exact: true }).click();
    await (await persisted).finished();
    await page.reload();
    await currentFile(page, "b-new.jpg");
    assert.match(await savedTab.textContent(), /Saved\s*1/);
    assert.deepEqual(await page.locator(".bt-name").allTextContents(), ["b-new.jpg"]);
    const savedNext = page.waitForResponse(res => res.url().endsWith("/task") && res.request().postDataJSON().name === "exif.batchApply");
    await page.getByRole("button", { name: "Save & next", exact: true }).click();
    const second = (await (await savedNext).json()).result;
    assert.equal(second.historyId, first.historyId, "the single and multi-file saves share one Undo session");
    await page.getByText("All decided", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Undo all", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Undo", exact: true }).click();
    await currentFile(page, "a-saved.jpg");
    assert.deepEqual([a, b].map(file => fs.statSync(file).mtimeMs), before);
    assert.deepEqual(await page.locator(".bt-name").allTextContents(), ["a-saved.jpg", "b-new.jpg"]);
    assert.match(await savedTab.textContent(), /Saved\s*0/);
  });

  await t.test("a single-file partial save remains in Saved when another photo is added", async (t) => {
    const root = tmpDir("partial-single-expands");
    const a = await photo(root, "a-partial.jpg");
    const b = await photo(root, "b-new.jpg");
    const page = await pageFor(t);
    await dropPaths(page, [a]);
    await currentFile(page, "a-partial.jpg");
    await page.getByRole("button", { name: "Eastern", exact: true }).click();
    await page.getByRole("button", { name: /Change just one/ }).click();
    const one = page.locator(".bt-one-fields select");
    await one.nth(0).selectOption("modified");
    await one.nth(1).selectOption("modified");
    const saved = page.waitForResponse(res => res.url().endsWith("/task") && res.request().postDataJSON().name === "exif.batchApply");
    const persisted = page.waitForResponse(res => res.url().endsWith("/task") && res.request().postDataJSON().name === "exif.reviewSave" && res.request().postDataJSON().payload.state.status.some(([file, state]) => file === a && state === "partial"));
    await page.getByRole("button", { name: "Save", exact: true }).click();
    assert.equal((await (await saved).json()).result.results[0].agree, false);
    await page.getByRole("button", { name: "Undo", exact: true }).waitFor();
    await (await persisted).finished();
    await page.reload();
    await currentFile(page, "a-partial.jpg");
    await dropPaths(page, [b]);
    await currentFile(page, "b-new.jpg");
    assert.deepEqual(await page.locator(".bt-name").allTextContents(), ["b-new.jpg"]);
    await page.locator(".bt-list .tab").filter({ hasText: /^Saved/ }).click();
    await currentFile(page, "a-partial.jpg");
    assert.match(await page.locator(".bt-item").textContent(), /Saved, still differs/);
  });

  await t.test("mixed loose photos and videos retain individual choices, save in order, and undo together", async (t) => {
    const root = tmpDir("modify-ui-mixed");
    const photoPath = await photo(root, "a-photo.jpg");
    const moviePath = makeMovie(path.join(root, "other", "b-video.mov"));
    await harness.ctx.et.write(moviePath, [["QuickTime:CreateDate", "2022:02:03 04:05:06"]]);
    setMtime(moviePath, Date.parse("2024-07-08T09:10:11Z"));
    const before = [photoPath, moviePath].map((p) => fs.statSync(p).mtimeMs);
    const dirs = [root, path.dirname(moviePath)];
    for (const dir of dirs) setMtime(dir, Date.parse("2020-01-02T03:04:05Z"));
    const page = await pageFor(t);
    await dropPaths(page, [photoPath, moviePath]);
    await currentFile(page, "a-photo.jpg");
    await detailedEditor(page);
    assert.equal(await page.locator(".bt-item").count(), 2);
    assert.match(await page.locator(".stage-bar").textContent(), /1 of 2/);
    await page.getByRole("button", { name: /Everything follows Modified/ }).click();
    await page.locator(".bt-choice.on").filter({ hasText: "Everything follows Modified" }).waitFor();
    await page.getByTitle("Next", { exact: true }).click();
    await currentFile(page, "b-video.mov");
    await detailedEditor(page);
    // The fixture has valid QuickTime dates but no playable video track. Its
    // native video preview may therefore fall back to the format explanation.
    await page.locator(".stage-view").filter({ hasNotText: "Loading…" }).waitFor();
    await page.getByTitle("Previous", { exact: true }).click();
    await currentFile(page, "a-photo.jpg");
    assert.match(await page.locator(".bt-choice.on").textContent(), /Everything follows Modified/);
    const save = page.getByRole("button", { name: "Save & next", exact: true });
    await save.click();
    await currentFile(page, "b-video.mov");
    await page.locator(".bt-list .tab").filter({ hasText: /^Saved/ }).click();
    await currentFile(page, "a-photo.jpg");
    assert.equal(await page.getByTitle("Previous", { exact: true }).isDisabled(), true);
    assert.equal(await page.getByTitle("Next", { exact: true }).isDisabled(), true);
    await page.locator(".bt-list .tab").filter({ hasText: /^To do/ }).click();
    await currentFile(page, "b-video.mov");
    await save.click();
    await page.getByText("All decided", { exact: true }).waitFor();
    assert.equal(fs.statSync(moviePath).mtimeMs, Date.parse("2022-02-03T04:05:06Z"));
    const tags = await readTags(harness.ctx.et, photoPath, ["DateTimeOriginal"]);
    assert.equal(tags.DateTimeOriginal, "2024:06:01 09:02:03");
    for (const dir of dirs) assert.equal(fs.statSync(dir).mtimeMs, Date.parse("2020-01-02T03:04:05Z"));
    await page.getByRole("button", { name: "Undo all", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Undo", exact: true }).click();
    await currentFile(page, "a-photo.jpg");
    assert.deepEqual([photoPath, moviePath].map((p) => fs.statSync(p).mtimeMs), before);
    assert.equal((await readTags(harness.ctx.et, photoPath, ["DateTimeOriginal"])).DateTimeOriginal, "2023:05:01 12:00:00");
    for (const dir of dirs) assert.equal(fs.statSync(dir).mtimeMs, Date.parse("2020-01-02T03:04:05Z"));
  });

  await t.test("recursive folders include agreeing, unzoned and undated files and support skipping", async (t) => {
    const root = tmpDir("modify-ui-folder");
    const now = Date.now();
    const wall = new Date(now + 8 * 3600000).toISOString().slice(0, 19).replace(/-/g, ":").replace("T", " ");
    const agree = await photo(root, "a-agrees.jpg", { date: wall, modified: new Date(now).toISOString() });
    const unzoned = await photo(root, "nested/b-unzoned.jpg", { offset: null });
    const undated = await photo(root, "nested/c-undated.jpg", { date: null, offset: null });
    fs.writeFileSync(path.join(root, "ignored.txt"), "not media");
    const page = await pageFor(t);
    await dropPaths(page, [root, agree]);
    await currentFile(page, "a-agrees.jpg");
    await detailedEditor(page);
    assert.equal(await page.locator(".bt-item").count(), 3, "overlapping folder and file selections are deduplicated");
    assert.match(await page.locator(".bt-counts").textContent(), /[1-9]\d* already agree/);
    await page.getByRole("button", { name: "Skip", exact: true }).click();
    await currentFile(page, "b-unzoned.jpg");
    await page.getByText("Choose a time zone to save.", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Save & next", exact: true }).isDisabled(), true);
    await page.getByRole("button", { name: "Beijing", exact: true }).click();
    await page.locator(".bt-chip.on").filter({ hasText: "Beijing" }).waitFor();
    await page.getByTitle("Next", { exact: true }).click();
    await currentFile(page, "c-undated.jpg");
    await detailedEditor(page);
    assert.match(await page.locator(".bt-field").first().textContent(), /none/);
    assert.equal(await page.getByRole("button", { name: /Everything follows the EXIF date/ }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: /Everything follows Modified/ }).isEnabled(), true);
    await page.getByTitle("Previous", { exact: true }).click();
    await currentFile(page, "b-unzoned.jpg");
    assert.equal(await page.locator(".bt-chip.on").filter({ hasText: "Beijing" }).count(), 1);
    assert.equal(fs.statSync(unzoned).mtimeMs, Date.parse("2024-06-01T01:02:03Z"), "navigation does not save decisions");
    assert.equal(fs.statSync(undated).mtimeMs, Date.parse("2024-06-01T01:02:03Z"));
    await page.locator(".bt-list .tab").filter({ hasText: /^Skipped/ }).click();
    await currentFile(page, "a-agrees.jpg");
    assert.equal(await page.getByTitle("Previous", { exact: true }).isDisabled(), true);
    assert.equal(await page.getByTitle("Next", { exact: true }).isDisabled(), true);
    await page.locator(".bt-list .tab").filter({ hasText: /^To do/ }).click();
    await currentFile(page, "b-unzoned.jpg");
    assert.equal(await page.locator(".bt-chip.on").filter({ hasText: "Beijing" }).count(), 1);
  });

  await t.test("a folder containing one file still offers queue navigation and Skip", async (t) => {
    const root = tmpDir("modify-ui-small-folder");
    await photo(root, "only.jpg");
    const page = await pageFor(t);
    await dropPaths(page, [root]);
    await currentFile(page, "only.jpg");
    await detailedEditor(page);
    assert.equal(await page.getByRole("button", { name: "Skip", exact: true }).isVisible(), true);
    assert.equal(await page.getByTitle("Next", { exact: true }).isVisible(), true);
  });

  await t.test("a previous file's delayed outcome cannot repaint the next file or enable saving while it loads", async (t) => {
    const root = tmpDir("modify-ui-outcome-race");
    const old = await photo(root, "a-old.jpg", { date: "2001:01:01 01:01:01" });
    const fresh = await photo(root, "b-fresh.jpg", { date: "2010:02:03 04:05:06" });
    const page = await pageFor(t);
    let releaseOld;
    let releaseFresh;
    let oldReady;
    let freshReady;
    const oldGate = new Promise((resolve) => { releaseOld = resolve; });
    const freshGate = new Promise((resolve) => { releaseFresh = resolve; });
    const oldOutcome = new Promise((resolve) => { oldReady = resolve; });
    const freshOutcome = new Promise((resolve) => { freshReady = resolve; });
    t.after(() => { releaseOld(); releaseFresh(); });
    await page.route("**/task", async (route) => {
      const request = route.request().postDataJSON();
      if (request.name === "exif.batchOutcome") {
        const response = await route.fetch();
        if (request.payload.path === old) {
          oldReady();
          await oldGate;
        } else {
          freshReady();
          await freshGate;
        }
        await route.fulfill({ response });
      } else await route.continue();
    });
    await dropPaths(page, [old, fresh]);
    await oldOutcome;
    await page.locator(".stage .fname").filter({ hasText: "a-old.jpg" }).waitFor();
    await page.getByTitle("Next", { exact: true }).click();
    await freshOutcome;
    const response = page.waitForResponse((res) => res.url().endsWith("/task") && res.request().postDataJSON().name === "exif.batchOutcome" && res.request().postDataJSON().payload.path === old);
    releaseOld();
    await (await response).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator(".stage .fname").textContent(), "b-fresh.jpg");
    assert.doesNotMatch(await page.locator(".bt-side").textContent(), /2001-01-01/);
    const save = page.getByRole("button", { name: "Save & next", exact: true });
    assert.equal(await save.count() === 0 || await save.isDisabled(), true);
    releaseFresh();
    await currentFile(page, "b-fresh.jpg");
    assert.match(await page.locator(".bt-field").first().textContent(), /2010-02-03/);
  });

  await t.test("changing the dropped files during Save waits for that save and opens a usable new editor", async (t) => {
    const root = tmpDir("modify-ui-save-race");
    const old = await photo(root, "old.jpg");
    const fresh = await photo(root, "fresh.jpg", { date: "2010:02:03 04:05:06" });
    const page = await pageFor(t);
    let release;
    let applied;
    let didDelay = false;
    const gate = new Promise((resolve) => { release = resolve; });
    const firstApply = new Promise((resolve) => { applied = resolve; });
    t.after(() => release());
    await page.route("**/task", async (route) => {
      const request = route.request().postDataJSON();
      if (!didDelay && request.name === "exif.batchApply") {
        didDelay = true;
        const response = await route.fetch();
        applied();
        await gate;
        await route.fulfill({ response });
      } else await route.continue();
    });
    await dropPaths(page, [old]);
    await currentFile(page, "old.jpg");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await firstApply;
    assert.equal(fs.statSync(old).mtimeMs, Date.parse("2023-05-01T04:00:00Z"));
    await manageInputs(page);
    await page.locator(".drop .item").getByTitle("Remove", { exact: true }).click();
    await dropPaths(page, [fresh]);
    await page.getByText("Finishing the current save…", { exact: true }).waitFor();
    assert.equal(await page.locator(".stage .fname").isVisible(), false);
    assert.equal(fs.statSync(fresh).mtimeMs, Date.parse("2024-06-01T01:02:03Z"));
    release();
    await currentFile(page, "fresh.jpg");
    assert.match(await page.locator(".bt-field").first().textContent(), /2010-02-03/);
    const save = page.getByRole("button", { name: "Save", exact: true });
    assert.equal(await save.isEnabled(), true);
    await save.click();
    await page.getByText("Saved. Folder dates were kept.", { exact: true }).waitFor();
    assert.equal(fs.statSync(fresh).mtimeMs, Date.parse("2010-02-02T20:05:06Z"));
  });

  for (const action of ["removing a selection", "clearing the screen"]) await t.test(`${action} ignores its delayed scan when replacement files finish first`, async (t) => {
    const root = tmpDir("modify-ui-race");
    const old = await photo(root, "old.jpg");
    const fresh = await photo(root, "fresh.jpg");
    const page = await pageFor(t);
    let release;
    let scanned;
    let didDelay = false;
    const gate = new Promise((resolve) => { release = resolve; });
    const firstScan = new Promise((resolve) => { scanned = resolve; });
    await page.route("**/task", async (route) => {
      const request = route.request().postDataJSON();
      if (!didDelay && request.name === "exif.batchScan") {
        didDelay = true;
        const response = await route.fetch();
        scanned();
        await gate;
        await route.fulfill({ response });
      } else await route.continue();
    });
    // Always release a delayed request if an assertion fails.
    t.after(() => release());
    await dropPaths(page, [old]);
    await firstScan;
    if (action === "removing a selection") {
      await manageInputs(page);
      await page.locator(".drop .item").getByTitle("Remove", { exact: true }).click();
    } else {
      await page.getByRole("button", { name: "Clear", exact: true }).click();
      await page.evaluate(() => MF.go("exif-modify", { mode: "self" }));
    }
    await dropPaths(page, [fresh]);
    await currentFile(page, "fresh.jpg");
    const response = page.waitForResponse((res) => res.url().endsWith("/task") && res.request().postDataJSON().name === "exif.batchScan");
    release();
    await (await response).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator(".stage .fname").textContent(), "fresh.jpg");
    assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isVisible(), true);
    assert.equal(await page.locator(".drop .item .name").textContent(), "fresh.jpg");
  });

  await t.test("reference-copy choices have visible checkboxes/icons and independent file dates", async (t) => {
    const page = await pageFor(t);
    await page.getByRole("radio", { name: "Copy from a reference", exact: true }).click();
    const choices = page.locator(".copy-options");
    assert.equal(await choices.locator("input[type=checkbox]").count(), 6);
    assert.equal(await choices.locator(".switch").count(), 0);
    for (const card of await choices.locator(".copy-choice").all()) {
      assert.equal(await card.locator("input[type=checkbox]").count(), 1);
      assert.equal(await card.locator("svg.i").count(), 1);
      assert.equal(await card.locator("input").evaluate((el) => getComputedStyle(el).opacity), "1");
    }
    const created = page.getByRole("checkbox", { name: "Created date", exact: true });
    const modified = page.getByRole("checkbox", { name: "Modified date", exact: true });
    await created.uncheck();
    assert.equal(await modified.isChecked(), true);
    await modified.uncheck();
    await created.check();
    assert.equal(await modified.isChecked(), false);
    const all = page.getByRole("checkbox", { name: "Copy all writable metadata", exact: true });
    await all.check();
    for (const input of await page.locator(".copy-metadata-options input").all()) assert.equal(await input.isDisabled(), true);
    assert.equal(await created.isDisabled(), false);
    assert.equal(await modified.isDisabled(), false);
    await all.uncheck();
    assert.equal(await created.isChecked(), true);
    assert.equal(await modified.isChecked(), false);
    for (const width of [1000, 1600]) {
      await page.setViewportSize({ width, height: 1100 });
      assert.equal(await choices.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
      assert.equal(await page.locator(".copy-metadata-options").evaluate((el) => {
        const cards = [...el.children].map((card) => card.getBoundingClientRect());
        return cards.every((card, i) => !i || card.left >= cards[i-1].right + 8 || card.top >= cards[i-1].bottom + 8);
      }), true, "each checkbox stays inside a physically separate card");
    }
  });

  await t.test("Clear keeps both Modify tabs' options and the active tab while removing inputs", async (t) => {
    const root = tmpDir("clear-options");
    const a = await photo(root, "a.jpg");
    const b = await photo(root, "b.jpg");
    const page = await pageFor(t);
    await page.getByRole("radio", { name: "Copy from a reference", exact: true }).click();
    await page.getByRole("checkbox", { name: "Camera & lens", exact: true }).click();
    await page.getByRole("checkbox", { name: "Modified date", exact: true }).uncheck();
    await page.getByRole("radio", { name: "Use each file's own date", exact: true }).click();
    await dropPaths(page, [a, b]);
    await currentFile(page, "a.jpg");
    await page.locator(".bt-gps input").uncheck();
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    assert.equal(await page.getByRole("radio", { name: "Use each file's own date", exact: true }).getAttribute("aria-checked"), "true");
    assert.equal(await page.locator(".drop .item").count(), 0);
    assert.equal(await page.locator(".bt-embed").isVisible(), false);
    await dropPaths(page, [a, b]);
    await currentFile(page, "a.jpg");
    assert.equal(await page.locator(".bt-gps input").isChecked(), false);
    await page.getByRole("radio", { name: "Copy from a reference", exact: true }).click();
    assert.equal(await page.getByRole("checkbox", { name: "Camera & lens", exact: true }).isChecked(), true);
    assert.equal(await page.getByRole("checkbox", { name: "Created date", exact: true }).isChecked(), true);
    assert.equal(await page.getByRole("checkbox", { name: "Modified date", exact: true }).isChecked(), false);
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    assert.equal(await page.getByRole("radio", { name: "Copy from a reference", exact: true }).getAttribute("aria-checked"), "true");
  });

  await t.test("Clear preserves comparison and folder/sync options across screens", async (t) => {
    const page = await pageFor(t);
    for (const [view, option] of [["folder-compare", "Include system files"], ["folder-modify", "Also require identical file sizes"], ["folder-html", "Include EXIF dates"], ["filesync", "Put the clone in a subfolder"]]) {
      await page.evaluate((view) => MF.go(view), view);
      const control = page.locator(".option").filter({ hasText: option }).locator("input");
      const expected = !(await control.isChecked());
      await page.locator(".option").filter({ hasText: option }).click();
      if (view === "folder-compare") await page.getByRole("radio", { name: /Size only/ }).click();
      await page.getByRole("button", { name: "Clear", exact: true }).click();
      assert.equal(await control.isChecked(), expected, view);
      if (view === "folder-compare") assert.equal(await page.getByRole("radio", { name: /Size only/ }).getAttribute("aria-checked"), "true");
    }
  });

  await t.test("folder scan shows progress, speed and all files in the active metadata batch", async (t) => {
    const root = tmpDir("scan-progress");
    await photo(root, "a.jpg");
    await photo(root, "b.jpg");
    const page = await pageFor(t);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const original = harness.ctx.et.readJson;
    harness.ctx.et.readJson = async function (files, ...args) {
      if (files.some((file) => file.startsWith(root))) await gate;
      return original.call(this, files, ...args);
    };
    t.after(() => { release(); harness.ctx.et.readJson = original; });
    await dropPaths(page, [root]);
    await page.locator(".bt-loading .title").filter({ hasText: "Reading dates" }).waitFor();
    assert.equal(await page.getByRole("progressbar").getAttribute("aria-valuenow"), "0");
    assert.match(await page.locator(".bt-loading .detail .l").textContent(), /0 of 2 files/);
    assert.match(await page.locator(".bt-loading .detail .r").textContent(), /speed|files\/s|so far/);
    assert.deepEqual(await page.locator(".bt-loading .current div").allTextContents(), ["a.jpg", "b.jpg"]);
    release();
    await currentFile(page, "a.jpg");
    assert.equal(await page.locator(".bt-loading").isVisible(), false);
  });

  await t.test("adding and removing a loose photo preserves the existing folder review without rereading it", async (t) => {
    const root = tmpDir("ui-incremental-folder");
    const a = await photo(root, "a.jpg");
    await photo(root, "nested/b.jpg");
    const loose = await photo(tmpDir("ui-incremental-loose"), "z-loose.jpg");
    const page = await pageFor(t);
    await dropPaths(page, [root]);
    await currentFile(page, "a.jpg");
    await page.getByRole("button", { name: /Everything follows Modified/ }).click();
    await page.locator(".bt-choice.on").filter({ hasText: "Everything follows Modified" }).waitFor();
    const reads = [];
    const original = harness.ctx.et.readJson;
    harness.ctx.et.readJson = function (files, ...args) { reads.push(...files); return original.call(this, files, ...args); };
    t.after(() => { harness.ctx.et.readJson = original; });
    await dropPaths(page, [loose]);
    await page.locator(".stage-bar").filter({ hasText: "1 of 3" }).waitFor();
    await currentFile(page, "a.jpg");
    assert.match(await page.locator(".stage-bar").textContent(), /1 of 3/);
    assert.match(await page.locator(".bt-choice.on").textContent(), /Everything follows Modified/);
    assert.deepEqual(reads, [loose]);
    reads.length = 0;
    await manageInputs(page);
    await page.locator(".drop .item").filter({ hasText: "z-loose.jpg" }).getByTitle("Remove", { exact: true }).click();
    await page.locator(".stage-bar").filter({ hasText: "1 of 2" }).waitFor();
    await currentFile(page, "a.jpg");
    assert.match(await page.locator(".stage-bar").textContent(), /1 of 2/);
    assert.match(await page.locator(".bt-choice.on").textContent(), /Everything follows Modified/);
    assert.deepEqual(reads, []);
    assert.equal(fs.statSync(a).mtimeMs, Date.parse("2024-06-01T01:02:03Z"));
  });

  await t.test("the workspace keeps Save visible as inputs grow, panels scroll and the window resizes", async (t) => {
    const root = tmpDir("ui-window-layout");
    const first = await photo(root, "a-00.jpg");
    const original = fs.statSync(first).mtimeMs;
    const others = Array.from({ length: 24 }, (_, i) => {
      const file = path.join(root, `a-${String(i + 1).padStart(2, "0")}.jpg`);
      fs.copyFileSync(first, file);
      return file;
    });
    const page = await pageFor(t);
    await page.setViewportSize({ width: 1000, height: 660 });
    await dropPaths(page, [first]);
    await currentFile(page, "a-00.jpg");

    async function pinnedSave(label) {
      const button = page.getByRole("button", { name: label, exact: true });
      const layout = await button.evaluate(el => {
        const r = el.getBoundingClientRect(), main = document.querySelector(".content");
        return { fits: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, height: r.height, reachable: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)), scroll: main.scrollHeight - main.clientHeight };
      });
      assert.ok(layout.fits && layout.reachable, "Save is fully visible and receives clicks without scrolling");
      assert.ok(layout.height >= 44, "Save keeps a large click target");
      assert.ok(layout.scroll <= 1, "the workspace has no outer scrollbar");
    }

    await pinnedSave("Save");
    const barHeight = (await page.locator(".drop-selection").boundingBox()).height;
    await dropPaths(page, others);
    await currentFile(page, "a-00.jpg");
    await page.locator(".stage-bar").filter({ hasText: "1 of 25" }).waitFor();
    assert.ok(Math.abs((await page.locator(".drop-selection").boundingBox()).height - barHeight) < 1);
    for (const [width, height] of [[1000, 660], [1280, 800], [1600, 900]]) {
      await page.setViewportSize({ width, height });
      await pinnedSave("Save & next");
      const inputs = await page.locator(".self-editor > .drop").boundingBox();
      const editor = await page.locator(".bt-embed").boundingBox();
      assert.equal(inputs.x, editor.x);
      assert.equal(inputs.width, editor.width);
      await page.locator(".bt-side .scroll").evaluate(el => { el.scrollTop = el.scrollHeight; });
      await pinnedSave("Save & next");
    }
    await page.setViewportSize({ width: 1000, height: 660 });
    const workspaceHeight = (await page.locator(".bt-embed").boundingBox()).height;
    await manageInputs(page);
    assert.ok(Math.abs((await page.locator(".bt-embed").boundingBox()).height - workspaceHeight) < 1, "managing inputs does not resize the editor");
    assert.ok(await page.locator(".self-editor .drop .items").evaluate(el => el.scrollHeight > el.clientHeight));
    await page.locator(".drop .item").filter({ hasText: "a-24.jpg" }).getByTitle("Remove", { exact: true }).click();
    await page.locator(".stage-bar").filter({ hasText: "1 of 24" }).waitFor();
    await page.getByRole("button", { name: "Hide inputs", exact: true }).press("Escape");
    await pinnedSave("Save & next");
    await page.getByRole("button", { name: "Save & next", exact: true }).click();
    await currentFile(page, "a-01.jpg");
    assert.equal(fs.statSync(first).mtimeMs, Date.parse("2023-05-01T04:00:00Z"));
    assert.notEqual(fs.statSync(first).mtimeMs, original);
    await pinnedSave("Save & next");
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    await page.locator(".toast").waitFor({ state: "hidden" });
    await page.getByRole("radio", { name: "Copy from a reference", exact: true }).click();
    assert.equal(await page.locator(".exif-modify.self-mode").count(), 0);
    await page.getByRole("radio", { name: "Use each file's own date", exact: true }).click();
    await currentFile(page, "a-01.jpg");
    await pinnedSave("Save & next");
  });

  await t.test("drop areas are large on every screen, including loaded selections", async (t) => {
    const root = tmpDir("ui-drop-sizes"), file = await photo(root, "photo.jpg");
    const page = await pageFor(t);
    await page.setViewportSize({ width: 1000, height: 660 });
    for (const view of ["exif-show", "exif-modify", "folder-compare", "folder-modify", "folder-html", "filesync"]) {
      await page.evaluate(view => MF.go(view, view === "exif-modify" ? { mode: "copy" } : {}), view);
      const areas = page.locator(".view .drop-area:visible");
      await areas.first().waitFor();
      assert.ok(await areas.count());
      for (const area of await areas.all()) {
        const bounds = await area.boundingBox();
        assert.ok(bounds.height >= 199.5 && bounds.height <= 220 && bounds.width >= 179.5 && bounds.width <= 600.5, `${view} has a moderately enlarged, bounded drop target`);
      }
      if (view === "exif-show") continue;
      await dropPaths(page, [view === "exif-modify" ? file : root]);
      await page.locator(".view .drop.compact").first().waitFor();
      assert.ok((await page.locator(".view .drop.compact").first().boundingBox()).height >= 119.5, `${view} keeps loaded selections easy to drop onto`);
      if (view === "exif-modify" || view === "filesync") {
        await page.locator(".view .drop:visible").nth(1).evaluate((el, path) => {
          const dataTransfer = new DataTransfer(); dataTransfer.setData("text/plain", path);
          el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
        }, view === "exif-modify" ? file : root);
        await page.locator(".view .drop:visible").nth(1).locator(".item").waitFor();
        assert.ok((await page.locator(".view .drop:visible").nth(1).locator(".drop-area").boundingBox()).height >= 87.5, "loaded multi-selection drop strips remain large");
      }
    }
  });

  await t.test("bounded drop boxes add files once and Chinese review labels stay translated", async (t) => {
    const root = tmpDir("ui-full-drop");
    const files = [];
    for (let i = 0; i < 4; i++) files.push(await photo(root, `a-${i}.jpg`));
    const page = await pageFor(t);
    await page.setViewportSize({ width: 1000, height: 660 });
    const scans = [];
    page.on("request", req => { if (req.url().endsWith("/task") && req.postDataJSON().name === "exif.batchScan") scans.push(req.postDataJSON()); });
    async function drag(selector, file, event) {
      await page.locator(selector).evaluate((el, { file, event }) => {
        const dataTransfer = new DataTransfer(); dataTransfer.setData("text/plain", file);
        el.dispatchEvent(new DragEvent(event, { bubbles: true, cancelable: true, dataTransfer }));
      }, { file, event });
    }
    await drag(".self-editor .drop", files[0], "dragenter");
    assert.equal(await page.locator(".drop.over").isVisible(), true);
    await drag(".self-editor .drop", files[0], "dragleave");
    assert.equal(await page.locator(".drop.over").count(), 0);
    await drag(".self-editor .drop", files[0], "drop");
    await currentFile(page, "a-0.jpg");
    const loadedDrop = await page.locator(".self-editor .drop").boundingBox();
    assert.ok(loadedDrop.width === (await page.locator(".bt-embed").boundingBox()).width && loadedDrop.height >= 87.5 && loadedDrop.height <= 100, "loaded review inputs remain a taller drop box aligned with the editor");
    await page.getByRole("button", { name: /Everything follows Modified/ }).click();
    for (const selector of [".stage-view", ".bt-side", ".self-editor"]) await drag(selector, files[1], "drop");
    await page.waitForTimeout(200);
    assert.equal(scans.length, 1, "the preview and date cards are not drop targets");
    for (const i of [1, 2, 3]) {
      await drag(".self-editor .drop", files[i], "dragenter");
      assert.equal(await page.locator(".drop.over").isVisible(), true);
      await drag(".self-editor .drop", files[i], "drop");
      await page.locator(".stage-bar").filter({ hasText: `1 of ${i + 1}` }).waitFor();
      assert.equal(await page.locator(".drop.over").count(), 0);
      assert.match(await page.locator(".bt-choice.on").textContent(), /Everything follows Modified/);
    }
    assert.equal(scans.length, 4, "each drop is processed once");
    await page.evaluate(() => MF.go("settings"));
    await page.getByRole("radio", { name: "简体中文", exact: true }).click();
    await page.getByRole("radio", { name: "12 小时制（上午／下午）", exact: true }).click();
    await page.waitForFunction(() => MF.settings.language === "zh-CN" && MF.settings.timeFormat === "12");
    await page.evaluate(() => MF.go("exif-modify", { mode: "self" }));
    await page.getByRole("button", { name: "保存并继续", exact: true }).waitFor();
    assert.match(await page.locator(".bt-counts").textContent(), /4 个待处理/);
    assert.match(await page.locator(".bt-sub").first().textContent(), /相差/);
    assert.doesNotMatch(await page.locator(".self-editor").innerText(), /\b(?:AM|PM|Add more|to decide|apart|dates differ|years)\b/);
    for (const card of [".bt-zone-card", ".bt-changes-card", ".bt-bulk"]) assert.equal(await page.locator(card).getAttribute("open"), "");
    await page.locator(".bt-zone-card > summary").click();
    await page.getByRole("button", { name: /全部按 EXIF 日期/ }).click();
    assert.equal(await page.locator(".bt-zone-card").getAttribute("open"), null, "the user's collapse choice survives date-policy changes");
    await page.locator(".stage-bar button").nth(1).click();
    await page.locator(".stage .fname").filter({ hasText: "a-1.jpg" }).waitFor();
    await page.getByRole("button", { name: /全部按 EXIF 日期/ }).waitFor();
    assert.equal(await page.locator(".bt-zone-card").getAttribute("open"), "", "the next file starts expanded");
    assert.ok(await page.locator(".content").evaluate(el => el.scrollHeight <= el.clientHeight + 1));
    const save = await page.getByRole("button", { name: "保存并继续", exact: true }).boundingBox();
    assert.ok(save.y + save.height <= 660);
  });

  assert.deepEqual(errors, [], "renderer has no unhandled errors");
});
