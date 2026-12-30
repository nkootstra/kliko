/**
 * The live test's "not found" confirmation, offline: it asks each site's own address form, never the result
 * page at the path the SDK builds, so a unit the SDK spells wrong cannot be confirmed by the same spelling.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import { Page, Registry } from "../src/index.ts"
import { controlProblems, formAnswer, FORMS, formKnows, NOT_FOUND_TEXT, samePage } from "./siteForm.ts"

interface Asked {
  readonly method: string
  readonly url: string
  readonly body: string
}

type Answer = { readonly status: number; readonly location?: string; readonly text?: string }

/** `formKnows` over a client that answers `answers[n]` to the n-th request, recording each request. */
const ask = (collector: string, address: Parameters<typeof formKnows>[1], answers: ReadonlyArray<Answer>) =>
  Effect.gen(function*() {
    const asked = yield* Ref.make<ReadonlyArray<Asked>>([])
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest, url) =>
      Effect.gen(function*() {
        const body = request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : ""
        const all = yield* Ref.updateAndGet(asked, (list) => [...list, { method: request.method, url: url.toString(), body }])
        const answer = answers[all.length - 1] ?? { status: 500 }
        const headers: Record<string, string> = answer.location === undefined ? {} : { location: answer.location }
        return HttpClientResponse.fromWeb(request, new Response(answer.text ?? "", { status: answer.status, headers }))
      }))
    const form = FORMS[collector]
    if (form === undefined) return assert.fail(`no form for ${collector}`)
    const known = yield* formKnows(form, address).pipe(
      Effect.map((k) => (k ? "known" : "unknown")),
      Effect.catchTag("FormError", (e) => Effect.succeed(`error: ${e.reason}`)),
      Effect.provideService(HttpClient.HttpClient, client)
    )
    return { known, asked: yield* Ref.get(asked) }
  })

const sourceOf = (id: string) =>
  Option.getOrThrow(Option.flatMap(Arr.findFirst(Registry.entries, (e) => e.id === id), (e) => Option.fromNullishOr(e.source)))

const unit = { postCode: "0040ZZ", houseNumber: 12, houseLetter: "A", addition: "3" }

describe("the not-found confirmation asks the site's own form, never the SDK's page path", () => {
  it.effect.each(["borsele", "goes"])("%s: one POST to the site's root with the unit typed as a resident types it", (collector) =>
    Effect.gen(function*() {
      const { known, asked } = yield* ask(collector, unit, [{ status: 200, text: `<li>${NOT_FOUND_TEXT}.</li>` }])
      assert.strictEqual(known, "unknown")
      assert.strictEqual(asked.length, 1)
      const [first] = asked
      assert.strictEqual(first?.method, "POST")
      assert.strictEqual(first?.url, `${FORMS[collector]?.host}/`)
      const body = new URLSearchParams(first?.body ?? "")
      assert.strictEqual(body.get("postal_code"), "0040ZZ")
      assert.strictEqual(body.get("house_number"), "12A 3")
      // The SDK's own path and house spelling for this unit appear nowhere in what the oracle sent.
      const sdkPath = Page.pagePath(sourceOf(collector), { postCode: "0040ZZ", houseNumber: "12", houseLetter: "A", addition: "3" })
      assert.notInclude(first?.url ?? "", sdkPath)
      assert.notInclude(first?.body ?? "", encodeURIComponent(Page.house({ postCode: "0040ZZ", houseNumber: "12", houseLetter: "A", addition: "3" })))
    }))

  it.effect("a redirect to a page that answers 200 is known; the page is followed on the site's host only", () =>
    Effect.gen(function*() {
      const known = yield* ask("goes", unit, [{ status: 302, location: "/elsewhere.html" }, { status: 200, text: "<h1>Afvalkalender</h1>" }])
      assert.strictEqual(known.known, "known")
      assert.deepStrictEqual(Arr.map(known.asked, (a) => a.method), ["POST", "GET"])
      assert.strictEqual(known.asked[1]?.url, "https://afvalkalender.goes.nl/elsewhere.html")
      const off = yield* ask("goes", unit, [{ status: 302, location: "https://example.org/x.html" }])
      assert.strictEqual(off.known, "error: form redirects off the site")
      assert.strictEqual(off.asked.length, 1)
    }))

  it.effect("each site's own unknown redirect is unknown, and is not followed", () =>
    Effect.gen(function*() {
      const goes = yield* ask("goes", unit, [{ status: 302, location: "/?errorGarbageAddress=true" }])
      assert.deepStrictEqual([goes.known, goes.asked.length], ["unknown", 1])
      const borsele = yield* ask("borsele", { postCode: "0040ZZ", houseNumber: 12 }, [{ status: 302, location: "/afval/afvalkalender/0040ZZ/12?command=Default" }])
      assert.deepStrictEqual([borsele.known, borsele.asked.length], ["unknown", 1])
    }))

  it.effect("anything else fails rather than guess: a form page without its error, a server error, a page that fails", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* ask("goes", unit, [{ status: 200, text: "<form></form>" }])).known, "error: form 200 without its not-found error")
      assert.strictEqual((yield* ask("goes", unit, [{ status: 503 }])).known, "error: form HTTP 503")
      assert.strictEqual((yield* ask("goes", unit, [{ status: 302, location: "/a.html" }, { status: 404 }])).known, "error: form's page HTTP 404")
    }))

  it.effect("a plain address is typed as its number alone", () =>
    Effect.gen(function*() {
      const { asked } = yield* ask("borsele", { postCode: "0040ZZ", houseNumber: 7 }, [{ status: 200, text: NOT_FOUND_TEXT }])
      assert.strictEqual(new URLSearchParams(asked[0]?.body ?? "").get("house_number"), "7")
    }))
})

describe("the run's control: the form must know one home Kliko found", () => {
  it("passes when it does, or when no home was found to ask; fails when it does not, or the form fails", () => {
    assert.deepStrictEqual(controlProblems("known"), [])
    assert.deepStrictEqual(controlProblems("none found"), [])
    assert.deepStrictEqual(controlProblems("unknown"), ["the site's own form does not know a home Kliko found (unknown)"])
    assert.strictEqual(controlProblems("error: form HTTP 503").length, 1)
  })
})

describe("a unit Kliko found: the form must send the resident to the page the oracle reads", () => {
  const page = (path: string) => ({ unknown: false, page: new URL(path, "https://afvalkalender.goes.nl") }) as const

  it("is the same page only for exactly the oracle's path", () => {
    assert.isTrue(samePage(page("/0040ZZ-12A-3.html"), "/0040ZZ-12A-3.html"))
    // Another unit, or the bare number's page, is not the same page.
    assert.isFalse(samePage(page("/0040ZZ-12A.html"), "/0040ZZ-12A-3.html"))
    assert.isFalse(samePage(page("/0040ZZ-12A-4.html"), "/0040ZZ-12A-3.html"))
    assert.isFalse(samePage({ unknown: true }, "/0040ZZ-12A-3.html"))
  })

  it.effect("reads the form's redirect without following it", () =>
    Effect.gen(function*() {
      const asked = yield* Ref.make(0)
      const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
        Effect.as(Ref.update(asked, (n) => n + 1), HttpClientResponse.fromWeb(request, new Response("", { status: 302, headers: { location: "/0040ZZ-12A-3.html" } }))))
      const goes = FORMS["goes"]
      if (goes === undefined) return assert.fail("no Goes form")
      const answer = yield* formAnswer(goes, unit).pipe(Effect.provideService(HttpClient.HttpClient, client))
      assert.isTrue(samePage(answer, "/0040ZZ-12A-3.html"))
      assert.strictEqual(yield* Ref.get(asked), 1)
    }))
})

/**
 * The live test is skipped offline, so its wiring of these checks is pinned in its source: deleting the control's
 * assertion or the same-page check (or commenting either out) fails here, not only on a night a site changes.
 */
describe("the live test wires the form checks in", () => {
  /** The live test's two files: its assertions (`live.test.ts`) and its sampling (`liveClassify.ts`). */
  const sources = { "live.test.ts": "", "liveClassify.ts": "" }
  for (const file of ["live.test.ts", "liveClassify.ts"] as const) sources[file] = readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), "utf8")
  /** A top-level `const name = …` (or `export const`) declaration's text, up to the next top-level line, without comment lines. */
  const declaration = (name: string, file: keyof typeof sources = "live.test.ts"): string => {
    const source = sources[file]
    const start = Math.max(source.indexOf(`\nconst ${name} = `), source.indexOf(`\nexport const ${name} = `))
    assert.isAtLeast(start, 0, `${file} declares ${name}`)
    const rest = source.slice(start + 1)
    const end = rest.search(/\n(?:const|describe|export|interface|type|class|\/\*\*) /)
    return (end < 0 ? rest : rest.slice(0, end)).split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n")
  }

  it("strict and unitGuards both assert the control", () => {
    for (const name of ["strict", "unitGuards"]) {
      assert.match(declaration(name), /assert\.deepStrictEqual\(Arr\.flatMap\(tally\.formControl, \(c\) => controlProblems\(c\)\), \[\]/, name)
    }
  })

  it("sample computes the control by asking the form about a home Kliko found, never a fixed value", () => {
    assert.match(declaration("sample", "liveClassify.ts"), /const control: Control = found === undefined[\s\S]*?: yield\* formKnows\(form, found\.input\)\.pipe\(/)
    assert.match(declaration("sample", "liveClassify.ts"), /formControl: \[control\]/)
  })

  it("classify checks every found unit with a letter or addition against the oracle's own page", () => {
    assert.match(
      declaration("classify", "liveClassify.ts"),
      /if \(sampled\.hasSuffix\) \{[\s\S]*?if \(!samePage\(answer, site\.page\(postCode, house\)\)\) return "failed:/
    )
  })

  it("classify also checks that the form's page is the page Kliko reads (the SDK's own path for the unit)", () => {
    assert.match(
      declaration("classify", "liveClassify.ts"),
      /if \(sampled\.hasSuffix\) \{[\s\S]*?if \(source === null \|\| !samePage\(answer, Page\.pagePath\(source, key\)\)\) return "failed:/
    )
  })
})
