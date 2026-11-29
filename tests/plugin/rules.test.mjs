// @ts-check
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { packageRules } from "../../plugin/catalog.mjs";
import { fixture, runOxlint } from "./fixture.mjs";

const preset = JSON.parse(readFileSync(new URL("../../plugin/oxlintrc.json", import.meta.url), "utf8"));

test("the preset turns on every plugin rule, and names no intersite rule that does not exist", () => {
  const listed = Object.keys(preset.rules).filter((rule) => rule.startsWith("intersite/")).map((rule) => rule.slice("intersite/".length)).sort();
  assert.deepEqual(listed, packageRules.map((r) => r.id).sort());
  assert.ok(listed.every((id) => preset.rules[`intersite/${id}`] === "error"));
});

test("every package rule reports its bad examples and none of its good ones", async () => {
  /** @type {Record<string, string>} */
  const files = {};
  // Examples are TypeScript files unless the rule says otherwise (`ext: tsx` for JSX; .tsx cannot hold `<any>x` casts).
  /** @param {{ pack?: string, ext?: string }} r */
  const ext = (r) => r.ext ?? "ts";
  for (const r of packageRules) {
    assert.ok(r.bad?.length, `${r.id} has no bad example`);
    assert.ok(r.good?.length, `${r.id} has no good example`);
    r.bad.forEach((code, i) => (files[`${r.id}/bad-${i}.${ext(r)}`] = code));
    r.good.forEach((code, i) => (files[`${r.id}/good-${i}.${ext(r)}`] = code));
  }
  const { out, found } = await runOxlint(fixture(files));
  /** @type {string[]} */
  const problems = [];
  for (const r of packageRules) {
    assert.ok(r.bad && r.good, `${r.id} has no examples`);
    r.bad.forEach((code, i) => found.has(`${r.id}/bad-${i}.${ext(r)} intersite/${r.id}`) || problems.push(`${r.id} missed bad: ${code}`));
    r.good.forEach((code, i) => found.has(`${r.id}/good-${i}.${ext(r)} intersite/${r.id}`) && problems.push(`${r.id} flagged good: ${code}`));
  }
  assert.deepEqual(problems, [], out.slice(0, 4000));
});
