"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const inputs = ["src", "assets", "scripts/build-app.mjs", "scripts/env.sh", "install.sh", "package.json", "package-lock.json"];
const isBuildInput = name => inputs.some(input => name === input || name.startsWith(`${input}/`));
const isCommit = value => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);

function fingerprint(entries) {
  return createHash("sha256").update(entries.filter(([name]) => isBuildInput(name)).map(entry => entry.join("\0")).sort().join("\n")).digest("hex");
}

// GitHub's tree lists the Git blob IDs for the same files. Calculate those IDs
// without invoking Git, including for a source folder extracted from a ZIP.
function fingerprintFolder(root) {
  const entries = [];
  function walk(name) {
    const file = path.join(root, name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(file)) {
        if (child !== ".DS_Store" && !child.startsWith("._")) walk(`${name}/${child}`);
      }
    } else if (stat.isFile() || stat.isSymbolicLink()) {
      const data = stat.isSymbolicLink() ? fs.readlinkSync(file, { encoding: "buffer" }) : fs.readFileSync(file);
      entries.push([name, createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex")]);
    }
  }
  for (const input of inputs) walk(input);
  return fingerprint(entries);
}

module.exports = { fingerprint, fingerprintFolder, isCommit };
