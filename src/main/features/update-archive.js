"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { createWriteStream } = require("node:fs");
const { fingerprint, fingerprintFolder, isCommit } = require("../lib/build-source");
const { UserError, checkCancel } = require("../lib/util");

const run = promisify(execFile);
const repository = "zhengzihao2002/myFile";
const api = `https://api.github.com/repos/${repository}`;

function downloadOptions(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  return { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: "error" };
}

async function github(resource, signal) {
  const response = await fetch(`${api}/${resource}`, { ...downloadOptions(signal, 15000), headers: { Accept: "application/vnd.github+json" } });
  if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
  return response.json();
}

async function latest(signal) {
  const { sha, commit } = await github("commits/main", signal);
  if (!isCommit(sha) || !isCommit(commit?.tree?.sha)) throw new Error("GitHub did not return a valid revision");
  return { revision: sha, tree: commit.tree.sha, title: commit.message.split("\n")[0] };
}

// Earlier revisions cannot stage a build against the existing install root.
const firstCompatibleRevision = "871d66e1170a0f08dcfb291b617c15549b5f2c65";

async function versions(signal) {
  const entries = await github("commits?sha=main&per_page=30", signal);
  if (!Array.isArray(entries)) throw new Error("GitHub did not return a version list");
  const boundary = entries.findIndex(entry => entry.sha === firstCompatibleRevision);
  return entries.slice(0, boundary < 0 ? 30 : boundary + 1).filter(entry =>
    isCommit(entry.sha) && isCommit(entry.commit?.tree?.sha) &&
    typeof entry.commit.message === "string" && Number.isFinite(Date.parse(entry.commit.committer?.date)),
  ).map(({ sha, commit }) => ({
    revision: sha,
    tree: commit.tree.sha,
    title: commit.message.split("\n")[0],
    date: commit.committer.date,
  })).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

async function treeFingerprint(tree, signal) {
  const data = await github(`git/trees/${tree}?recursive=1`, signal);
  if (data.truncated || !Array.isArray(data.tree)) throw new Error("GitHub did not return a complete source tree");
  return fingerprint(data.tree.filter(entry => entry.type === "blob").map(entry => [entry.path, entry.sha]));
}

async function check(ctx, task) {
  const build = ctx.updater?.build;
  try {
    const source = await latest(task.signal);
    const current = build?.archiveRevision;
    const matches = current === source.revision || Boolean(
      !current && build?.sourceFingerprint && build.sourceFingerprint === await treeFingerprint(source.tree, task.signal),
    );
    return {
      current: current ? current.slice(0, 7) : ctx.appVersion,
      behind: matches ? 0 : 1,
      commits: matches ? [] : [source.title],
      dirty: [],
      ahead: 0,
      canRestart: Boolean(ctx.updater),
      archiveRevision: source.revision,
    };
  } catch (err) {
    checkCancel(task.signal);
    throw new UserError(`Couldn't reach GitHub: ${err.message}`);
  }
}

async function prepare(root, revision, task, { previous = false } = {}) {
  if (!isCommit(revision)) throw new UserError("Check for updates again before installing.");
  let stage;
  try {
    const source = previous ? (await versions(task.signal)).find(entry => entry.revision === revision) : await latest(task.signal);
    if (!source || source.revision !== revision) throw new UserError("The update changed on GitHub. Check for updates again.");
    const expected = await treeFingerprint(source.tree, task.signal);
    const runtime = path.join(root, ".runtime");
    await fs.mkdir(runtime, { recursive: true });
    stage = await fs.mkdtemp(path.join(runtime, "update-"));
    task.progress({ label: "Downloading the update…" });
    const archive = path.join(stage, "source.tar.gz");
    const options = downloadOptions(task.signal, 120000);
    const response = await fetch(`https://codeload.github.com/${repository}/tar.gz/${revision}`, options);
    if (!response.ok || !response.body) throw new Error(`GitHub HTTP ${response.status}`);
    let bytes = 0;
    const limit = new Transform({ transform(chunk, _encoding, done) {
      bytes += chunk.length;
      done(bytes > 32 * 1024 * 1024 ? new Error("The update archive is too large") : null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), limit, createWriteStream(archive, { flags: "wx" }), { signal: options.signal });

    const extracted = path.join(stage, "source");
    await fs.mkdir(extracted);
    await run("/usr/bin/tar", ["-xzf", archive, "--strip-components", "1", "-C", extracted], { timeout: 30000, signal: task.signal });
    if (fingerprintFolder(extracted) !== expected) throw new Error("The downloaded files did not match the GitHub revision");
    await fs.unlink(archive);
    checkCancel(task.signal);
    return { stage, source: extracted };
  } catch (err) {
    if (stage) await fs.rm(stage, { recursive: true, force: true });
    checkCancel(task.signal);
    if (err instanceof UserError) throw err;
    throw new UserError(`The update couldn't be downloaded: ${err.message.split("\n")[0]}`);
  }
}

module.exports = { check, prepare, versions };
