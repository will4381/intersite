// @ts-check
// `intersite scan [<check>...] [--base <ref>] [--all] [--json]`: what the Rust engine sees across the repository that a
// per-file linter cannot, judged on what the change adds (or, with --all, on everything). No config and no baseline:
// a finding fails (exit 1) until the code changes; a check that does not fit the project is left off the command line.
import { parseArgs } from "node:util";

import { productCodeGate } from "./core.mjs";
import { columns } from "./columns.mjs";
import { dataModel } from "./data-model.mjs";
import { duplicates } from "./duplicates.mjs";
import { graphGate } from "./graph.mjs";
import { DEFAULT_BASE, EMPTY_TREE, GateError, TEST_PATHS, annotation, inGitHubActions, projectPrefix, rememberGit } from "./lib.mjs";
import { schemaDrift } from "./schema-drift.mjs";
import { similar } from "./similar.mjs";
import { sql } from "./sql.mjs";
import { states } from "./states.mjs";
import { styleDrift } from "./style-drift.mjs";
import { valueDrift } from "./value-drift.mjs";

/** @typedef {import("./lib.mjs").GateOptions} GateOptions @typedef {import("./lib.mjs").GateResult} GateResult */

/** Every check, in the order they run. @type {Record<string, (options: GateOptions) => GateResult | Promise<GateResult>>} */
export const checks = {
  similar,
  duplicates,
  // Functions that do the same job in different code: worth a look, never a failure.
  twins: (options) => {
    const { findings, summary } = productCodeGate("twins", options, { minScore: 0.8, max: 10 });
    return { findings: [], suggestions: findings, summary };
  },
  structure: (options) => graphGate("structure", options),
  boundaries: (options) => graphGate("boundaries", options),
  decisions: (options) => productCodeGate("decisions", options),
  auth: (options) => productCodeGate("auth", options),
  "value-drift": valueDrift,
  "style-drift": styleDrift,
  "schema-drift": schemaDrift,
  "data-model": dataModel,
  columns,
  states,
  sql,
};

const usage = `usage: intersite scan [${Object.keys(checks).join("|")}]... [--base <ref>] [--all] [--json]`;

/**
 * @param {string[]} argv
 * @param {{ cwd: string }} context
 * @returns {Promise<number>} 0 clean, 1 findings, 2 usage or setup error
 */
export default async function scan(argv, { cwd }) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { base: { type: "string" }, all: { type: "boolean" }, json: { type: "boolean" } } });
  } catch (error) {
    console.error(`${/** @type {Error} */ (error).message.split("\n")[0]}; ${usage}`);
    return 2;
  }
  const { positionals, values } = parsed;
  const unknown = positionals.find((name) => !Object.hasOwn(checks, name));
  if (unknown) {
    console.error(`intersite scan: unknown check "${unknown}"; ${usage}`);
    return 2;
  }
  const names = positionals.length ? positionals : Object.keys(checks);
  /** @type {GateOptions} */
  const options = { cwd, base: values.all ? EMPTY_TREE : (values.base ?? DEFAULT_BASE), testPaths: TEST_PATHS, duplicateLines: 6 };
  // The working tree does not change while the checks read it, so they share one diff and one file list.
  const forget = rememberGit();
  /** @type {{ check: string, findings: GateResult["findings"], suggestions: GateResult["findings"], summary: string }[]} */
  const results = [];
  try {
    for (const check of names) {
      try {
        const { findings, suggestions = [], summary } = await checks[check](options);
        results.push({ check, findings, suggestions, summary });
      } catch (error) {
        if (!(error instanceof GateError)) throw error;
        console.error(`intersite scan ${check}: ${error.message.split("\n")[0]}`);
        return 2;
      }
    }
  } finally {
    forget();
  }
  const failed = results.some((r) => r.findings.length);
  if (values.json) console.log(JSON.stringify({ ok: !failed, checks: results }));
  else show(results, cwd);
  return failed ? 1 : 0;
}

/**
 * Per check: one line per finding and per suggestion, naming the check after a ` | ` (a GitHub annotation in Actions),
 * or `ok <check>: <summary>` when it found nothing.
 * @param {{ check: string, findings: GateResult["findings"], suggestions: GateResult["findings"], summary: string }[]} results
 * @param {string} cwd
 */
function show(results, cwd) {
  const actions = inGitHubActions();
  const prefix = actions ? projectPrefix(cwd) : "";
  for (const { check, findings, suggestions, summary } of results) {
    for (const f of findings) console.log(actions ? annotation(prefix, `intersite ${check}`, f, f.message) : `${f.message} | ${check}`);
    for (const f of suggestions) console.log(actions ? annotation(prefix, `intersite ${check}`, f, `suggestion: ${f.message}`, "notice") : `suggestion: ${f.message} | ${check}`);
    if (!findings.length) console.log(`ok ${check}: ${summary}`);
  }
}
