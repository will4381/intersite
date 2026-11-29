#!/usr/bin/env node
// @ts-check
// `intersite scan`: the Rust engine's repository checks. `intersite swift`: the Swift rules, which oxlint cannot read.
// Everything else is the oxlint plugin, enabled from the project's own .oxlintrc.json.
const commands = { scan: "../scan/index.mjs", swift: "../plugin/swift/swiftlint.mjs" };
const [command, ...argv] = process.argv.slice(2);

if (!command || !Object.hasOwn(commands, command)) {
  console.error(`usage: intersite <${Object.keys(commands).join("|")}> [options]`);
  process.exit(2);
}

let code = 2;
try {
  const { default: run } = await import(commands[/** @type {keyof typeof commands} */ (command)]);
  code = await run(argv, { cwd: process.cwd() });
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(process.env.INTERSITE_DEBUG ? error : `intersite ${command}: ${message.split("\n")[0]} (set INTERSITE_DEBUG=1 for the stack trace)`);
}
// A pipe is written asynchronously on macOS: exiting before it drains cuts long output (a big `--json`) short.
process.stdout.write("", () => process.exit(code));
