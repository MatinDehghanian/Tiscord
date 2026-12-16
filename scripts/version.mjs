// Run from the repository root. Read, validate a release tag, or bump just one component.
import { readFileSync, writeFileSync } from "node:fs";

const [component, option, argument] = process.argv.slice(2);
const client = component === "client";
if (!client && component !== "server") throw Error("Expected client or server");
const cargo = client ? "apps/desktop/src-tauri/Cargo.toml" : "crates/server/Cargo.toml";
const lock = client ? "apps/desktop/Cargo.lock" : "Cargo.lock";
const crate = client ? "tiscord-desktop" : "tiscord-server";
const files = new Map();
function read(path) {
  const text = readFileSync(path, "utf8");
  files.set(path, text);
  return text;
}
const version = read(cargo).match(/^version = "([^"]+)"$/m)?.[1];
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:[0-9A-Za-z-]+\.)*[0-9A-Za-z-]+)?$/;
if (!semver.test(version)) throw Error(`Invalid version in ${cargo}`);
const entry = new RegExp(`^name = "${crate}"\\r?\\nversion = "([^"]+)"`, "m");
if (read(lock).match(entry)?.[1] !== version) throw Error(`Version mismatch in ${lock}`);
if (client) {
  for (const path of ["apps/ui/package.json", "apps/ui/package-lock.json", "apps/desktop/src-tauri/tauri.conf.json"]) {
    const data = JSON.parse(read(path));
    if (data.version !== version || (data.packages && data.packages[""].version !== version)) {
      throw Error(`Expected client version ${version} in ${path}`);
    }
  }
}

if (option === "--tag") {
  const expected = `${component}-v${version}`;
  // Historical v* tags remain a client-only alias.
  if (argument !== expected && !(client && argument === `v${version}`)) throw Error(`Expected ${expected}`);
} else if (option === "--set") {
  if (!semver.test(argument)) throw Error("Expected a release version such as 0.4.0 or 0.4.0-dev.1");
  for (const [path, text] of files) {
    let updated;
    if (path === lock) updated = text.replace(entry, match => match.replace(version, argument));
    else if (path === cargo) updated = text.replace(/^version = "[^"]+"$/m, `version = "${argument}"`);
    else {
      const data = JSON.parse(text);
      data.version = argument;
      if (data.packages) data.packages[""].version = argument;
      updated = text.replace(/("version":\s*")[^"]+"/, `$1${argument}"`);
      if (data.packages) updated = updated.replace(/("":\s*\{\s*"name":\s*"tiscord-ui",\s*"version":\s*")[^"]+"/, `$1${argument}"`);
      if (JSON.stringify(JSON.parse(updated)) !== JSON.stringify(data)) throw Error(`Unexpected layout in ${path}`);
    }
    files.set(path, updated);
  }
  for (const [path, text] of files) writeFileSync(path, text);
} else if (option) throw Error("Expected --tag or --set");
console.log(option === "--set" ? argument : version);
