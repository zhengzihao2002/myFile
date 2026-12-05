"use strict";

// Check for updates
//
// Keep Git checkouts in sync when a working Git is available. Otherwise build
// from an official GitHub archive and leave the original source folder alone.

const fs = require("node:fs");
const path = require("node:path");
const { execFile, execFileSync, spawn } = require("node:child_process");
const { UserError, checkCancel } = require("../lib/util");
const archive = require("./update-archive");

const BRANCH = "main";
const GIT_ENV = {
  ...process.env,
  PATH: `/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin:${process.env.PATH || ""}`,
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
};

function findGit() {
  if (process.platform !== "darwin") return "git";
  const candidates = ["/opt/homebrew/bin/git", "/usr/local/bin/git"];
  try {
    // xcode-select -p only reports the configured directory. Running Apple's
    // /usr/bin/git dispatcher itself can launch the developer tools installer.
    const developer = execFileSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000 }).trim();
    if (path.isAbsolute(developer)) candidates.push(path.join(developer, "usr/bin/git"), path.join(developer, "Toolchains/XcodeDefault.xctoolchain/usr/bin/git"));
  } catch {
    // Command Line Tools and Xcode are optional.
  }
  for (const candidate of candidates) {
    try {
      const executable = fs.realpathSync(candidate);
      if (executable === "/usr/bin/git") continue;
      fs.accessSync(executable, fs.constants.X_OK);
      if (fs.statSync(executable).isFile()) return executable;
    } catch {
      // Try the next installed binary.
    }
  }
  return null;
}

function git(root, args, timeoutMs = 60000, executable = "git") {
  return new Promise((resolve, reject) => {
    execFile(executable, args, { cwd: root, env: GIT_ENV, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error((stderr || err.message || "git failed").trim());
        e.killed = Boolean(err.killed);
        reject(e);
      } else resolve(stdout.trim());
    });
  });
}

function projectRoot(ctx) {
  const root = ctx.runtime.projectRoot;
  if (!root) {
    throw new UserError("This copy of myFile wasn't set up from GitHub with install.sh, so it can't update itself.");
  }
  return root;
}

function checkoutGit(ctx, root) {
  // Builds installed from an archive are independent of any older checkout.
  if (ctx.updater?.build?.archiveRevision || !fs.existsSync(path.join(root, ".git"))) return null;
  return findGit();
}

async function check(ctx, _payload, task = {}) {
  const root = projectRoot(ctx);
  const executable = checkoutGit(ctx, root);
  if (!executable) {
    if (!ctx.updater) throw new UserError("Updating only works in the installed myFile app.");
    return archive.check(ctx, task);
  }
  const runGit = (args, timeout) => git(root, args, timeout, executable);
  try {
    await runGit(["fetch", "origin", BRANCH]);
  } catch (err) {
    throw new UserError(err.killed ? "GitHub didn't answer in time. Check your internet connection." : `Couldn't reach GitHub: ${err.message.split("\n")[0]}`);
  }
  const [current, branch, behind, log, dirty, ahead] = await Promise.all([
    runGit(["log", "-1", "--format=%h %s"]),
    runGit(["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(["rev-list", "--count", `HEAD..origin/${BRANCH}`]),
    runGit(["log", "--format=%s", "-n", "30", `HEAD..origin/${BRANCH}`]),
    runGit(["status", "--porcelain", "--untracked-files=no"]),
    runGit(["rev-list", "--count", `origin/${BRANCH}..HEAD`]),
  ]);
  // A rollback replaces the app bundle while leaving the source checkout
  // intact. The checkout can be current even when the running app is older.
  if (!Number(behind) && ctx.updater?.build?.sourceFingerprint) {
    const installed = await archive.check(ctx, task);
    if (installed.behind) return installed;
  }
  return {
    current,
    branch,
    behind: Number(behind) || 0,
    ahead: Number(ahead) || 0,
    commits: log ? log.split("\n") : [],
    dirty: dirty ? dirty.split("\n").slice(0, 5) : [],
    canRestart: Boolean(ctx.updater),
  };
}

async function updateSource(ctx, task, executable = checkoutGit(ctx, projectRoot(ctx))) {
  const root = projectRoot(ctx);
  if (!executable) throw new UserError("Check for updates again before installing.");
  const runGit = (args, timeout) => git(root, args, timeout, executable);
  try {
    // Never discard edits to the app's source. Local commits are preserved on
    // a recovery branch before syncing a rewritten upstream history.
    const dirty = await runGit(["status", "--porcelain", "--untracked-files=no"]);
    if (dirty) throw new UserError("The myFile source has local edits. Commit or stash them before updating; your edits have been left untouched.");
    task.progress({ label: "Downloading the update…" });
    await runGit(["fetch", "origin", BRANCH], 180000);
    task.progress({ label: "Switching to the main version…" });
    await runGit(["checkout", BRANCH]);
    const target = await runGit(["rev-parse", `origin/${BRANCH}`]);
    const local = Number(await runGit(["rev-list", "--count", `${target}..HEAD`]));
    let backup = null;
    if (local) {
      const head = await runGit(["rev-parse", "--short", "HEAD"]);
      backup = `myfile-before-update-${Date.now()}-${head}`;
      await runGit(["branch", backup, "HEAD"]);
      // --keep also refuses to overwrite local/untracked files in the way.
      await runGit(["reset", "--keep", target]);
    } else {
      await runGit(["merge", "--ff-only", target]);
    }
    return { backup };
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError(`The update couldn't be downloaded: ${err.message.split("\n").slice(0, 3).join(" ")}`);
  }
}

async function versions(ctx, _payload, task = {}) {
  const root = projectRoot(ctx);
  if (!ctx.updater) throw new UserError("Changing versions only works in the installed myFile app.");
  try {
    const executable = checkoutGit(ctx, root);
    const current = ctx.updater.build?.archiveRevision ||
      (executable ? await git(root, ["rev-parse", "HEAD"], 60000, executable) : null);
    const choices = await archive.versions(task.signal);
    const index = choices.findIndex(entry => entry.revision === current);
    return index < 0 ? choices : choices.slice(index + 1);
  } catch (err) {
    checkCancel(task.signal);
    throw new UserError("Couldn't load previous versions: " + err.message);
  }
}

async function apply(ctx, { archiveRevision, previousRevision }, task) {
  if (!ctx.updater) throw new UserError("Updating only works in the installed myFile app.");
  const root = projectRoot(ctx);
  if (previousRevision && !(await versions(ctx, {}, task)).some(version => version.revision === previousRevision)) {
    throw new UserError("This version is no longer available in Previous versions. Reload the list and try again.");
  }
  if (archiveRevision || previousRevision) {
    const revision = previousRevision || archiveRevision;
    const { stage, source } = await archive.prepare(root, revision, task, { previous: Boolean(previousRevision) });
    try {
      const script = path.join(stage, "finish-update.sh");
      fs.copyFileSync(path.join(__dirname, "finish-update.sh"), script);
      await restartWith(script, [root, String(process.pid), source, revision], root);
    } catch (err) {
      fs.rmSync(stage, { recursive: true, force: true });
      throw err;
    }
    ctx.updater.quitSoon();
    return { restarting: true };
  }
  await updateSource(ctx, task);
  const script = path.join(ctx.runtime.dataDir, "update.sh");
  const log = path.join(root, ".runtime", "update.log");
  fs.writeFileSync(
    script,
    `#!/bin/bash
# Written by myFile when you press "Update". Waits for the app to quit, rebuilds it, reopens it.
ROOT="$1"; PID="$2"; LOG="$3"
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin"
while kill -0 "$PID" 2>/dev/null; do sleep 0.5; done
cd "$ROOT" || exit 1
if bash install.sh >"$LOG" 2>&1; then exit 0; fi
osascript -e 'display dialog "myFile could not finish updating. Details are in .runtime/update.log inside the myFile folder." buttons {"OK"} with icon caution' >/dev/null 2>&1
[ -d "$ROOT/myFile.app" ] && open "$ROOT/myFile.app"
`,
    { mode: 0o755 },
  );
  await restartWith(script, [root, String(process.pid), log], root);
  ctx.updater.quitSoon();
  return { restarting: true };
}

function restartWith(script, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/bash", [script, ...args], { detached: true, stdio: "ignore", cwd });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

module.exports = { check, apply, updateSource, versions };
