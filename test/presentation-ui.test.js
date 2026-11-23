"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { createServer } = require("./harness/server");
const { makeJpeg, tmpDir, setMtime } = require("./helpers");
function browserTools() {
  for (const name of [
    "playwright",
    "playwright-core",
    "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core",
  ])
    try {
      const chromium = require(name).chromium;
      const executablePath = [
        process.env.MYFILE_TEST_CHROMIUM,
        chromium.executablePath(),
        "/usr/bin/chromium",
        "/usr/bin/google-chrome",
      ].find((p) => p && fs.existsSync(p));
      if (executablePath) return { chromium, executablePath };
    } catch (e) {
      if (e.code !== "MODULE_NOT_FOUND") throw e;
    }
  return null;
}
test(
  "display preferences apply live, preserve reviews/data, persist, and travel with HTML reports",
  { timeout: 120000 },
  async (t) => {
    const tools = browserTools();
    if (!tools)
      return t.skip("Browser regression checks require Playwright/Chromium.");
    const app = createServer({ dataDir: tmpDir("presentation-ui") });
    await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
    t.after(() => app.close());
    const browser = await tools.chromium.launch({
      executablePath: tools.executablePath,
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1100 },
      timezoneId: "Asia/Shanghai",
    });
    t.after(() => page.close());
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const root = tmpDir("presentation-files");
    const target = tmpDir("presentation-target");
    const photo = makeJpeg(path.join(root, "Saved 2023-05-01 14:00.jpg"));
    await app.ctx.et.write(photo, [
      ["DateTimeOriginal", "2015:12:29 14:28:42"],
      ["OffsetTimeOriginal", "-05:00"],
      ["LensModel", "Save"],
    ]);
    setMtime(photo, Date.parse("2024-01-01T00:00:00Z"));
    const originalMs = fs.statSync(photo).mtimeMs;
    const hash = () =>
      crypto.createHash("sha256").update(fs.readFileSync(photo)).digest("hex");
    const originalHash = hash();
    fs.copyFileSync(photo, path.join(target, path.basename(photo)));
    const url = `http://127.0.0.1:${app.server.address().port}`;
    await page.goto(url);
    await page.locator(".header h1").filter({ hasText: /\S/ }).waitFor();
    await page.evaluate(
      (photo) => MF.go("exif-modify", { mode: "self", paths: [photo] }),
      photo,
    );
    await page
      .getByRole("button", { name: /Everything follows Modified/ })
      .click();
    await page
      .locator(".bt-choice.on")
      .filter({ hasText: "Everything follows Modified" })
      .waitFor();
    await page.evaluate(() => MF.go("settings"));
    await page.getByRole("radio", { name: "简体中文", exact: true }).click();
    await page.getByText("应用语言", { exact: true }).waitFor();
    await page
      .getByRole("radio", { name: "12 小时制（上午／下午）", exact: true })
      .click();
    await page.waitForFunction(
      () => MF.settings.language === "zh-CN" && MF.settings.timeFormat === "12",
    );
    assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
    await page.setViewportSize({ width: 1000, height: 660 });
    await page.evaluate(() => MF.go("exif-modify", { mode: "self" }));
    await page.getByRole("button", { name: /全部按修改日期/ }).waitFor();
    assert.equal(await page.locator(".bt-zone-card").getAttribute("open"), "", "time-zone cards start expanded");
    assert.equal(await page.locator(".bt-changes-card").getAttribute("open"), "", "change summaries start expanded");
    await page.getByRole("button", { name: "添加更多", exact: true }).waitFor();
    assert.doesNotMatch(await page.locator(".self-editor").innerText(), /\b(?:AM|PM|Add more)\b/);
    assert.match(
      await page.locator(".bt-choice.on").textContent(),
      /全部按修改日期/,
      "changing presentation retains the unsaved choice",
    );
    assert.equal(
      await page.locator(".stage .fname").textContent(),
      "Saved 2023-05-01 14:00.jpg",
    );
    assert.match(
      await page.locator(".bt-field").first().locator(".bt-now").innerText(),
      /2015-12-29 下午 02:28:42 UTC-05:00/,
    );
    assert.equal(hash(), originalHash);
    assert.equal(
      fs.statSync(photo).mtimeMs,
      originalMs,
      "preferences do not write file dates",
    );
    const saveBounds = await page
      .getByRole("button", { name: "保存", exact: true })
      .boundingBox();
    assert.ok(
      saveBounds.y + saveBounds.height <= 660,
      "Chinese period labels keep Save inside the small window",
    );
    assert.ok(
      await page
        .locator(".content")
        .evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
    );
    for (const [view, title] of [
      ["home", "概览"],
      ["folder-compare", "比较"],
      ["folder-modify", "修改"],
      ["folder-html", "生成 HTML"],
      ["filesync", "文件同步"],
      ["history", "历史记录"],
    ]) {
      await page.evaluate((view) => MF.go(view), view);
      await page.locator(".header h1").filter({ hasText: title }).waitFor();
      const operation = {
        "folder-compare": ["比较", "folder.compare", ".verdict", /总大小/],
        "folder-modify": ["检查", "folder.modifyPlan", ".tcard", /项待修正/],
        "filesync": ["分析", "sync.analyze", ".tcard", /项操作/],
      }[view];
      if (operation) {
        for (const [i, folder] of [[0, root], [1, target]]) {
          await page.locator(".view .drop").nth(i).evaluate((el, folder) => {
            const dataTransfer = new DataTransfer(); dataTransfer.setData("text/plain", folder);
            el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
          }, folder);
        }
        const response = page.waitForResponse(r => r.url().endsWith("/task") && r.request().postDataJSON().name === operation[1]);
        await page.locator(".view").getByRole("button", { name: operation[0], exact: true }).click();
        await response;
        await page.locator(operation[2]).first().waitFor();
        const contents = await page.locator(".main").innerText();
        assert.match(contents, operation[3]);
        assert.doesNotMatch(contents, /\b(?:Change|Total size|Compare again|These folders differ|Needs|Used|fix dates|actions|items to fix)\b/);
      }
    }
    await page.evaluate(
      (photo) => MF.go("exif-show", { paths: [photo] }),
      photo,
    );
    await page
      .getByRole("button", { name: "用于设置文件日期", exact: true })
      .waitFor();
    assert.match(
      await page.locator(".big-date .when").innerText(),
      /下午 02:28:42 UTC-05:00/,
    );
    assert.equal(
      await page.locator(".fname").textContent(),
      "Saved 2023-05-01 14:00.jpg",
    );
    assert.equal(
      await page
        .locator(".tagrow")
        .filter({ has: page.locator(".k", { hasText: /^文件名$/ }) })
        .locator(".v > span")
        .textContent(),
      "Saved 2023-05-01 14:00.jpg",
      "date-like filenames remain exact even in the raw metadata list",
    );
    const lens = page
      .locator(".kvr")
      .filter({ has: page.locator(".k", { hasText: "镜头" }) });
    assert.equal(
      await lens.locator(".v").innerText(),
      "Save",
      "metadata values are never translated",
    );
    const tagSearch = page.locator(".panel-side .input input");
    await tagSearch.fill("文件名");
    await page.waitForFunction(
      () => document.querySelectorAll(".tagrow").length === 1,
    );
    assert.equal(
      await page.locator(".tagrow .k").textContent(),
      "文件名",
      "Chinese metadata labels remain searchable",
    );
    await tagSearch.fill("");
    await page.waitForFunction(
      () => document.querySelectorAll(".tagrow").length > 1,
    );
    // Save through the actual Chinese UI: selected source and canonical timestamps
    // stay independent from their localized clock strings.
    await page
      .getByRole("button", { name: "用于设置文件日期", exact: true })
      .click();
    await page.getByRole("button", { name: /全部按 EXIF 日期/ }).click();
    const saved = page.waitForResponse(
      (r) =>
        r.url().endsWith("/task") &&
        r.request().postDataJSON().name === "exif.batchApply",
    );
    await page.getByRole("button", { name: "保存", exact: true }).click();
    assert.equal((await (await saved).json()).result.ok, 1);
    await page.getByRole("button", { name: "撤销", exact: true }).waitFor();
    assert.equal(
      fs.statSync(photo).mtimeMs,
      Date.parse("2015-12-29T19:28:42Z"),
    );
    assert.equal(
      hash(),
      originalHash,
      "clock/language preferences do not rewrite EXIF",
    );
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    const undo = page.waitForResponse(
      (r) =>
        r.url().endsWith("/task") &&
        r.request().postDataJSON().name === "history.revert",
    );
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "撤销", exact: true })
      .click();
    assert.equal((await (await undo).json()).result.pending, 0);
    assert.equal(fs.statSync(photo).mtimeMs, originalMs);
    await page.evaluate(() => MF.go("settings"));
    await page.getByText("应用语言", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("应用语言", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("radio", { name: "12 小时制（上午／下午）", exact: true })
        .getAttribute("aria-checked"),
      "true",
    );
    assert.equal(
      await page
        .getByRole("radio", { name: "简体中文", exact: true })
        .getAttribute("aria-checked"),
      "true",
    );
    const second = await browser.newPage();
    t.after(() => second.close());
    await second.goto(url);
    await second.locator(".header h1").filter({ hasText: /\S/ }).waitFor();
    await second.evaluate(() => MF.go("settings"));
    await second.getByText("应用语言", { exact: true }).waitFor();
    assert.equal(await second.locator("html").getAttribute("lang"), "zh-CN");
    // Reports remain self-contained, retain canonical embedded data for restoring
    // dates, and use their export-time language/clock preferences in any zone.
    const { createHandlers } = require("../src/main/handlers");
    const handlers = createHandlers(app.ctx),
      task = { progress() {} };
    const out = tmpDir("localized-reports"),
      index = path.join(out, "index.html"),
      report = path.join(out, "report.html");
    await handlers["folder.index"]({ folder: root, output: index }, task);
    const other = tmpDir("comparison");
    makeJpeg(path.join(other, "different.jpg"));
    const comparison = await handlers["folder.compare"](
      { a: root, b: other },
      task,
    );
    await handlers["folder.compareExport"](
      { id: comparison.id, output: report },
      task,
    );
    const snapshots = [];
    for (const zone of ["UTC", "America/New_York"]) {
      const reportPage = await browser.newPage({ timezoneId: zone });
      const texts = [];
      for (const file of [index, report]) {
        await reportPage.goto(url + "/file?p=" + encodeURIComponent(file));
        await reportPage.waitForFunction(
          () => document.documentElement.lang === "zh-CN",
        );
        const text = await reportPage.locator("body").innerText();
        assert.match(text, /上午|下午/);
        assert.doesNotMatch(text, /\b(?:AM|PM)\b/);
        assert.match(text, /创建|修改/);
        texts.push(text);
        const data = await reportPage
          .locator('script[type="application/json"]')
          .first()
          .textContent();
        assert.doesNotMatch(
          data,
          /\b(?:AM|PM)\b/,
          "canonical report data is not localized",
        );
      }
      snapshots.push(texts);
      await reportPage.close();
    }
    assert.deepEqual(snapshots[1], snapshots[0]);
    await page.getByRole("radio", { name: "English", exact: true }).click();
    await page.getByText("App language", { exact: true }).waitFor();
    await page.evaluate(photo => MF.go("exif-show", { paths: [photo] }), photo);
    await page.getByRole("button", { name: "Use for file dates", exact: true }).waitFor();
    assert.equal(await page.locator(".big-date .when").innerText(), "2015-12-29\n02:28:42 PM UTC-05:00");
    await page.evaluate(() => MF.go("settings"));
    await page.getByRole("radio", { name: "24-hour", exact: true }).click();
    await page.waitForFunction(
      () => MF.settings.language === "en" && MF.settings.timeFormat === "24",
    );
    await page.evaluate(
      (photo) => MF.go("exif-show", { paths: [photo] }),
      photo,
    );
    await page
      .getByRole("button", { name: "Use for file dates", exact: true })
      .waitFor();
    assert.equal(
      await page.locator(".big-date .when").innerText(),
      "2015-12-29\n14:28:42 UTC-05:00",
    );
    assert.equal(hash(), originalHash);
    assert.deepEqual(errors, []);
  },
);

test("EXIF Show keeps the day period, precise clock and stored offset together below the date", { timeout: 60000 }, async t => {
  const tools = browserTools();
  if (!tools) return t.skip("Browser regression checks require Playwright/Chromium.");
  const app = createServer({ dataDir: tmpDir("show-date-layout") });
  await new Promise(resolve => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  const browser = await tools.chromium.launch({ executablePath: tools.executablePath, args: ["--no-sandbox"] });
  t.after(() => browser.close());
  const root = tmpDir("show-clock-files");
  const fixtures = [
    { name: "afternoon.jpg", hour: "16", fraction: "348", offset: "-04:00", period: "下午", english: "PM" },
    { name: "morning.jpg", hour: "04", fraction: "123456", offset: "+08:00", period: "上午", english: "AM" },
    { name: "unknown-zone.jpg", hour: "16", fraction: "348", offset: "", period: "下午", english: "PM" },
  ];
  for (const f of fixtures) {
    f.path = makeJpeg(path.join(root, f.name));
    await app.ctx.et.write(f.path, [["DateTimeOriginal", `2025:08:31 ${f.hour}:18:09`], ["SubSecTimeOriginal", f.fraction], ...(f.offset ? [["OffsetTimeOriginal", f.offset]] : [])]);
    f.hash = crypto.createHash("sha256").update(fs.readFileSync(f.path)).digest("hex");
    f.mtime = fs.statSync(f.path).mtimeMs;
  }
  const modes = [{ language: "zh-CN", timeFormat: "12" }, { language: "en", timeFormat: "12" }, { language: "en", timeFormat: "24" }];
  for (const timezoneId of ["Asia/Shanghai", "America/New_York"]) {
    app.ctx.settings.set(modes[0]);
    const page = await browser.newPage({ viewport: { width: 1000, height: 660 }, timezoneId });
    t.after(() => page.close());
    await page.goto(`http://127.0.0.1:${app.server.address().port}`);
    await page.locator(".header h1").filter({ hasText: /\S/ }).waitFor();
    for (const f of fixtures) {
      await page.evaluate(file => MF.go("exif-show", { paths: [file] }), f.path);
      await page.locator(".stage .fname").filter({ hasText: f.name }).waitFor();
      await page.locator(".big-date .clock-line").waitFor();
      for (const mode of modes) {
        // Refresh the existing date card in place, as Settings does, to catch
        // stale period labels and loss of unzoned photo clock formatting.
        await page.evaluate(async mode => { MF.settings = await MF.api.run("settings.set", mode); MF.applyPresentation(); }, mode);
        const time = `04:18:09.${f.fraction}`;
        const expected = (mode.timeFormat === "24" ? `${f.hour}:18:09.${f.fraction}` : mode.language === "zh-CN" ? `${f.period} ${time}` : `${time} ${f.english}`) + (f.offset ? ` UTC${f.offset}` : "");
        assert.equal(await page.locator(".big-date .calendar-date").innerText(), "2025-08-31");
        assert.equal(await page.locator(".big-date .clock-line").innerText(), expected);
        for (const [width, height] of [[1000, 660], [1600, 1000]]) {
          await page.setViewportSize({ width, height });
          const layout = await page.locator(".big-date").evaluate(card => {
            const date = card.querySelector(".calendar-date").getBoundingClientRect();
            const line = card.querySelector(".clock-line"), time = line.getBoundingClientRect(), bounds = card.getBoundingClientRect();
            const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT), rects = [];
            let node;
            while ((node = walker.nextNode())) if (node.textContent.trim()) { const range = document.createRange(); range.selectNodeContents(node); rects.push(...Array.from(range.getClientRects(), r => ({ top: r.top, bottom: r.bottom }))); }
            return { dateBottom: date.bottom, timeTop: time.top, timeRight: time.right, cardRight: bounds.right, tops: rects.map(r => r.top), bottoms: rects.map(r => r.bottom) };
          });
          assert.ok(layout.dateBottom <= layout.timeTop, "the calendar date has its own line");
          assert.ok(Math.max(...layout.tops) < Math.min(...layout.bottoms), "the period, clock and UTC offset share one visual line");
          assert.ok(layout.timeRight <= layout.cardRight - 10, "the complete clock fits inside the date card");
        }
      }
    }
    await page.close();
  }
  for (const f of fixtures) {
    assert.equal(crypto.createHash("sha256").update(fs.readFileSync(f.path)).digest("hex"), f.hash);
    assert.equal(fs.statSync(f.path).mtimeMs, f.mtime);
  }
});
