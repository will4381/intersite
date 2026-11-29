// @ts-check
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { swiftRules } from "../../plugin/swift/swiftlint.mjs";
import { fixture, runSwift, write } from "./fixture.mjs";

// The first two tests run the real SwiftLint (brew install swiftlint); without it they fail with the install hint.
/** `file:line:column rule` for each finding line `file:line:column rule message`. @param {string} out */
const findings = (out) => out.split("\n").filter((line) => /:\d+:\d+ swift\//.test(line)).map((line) => line.replace(/^(.+?):(\d+):(\d+) (\S+) .*$/, "$1:$2:$3 $4"));
const message = (/** @type {string} */ id) => swiftRules.find((r) => r.id === id)?.message;

/**
 * Runs fn with PATH holding only `node` (the linked oxlint is a node script) and, when given, a fake `swiftlint`
 * script, then restores PATH.
 * @param {string | undefined} fakeSwiftlint shell script body
 * @param {() => Promise<void>} fn
 */
async function withPath(fakeSwiftlint, fn) {
  const bin = mkdtempSync(join(tmpdir(), "intersite-bin-"));
  symlinkSync(process.execPath, join(bin, "node"));
  if (fakeSwiftlint) {
    writeFileSync(join(bin, "swiftlint"), `#!/bin/sh\n${fakeSwiftlint}\n`);
    chmodSync(join(bin, "swiftlint"), 0o755);
  }
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    await fn();
  } finally {
    process.env.PATH = path;
  }
}

test("every Swift rule reports its bad examples and none of its good ones", async () => {
  /** @type {Record<string, string | object>} */
  const files = {};
  for (const r of swiftRules) {
    assert.ok(r.bad?.length, `${r.id} has no bad example`);
    assert.ok(r.good?.length, `${r.id} has no good example`);
    for (const code of [...r.bad, ...r.good]) assert.equal(typeof code, "string", `${r.id} has an example YAML did not read as a string`);
    r.bad.forEach((code, i) => (files[`${r.id}/bad-${i}.swift`] = `${code}\n`));
    r.good.forEach((code, i) => (files[`${r.id}/good-${i}.swift`] = `${code}\n`));
  }
  const { out } = await runSwift(fixture(files));
  const reported = new Set(findings(out).map((f) => f.replace(/:\d+:\d+ /, " ")));
  /** @type {string[]} */
  const problems = [];
  for (const r of swiftRules) {
    r.bad.forEach((code, i) => reported.has(`${r.id}/bad-${i}.swift swift/${r.id}`) || problems.push(`${r.id} missed bad: ${code}`));
    r.good.forEach((code, i) => reported.has(`${r.id}/good-${i}.swift swift/${r.id}`) && problems.push(`${r.id} flagged good: ${code}`));
  }
  assert.deepEqual(problems, [], out);
});

test("Swift findings print as swift/<id> with file, line, column and message", async () => {
  const cwd = fixture({
    "App/Profile.swift": "import SwiftUI\n\nfunc save() {\n    try? store.write(profile)\n}\n",
    "App/Build/ok.swift": "let ok = true\n",
    // A deliberate exception names the rule and says why; the project's own SwiftLint config does not change Intersite's run.
    "App/Kept.swift": "// swiftlint:disable:next no-discarded-try -- best effort, retried on next launch\ntry? cache.write(x)\n",
    ".swiftlint.yml": "only_rules: [force_cast]\n",
    "build/Generated.swift": "func f() { try? store.write(x) }\n",
  });
  const r = await runSwift(cwd);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.out, `App/Profile.swift:4:5 swift/no-discarded-try ${message("no-discarded-try")}`);
});

test("SwiftLint never runs for a project with no Swift files", async () => {
  const marker = join(mkdtempSync(join(tmpdir(), "intersite-marker-")), "ran");
  await withPath(`/usr/bin/touch '${marker}'; echo '[]'`, async () => {
    assert.deepEqual(await runSwift(fixture({ "src/a.ts": "export const a = 1;\n" })), { code: 0, out: "ok swift: no Swift files" });
    assert.equal(existsSync(marker), false);
    // The same fake does run once there is Swift to lint, so the check above is not vacuous.
    assert.equal((await runSwift(fixture({ "App/A.swift": "let a = 1\n" }))).code, 0);
    assert.equal(existsSync(marker), true);
  });
});

test("Swift files with no swiftlint on PATH is a one-line setup error", async () => {
  await withPath(undefined, async () => {
    const r = await runSwift(fixture({ "App/A.swift": "let a = 1\n" }));
    assert.deepEqual(r, { code: 2, out: "intersite swift: swiftlint is not on PATH; install it with `brew install swiftlint`" });
  });
});

test("path filters read the path inside the project; odd files, .gitignore and inline disables all behave", async () => {
  // The checkout sits under a folder ending in "Tests", which must not switch off the test-only exemptions.
  const cwd = join(mkdtempSync(join(tmpdir(), "intersite-swift-")), "Client Tests", "Interior AI");
  const files = {
    "App/Feature.swift": 'func f() {\n    print("left over")\n}\n',
    "AppTests/FeatureTests.swift": 'func testF() { print("fine in tests") }\n',
    "App/Empty.swift": "",
    "App/Only Comments.swift": "// nothing here\n/* not /* even */ this */\n",
    "App/Unterminated.swift": 'let s = "never closed\nlet t = """\nopen\n',
    "App/Généré/Café.swift": "let x = try! load()\n",
    "App/Config.swift": '// swiftlint:disable:next no-singleton-state -- set once at launch, before any screen\nfinal class Config { static let shared = Config(); var baseURL = "" }\n',
    ".gitignore": "Generated/\n",
    "Generated/API.swift": "let y = try! load()\n",
    "App/Tokens.generated.swift": "// Generated by scripts/tokens.mjs. Do not edit.\nlet z = try! load()\n",
    "Kit/Sources/Kit.swift": "let k = try! load()\n",
  };
  for (const [name, content] of Object.entries(files)) write(cwd, name, content);
  writeFileSync(join(cwd, "App/Latin1.swift"), Buffer.from('let s = "caf\xe9"\nlet z = try! load()\n', "latin1"));
  // Kit is a repository of its own inside this one, which git lists as a folder.
  execFileSync("git", ["init", "-q"], { cwd: join(cwd, "Kit") });
  execFileSync("git", ["init", "-q"], { cwd });
  const r = await runSwift(cwd);
  assert.deepEqual(
    findings(r.out),
    // SwiftLint skips a file that is not UTF-8 (Swift requires UTF-8), so Latin1.swift has no finding.
    ["App/Feature.swift:2:5 swift/no-print-logging", "App/Généré/Café.swift:1:9 swift/no-force-try", "Kit/Sources/Kit.swift:1:9 swift/no-force-try"],
    r.out,
  );
});

test("SwiftLint warnings on stderr are ignored, any exit but 0 or 2 is an error, and big projects run in batches", async () => {
  const calls = join(mkdtempSync(join(tmpdir(), "intersite-calls-")), "calls");
  await withPath(`echo "warning: an option is deprecated" >&2; echo $# >> '${calls}'; echo '[]'`, async () => {
    /** @type {Record<string, string | object>} */
    const many = {};
    for (let i = 0; i < 501; i++) many[`App/F${i}.swift`] = "let a = 1\n";
    assert.equal((await runSwift(fixture(many))).code, 0);
  });
  assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 2);
  await withPath(`echo "fatal: SourceKit crashed" >&2; echo '[]'; exit 3`, async () => {
    const r = await runSwift(fixture({ "App/A.swift": "let a = 1\n" }));
    assert.equal(r.code, 2);
    assert.match(r.out, /^intersite swift: swiftlint failed \(exit 3\)\nfatal: SourceKit crashed/);
  });
});
