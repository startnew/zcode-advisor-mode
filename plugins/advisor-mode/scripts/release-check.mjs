#!/usr/bin/env node
/**
 * Compares the copy ZCode actually runs with the plugin source in this repository.
 *
 * Why: a marketplace update does not always reach the installed copy immediately. The
 * copy ZCode runs can stay at an older version until the plugin is reinstalled. This
 * script tells a real behaviour change apart from a docs-only one.
 *
 * Usage:  node plugins/advisor-mode/scripts/release-check.mjs [--installed <dir>]
 * Exit:   0 behaviour identical (a version/docs difference may remain)
 *         1 not installed, or a behaviour file differs
 *
 * Read-only: it only reads files. Machine-specific paths are derived from ZCODE_HOME or
 * the default location, never hard-coded.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.dirname(HERE); // plugins/advisor-mode

const zcodeHome = process.env.ZCODE_HOME || path.join(os.homedir(), ".zcode", "cli");
const registryPath = path.join(zcodeHome, "plugins", "installed_plugins.json");
if (!fs.existsSync(registryPath)) {
  console.log(`FAIL  no plugin registry at ${registryPath}`);
  process.exit(1);
}
const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
const entry = (registry.plugins ?? []).find((p) => p.name === "advisor-mode");
if (!entry) {
  console.log("FAIL  advisor-mode is not installed");
  process.exit(1);
}

const explicit = process.argv.includes("--installed") ? process.argv[process.argv.indexOf("--installed") + 1] : undefined;
const installed = explicit || path.join(zcodeHome, "plugins", "cache", "advisor-mode-plugins", "advisor-mode", entry.version);
const sourceManifest = JSON.parse(fs.readFileSync(path.join(SOURCE, ".zcode-plugin", "plugin.json"), "utf8"));

const compare = (rel) => {
  const a = path.join(SOURCE, rel), b = path.join(installed, rel);
  if (!fs.existsSync(b)) return "missing";
  return fs.readFileSync(a).equals(fs.readFileSync(b)) ? "same" : "differs";
};

// plugin.json carries the version, so compare it with that one field masked out.
const manifestSameIgnoringVersion = () => {
  const strip = (file) => {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    delete parsed.version;
    return JSON.stringify(parsed);
  };
  const b = path.join(installed, ".zcode-plugin", "plugin.json");
  return fs.existsSync(b) && strip(path.join(SOURCE, ".zcode-plugin", "plugin.json")) === strip(b);
};

const BEHAVIOUR = [
  "scripts/advisor-hook.mjs",
  "scripts/read-transcript.mjs",
  "hooks/hooks.json",
  "commands/advisor.md",
  "commands/off.md",
  "commands/setup.md",
  "commands/uninstall.md",
  // The advisor prompt itself: setup generates every advisor file from this template.
  "templates/advisor.md",
  "templates/short-commands/advisor.md",
  "templates/short-commands/advisor-off.md",
  "templates/short-commands/advisor-setup.md",
  "templates/short-commands/advisor-uninstall.md",
  "skills/advisor-mode-setup/SKILL.md",
  "skills/advisor-mode-uninstall/SKILL.md",
];
const DOCS = ["README.md", "README_CN.md", "LICENSE", "NOTICE"];

console.log(`source version:    ${sourceManifest.version}`);
console.log(`installed version: ${entry.version}`);
console.log(`install path:      ${installed}${fs.existsSync(installed) ? "" : "  (MISSING)"}`);

let behaviourSame = true;
for (const rel of BEHAVIOUR) {
  const verdict = compare(rel);
  if (verdict !== "same") behaviourSame = false;
  console.log(`  ${verdict.padEnd(8)} ${rel}`);
}
const manifestSame = manifestSameIgnoringVersion();
if (!manifestSame) behaviourSame = false;
console.log(`  ${(manifestSame ? "same" : "differs").padEnd(8)} .zcode-plugin/plugin.json (version field masked)`);
for (const rel of DOCS) console.log(`  ${compare(rel).padEnd(8)} ${rel} (docs)`);

// A behaviour file the installed copy carries but this source does not is also a difference.
if (fs.existsSync(installed)) {
  const walk = (dir, base = dir) => {
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) out.push(...walk(full, base));
      else out.push(path.relative(base, full).split(path.sep).join("/"));
    }
    return out;
  };
  for (const rel of ["scripts", "hooks", "commands", "templates", "skills"]) {
    const extra = walk(path.join(installed, rel)).filter((f) => !fs.existsSync(path.join(SOURCE, rel, f)));
    if (extra.length) {
      behaviourSame = false;
      console.log(`  extra    ${rel}: ${extra.join(", ")} (in the installed copy, not in this source)`);
    }
    // The mirror case: a runnable file this source added but the behaviour list does not name.
    const srcList = walk(path.join(SOURCE, rel));
    const listed = new Set(BEHAVIOUR.filter((b) => b.startsWith(`${rel}/`)));
    // Developer-only tooling is not part of what a user's ZCode runs.
    const DEV_ONLY = new Set(["scripts/release-check.mjs"]);
    const unlisted = srcList.filter((f) => !listed.has(`${rel}/${f}`) && !DEV_ONLY.has(`${rel}/${f}`));
    if (unlisted.length) {
      behaviourSame = false;
      console.log(`  unlisted ${rel}: ${unlisted.join(", ")} (runnable file this source has but the behaviour list does not name — add it to BEHAVIOUR)`);
    }
  }
}

if (!fs.existsSync(installed)) {
  console.log("\nVERDICT: the installed copy is missing. Reinstall from the marketplace.");
  process.exit(1);
}
if (!behaviourSame) {
  console.log("\nVERDICT: behavioural files differ. Reinstall before comparing behaviour.");
  process.exit(1);
}
if (entry.version !== sourceManifest.version) {
  console.log(`\nVERDICT: behaviour identical; installed ${entry.version} vs source ${sourceManifest.version}. Only the version field and docs differ — reinstall to bring the copy up to date.`);
  process.exit(0);
}
console.log(`\nVERDICT: installed copy matches source ${entry.version}.`);
