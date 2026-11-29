// @ts-check
// Helpers the rules share: walking a tree, the enclosing function, which files are tests or never shipped, where outside
// data enters a program, and the `const` aliases that carry it.
import { matchesGlob, relative } from "node:path";


/** Paths that count as tests: rules and scan checks treat tests differently from source. */
export const TEST_PATHS = ["**/*.test.*", "**/*.spec.*", "test/**", "tests/**", "**/__tests__/**", "e2e/**"];

/** Function nodes, as `type` values. */
export const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

/**
 * Every node under `node`, depth first, the root included, with its parent (oxlint does not set `parent` on hand-walked
 * nodes). Returning false from `visit` skips that node's children.
 * @param {any} node @param {(n: any, parent: any) => boolean | void} visit @param {any} [parent]
 */
export function walk(node, visit, parent = node?.parent) {
  if (!node || typeof node.type !== "string" || visit(node, parent) === false) return;
  for (const key in node) {
    if (key === "parent") continue;
    const value = node[key];
    if (Array.isArray(value)) for (const v of value) walk(v, visit, node);
    else if (value && typeof value === "object" && typeof value.type === "string") walk(value, visit, node);
  }
}

/** What a function only returns: an arrow's expression, or the argument of a body that is one `return`. @param {any} fn */
export const returned = (fn) =>
  fn.body.type !== "BlockStatement" ? fn.body : fn.body.body.length === 1 && fn.body.body[0].type === "ReturnStatement" ? fn.body.body[0].argument : undefined;

/** The nearest enclosing function, or undefined. @param {any} node */
export function enclosingFunction(node) {
  for (let n = node.parent; n; n = n.parent) if (n.type.endsWith("FunctionExpression") || n.type === "FunctionDeclaration") return n;
  return undefined;
}

const WRAPPERS = new Set(["AwaitExpression", "TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression", "ParenthesizedExpression", "ChainExpression"]);

/**
 * The expression under any of `wrappers`: by default `await`, a cast, `!`, `satisfies`, `?.` and parentheses.
 * @param {any} node @param {Set<string>} [wrappers]
 */
export function unwrap(node, wrappers = WRAPPERS) {
  while (wrappers.has(node?.type)) node = node.type === "AwaitExpression" ? node.argument : node.expression;
  return node;
}

/** Whether an expression's value is thrown away: a statement on its own, under `await` or `void`. @param {any} node */
export function isDiscarded(node) {
  let up = node.parent;
  while (up?.type === "AwaitExpression" || (up?.type === "UnaryExpression" && up.operator === "void") || up?.type === "ChainExpression") up = up.parent;
  return up?.type === "ExpressionStatement";
}

// Which files a rule skips. Each pattern is tuned to its rules, so they stay separate. Every rule asks for every
// file, so each answer is worked out once per file.

let memoFile = "";
let memoText = "";
/** @type {Map<Function, any>} */
const memo = new Map();

/**
 * `compute(context)` worked out once per linted file, however many rules ask: files are linted one at a time, so the
 * memo holds the current file's answers only. Keyed on the text too, for an editor that lints a file again as it changes.
 * @template T @param {(context: any) => T} compute @returns {(context: any) => T}
 */
export function perFile(compute) {
  return (context) => {
    const file = context.filename;
    const text = context.sourceCode.text;
    if (file !== memoFile || text !== memoText) {
      memoFile = file;
      memoText = text;
      memo.clear();
    }
    if (!memo.has(compute)) memo.set(compute, compute(context));
    return memo.get(compute);
  };
}

/** The linted file's path from the project root. */
export const filePath = perFile((context) => relative(context.cwd, context.filename));

/** Whether the file matches one of the default test globs (TEST_PATHS). */
export const inTestPaths = perFile((context) => {
  const file = filePath(context);
  return TEST_PATHS.some((glob) => matchesGlob(file, glob));
});

/** Test helpers, fixtures, stories, mocks and seed scripts: places where sample data and odd shapes are the point. */
const NOT_SHIPPED = /(?:^|\/)(?:[\w-]*-test(?:s|ing)?|test|tests|testing|__tests__|__mocks__|mocks?|__fixtures__|fixtures?|stories|storybook|seeds?|e2e|qa)\/|(?:^|[/.-])(?:stories|story|fixtures?|mocks?|seeds?)\.[cm]?[jt]sx?$/;

/** Whether the file being linted is a test, fixture, story, mock or seed. */
export const isTestFile = perFile((context) => inTestPaths(context) || NOT_SHIPPED.test(filePath(context)));

/**
 * Tests, fixtures, seeds and repository scripts (code that reads its own files and fails loudly on a bad shape), and
 * generated clients, which nobody edits by hand.
 */
export const notShipped = perFile((context) => isTestFile(context) || /(^|\/)(scripts?|generated)\/|\.gen\.[cm]?[jt]sx?$/.test(filePath(context)));

/** A generated file's header: `@generated`, `auto-generated`, `do not edit`, `Code generated by`. */
const GENERATED_HEADER = /@generated\b|\bauto-?generated\b|\bdo not edit\b|\bcode generated by\b|\bthis file (?:is|was) generated\b/i;

/**
 * Generated code nobody edits by hand: under a `generated/` folder, named `*.gen.*` or `*.generated.*`, or opening
 * with a generated-file header.
 */
export const isGenerated = perFile((context) =>
  /(^|\/)(?:__)?generated(?:__)?\/|\.(?:gen|generated)\.[cm]?[jt]sx?$/.test(filePath(context)) || GENERATED_HEADER.test(context.sourceCode.text.slice(0, 600)));

/** Test, seed, fixture, script and migration files (matched on the absolute path), where wiping a table or querying in a loop is the point. */
export const isScriptFile = perFile((context) => /(^|\/)(tests?|__tests__|e2e|seeds?|fixtures?|scripts|migrations?)\/|\.(test|spec|e2e)\.[cm]?[jt]sx?$|(^|\/)seed[^/]*\.[cm]?[jt]s$/.test(context.filename));

/** Tests and fixtures by folder or file suffix only, for security rules: a test double guards nothing real. */
export const isTestOrFixture = perFile((context) => /(^|\/)(__tests__|tests?|e2e|fixtures?)\/|\.(test|spec)\.[cm]?[jt]sx?$|[./-]fixtures?\.[cm]?[jt]sx?$/.test(filePath(context)));

// Server code: a decoded claim decides who the caller is there, and console output lands in the host's log storage.
const SERVER_PATH = /(^|\/)(api|server|routes?|middlewares?|handlers?|controllers?|functions|workers?)\/|(^|\/)(middleware|proxy|route|server)\.[cm]?[jt]s$/;

/** Whether the file being linted is server code by its path. */
export const isServerPath = perFile((context) => SERVER_PATH.test(filePath(context)));

/** Any folder or file-name part saying test, spec, e2e, smoke or fixture (`smoke-checkout.ts`), for async rules. */
export const isTestNamed = perFile((context) => /(^|[/._-])(tests?|testing|spec|e2e|smoke|fixtures?|__tests__)([/._-]|$)/.test(filePath(context)));

// A cheap pre-check before any tree work: whether the file can hold a word at all.

const ESCAPE = /\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|([0-7]{1,3})|(\r\n|[\n\r\u2028\u2029])|([\s\S]))/g;
const CONTROL = /** @type {Record<string, string>} */ ({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v" });
const NUMERIC_ENTITY = /&#(?:x([\da-f]+)|(\d+));/gi;

/** A code point as a string, or "" for one past Unicode's range (`\u{FFFFFFFF}` in a comment). @param {number} n */
const char = (n) => (n <= 0x10ffff ? String.fromCodePoint(n) : "");

/**
 * The file's text with every backslash escape and numeric JSX entity decoded, so a word spelled `\\x65xec` or
 * `&#45;` in a string, name or JSX attribute is found; null when there is nothing to decode, and undefined when a
 * named entity (`&nbsp;`) could spell anything.
 */
const decodedText = perFile((context) => {
  const text = context.sourceCode.text;
  if (!text.includes("\\") && !text.includes("&")) return null;
  if (/&[a-z]\w*;/i.test(text)) return undefined;
  return text.replace(ESCAPE, (/** @type {string[]} */ ...match) => decodeEscape(match)).replace(NUMERIC_ENTITY, (/** @type {string} */ _, /** @type {string | undefined} */ hex, /** @type {string | undefined} */ dec) => char(hex ? parseInt(hex, 16) : Number(dec)));
});

/** What one ESCAPE match stands for. @param {string[]} match */
function decodeEscape([, cp, u, x, octal, newline, other]) {
  if (cp) return char(parseInt(cp, 16));
  if (u || x) return char(parseInt(u ?? x, 16));
  if (octal) return char(parseInt(octal, 8));
  return newline ? "" : CONTROL[other] ?? other;
}

/**
 * Whether `pattern` can match a string, name, comment or JSX text in the file: false only when no spelling of it is
 * in the source. A rule returns false from `before` on that, so files it cannot apply to cost no tree work.
 * @param {any} context @param {RegExp} pattern no `g` or `y` flag
 */
export function mentions(context, pattern) {
  if (pattern.test(context.sourceCode.text)) return true;
  const decoded = decodedText(context);
  return decoded === undefined || (decoded !== null && pattern.test(decoded));
}

// Where outside data enters: the request, URL and form values, storage and the environment.

/** `object.method(...)` on a global: `JSON.parse(x)`, `Math.random()`. @param {any} node @param {string} object @param {string} method */
export const isMethodCall = (node, object, method) =>
  node?.type === "CallExpression" && node.callee.type === "MemberExpression" && node.callee.object.name === object && node.callee.property.name === method;

/** The method name of `x.name(...)`, or the function name of `name(...)`. @param {any} call */
export const calleeName = (call) => call?.type !== "CallExpression" ? "" : call.callee.type === "MemberExpression" ? call.callee.property?.name ?? "" : call.callee.name ?? "";

/** The receiver of `x.name(...)` as a name: `x`, or `y` for `a.y.name(...)`. @param {any} call */
export function receiverName(call) {
  const o = call?.callee?.type === "MemberExpression" ? call.callee.object : undefined;
  return o?.type === "Identifier" ? o.name : o?.type === "MemberExpression" ? o.property?.name ?? "" : "";
}

/** A function taking a request first: `(req, res)`, `(request)`, `(c)`, `({ request })`, `(event)`. @param {any} fn */
export function takesRequest(fn) {
  const first = fn.params?.[0];
  return (first?.type === "Identifier" && /^(req|request|ctx|c|event)$/.test(first.name)) ||
    (first?.type === "ObjectPattern" && first.properties.some((/** @type {any} */ p) => p.key?.name === "request"));
}

/** The JSX attribute `name` on an opening element. @param {any} element @param {string} name */
export const jsxAttribute = (element, name) => element.attributes.find((/** @type {any} */ a) => a.type === "JSXAttribute" && a.name.name === name);

/** A `req` or `request` identifier. @param {any} node */
export const isRequestName = (node) => node?.type === "Identifier" && /^(req|request)$/.test(node.name);

/** `req`, `request` or Koa's `ctx.request`: what holds the parsed body, query and params. @param {any} node */
export const isRequestHolder = (node) => isRequestName(node) || (node?.type === "MemberExpression" && node.property.name === "request");

/**
 * `req.body`, `request.query`, `ctx.request.params`: a parsed request part. `holder` and `parts` narrow it.
 * @param {any} node @param {(node: any) => boolean} [holder] @param {RegExp} [parts]
 */
export function isRequestPart(node, holder = isRequestHolder, parts = /^(body|query|params)$/) {
  return node?.type === "MemberExpression" && !node.computed && parts.test(node.property.name) && holder(node.object);
}

/**
 * `request.json`, `c.req.formData` as a callee: a method that reads the body of `req`, `request` or Hono's `c.req`.
 * @param {any} callee @param {RegExp} [methods]
 */
export function isBodyMethod(callee, methods = /^(json|formData)$/) {
  const o = callee?.type === "MemberExpression" && methods.test(callee.property?.name ?? "") ? callee.object : undefined;
  return isRequestName(o) || (o?.type === "MemberExpression" && o.property.name === "req");
}

/** `await request.json()`, `await c.req.json()`, `await req.formData()`. @param {any} node @param {RegExp} [methods] */
export const isBodyCall = (node, methods) => node?.type === "CallExpression" && !node.arguments.length && isBodyMethod(node.callee, methods);

/** `searchParams.get(k)`, `formData.get(k)`, `url.searchParams.get(k)`: one value from the URL or a form. @param {any} node */
export const isParamGet = (node) => calleeName(node) === "get" && node.arguments.length === 1 && /^(searchParams|query|formData|form|params|urlParams|queryParams)$/.test(receiverName(node));

/** `localStorage.getItem(k)`, `sessionStorage.getItem(k)`. @param {any} node */
export const isStorageRead = (node) => calleeName(node) === "getItem" && /^(localStorage|sessionStorage|storage)$/.test(receiverName(node));

/** `process.env.X`, `import.meta.env.X`. @param {any} node */
export function isEnvRead(node) {
  if (node?.type !== "MemberExpression") return false;
  const o = node.object;
  return o.type === "MemberExpression" && o.property.name === "env" && ((o.object.type === "Identifier" && o.object.name === "process") || o.object.type === "MetaProperty");
}

/**
 * Request input read here: the request parts, a field of them (`req.query.page`), a body call, or a URL or form value.
 * @param {any} node
 */
export function isRequestInput(node) {
  node = unwrap(node);
  if (isRequestPart(node) || isBodyCall(node) || isParamGet(node)) return true;
  return node?.type === "MemberExpression" && isRequestPart(unwrap(node.object));
}

/**
 * Inside a route whose options declare a schema (Fastify's `{ schema: { body, querystring } }`) or list validation
 * middleware before the handler (`validate(schema)`, `celebrate(...)`, `zValidator(...)`): the framework checks the
 * request before the handler runs.
 * @param {any} node
 */
export function validatedRoute(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type !== "CallExpression") continue;
    for (const arg of n.arguments) {
      if (arg.type === "ObjectExpression" && arg.properties.some((/** @type {any} */ p) => p.key?.name === "schema")) return true;
      if (arg.type === "CallExpression" && /valid|schema|celebrate|zod|joi/i.test(calleeName(arg))) return true;
    }
  }
  return false;
}

// Aliases: the variable a name refers to, and what a `const` was set to.

/** The variable an identifier names, looked up from its scope outwards; undefined when nothing declares it. @param {any} node @param {any} sourceCode */
export function resolveVariable(node, sourceCode) {
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(node.name);
    if (variable) return variable;
  }
  return undefined;
}

/**
 * The initializer of the `const` an identifier names (`const x = init`, or `const { x } = init`); undefined otherwise.
 * @param {any} node @param {any} sourceCode
 */
export function constInit(node, sourceCode) {
  if (node?.type !== "Identifier") return undefined;
  const def = resolveVariable(node, sourceCode)?.defs[0];
  const decl = def?.node;
  if (decl?.type !== "VariableDeclarator" || !/^(Identifier|ObjectPattern)$/.test(decl.id.type) || def.parent?.kind !== "const") return undefined;
  return decl.init ?? undefined;
}

/**
 * `test(node)`, or the node is a `const` alias whose initializer passes it (one level: `const body = await req.json()`).
 * @param {any} node @param {(n: any) => boolean} test @param {any} sourceCode
 */
export function fromSource(node, test, sourceCode) {
  node = unwrap(node);
  if (test(node)) return true;
  const init = constInit(node, sourceCode);
  return init !== undefined && test(unwrap(init));
}

/** Hono's `c.req.query('k')`, `c.req.param('k')`, `c.req.header('k')`: one request value read by name. @param {any} node */
export const isHonoValue = (node) =>
  node?.type === "CallExpression" && /^(query|param|header|queries)$/.test(calleeName(node)) && node.callee.object?.type === "MemberExpression" && node.callee.object.property.name === "req";

/** `req.headers['x-api-key']`, `request.headers.authorization`: a header the client sent. @param {any} node */
export const isRequestHeader = (node) => node?.type === "MemberExpression" && node.object.type === "MemberExpression" && node.object.property.name === "headers" && isRequestHolder(node.object.object);

/**
 * Request input in any framework's shape: isRequestInput, plus Hono's named reads and request headers.
 * @param {any} node
 */
export function isRequestValue(node) {
  node = unwrap(node);
  return isRequestInput(node) || isHonoValue(node) || isRequestHeader(node);
}
