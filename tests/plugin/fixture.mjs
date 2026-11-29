// @ts-check
// A temp project that extends plugin/oxlintrc.json the way a real one does, and ways to run oxlint or `intersite swift`
// in it.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import swift from "../../plugin/swift/swiftlint.mjs";

const oxlint = fileURLToPath(new URL("../../node_modules/.bin/oxlint", import.meta.url));
const preset = fileURLToPath(new URL("../../plugin/oxlintrc.json", import.meta.url));
const exec = promisify(execFile);

/**
 * A temp project holding `files` and a .oxlintrc.json that extends the preset.
 * @param {Record<string, string | object>} files
 */
export function fixture(files) {
  const cwd = mkdtempSync(join(tmpdir(), "intersite-plugin-"));
  write(cwd, ".oxlintrc.json", { extends: [preset] });
  for (const [name, content] of Object.entries(files)) write(cwd, name, content);
  return cwd;
}

/** @param {string} cwd @param {string} name @param {string | object} content */
export function write(cwd, name, content) {
  mkdirSync(dirname(join(cwd, name)), { recursive: true });
  writeFileSync(join(cwd, name), typeof content === "string" ? content : JSON.stringify(content));
}

/**
 * Runs oxlint in cwd; each finding as `file rule`, the rule named as configured (`intersite/no-debug-log`).
 * @param {string} cwd
 * @returns {Promise<{ code: number, out: string, found: Set<string> }>}
 */
export async function runOxlint(cwd) {
  const run = await exec(oxlint, ["-f", "unix"], { cwd, maxBuffer: Infinity }).catch((/** @type {any} */ e) => e);
  const out = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const found = new Set(out.split("\n").flatMap((line) => {
    const m = /^(.+?):\d+:\d+: .*\[\w+\/([\w-]+)\(([\w-]+)\)\]$/.exec(line);
    return m ? [`${m[1]} ${m[2]}/${m[3]}`] : [];
  }));
  return { code: typeof run.code === "number" ? run.code : 0, out, found };
}

/**
 * Runs `intersite swift` in cwd and captures what it prints.
 * @param {string} cwd
 * @param {string[]} [argv]
 */
export async function runSwift(cwd, argv = []) {
  /** @type {string[]} */
  const lines = [];
  const { log, error } = console;
  console.log = console.error = (/** @type {string} */ line) => lines.push(line);
  try {
    const code = await swift(argv, { cwd });
    return { code, out: lines.join("\n") };
  } finally {
    Object.assign(console, { log, error });
  }
}
