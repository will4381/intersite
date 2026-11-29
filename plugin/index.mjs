// @ts-check
// The `intersite` oxlint plugin: every rule in packs/*.yml and rules/**. A project turns them on by extending
// oxlintrc.json beside this file, and turns any one off in its own .oxlintrc.json.
import { eslintCompatPlugin } from "@oxlint/plugins";

import { declaredRule, jsonRules } from "./catalog.mjs";
import codeRules from "./rules/index.mjs";

export default eslintCompatPlugin({
  meta: { name: "intersite" },
  rules: Object.fromEntries([...jsonRules.map((r) => [r.id, declaredRule(r)]), ...codeRules.map((r) => [r.id, r.rule])]),
});
