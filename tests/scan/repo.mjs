// @ts-check
// Fixture for scan tests: a temporary git repo whose first commit is tagged `base`, and a way to run `scan` on it.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import scan from "../../scan/index.mjs";

/**
 * @param {Record<string, string>} files committed as `base`, paths from the repository top
 * @param {{ at?: string }} [layout] `at`: the project's folder in a monorepo; `cwd` is that folder and `root` the
 *   repository top, which `write`, `rm` and `commit` work from
 */
export function repo(files, { at = "" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "intersite-scan-repo-"));
  const cwd = join(root, at);
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
  const write = (/** @type {Record<string, string>} */ more) => {
    for (const [path, text] of Object.entries(more)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
  };
  git("init", "-q", "-b", "main");
  // No background housekeeping: a detached `git gc` can still be writing when a test deletes the repository.
  git("config", "gc.auto", "0");
  git("config", "maintenance.auto", "false");
  mkdirSync(cwd, { recursive: true });
  write(files);
  git("add", ".");
  git("commit", "-qm", "base", "--allow-empty");
  git("tag", "base");
  return {
    cwd,
    root,
    git,
    write,
    rm: (/** @type {string} */ path) => rmSync(join(root, path)),
    commit: (/** @type {string} */ message) => {
      git("add", "-A");
      git("commit", "-qm", message);
    },
  };
}

/**
 * Runs `intersite scan <args> --base base` (unless the args name a base or --all) and collects what it prints.
 * @param {string} cwd
 * @param {string[]} args
 */
export async function run(cwd, args) {
  /** @type {string[]} */ const out = [];
  /** @type {string[]} */ const err = [];
  const { log, error } = console;
  console.log = (/** @type {string} */ line) => out.push(line);
  console.error = (/** @type {string} */ line) => err.push(line);
  const based = args.includes("--all") || args.includes("--base") ? args : [...args, "--base", "base"];
  try {
    return { code: await scan(based, { cwd }), out, err };
  } finally {
    Object.assign(console, { log, error });
  }
}
