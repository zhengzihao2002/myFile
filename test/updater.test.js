"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { tmpDir } = require("./helpers");
const updater = require("../src/main/features/updater");
const { updateSource } = updater;
const archive = require("../src/main/features/update-archive");
const { fingerprintFolder } = require("../src/main/lib/build-source");
const run = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const commit = (cwd, message) => { run(cwd, "add", "."); run(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-m", message); };
function setup() {
  const root = tmpDir("update-source");
  const origin = path.join(root, "origin.git");
  run(root, "init", "--bare", "-b", "main", origin);
  const author = path.join(root, "author");
  run(root, "clone", origin, author);
  fs.writeFileSync(path.join(author, ".gitignore"), ".runtime/\n");
  fs.writeFileSync(path.join(author, "source.txt"), "base");
  commit(author, "base");
  run(author, "push", "origin", "main");
  const mine = path.join(root, "mine");
  run(root, "clone", "-b", "main", origin, mine);
  fs.mkdirSync(path.join(mine, ".runtime"));
  fs.writeFileSync(path.join(mine, ".runtime", "settings.json"), "keep settings");
  return { author, mine, ctx: { runtime: { projectRoot: mine } }, task: { progress() {} } };
}
test("updater fast-forwards normally and leaves settings and untracked files alone", async () => {
  const { author, mine, ctx, task } = setup();
  fs.writeFileSync(path.join(mine, "notes.txt"), "keep notes");
  fs.writeFileSync(path.join(author, "source.txt"), "new"); commit(author, "update"); run(author, "push", "origin", "main");
  assert.equal((await updateSource(ctx, task)).backup, null);
  assert.equal(run(mine, "rev-parse", "HEAD"), run(author, "rev-parse", "HEAD"));
  assert.equal(fs.readFileSync(path.join(mine, ".runtime", "settings.json"), "utf8"), "keep settings");
  assert.equal(fs.readFileSync(path.join(mine, "notes.txt"), "utf8"), "keep notes");
});
test("updater recovers from rewritten main, preserving the previous checkout on a backup branch", async () => {
  const { author, mine, ctx, task } = setup();
  const base = run(author, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(author, "source.txt"), "old published fix"); commit(author, "old fix"); run(author, "push", "origin", "main");
  run(mine, "pull", "--ff-only"); const previous = run(mine, "rev-parse", "HEAD");
  run(author, "reset", "--hard", base);
  fs.writeFileSync(path.join(author, "source.txt"), "consolidated fix"); commit(author, "new fix"); run(author, "push", "--force", "origin", "main");
  const { backup } = await updateSource(ctx, task);
  assert.match(backup, /^myfile-before-update-/);
  assert.equal(run(mine, "rev-parse", backup), previous);
  assert.equal(run(mine, "rev-parse", "HEAD"), run(author, "rev-parse", "HEAD"));
  assert.equal(fs.readFileSync(path.join(mine, "source.txt"), "utf8"), "consolidated fix");
  assert.equal(fs.readFileSync(path.join(mine, ".runtime", "settings.json"), "utf8"), "keep settings");
});
test("updater preserves local commits when adopting official main", async () => {
  const { author, mine, ctx, task } = setup();
  fs.writeFileSync(path.join(mine, "local.txt"), "local customization"); commit(mine, "local work");
  const previous = run(mine, "rev-parse", "HEAD");
  const { backup } = await updateSource(ctx, task);
  assert.equal(run(mine, "rev-parse", "HEAD"), run(author, "rev-parse", "HEAD"));
  assert.equal(run(mine, "show", `${backup}:local.txt`), "local customization");
  assert.equal(run(mine, "rev-parse", backup), previous);
});
test("updater refuses uncommitted edits and leaves the checkout untouched", async () => {
  const { mine, ctx, task } = setup();
  const previous = run(mine, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(mine, "source.txt"), "unsaved work");
  await assert.rejects(updateSource(ctx, task), /Commit or stash/);
  assert.equal(run(mine, "rev-parse", "HEAD"), previous);
  assert.equal(fs.readFileSync(path.join(mine, "source.txt"), "utf8"), "unsaved work");
});
test("updater refuses to overwrite an untracked file in the update's path", async () => {
  const { author, mine, ctx, task } = setup();
  const previous = run(mine, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(author, "new.txt"), "published"); commit(author, "new file"); run(author, "push", "origin", "main");
  fs.writeFileSync(path.join(mine, "new.txt"), "personal file");
  await assert.rejects(updateSource(ctx, task), /couldn't be downloaded/);
  assert.equal(run(mine, "rev-parse", "HEAD"), previous);
  assert.equal(fs.readFileSync(path.join(mine, "new.txt"), "utf8"), "personal file");
});

test("divergence recovery also refuses conflicting untracked files", async () => {
  const { author, mine, ctx, task } = setup();
  fs.writeFileSync(path.join(mine, "local.txt"), "local commit"); commit(mine, "local work");
  const previous = run(mine, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(author, "new.txt"), "published"); commit(author, "new file"); run(author, "push", "origin", "main");
  fs.writeFileSync(path.join(mine, "new.txt"), "personal file");
  await assert.rejects(updateSource(ctx, task), /couldn't be downloaded/);
  assert.equal(run(mine, "rev-parse", "HEAD"), previous);
  assert.equal(fs.readFileSync(path.join(mine, "new.txt"), "utf8"), "personal file");
  assert.equal(fs.readFileSync(path.join(mine, "local.txt"), "utf8"), "local commit");
});

function archiveFixture(t, { corrupt = false } = {}) {
  const repo = tmpDir("archive-upstream");
  const install = tmpDir("archive-install");
  const script = `set -eu
test "$1" = --no-open
test -f "$MYFILE_INSTALL_ROOT/.runtime/appdata/settings.json"
test -n "$MYFILE_ARCHIVE_REVISION"
test ! -f "$MYFILE_INSTALL_ROOT/fail-build"
cd "$(dirname "$0")"
mkdir -p myFile.app/Contents/MacOS
printf '%s\\n' "$MYFILE_ARCHIVE_REVISION" > myFile.app/Contents/MacOS/myFile
chmod +x myFile.app/Contents/MacOS/myFile`;
  for (const [name, contents] of Object.entries({
    "src/main.js": "new source", "assets/icon.png": "icon", "scripts/build-app.mjs": "build",
    "scripts/env.sh": "# MYFILE_INSTALL_ROOT", "install.sh": script, "package.json": "{}", "package-lock.json": "{}",
  })) {
    const file = path.join(repo, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  run(repo, "init", "-b", "main");
  commit(repo, "Test release");
  const sha = run(repo, "rev-parse", "HEAD");
  const tree = run(repo, "rev-parse", "HEAD^{tree}");
  const entries = run(repo, "ls-tree", "-r", "HEAD").split("\n").map(line => {
    const [meta, name] = line.split("\t");
    const [, type, sha] = meta.split(" ");
    return { type, path: name, sha };
  });
  const tarball = execFileSync("git", ["archive", "--format=tar.gz", "--prefix=myFile-release/", "HEAD"], { cwd: repo });
  const urls = [];
  t.mock.method(globalThis, "fetch", async url => {
    urls.push(url);
    if (url.endsWith("/commits?sha=main&per_page=100&page=1")) return Response.json([
      { sha, commit: { tree: { sha: tree }, message: "Test release", committer: { date: "2026-12-01T10:00:00Z" } } },
      { sha: "1".repeat(40), commit: { tree: { sha: tree }, message: "Latest release", committer: { date: "2026-12-02T10:00:00Z" } } },
    ]);
    if (url === "https://api.github.com/repos/zhengzihao2002/myFile/commits/main") return Response.json({ sha, commit: { tree: { sha: tree }, message: "Test release\n\nNotes" } });
    if (url === `https://api.github.com/repos/zhengzihao2002/myFile/git/trees/${tree}?recursive=1`) return Response.json({ tree: entries, truncated: false });
    if (url === `https://codeload.github.com/zhengzihao2002/myFile/tar.gz/${sha}`) return new Response(corrupt ? "unusable archive" : tarball);
    throw new Error(`Unexpected URL: ${url}`);
  });
  fs.mkdirSync(path.join(install, ".runtime", "appdata"), { recursive: true });
  fs.writeFileSync(path.join(install, ".runtime", "appdata", "settings.json"), "keep settings");
  fs.mkdirSync(path.join(install, "myFile.app"));
  fs.writeFileSync(path.join(install, "myFile.app", "old-build"), "old app");
  fs.writeFileSync(path.join(install, "install.sh"), "personally edited source");
  return { repo, install, sha, urls, ctx: { runtime: { projectRoot: install }, updater: { build: {} } }, task: { progress() {} } };
}

test("archive checks recognize the installed source in ZIP builds and checkouts without Git", async t => {
  const { repo, install, sha, ctx, task, urls } = archiveFixture(t);
  const offered = await updater.check(ctx, {}, task);
  assert.equal(offered.behind, 1);
  assert.equal(offered.archiveRevision, sha);
  assert.deepEqual(offered.commits, ["Test release"]);
  ctx.updater.build = { sourceFingerprint: fingerprintFolder(repo) };
  assert.equal((await updater.check(ctx, {}, task)).behind, 0);

  // A checkout with only Apple's developer-tools dispatcher takes the same
  // archive route. Simulate a Mac with no installed Git binaries.
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  t.after(() => Object.defineProperty(process, "platform", platform));
  t.mock.method(fs, "realpathSync", () => { throw new Error("Not installed"); });
  fs.mkdirSync(path.join(install, ".git"));
  assert.equal((await updater.check(ctx, {}, task)).behind, 0);
  ctx.updater.build = { archiveRevision: sha };
  urls.length = 0;
  assert.equal((await updater.check(ctx, {}, task)).behind, 0);
  assert.equal(urls.length, 1, "a build with only a revision checks main's revision");
});

test("archive updates replace the built app and preserve the source and app data", async t => {
  const { install, sha, task } = archiveFixture(t);
  const update = await archive.prepare(install, sha, task);
  const finish = path.resolve(__dirname, "../src/main/features/finish-update.sh");
  const finishArgs = [finish, install, "0", update.source, sha];
  // A negative PID would refer to a process group. Use an exited child PID.
  const exited = Number(execFileSync("/bin/bash", ["-c", "printf '%s' \"$$\""], { encoding: "utf8" }));
  finishArgs[2] = String(exited);
  const runFinish = args => execFileSync("/bin/bash", ["-c", 'open() { return 0; }; osascript() { return 0; }; export -f open osascript; exec /bin/bash "$@"', "finish", ...args], { stdio: "pipe", timeout: 10000 });
  fs.writeFileSync(path.join(install, "fail-build"), "simulate failure");
  assert.throws(() => runFinish(finishArgs), err => err.status === 1);
  assert.equal(fs.readFileSync(path.join(install, "myFile.app", "old-build"), "utf8"), "old app");
  fs.unlinkSync(path.join(install, "fail-build"));
  const retry = await archive.prepare(install, sha, task);
  finishArgs[3] = retry.source;
  runFinish(finishArgs);
  assert.equal(fs.readFileSync(path.join(install, "myFile.app", "Contents", "MacOS", "myFile"), "utf8"), `${sha}\n`);
  assert.equal(fs.readFileSync(path.join(install, ".runtime", "appdata", "settings.json"), "utf8"), "keep settings");
  assert.equal(fs.readFileSync(path.join(install, "install.sh"), "utf8"), "personally edited source");
  assert.equal(fs.existsSync(retry.stage), false);
});

test("archive updater rejects changed revisions and invalid downloads before quitting", async t => {
  const { install, sha, task, ctx, urls } = archiveFixture(t, { corrupt: true });
  ctx.updater.quitSoon = () => assert.fail("a rejected download must never quit the app");
  await assert.rejects(updater.apply(ctx, { archiveRevision: "0".repeat(40) }, task), /changed on GitHub/);
  assert.equal(urls.length, 1);
  await assert.rejects(updater.apply(ctx, { archiveRevision: sha }, task), /couldn't be downloaded/);
  assert.equal(fs.readFileSync(path.join(install, "myFile.app", "old-build"), "utf8"), "old app");
  assert.deepEqual(fs.readdirSync(path.join(install, ".runtime")), ["appdata"]);
});

test("previous versions are dated, newest first, and install the chosen archive", async t => {
  const { install, sha, ctx, task } = archiveFixture(t);
  const listed = await updater.versions(ctx, {}, task);
  assert.deepEqual(listed.map(row => row.title), ["Latest release", "Test release"]);
  assert.equal(listed[1].date, "2026-12-01T10:00:00Z");
  ctx.updater.build.archiveRevision = listed[0].revision;
  assert.deepEqual((await updater.versions(ctx, {}, task)).map(row => row.revision), [sha]);
  const staged = await archive.prepare(install, sha, task, { previous: true });
  assert.ok(fs.existsSync(path.join(staged.source, "install.sh")));
  await assert.rejects(archive.prepare(install, "0".repeat(40), task, { previous: true }), /changed on GitHub/);
});

test("previous versions include older revisions from every GitHub page", async t => {
  const entry = number => ({
    sha: number.toString(16).padStart(40, "0"),
    commit: { tree: { sha: "a".repeat(40) }, message: String(number), committer: { date: new Date(number * 1000).toISOString() } },
  });
  t.mock.method(globalThis, "fetch", async url => {
    const page = new URL(url).searchParams.get("page");
    if (page === "1") return Response.json(Array.from({ length: 100 }, (_, i) => entry(i + 2)));
    assert.equal(page, "2");
    return Response.json([entry(1)]);
  });
  const versions = await archive.versions();
  assert.equal(versions.length, 101);
  assert.equal(versions[0].title, "101");
  assert.equal(versions.at(-1).title, "1");
});

test("a current checkout cannot hide an older installed app", async t => {
  const { repo, install, sha, ctx, task } = archiveFixture(t);
  run(install, "init", "-b", "main");
  run(install, "remote", "add", "origin", repo);
  run(install, "fetch", "origin", "main");
  run(install, "reset", "--mixed", "origin/main");
  ctx.updater.build = { sourceFingerprint: "older-build" };
  const update = await updater.check(ctx, {}, task);
  assert.equal(update.behind, 1);
  assert.equal(update.archiveRevision, sha);

  // Even an incorrect revision label must not mask different bundled source.
  ctx.updater.build.archiveRevision = sha;
  assert.equal((await updater.check(ctx, {}, task)).behind, 1);
});
