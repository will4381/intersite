# Intersite

An Oxlint plugin (`plugin/`) and a Rust engine (`core/`) behind `intersite scan` (`scan/`). Analysis is Rust, with
whatever crates it needs; Node (`.mjs` with JSDoc, `@ts-check`) runs git, starts the engine and prints, and is the
plugin's rules.

- Before calling a change done: `npm run typecheck`, `npx oxlint`, and the tests for what you touched
  (`node --test tests/<area>/<file>.test.mjs`, `cargo test --manifest-path core/Cargo.toml <name>`). CI runs the rest.
- Keep it lean: the minimum code that works, no abstraction with one user, no option nobody asked for. A deliberate
  shortcut gets a `// ponytail: <ceiling>, <upgrade path>` comment.
- Every rule earns its place. Before adding or keeping one, ask: can the type system make this mistake impossible?
  Does Oxlint, Effect TSGO or Knip already catch it? Is it worth maintaining? If yes, yes or no, it does not belong
  here. When Oxlint covers it, turn the Oxlint rule on in `plugin/oxlintrc.json` instead.
- A new or changed rule needs `bad` and `good` examples, and is tuned on real code before it ships: a rule that fires
  on reasonable code teaches people to suppress it.
- A bug fix comes with a test that fails without it.
- Output is read by agents: one line per finding that says what to do instead.
