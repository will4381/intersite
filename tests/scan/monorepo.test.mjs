// @ts-check
// A project in a subfolder of a monorepo: the checks judge the project's own change, name files relative to it, and
// read the rest of the repository only where that is the point (originals, shared tokens).
import assert from "node:assert/strict";
import { test } from "node:test";

import { repo, run } from "./repo.mjs";

const AT = "apps/web";
const RUN = ["duplicates", "similar", "style-drift", "value-drift", "sql", "decisions", "schema-drift", "columns", "auth", "structure"];
const helper = `export function total(items) {
  let sum = 0;
  for (const item of items) {
    if (item.price > 0) sum += item.price * item.count;
  }
  const tax = sum * 0.2;
  return Math.round((sum + tax) * 100) / 100;
}
`;
const score = `export function weightedScore(entries) {
  let score = 0;
  let weight = 0;
  for (const entry of entries) {
    if (!entry.active) continue;
    score += entry.value * entry.weight;
    weight += entry.weight;
  }
  return weight === 0 ? 0 : Math.round((score / weight) * 10) / 10;
}
`;
// The same helper re-written: every local name changed, nothing pasted line for line.
const rewritten = score.replace("weightedScore(entries)", "meanScore(rows)").replace(/\bentries\b/g, "rows").replace(/\bentry\b/g, "row").replace(/\bscore\b/g, "acc").replace(/(?<!\.)\bweight\b/g, "w");
const pkg = (/** @type {Record<string, unknown>} */ fields) => JSON.stringify(fields, null, 2);
const lines = (/** @type {string[]} */ out) => out.map((line) => line.split(" | ")[0]);

/** What every app starts with: a test, five components named after their export, and code that is used. @param {string} dir */
function app(dir) {
  const names = ["UserAvatar", "ProfileCard", "SettingsPanel", "NavBar", "FooterLinks"];
  return {
    [`${dir}/package.json`]: pkg({ name: dir.split("/").pop() }),
    [`${dir}/src/main.ts`]: `import { a } from "./a";\nimport { UserAvatar, ProfileCard, SettingsPanel, NavBar, FooterLinks } from "./components";\nconsole.log(a, UserAvatar, ProfileCard, SettingsPanel, NavBar, FooterLinks);\n`,
    [`${dir}/src/a.ts`]: "export const a = 1;\n",
    [`${dir}/test/a.test.mjs`]: "test('a', () => { assert.ok(1); assert.ok(2); });\n",
    ...Object.fromEntries(names.map((n) => [`${dir}/src/components/${n}.tsx`, `export default function ${n}() { return null; }\n`])),
  };
}

const layout = {
  "package.json": pkg({ name: "mono", private: true, workspaces: ["apps/*", "packages/*"] }),
  ...app("apps/web"),
  ...app("apps/api"),
  "packages/ui/package.json": pkg({ name: "ui" }),
  "packages/ui/src/total.ts": `export const name = "ui";\n\n${helper}`,
  "packages/ui/src/score.ts": score,
  "packages/ui/src/tokens.css": ":root {\n  --color-ink: #333333;\n}\n",
  "packages/ui/src/app.css": ".a { color: var(--color-ink); }\n.b { color: var(--color-ink); }\n.c { color: var(--color-ink); }\n",
};

/** A change in `dir` that the duplicates, similar and style-drift checks report. @param {string} dir */
const change = (dir) => ({
  [`${dir}/src/copy.ts`]: `export const b = 2;\n\n${helper}`,
  [`${dir}/src/sum.ts`]: rewritten,
  [`${dir}/src/card.css`]: ".card { color: #333333; }\n",
});

const mono = () => repo(layout, { at: AT });

test("every check names files relative to the project, and finds originals in a shared package", async () => {
  const r = mono();
  r.write(change(AT));
  /** @type {Record<string, string[]>} */
  const got = {};
  for (const name of RUN) got[name] = lines((await run(r.cwd, [name])).out);
  assert.deepEqual(got, {
    duplicates: ["src/copy.ts:3 repeats ../../packages/ui/src/total.ts:3 (8 lines): reuse it"],
    similar: ["src/sum.ts:1 meanScore is 100% the same as ../../packages/ui/src/score.ts:1 weightedScore: reuse it"],
    "style-drift": ["src/card.css:1 colour #333333 is the value of --color-ink (used 3 times): use the token"],
    // Project-relative money findings are covered in value-drift.test.mjs; this layout has no money copy.
    "value-drift": ["ok value-drift: 0 money figures in copy checked against 0 money constants"],
    sql: ["ok sql: 0 SQL statements and 0 queries in loops read"],
    decisions: ["ok decisions: 0 environment reads, flag checks and variant branches in 18 files"],
    "schema-drift": ["ok schema-drift: 0 schemas and 0 object types compared"],
    columns: ["ok columns: no database schema found"],
    // Project-relative auth findings are covered in auth.test.mjs; this layout has no endpoints.
    auth: ["ok auth: 0 endpoints in 18 files, 0 check who is calling"],
    // Project-relative structure findings are covered in structure.test.mjs; this layout has no circles.
    structure: ["ok structure: 18 files, 18 declarations: 0 module cycles, 0 tangles, 0 field leaks, 0 shallow modules"],
  });
  const json = JSON.parse((await run(r.cwd, ["duplicates", "--json"])).out[0]);
  assert.deepEqual(json.checks[0].findings.map((/** @type {{ file: string }} */ f) => f.file), ["src/copy.ts"]);
});

test("a change only in a sibling package is not this project's change", async () => {
  const r = mono();
  r.write(change("apps/api"));
  for (const name of RUN) {
    const { code, out } = await run(r.cwd, [name]);
    assert.equal(code, 0, `${name}: ${out.join("\n")}`);
  }
});
