---
name: intersite-rule
description: Add an Intersite lint rule so a mistake can never be written again. Use when the user says "add a rule", "ban this pattern", "make sure this never happens again", after fixing a bug caused by a code pattern, or when a review keeps flagging the same thing.
---

# Adding a lint rule

First pick the strongest place to encode the lesson, in this order, and stop at the first that works:

1. **Architecture**: make the mistake impossible to write (one module owns the decision; the wrong call has no export).
2. **Types**: make it fail to compile (a branded ID, a union instead of optional fields, a non-empty tuple, an Effect
   error channel).
3. **An existing tool**: an Oxlint rule (`npx oxlint --rules`), Effect TSGO or Knip. Turn the Oxlint rule on in
   `plugin/oxlintrc.json`.
4. **An Intersite rule**, below, when the shape of the code is the mistake.
5. **Test**: when only running the code shows it.

## 1. A selector rule: one YAML entry in `plugin/packs/<area>.yml`

```yaml
  - id: no-raw-fetch
    pack: slop
    selector: CallExpression[callee.name='fetch']
    message: Call the API through apiClient so errors and auth are handled. Import it from src/api/client.
    bad:
      - fetch('/v1/things')
    good:
      - apiClient.get('/v1/things')
```

- `selector` uses ESLint selector syntax over the syntax tree, with attribute tests (`[callee.property.name='then']`),
  regular expressions (`[name=/^tmp/]`), `:not()`, `:has()`, `>` and descendant combinators.
- `comment: <regular expression>` instead of `selector` tests the first line of every comment, ignoring case;
  `unless:` exempts a comment it matches.
- `needs: <regular expression>` skips files whose source cannot hold a match, before any tree work.
- `message` says what to do instead, not only what is wrong. An agent reads it and acts on it.
- `files` / `ignore` limit the rule to, or exempt, path globs; `skip: [tests, generated]` leaves those out.

## 2. A code rule, when a selector cannot express it

`plugin/rules/<area>/<id>.mjs` exporting `{ id, pack, rule, bad, good }`, listed in that folder's `index.mjs`.

## 3. Turn it on and check it

Add `"intersite/<id>": "error"` to `plugin/oxlintrc.json`, then:

```bash
node --test tests/plugin/rules.test.mjs
```

It fails unless every `bad` example is reported, no `good` one is, and the preset lists every rule. Prove the rule
catches the real mistake, not just your example: lint the file from the commit that had the bug and add that code,
trimmed, as a `bad` example. Run it on a real project (read-only) before shipping; a rule that fires on reasonable code
gets narrowed or dropped.
