// @ts-check
// What the gates share: git plumbing against the working tree, temporary worktrees, running the test command, and
// blanking comments and strings so regular expressions only see code.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob, posix, relative, resolve } from "node:path";

import { DEFAULT_BASE, loadConfig } from "../shared/config.mjs";

/** A setup problem (bad ref, failing baseline): the CLI prints its message on one line and exits 2. */
export class GateError extends Error {}

/**
 * Leaves Node's ExperimentalWarning off stderr (Node 22 prints one for fs.glob, path.matchesGlob and node:sqlite), so
 * every command keeps its one-line output; other warnings still print. Each thread has its own warning listener.
 */
export function quietExperimentalWarnings() {
  process.removeAllListeners("warning");
  process.on("warning", (warning) => {
    if (warning.name !== "ExperimentalWarning") process.stderr.write(`${warning.name}: ${warning.message}\n`);
  });
}

/**
 * @typedef {{ cwd: string, base: string, testPaths: string[], testCmd: string, setup: string,
 *   duplicateLines: number, mutants: number, timeout: number, entryPaths: string[], artifacts: string[],
 *   protected: { paths: string[], needs?: string[], why?: string }[], layers?: { name: string, paths: string[] }[],
 *   features?: string }} GateOptions
 * @typedef {{ file?: string, line?: number, target: string, message: string }} Finding `file` relative to the project
 * @typedef {Finding & { by: string, why: string }} Accepted a finding an acknowledgment let through: `by` names which
 *   (`gates.acknowledged` or a commit trailer), `why` its reason
 * @typedef {{ findings: Finding[], summary: string, suggestions?: Finding[] }} GateResult `suggestions` are worth
 *   doing and never fail: a matter of design, a tidying, or a reading of the data that its owner has to judge
 * @typedef {{ status: string, path: string, from: string }} Change
 */

/** Whether findings print as GitHub Actions annotations, which GitHub shows on the pull request's diff. */
export const inGitHubActions = () => process.env.GITHUB_ACTIONS === "true";

/** The database the checks may read, when the project gives one in `INTERSITE_DATABASE_URL`; "" for none. */
export function databaseUrl() {
  return process.env.INTERSITE_DATABASE_URL ?? "";
}

/**
 * A finding as a GitHub Actions annotation line: still one line per finding.
 * @param {string} prefix the project's folder from the repository top (`git rev-parse --show-prefix`)
 * @param {string} title @param {{ file?: string, line?: number }} at `file` relative to the project
 * @param {string} text the line a terminal would print
 * @param {"error" | "warning" | "notice"} [level] a suggestion is a notice: it shows on the pull request and fails
 *   nothing; an accepted finding is a warning, so a reviewer sees what passed only because someone said so
 */
export function annotation(prefix, title, { file, line }, text, level = "error") {
  const escape = (/** @type {string} */ s) => s.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  const property = (/** @type {string} */ s) => escape(s).replaceAll(":", "%3A").replaceAll(",", "%2C");
  const where = [file && `file=${property(posix.normalize(prefix + file))}`, line && `line=${line}`, `title=${property(title)}`].filter(Boolean).join(",");
  return `::${level} ${where}::${escape(text)}`;
}

/** @type {Map<string, string> | undefined} */
let remembered;

/**
 * Remembers what git answers for the rest of this process: `intersite check`'s gate workers call it, since the
 * working tree does not change while the gates read it, so the gates share one diff and one file list instead of
 * asking git again each. Nothing else calls it: a process that edits files between gates must not.
 */
export function rememberGit() {
  remembered = new Map();
}

/** `fn`'s answer, remembered under `key` after `rememberGit()`. @param {string} key @param {() => string} fn */
const recall = (key, fn) => {
  if (!remembered) return fn();
  if (!remembered.has(key)) remembered.set(key, fn());
  return /** @type {string} */ (remembered.get(key));
};

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [env] a git run with its own environment (a throwaway index) is never remembered
 */
export function git(cwd, args, env) {
  const ask = () => {
    const run = spawnSync("git", args, { cwd, encoding: "utf8", env, maxBuffer: 1 << 30 });
    if (run.status !== 0) throw new GateError(`git ${args.join(" ")} failed: ${run.stderr.trim().split("\n")[0]}`);
    return run.stdout;
  };
  return env ? ask() : recall(JSON.stringify([cwd, args]), ask);
}

/** JavaScript and TypeScript source files. */
export const JS_FILE = /\.[cm]?[jt]sx?$/;
/** Installed, built and generated code: never written by hand, so never an original or a copy. */
export const SKIP = /(?:^|\/)(?:node_modules|dist|build|out|vendor|coverage|generated|__generated__)\/|\.min\.|\.d\.[cm]?ts$|\.(?:gen|generated)\./;
/** Sample data, not the product: seeds, fixtures, mocks, stories, end-to-end suites and repository scripts. */
export const NOT_PRODUCT = /(?:^|\/)(?:scripts?|seeds?|fixtures?|__fixtures__|mocks?|__mocks__|stories|storybook|e2e|qa|api-testing|__tests__|tests?|load-tests?|bench(?:marks?)?|lint)\/|(?:^|[/.-])(?:seeds?|fixtures?|mocks?|stories|story)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;

/** git's empty tree: the base of a repository with no commits yet, against which every file is new. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/** Where the default base `origin/main` is looked for when a repository has no such ref: no remote, or another name. */
const MAIN_LINES = ["origin/HEAD", "origin/master", "main", "master"];

/** Whether this folder is inside a git work tree (false too when git is not installed). @param {string} cwd */
export const inGit = (cwd) => spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd, encoding: "utf8" }).stdout?.trim() === "true";

/**
 * The ref the gates compare with, as findings should name it: `base`, or for the default base the main line it fell
 * back to, or the empty tree when there are no commits yet.
 * @param {string} cwd @param {string} base
 */
export function baseName(cwd, base) {
  if (!inGit(cwd)) throw new GateError("not a git repository: the gates compare a change with git history; run `git init`, or `intersite check` skips them");
  /** @param {string} ref */
  const exists = (ref) => spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd }).status === 0;
  // The empty tree as the base makes every file new: the gates then judge the whole repository (`--all`).
  if (base === EMPTY_TREE || !exists("HEAD")) return EMPTY_TREE;
  const found = [base, ...(base === DEFAULT_BASE ? MAIN_LINES : [])].find(exists);
  if (!found) throw new GateError(`base ref "${base}" not found: pass --base <ref> or set "gates.base" in intersite.yml, for example "main"`);
  return found;
}

/**
 * The merge-base of `base` and HEAD. The default base falls back to the repository's main line, and a repository
 * with no commits compares against the empty tree, so the gates work in a fresh `git init`.
 * @param {string} cwd
 * @param {string} base
 */
export function resolveBase(cwd, base) {
  const found = baseName(cwd, base);
  if (found === EMPTY_TREE) return found;
  const mb = spawnSync("git", ["merge-base", found, "HEAD"], { cwd, encoding: "utf8" });
  if (mb.status !== 0) throw new GateError(`base ref "${found}" shares no history with HEAD: pass --base <ref> or set "gates.base" in intersite.yml`);
  return mb.stdout.trim();
}

/**
 * The gates that guard the others, and the code a breach costs most in: a commit trailer accepts none of their
 * findings, because one line in a commit message nobody reads could otherwise clear a weakened gate, a deleted test,
 * a secret or an unguarded route. Their exceptions go in `gates.acknowledged`, in the diff a reviewer reads.
 */
export const UNTRAILED = new Set(["tamper", "test-integrity", "secrets", "auth", "protected"]);

/**
 * Every `Intersite-Ack: <gate>: <target> -- <why>` trailer on the commits `range` names (`<base>..HEAD`, or `--all`).
 * `target` is "" on one written the old way, `<gate>: <why>`, which accepts nothing.
 * @param {string} cwd @param {string} range @returns {{ sha: string, gate: string, target: string, why: string }[]}
 */
export function ackTrailers(cwd, range) {
  return git(cwd, ["log", range, "--format=%H%x09%(trailers:key=Intersite-Ack,valueonly,separator=%x1f)"]).split("\n").flatMap((line) => {
    const [sha, values = ""] = line.split("\t");
    return values.split("\x1f").flatMap((value) => {
      const gate = value.split(":")[0].trim();
      const rest = value.slice(value.indexOf(":") + 1).trim();
      const cut = rest.indexOf(" -- ");
      return gate ? [{ sha, gate, target: cut < 0 ? "" : rest.slice(0, cut).trim(), why: cut < 0 ? rest : rest.slice(cut + 4).trim() }] : [];
    });
  });
}

/** @param {string} cwd */
export const topLevel = (cwd) => git(cwd, ["rev-parse", "--show-toplevel"]).trim();

/** The project's folder relative to the repository top, with a trailing slash, or "" at the top. @param {string} cwd */
export const projectPrefix = (cwd) => git(cwd, ["rev-parse", "--show-prefix"]).trim();

/**
 * Installed packages, which a project with no .gitignore leaves untracked: never a change. Intersite's own generated
 * files are kept out by `.intersite/.gitignore`, so its baseline still is one.
 */
const NOT_WORK = [":(top,exclude,glob)**/node_modules/**"];
/** The whole repository. Run from the project folder, git names its files relative to it (`../../packages/ui/x.ts`). */
export const WORK_TREE = [":(top)", ...NOT_WORK];
/** The names shared/config.mjs reads a project's config from. */
const CONFIGS = ["intersite.yml", "intersite.yaml", "intersite.json"];

/**
 * The project as a pathspec, run from its folder: that folder, minus every nested folder holding its own config, which
 * is another project and judged by its own `check`. This is how the gates' world is the project, not the repository.
 * A config that does not load (a template with `project: PROJECT`) makes no project, as no command could run there.
 * @param {string} cwd the project folder
 */
export function projectSpec(cwd) {
  const configs = git(cwd, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...CONFIGS.map((name) => `:(glob)**/${name}`), ...NOT_WORK]).split("\0");
  const loads = (/** @type {string} */ dir) => {
    try {
      return Boolean(loadConfig(join(cwd, dir)));
    } catch {
      return false;
    }
  };
  const nested = new Set(configs.filter((f) => f.includes("/")).map((f) => posix.dirname(f)).filter(loads));
  return [".", ...[...nested].map((dir) => `:(exclude,literal)${dir}`), ...NOT_WORK];
}

/**
 * Every tracked and untracked (not ignored) path the pathspec covers, relative to `cwd`: the whole repository by
 * default, so files outside the project start with `../`. Tracked files deleted from the working tree are still
 * listed, so callers that read files check they exist.
 * @param {string} cwd @param {string[]} [spec]
 */
export const listFiles = (cwd, spec = WORK_TREE) => [...new Set(git(cwd, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...spec]).split("\0"))].filter(Boolean);

/**
 * Runs `git diff --cached --relative <args> -- <spec>` for each args list against a throwaway index holding the
 * working tree under `spec`, so staged, unstaged and untracked (not ignored) work all count, and renames are found
 * even before `git add`. Paths are relative to `cwd`, and only changes inside `spec` (by default the project) show.
 * @param {string} cwd
 * @param {string[][]} argsList
 * @param {string[]} [spec]
 */
export function workingDiff(cwd, argsList, spec = projectSpec(cwd)) {
  if (remembered) {
    // One throwaway index for the process, each diff of it asked once.
    const env = { ...process.env, GIT_INDEX_FILE: keptIndex(cwd, spec) };
    return argsList.map((args) => recall(JSON.stringify(["diff", cwd, spec, args]), () => git(cwd, ["diff", "--cached", "--no-color", "--no-ext-diff", "--relative", ...args, "--", ...spec], env)));
  }
  const dir = mkdtempSync(join(tmpdir(), "intersite-index-"));
  const forget = onInterrupt(() => rmSync(dir, { recursive: true, force: true }));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: fillIndex(cwd, spec, dir) };
    return argsList.map((args) => git(cwd, ["diff", "--cached", "--no-color", "--no-ext-diff", "--relative", ...args, "--", ...spec], env));
  } finally {
    forget();
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A throwaway index in `dir` holding the working tree under `spec`. It starts as a copy of the real index, reusing its
 * stat cache so unchanged files are not rehashed, and keeps the real index's timestamp: git rehashes a file only when
 * its mtime is not older than the index, so a newer-looking copy would hide a same-size edit made in the same second as
 * the last commit.
 * @param {string} cwd @param {string[]} spec @param {string} dir @returns {string} the index's path
 */
function fillIndex(cwd, spec, dir) {
  const index = join(dir, "index");
  const real = resolve(cwd, git(cwd, ["rev-parse", "--git-path", "index"]).trim());
  if (existsSync(real)) {
    copyFileSync(real, index);
    const { atime, mtime } = statSync(real);
    utimesSync(index, atime, mtime);
  }
  git(cwd, ["add", "-A", "--", ...spec], { ...process.env, GIT_INDEX_FILE: index });
  return index;
}

/** @type {Map<string, string>} the index each project's working tree was read into, kept while git is remembered */
const kept = new Map();
/** @param {string} cwd @param {string[]} spec */
function keptIndex(cwd, spec) {
  const key = JSON.stringify([cwd, spec]);
  if (!kept.has(key)) {
    const dir = mkdtempSync(join(tmpdir(), "intersite-index-"));
    if (!kept.size) process.once("exit", () => kept.forEach((index) => rmSync(dirname(index), { recursive: true, force: true })));
    kept.set(key, fillIndex(cwd, spec, dir));
  }
  return /** @type {string} */ (kept.get(key));
}

/**
 * Files changed in the project between `sha` and the working tree, relative to `cwd`. `from` is the old path of a
 * rename, else the same as `path`.
 * @param {string} cwd
 * @param {string} sha
 * @param {string[]} [spec]
 * @returns {Change[]}
 */
export function changes(cwd, sha, spec) {
  const [out] = workingDiff(cwd, [["--name-status", "-M", "-z", sha]], spec);
  return parseNameStatus(out);
}

/** @param {string} out `git diff --name-status -z` output */
export function parseNameStatus(out) {
  const parts = out.split("\0");
  /** @type {Change[]} */
  const list = [];
  for (let i = 0; i < parts.length - 1; ) {
    const status = parts[i++];
    const from = parts[i++];
    const path = /^[RC]/.test(status) ? parts[i++] : from;
    list.push({ status: status[0], path, from });
  }
  return list;
}

const ESCAPES = /** @type {Record<string, number>} */ ({ a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 });

/**
 * The path in a patch's `--- a/…` or `+++ b/…` line. git C-quotes a path holding a quote, backslash, control or
 * non-ASCII byte (`"b/caf\303\251.js"`) and ends the line with a tab when the path holds a space.
 * @param {string} line
 */
export function patchPath(line) {
  const raw = line.slice(4).replace(/\t$/, "");
  if (!raw.startsWith('"')) return raw.slice(2);
  /** @type {number[]} */
  const bytes = [];
  for (let i = 1; i < raw.length - 1; i++) {
    const octal = raw[i] === "\\" ? /^[0-7]{3}/.exec(raw.slice(i + 1))?.[0] : undefined;
    if (octal) bytes.push(Number.parseInt(octal, 8));
    else if (raw[i] === "\\") bytes.push(ESCAPES[raw[i + 1]] ?? raw.charCodeAt(i + 1));
    else bytes.push(...Buffer.from(raw[i]));
    if (raw[i] === "\\") i += octal ? 3 : 1;
  }
  return Buffer.from(bytes).toString("utf8").slice(2);
}

/**
 * The change a gate judges, read once: the base commit, whether there is no base (judge everything), the repository
 * top, the project's folder within it, and the lines added per file, keyed by repository path.
 * @param {string} cwd @param {string} base
 */
export function changeOf(cwd, base) {
  const sha = resolveBase(cwd, base);
  const prefix = projectPrefix(cwd);
  const [patch] = workingDiff(cwd, [["-U0", "-M", sha]]);
  return { sha, whole: sha === EMPTY_TREE, top: topLevel(cwd), prefix, patch, added: new Map([...addedLines(patch)].map(([file, lines]) => [prefix + file, [...lines]])) };
}

/**
 * New-file line numbers of the lines added in a `-U0` patch, per path.
 * @param {string} patch
 */
export function addedLines(patch) {
  /** @type {Map<string, Set<number>>} */
  const added = new Map();
  /** @type {Set<number> | undefined} */
  let current;
  let line = 0;
  for (const text of patch.split("\n")) {
    if (text.startsWith("+++ ")) {
      current = text === "+++ /dev/null" ? undefined : new Set();
      if (current) added.set(patchPath(text), current);
    } else if (text.startsWith("@@")) {
      line = Number(/\+(\d+)/.exec(text)?.[1]);
    } else if (text.startsWith("+") && current) {
      current.add(line++);
    }
  }
  return added;
}

/**
 * Calls `fn` with a file descriptor reading `text`, to give a child as its stdin. spawnSync's `input` goes through a
 * pipe, and on macOS that write was caught stalling: Node waiting in spawnSync, the child waiting for an end of input
 * that never came, `intersite check` hung at 0% CPU. A regular file always ends.
 * @template T @param {string} text @param {(fd: number) => T} fn @returns {T}
 */
export function withStdin(text, fn) {
  const dir = mkdtempSync(join(tmpdir(), "intersite-stdin-"));
  writeFileSync(join(dir, "stdin"), text);
  const fd = openSync(join(dir, "stdin"), "r");
  try {
    return fn(fd);
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The contents of many files at a commit, in one git process: a spawn per file costs seconds on a large change.
 * Paths are relative to `cwd`. A path that does not exist at the commit maps to "".
 * @param {string} cwd @param {string} sha @param {string[]} paths
 * @returns {Map<string, string>}
 */
export function showMany(cwd, sha, paths) {
  /** @type {Map<string, string>} */
  const texts = new Map();
  if (paths.length === 0) return texts;
  const run = withStdin(paths.map((path) => `${sha}:./${path}\n`).join(""), (fd) => spawnSync("git", ["cat-file", "--batch"], { cwd, stdio: [fd, "pipe", "pipe"], maxBuffer: 1 << 30 }));
  if (run.status !== 0) throw new GateError(`git cat-file failed: ${String(run.stderr).trim()}`);
  const out = /** @type {Buffer} */ (run.stdout);
  let at = 0;
  for (const path of paths) {
    const lineEnd = out.indexOf(10, at);
    const header = out.toString("utf8", at, lineEnd);
    at = lineEnd + 1;
    const size = / (\d+)$/.exec(header);
    if (!size || header.endsWith(" missing")) {
      texts.set(path, "");
      continue;
    }
    texts.set(path, out.toString("utf8", at, at + Number(size[1])));
    at += Number(size[1]) + 1;
  }
  return texts;
}

/**
 * A file's text at a commit, or "" when it did not exist there. The path is relative to `cwd`.
 * @param {string} cwd
 * @param {string} sha
 * @param {string} path
 */
export function show(cwd, sha, path) {
  const run = spawnSync("git", ["show", `${sha}:./${path}`], { cwd, encoding: "utf8", maxBuffer: 1 << 30 });
  return run.status === 0 ? run.stdout : "";
}

/**
 * Whether a project-relative path matches one of the config's globs. A path outside the project (`../../x`) is
 * matched without its leading `../` steps, so the default test globs still know a sibling package's tests.
 * @param {string} path
 * @param {string[]} globs
 */
export const matches = (path, globs) => {
  const inside = path.replace(/^(?:\.\.\/)+/, "");
  return globs.some((glob) => matchesGlob(inside, glob));
};

/** Cleanups that must run if the user interrupts: running test commands (own process groups) and temporary worktrees. */
const pending = new Set();
/** @param {NodeJS.Signals} signal */
function interrupted(signal) {
  for (const cleanup of [...pending].reverse()) cleanup();
  process.exit(signal === "SIGINT" ? 130 : 143);
}

/**
 * Runs `cleanup` if the process is interrupted before the returned function is called. A test command runs in its
 * own process group, so Ctrl-C does not reach it; without this it and its worktree would outlive the gate.
 * @param {() => void} cleanup
 */
export function onInterrupt(cleanup) {
  if (!pending.size) {
    process.once("SIGINT", interrupted);
    process.once("SIGTERM", interrupted);
  }
  pending.add(cleanup);
  return () => {
    pending.delete(cleanup);
    if (pending.size) return;
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
  };
}

/**
 * Runs a shell command in its own process group, killing the whole group on timeout. NODE_TEST_CONTEXT is cleared
 * so a `node --test` command run from inside a test run does not silently skip.
 * @param {string} cmd
 * @param {string} cwd
 * @param {{ timeout?: number, output?: "ignore" | "stderr" | "keep", env?: Record<string, string> }} [options] timeout in
 *   seconds; `env` adds to the environment. `stderr` passes what the command prints on to stderr and `keep` does not;
 *   both return the end of it as `text`
 * @returns {Promise<{ code: number | null, timedOut: boolean, text: string }>}
 */
export function sh(cmd, cwd, { timeout = 0, output = "stderr", env: more = {} } = {}) {
  const env = { ...process.env, ...more };
  delete env.NODE_TEST_CONTEXT;
  const out = output === "ignore" ? "ignore" : "pipe";
  const child = spawn(cmd, { cwd, env, shell: true, detached: true, stdio: ["ignore", out, out] });
  const forget = onInterrupt(() => killGroup(child.pid));
  let text = "";
  // ponytail: keeps the last 64 KB, where runners print their failures; more if a runner's summary comes first
  const keep = (/** @type {Buffer} */ chunk) => {
    if (output === "stderr") process.stderr.write(chunk);
    text = (text + chunk).slice(-65_536);
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  return new Promise((done) => {
    let timedOut = false;
    const timer = timeout
      ? setTimeout(() => {
          timedOut = true;
          killGroup(child.pid);
        }, timeout * 1000)
      : undefined;
    child.on("exit", (code) => {
      clearTimeout(timer);
      // Grandchildren the shell left behind would keep writing into a worktree about to be removed.
      killGroup(child.pid);
      forget();
      // What it printed is read to the end before answering.
      child.on("close", () => done({ code, timedOut, text }));
    });
  });
}

/** @param {number | undefined} pid */
export function killGroup(pid) {
  if (!pid) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    // ESRCH: the group has already exited, which is the outcome we wanted. EPERM: macOS answers it when what is
    // left of the group cannot be signalled (a zombie leader); there is nothing more to stop, and throwing from
    // here would skip the worktree cleanup.
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code !== "ESRCH" && code !== "EPERM") throw error;
  }
}

/**
 * Runs `fn` in a temporary detached worktree of `ref`, then always removes it.
 * @template T
 * @param {{ cwd: string, ref: string, setup: string, overlay: { path: string, deleted: boolean }[] }} options
 *   `overlay`: top-level-relative paths copied from the checkout (or deleted) after checkout
 * @param {(dir: string) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withWorktree({ cwd, ref, setup, overlay }, fn) {
  const top = topLevel(cwd);
  const parent = mkdtempSync(join(tmpdir(), "intersite-gate-"));
  const dir = join(parent, "tree");
  const remove = () => {
    spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: top });
    // rmSync removes the node_modules symlink itself, never what it points at.
    rmSync(parent, { recursive: true, force: true });
    spawnSync("git", ["worktree", "prune"], { cwd: top });
  };
  const forget = onInterrupt(remove);
  try {
    git(top, ["worktree", "add", "--detach", "--quiet", dir, ref]);
    for (const file of overlay) {
      const target = join(dir, file.path);
      if (file.deleted) {
        rmSync(target, { force: true });
      } else {
        mkdirSync(dirname(target), { recursive: true });
        cpSync(join(top, file.path), target);
      }
    }
    const work = join(dir, relative(top, realpathSync(cwd)));
    mkdirSync(work, { recursive: true });
    if (setup) {
      const { code } = await sh(setup, work);
      if (code !== 0) throw new GateError(`setup command failed in a worktree of ${ref}: ${setup}`);
    } else {
      // A workspace's packages are hoisted to the top, its own node_modules, or both: link each one that exists.
      // ponytail: sibling packages' own node_modules are not linked, set gates.setup if the tests need them
      for (const [from, to] of [[top, dir], [realpathSync(cwd), work]]) {
        if (existsSync(join(from, "node_modules")) && !existsSync(join(to, "node_modules"))) symlinkSync(join(from, "node_modules"), join(to, "node_modules"), "dir");
      }
    }
    return await fn(work);
  } finally {
    forget();
    remove();
  }
}
