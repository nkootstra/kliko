/**
 * Kliko's code rules (AGENTS.md, "Code rules") as an oxlint JS plugin, run by
 * `.oxlintrc.json` on every `packages/<pkg>/src` and `apps/<app>/src`.
 * `kliko/<id>` names each rule; the message says what to use instead.
 *
 * It reads the syntax tree: string contents and
 * comments never match, imports are checked by their specifier, and the globals
 * (`fetch`, `Promise`, `Date`, `Bun`, `Map`, ...) only count when they are not
 * shadowed by a local binding, including through `globalThis`, `self` or `window`.
 *
 * An exception is a trailing `// oxlint-disable-line kliko/<id> -- <reason>`
 * (AGENTS.md); `kliko/disable-reason` rejects a disable comment
 * without a `-- <reason>`; oxlint's `unicorn/no-abusive-eslint-disable` refuses
 * one that names no rule. The plugin API is alpha, so `oxlint` is pinned exactly.
 *
 * Plain erasable TypeScript only: the `lint` scripts run oxlint with `bun --bun`,
 * so Bun loads it (and Node's type stripping would too), with no build step.
 */
// oxlint exports no plugin types yet; the ESTree shapes used here are loose.
type Node = { readonly type: string; readonly [key: string]: any }
interface Context {
  readonly sourceCode: {
    readonly isGlobalReference: (node: Node) => boolean
    readonly scopeManager: { readonly scopes: ReadonlyArray<Node> }
    readonly getAllComments: () => ReadonlyArray<Node>
    readonly lines: ReadonlyArray<string>
  }
  readonly filename: string
  readonly report: (descriptor: { readonly node?: Node; readonly loc?: unknown; readonly message: string }) => void
}
type Visitor = Record<string, (node: Node) => void>

const rule = (message: string, create: (report: (node: Node) => void, context: Context) => Visitor) => ({
  meta: { type: "problem", docs: { description: message } },
  create: (context: Context) => create((node) => context.report({ node, message }), context)
})

/** The static name of a member's property: `a.b` and `a["b"]`, not `a[b]`. */
const propertyName = (member: Node): string | undefined =>
  !member.computed && member.property.type === "Identifier"
    ? member.property.name
    : member.computed && member.property.type === "Literal" && typeof member.property.value === "string"
    ? member.property.value
    : member.computed && member.property.type === "TemplateLiteral" && member.property.expressions.length === 0
    ? member.property.quasis[0].value.cooked
    : undefined

const isMember = (node: Node | undefined): node is Node =>
  node !== undefined && node !== null && node.type === "MemberExpression"

/**
 * Whether an identifier reads a global: a declared one (`Date`, `Promise`) or one
 * no scope declares (`fetch`, `Bun`), which the scope manager leaves unresolved.
 * Type positions are left to the rules that check types.
 */
const isGlobalReference = (context: Context, node: Node): boolean => {
  if (node.parent?.type === "TSTypeReference" || node.parent?.type === "TSQualifiedName") return false
  if (context.sourceCode.isGlobalReference(node)) return true
  const global = context.sourceCode.scopeManager.scopes[0]
  return global !== undefined && global.through.some((reference: Node) => reference.identifier === node)
}

const globalObjects = new Set(["globalThis", "self", "window"])

/**
 * The global a node names: an unshadowed identifier (`fetch`), or a static
 * member of an unshadowed `globalThis`, `self` or `window` (`globalThis.fetch`).
 */
const globalName = (context: Context, node: Node | undefined): string | undefined => {
  if (node === undefined || node === null) return undefined
  if (node.type === "ParenthesizedExpression") return globalName(context, node.expression)
  if (node.type === "Identifier") return isGlobalReference(context, node) ? node.name : undefined
  if (isMember(node)) {
    const object = globalName(context, node.object)
    return object !== undefined && globalObjects.has(object) ? propertyName(node) : undefined
  }
  return undefined
}

/** Reports every module specifier: import, export from, `import()`, `require()`. */
const specifiers = (report: (node: Node, source: string) => void): Visitor => {
  const check = (source: Node | undefined | null) => {
    if (source === undefined || source === null) return
    if (source.type === "Literal" && typeof source.value === "string") report(source, source.value)
    if (source.type === "TemplateLiteral" && source.expressions.length === 0) report(source, source.quasis[0].value.cooked)
  }
  return {
    ImportDeclaration: (node) => check(node.source),
    ExportNamedDeclaration: (node) => check(node.source),
    ExportAllDeclaration: (node) => check(node.source),
    ImportExpression: (node) => check(node.source),
    TSImportType: (node) => check(node.argument?.type === "TSLiteralType" ? node.argument.literal : node.source),
    TSExternalModuleReference: (node) => check(node.expression),
    CallExpression: (node) => {
      if (node.callee.type === "Identifier" && node.callee.name === "require") check(node.arguments[0])
    }
  }
}

const runtime = "application code must run on workerd"
const isBunModule = (source: string) =>
  source === "bun" || source.startsWith("bun:") || /^@effect\/platform-bun(\/|$)/.test(source)
// Node's builtin modules, written out: `node:module`'s list depends on the runtime
// (under Bun it also holds `bun` and `bun:*`).
const nodeBuiltins = new Set([
  "assert", "async_hooks", "buffer", "child_process", "cluster", "console", "constants", "crypto", "dgram",
  "diagnostics_channel", "dns", "domain", "events", "fs", "http", "http2", "https", "inspector", "module", "net",
  "os", "path", "perf_hooks", "process", "punycode", "querystring", "readline", "repl", "stream", "string_decoder",
  "sys", "timers", "tls", "trace_events", "tty", "url", "util", "v8", "vm", "wasi", "worker_threads", "zlib"
])
const isNodeModule = (source: string) =>
  source.startsWith("node:") || nodeBuiltins.has(source.split("/")[0] ?? "") ||
  /^@effect\/platform-node(-shared)?(\/|$)/.test(source)

const disableDirective = /^\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?(?=\s|$)/

const rules = {
  async: rule("use Effect.gen", (report) => {
    const asyncFunction = (node: Node) => {
      if (node.async) report(node)
    }
    return {
      FunctionDeclaration: asyncFunction,
      FunctionExpression: asyncFunction,
      ArrowFunctionExpression: asyncFunction,
      AwaitExpression: report,
      ForOfStatement: (node) => {
        if (node.await) report(node)
      }
    }
  }),

  "try-catch": rule("use typed errors and Effect.catchTag", (report) => ({ TryStatement: report })),

  fetch: rule("use HttpClient", (report, context) => ({
    Identifier: (node) => {
      if (globalName(context, node) === "fetch") report(node)
    },
    MemberExpression: (node) => {
      if (globalName(context, node) === "fetch") report(node)
    }
  })),

  promise: rule("no Promises outside the Worker boundary", (report, context) => ({
    Identifier: (node) => {
      if (globalName(context, node) === "Promise") report(node)
    },
    MemberExpression: (node) => {
      if (globalName(context, node) === "Promise" || propertyName(node) === "then") report(node)
    },
    TSTypeReference: (node) => {
      const name = node.typeName
      if (name.type === "Identifier" && (name.name === "Promise" || name.name === "PromiseLike")) report(node)
    }
  })),

  throw: rule("fail in the error channel", (report) => ({ ThrowStatement: report })),

  any: rule("no any", (report) => ({ TSAnyKeyword: report })),

  cast: rule("decode with Schema instead of casting", (report) => {
    const isConst = (type: Node) =>
      type.type === "TSTypeReference" && type.typeName.type === "Identifier" && type.typeName.name === "const"
    const cast = (node: Node) => {
      if (!isConst(node.typeAnnotation)) report(node)
    }
    return { TSAsExpression: cast, TSTypeAssertion: cast }
  }),

  "process-env": rule("read configuration through Config", (report) => {
    const isProcess = (node: Node) =>
      (node.type === "Identifier" && node.name === "process") || (isMember(node) && propertyName(node) === "process")
    return {
      MemberExpression: (node) => {
        if (propertyName(node) === "env" && isProcess(node.object)) report(node)
      },
      VariableDeclarator: (node) => {
        if (
          node.id.type === "ObjectPattern" && node.init && isProcess(node.init) &&
          node.id.properties.some((p: Node) =>
            p.type === "Property" &&
            ((p.key.type === "Identifier" && !p.computed && p.key.name === "env") || p.key.value === "env")
          )
        ) report(node)
      }
    }
  }),

  date: rule("use Clock / DateTime", (report, context) => ({
    NewExpression: (node) => {
      if (globalName(context, node.callee) === "Date") report(node)
    },
    CallExpression: (node) => {
      const callee = node.callee
      if (globalName(context, callee) === "Date") report(node)
      if (isMember(callee) && propertyName(callee) === "now" && globalName(context, callee.object) === "Date") {
        report(node)
      }
    }
  })),

  switch: rule("use Match", (report) => ({ SwitchStatement: report })),

  bun: rule(runtime, (report, context) => ({
    ...specifiers((node, source) => {
      if (isBunModule(source)) report(node)
    }),
    Identifier: (node) => {
      if (globalName(context, node) === "Bun") report(node)
    },
    MemberExpression: (node) => {
      if (globalName(context, node) === "Bun") report(node)
    }
  })),

  node: rule(runtime, (report) =>
    specifiers((node, source) => {
      if (isNodeModule(source)) report(node)
    })),

  "data-error": rule("typed errors use Schema.TaggedError", (report) => ({
    MemberExpression: (node) => {
      const name = propertyName(node)
      if ((name === "TaggedError" || name === "Error") && node.object.type === "Identifier" && node.object.name === "Data") {
        report(node)
      }
    },
    ImportSpecifier: (node) => {
      const name = node.imported.name ?? node.imported.value
      if ((name === "TaggedError" || name === "Error") && node.parent?.source?.value === "effect/Data") report(node)
    }
  })),

  "tag-compare": rule("use Match, $match, $is or catchTag", (report) => {
    const isTag = (node: Node) => isMember(node) && propertyName(node) === "_tag"
    return {
      BinaryExpression: (node) => {
        if (["===", "!==", "==", "!="].includes(node.operator) && (isTag(node.left) || isTag(node.right))) report(node)
      }
    }
  }),

  "mutable-collection": rule("use effect/Array, Record, HashMap or HashSet", (report, context) => ({
    NewExpression: (node) => {
      const name = globalName(context, node.callee)
      if (name === "Map" || name === "Set" || name === "WeakMap" || name === "WeakSet") report(node)
    }
  })),

  loop: rule("use effect/Array combinators or Effect.forEach", (report) => ({
    ForStatement: report,
    ForInStatement: report,
    ForOfStatement: report,
    WhileStatement: report,
    DoWhileStatement: report
  })),

  let: rule("bind once with const", (report) => ({
    VariableDeclaration: (node) => {
      if (node.kind === "let" || node.kind === "var") report(node)
    }
  })),

  "native-sort": rule("sort with Arr.sort and an Order", (report) => {
    const allowed = new Set(["Arr", "Array", "Chunk"])
    return {
      MemberExpression: (node) => {
        const name = propertyName(node)
        const sorter = node.object.type === "Identifier" && allowed.has(node.object.name)
        if ((name === "sort" && !sorter) || name === "toSorted" || name === "localeCompare") report(node)
      }
    }
  }),

  // Name-based: a body read on a value called response, res or r
  // (`response.json`, `this.response.text`).
  "unbounded-body": rule(
    "read upstream bodies with Upstream.readText/readJson (a size cap), or a streamed read with its own cap",
    (report) => {
      const named = (node: Node) =>
        node.type === "Identifier" ? node.name : isMember(node) ? propertyName(node) : undefined
      return {
        MemberExpression: (node) => {
          const name = propertyName(node)
          if (
            (name === "text" || name === "json" || name === "arrayBuffer") &&
            /^(response|res|r)$/.test(named(node.object) ?? "")
          ) report(node)
        }
      }
    }
  ),

  "die-message": rule("fail with a typed error, or die with an Error built for it", (report) => ({
    CallExpression: (node) => {
      const callee = node.callee
      const message = node.arguments[0]
      if (
        isMember(callee) && propertyName(callee) === "die" && callee.object.type === "Identifier" &&
        callee.object.name === "Effect" && message !== undefined &&
        (message.type === "TemplateLiteral" || (message.type === "Literal" && typeof message.value === "string"))
      ) report(node)
    }
  })),

  // `Effect.fail("…")`: an error that is only text has no tag to catch and no fields to read.
  "string-error": rule("fail with a Schema.TaggedError, never a string", (report) => {
    const isText = (node: Node | undefined): boolean =>
      node !== undefined && node !== null &&
      ((node.type === "Literal" && typeof node.value === "string") || node.type === "TemplateLiteral" ||
        ((node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "ParenthesizedExpression") &&
          isText(node.expression)))
    return {
      CallExpression: (node) => {
        const callee = node.callee
        if (
          isMember(callee) && propertyName(callee) === "fail" && callee.object.type === "Identifier" &&
          callee.object.name === "Effect" && isText(node.arguments[0])
        ) report(node)
      }
    }
  }),

  // `x[2] ?? ""`: a numeric index defaulted with a string. Its usual source is a regex group the pattern always
  // captures, papered over when `noUncheckedIndexedAccess` asks about it, but any array read this way is
  // reported (a split, a tuple). Destructure and check it, or read it as an `Option`. Not reported:
  // `exec(text)?.[1] ?? ""` (no match at all reads as empty is a choice), a destructuring default
  // (`[, a = ""] = match`), or a non-string default.
  "regex-index-default": rule("never default a numeric index with a string (x[1] ?? \"\"): destructure and check it, or read it as an Option", (report) => ({
    LogicalExpression: (node) => {
      const left = node.left
      if (
        node.operator === "??" && isMember(left) && left.computed &&
        left.property.type === "Literal" && typeof left.property.value === "number" &&
        node.right.type === "Literal" && typeof node.right.value === "string"
      ) report(node)
    }
  })),

  // `JSON.parse`/`JSON.stringify`: read and write JSON through a Schema (`Schema.fromJsonString`),
  // which types the value and fails in the error channel. A package's `Testing.ts` (the in-memory
  // upstream that writes fake answers) may use them.
  json: rule("read and write JSON with Schema.fromJsonString", (report, context) => {
    const testing = /(^|[\\/])Testing\.ts$/.test(context.filename)
    return {
      MemberExpression: (node) => {
        const name = propertyName(node)
        if (
          !testing && (name === "parse" || name === "stringify") && globalName(context, node.object) === "JSON"
        ) report(node)
      }
    }
  }),

  // `PlainDate.PlainDate.make("…")` throws on a malformed day. Build dates with `PlainDate.fromParts`
  // (an `Option`), `firstOfYear`/`lastOfYear`, `addDays` or a Schema decode. A package's `Testing.ts`
  // (fixed fake dates) may use it.
  "brand-make": rule("build a PlainDate with fromParts, firstOfYear, lastOfYear or addDays, never PlainDate.make", (report, context) => {
    const testing = /(^|[\\/])Testing\.ts$/.test(context.filename)
    return {
      CallExpression: (node) => {
        const callee = node.callee
        if (
          !testing && isMember(callee) && propertyName(callee) === "make" && isMember(callee.object) &&
          propertyName(callee.object) === "PlainDate"
        ) report(node)
      }
    }
  }),

  "non-null": rule("narrow with Option, a guard or a Schema, never a non-null assertion", (report) => ({
    TSNonNullExpression: report
  })),

  // A `_tag` written by hand as a string, in a type (`_tag: "A"`), an object
  // literal (`{ _tag: "A" }`) or a class field (`readonly _tag = "A"`): the union and its constructors belong to
  // `Data.TaggedEnum` or `Schema.TaggedUnion`. A Schema field (`_tag: Schema.tag("A")`) is not one.
  "hand-union": rule("model tagged unions with Data.TaggedEnum or Schema.TaggedUnion", (report) => {
    const isTag = (node: Node) =>
      !node.computed &&
      ((node.key.type === "Identifier" && node.key.name === "_tag") || (node.key.type === "Literal" && node.key.value === "_tag"))
    // `"A" as const` and `"A" satisfies Tag` are still a string written by hand.
    const isText = (node: Node | undefined | null): boolean =>
      node !== undefined && node !== null &&
      ((node.type === "Literal" && typeof node.value === "string") || node.type === "TemplateLiteral" ||
        ((node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "ParenthesizedExpression") &&
          isText(node.expression)))
    return {
      PropertyDefinition: (node) => {
        if (isTag(node) && isText(node.value)) report(node)
      },
      TSPropertySignature: (node) => {
        const type = node.typeAnnotation?.typeAnnotation
        if (isTag(node) && type?.type === "TSLiteralType" && isText(type.literal)) report(node)
      },
      Property: (node) => {
        if (node.parent?.type === "ObjectExpression" && isTag(node) && isText(node.value)) report(node)
      }
    }
  }),

  // A disable that names this rule would silence its own report, so that one is
  // reported on the file's first line (its last, when the comment is on the first).
  "disable-reason": {
    meta: { type: "problem", docs: { description: "an oxlint disable comment names its rules and a reason" } },
    create: (context: Context) => ({
      Program: () => {
        context.sourceCode.getAllComments().forEach((comment) => {
          const text: string = comment.value
          if (!disableDirective.test(text)) return
          const [named = "", ...reason] = text.replace(disableDirective, "").split(/\s--\s/)
          if (/(^|[\s,])kliko\/disable-reason([\s,]|$)/.test(named)) {
            const line = comment.loc.start.line === 1 ? context.sourceCode.lines.length : 1
            context.report({
              loc: { start: { line, column: 0 }, end: { line, column: 0 } },
              message: `kliko/disable-reason cannot be disabled (line ${comment.loc.start.line})`
            })
          }
          const message = named.trim().length === 0
            ? "name the kliko/<rule> being disabled, then give a reason: `-- <reason>`"
            : reason.join(" -- ").trim().length === 0
            ? "give the reason for this exception: `-- <reason>`"
            : undefined
          if (message !== undefined) context.report({ loc: comment.loc, message })
        })
      }
    })
  }
}

export default { meta: { name: "kliko" }, rules }
