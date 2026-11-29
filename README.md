# Intersite

An intelligence layer for Oxlint: opinionated lint rules for the mistakes agents make, and a Rust engine that reads
the whole repository for what a per-file linter cannot see. No config file, no baseline.

| Responsibility          | Tool                     |
| ----------------------- | ------------------------ |
| Type checking           | Effect TSGO              |
| Linting                 | Oxlint + Intersite rules |
| Formatting              | Oxfmt                    |
| Testing                 | Effect Vitest            |
| Dead code               | Knip                     |
| Repository intelligence | `intersite scan`         |

## Install

```bash
npm i -D github:will4381/intersite#v1.0.0-rc.27 oxlint @oxlint/plugins
```

Extend the preset in `.oxlintrc.json`, and turn off what does not fit the project there:

```json
{
  "extends": ["./node_modules/intersite/plugin/oxlintrc.json"],
  "rules": { "intersite/no-hardcoded-color": "off" }
}
```

```bash
npx oxlint
```

The preset turns on every Intersite rule and the Oxlint rules that cover what Intersite no longer does itself
(`no-explicit-any`, focused and skipped tests, empty catches, nesting and size limits, and more). A deliberate
exception is one line: `// oxlint-disable-next-line intersite/<rule> -- <why>`.

## Scan

```bash
npx intersite scan --base main
```

Judges what the change adds (staged, unstaged and untracked alike) against the whole repository. Exit 1 on a
finding. `--all` judges every file; `--json` prints `{ ok, checks: [{ check, findings, suggestions, summary }] }`.
Name checks to run only those (`npx intersite scan similar duplicates`). The engine builds itself with cargo the
first time it runs (a minute or two, once), so install Rust first: `curl https://sh.rustup.rs -sSf | sh`.

| Check          | Finds                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------- |
| `similar`      | an added function, component, hook, class or type that already exists under another name |
| `duplicates`   | an added block of lines that already exists elsewhere                                     |
| `twins`        | functions that do the same job in different code (a suggestion, never a failure)          |
| `structure`    | module cycles, tangles, field leaks and shallow modules in the import graph               |
| `boundaries`   | relative imports into another package, undeclared workspace packages, new barrels, server code in client modules |
| `decisions`    | one environment variable, flag or variant read in many places                            |
| `auth`         | an endpoint that never asks who is calling, where the project's others do                 |
| `value-drift`  | copy or docs that state a money figure the code disagrees with                           |
| `style-drift`  | a colour, size or spacing that is almost, but not exactly, one of the project's tokens   |
| `schema-drift` | a type written by hand beside a schema that already defines it                           |
| `data-model`   | schema flaws that get dearer with every row (missing foreign keys, one fact in two columns, money in floats) |
| `columns`      | a column no code writes, a table nothing uses                                            |
| `states`       | a value written to a column that its schema does not allow, and workflow rules written many times |
| `sql`          | migrations that lock or break a live table, queries that scan, queries in loops          |

With `INTERSITE_DATABASE_URL` set (a dev database, never production), `sql` and `data-model --all` also read the
planner's statistics.

In GitHub Actions, findings print as annotations on the pull request:

```yaml
- run: npx oxlint
- run: npx intersite scan --base origin/${{ github.base_ref }}
```

## Swift

```bash
npx intersite swift
```

Runs the Swift rules in `plugin/swift/rules.yml` through SwiftLint (`brew install swiftlint`), since Oxlint cannot read
Swift.

## Layout

- `plugin/`: the Oxlint plugin. `packs/*.yml` are selector rules (one entry, no code); `rules/` are code rules;
  `oxlintrc.json` is the preset; `swift/` is the Swift rules.
- `scan/`: `intersite scan`, which reads the change from git and asks the engine.
- `core/`: the Rust engine.
- `tests/`.
