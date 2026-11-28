// @ts-check
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";

import { repo, run } from "./repo.mjs";

const helper = `export function total(items) {
  let sum = 0;
  for (const item of items) {
    if (item.price > 0) sum += item.price * item.count;
  }
  const tax = sum * 0.2;
  return Math.round((sum + tax) * 100) / 100;
}
`;
const util = `export const name = "util";\n\n${helper}`;
const brackets = `import a from "a";\nimport b from "b";\nimport c from "c";\nimport d from "d";\nimport e from "e";\nimport f from "f";\nfoo(() => {\n  bar(() => {\n    baz(() => {\n      x;\n    });\n  });\n});\n`;

test("a pasted 8-line helper is reported with both locations", async () => {
  const r = repo({ "src/util.mjs": util });
  r.write({ "src/a.mjs": `export const a = 1;\n\n${helper.replace("  let", "    let")}` });
  const { code, out } = await run(r.cwd, ["duplicates"]);
  assert.equal(code, 1);
  assert.deepEqual(out, [
    `src/a.mjs:3 repeats src/util.mjs:3 (8 lines): reuse it | to accept: add { "gate": "duplicates", "target": "src/a.mjs", "why": "…" } to gates.acknowledged in intersite.yml, or for this change only a commit trailer \`Intersite-Ack: duplicates: src/a.mjs -- <why>\``,
  ]);
});

test("runs of imports and closing brackets are not reported", async () => {
  const r = repo({ "src/b.mjs": brackets });
  r.write({ "src/c.mjs": brackets.replace("baz", "qux") });
  assert.equal((await run(r.cwd, ["duplicates"])).code, 0);
});

test("code moved within the change is not a duplicate", async () => {
  const r = repo({ "src/util.mjs": util });
  r.write({ "src/util.mjs": `export const name = "util";\n`, "src/moved.mjs": helper });
  const { code, out } = await run(r.cwd, ["duplicates"]);
  assert.equal(code, 0);
  assert.deepEqual(out, ["ok gate duplicates: 1 changed source files checked against 1 tracked files"]);
});

test("indexes and answers on 3,000 files and reports its CPU time", async (t) => {
  /** @type {Record<string, string>} */
  const files = {};
  for (let i = 0; i < 3000; i++) {
    const body = Array.from({ length: 40 }, (_, j) => `  const v${j} = input.field${(i * 7 + j) % 97} * ${i} + ${j};`).join("\n");
    files[`src/m${Math.floor(i / 100)}/f${i}.ts`] = `export function f${i}(input) {\n${body}\n  return v39;\n}\n`;
  }
  const r = repo(files);
  t.after(() => rmSync(r.cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  r.write({ "src/new.ts": `export function g(input) {\n${files["src/m12/f1234.ts"].split("\n").slice(5, 15).join("\n")}\n}\n` });
  // Printed, not asserted: on a saturated machine even CPU time swings several-fold, and a real blow-up shows as a timeout.
  const started = process.cpuUsage();
  const { code, out } = await run(r.cwd, ["duplicates"]);
  const used = process.cpuUsage(started);
  const ms = (used.user + used.system) / 1000;
  console.error(`duplicates on 3,000 files: ${Math.round(ms)}ms`);
  assert.equal(code, 1);
  assert.match(out[0], /^src\/new\.ts:2 repeats src\/m12\/f1234\.ts:6 \(10 lines\)/);
});

test("a block pasted into a path with spaces and non-ASCII letters is found, as git quotes such paths", async () => {
  const r = repo({ "src/util.mjs": util });
  r.write({ "src/Composants ü/prix copy.mjs": `export const a = 1;\n\n${helper}` });
  const { code, out } = await run(r.cwd, ["duplicates"]);
  assert.equal(code, 1);
  assert.match(out[0], /^src\/Composants ü\/prix copy\.mjs:3 repeats src\/util\.mjs:3 \(8 lines\)/);
});
