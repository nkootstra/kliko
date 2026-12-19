/**
 * The wire: the registry's fixed host and the address's own paths, no
 * redirects followed, no tracing of address URLs; the result page's redirect
 * as the only "unknown"; files read strictly (a changed format is an error,
 * never fewer days); and failures typed, retried only when asking again can
 * help, and never carrying the address or the body.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { ICalendar, Registry, Retry, Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted } from "./helpers.ts"

const [borsele] = Registry.entries
const collector = Effect.map(Effect.service(ICalendar), (api) => toCollector(borsele, api))

const schedules = (addressId: string) =>
  Effect.flatMap(collector, (c) =>
    c.schedules({
      addressId: Address.AddressId.make(addressId),
      from: PlainDate.PlainDate.make("2026-12-14"),
      to: PlainDate.PlainDate.make("2027-12-31")
    }))

/** The calendar's outcome as text, and what was sent. */
const outcome = (replies: ReadonlyArray<Reply>, policy: Retry.Policy = Retry.noRetries, addressId = "0000ZZ:1::") =>
  Effect.gen(function*() {
    const { layer, seen } = yield* scripted(replies, policy)
    const result = yield* schedules(addressId).pipe(
      Effect.map((list) => `days: ${list.reduce((n, s) => n + s.dates.length, 0)}`),
      Effect.catchTag("CollectorUnavailable", (e) =>
        Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail} ${JSON.stringify(e)}`)),
      Effect.provide(layer)
    )
    return { result, seen: yield* seen }
  })

/** The address lookup's outcome as text. */
const lookup = (replies: ReadonlyArray<Reply>, input: Address.AddressInput = { postCode: "0000ZZ", houseNumber: 1 }) =>
  Effect.gen(function*() {
    const { layer, seen } = yield* scripted(replies)
    const result = yield* Effect.flatMap(Effect.orDie(Address.toQuery(input)), (query) =>
      Effect.flatMap(collector, (c) => c.findAddresses(query))).pipe(
        Effect.map(([found]) => `found ${found.id}`),
        Effect.catchTags({
          AddressNotFound: () => Effect.succeed("not found"),
          CollectorUnavailable: (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail}`)
        }),
        Effect.provide(layer)
      )
    return { result, seen: yield* seen }
  })

const site = { fake: Testing.defaultSite }
const page = (years: ReadonlyArray<string>, house = "1") => ({ text: Testing.page("0000ZZ", house, years) })
const ics = (year: string, list: ReadonlyArray<Testing.FakeEntry>) => ({ text: Testing.render(year, list) })

describe("requests", () => {
  it.effect("go to Borsele's host: the result page, then one file per year the page links, with the SDK's user agent, no redirects and no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([site])
      assert.isTrue(result.startsWith("days: "), result)
      const expected = (url: string) => ({
        url,
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-icalendar/0.1.0 (+https://github.com/nkootstra/kliko)"
      })
      assert.deepStrictEqual(seen, [
        expected("https://afvalkalender.borsele.nl/afval/afvalkalender/0000ZZ/1"),
        expected("https://afvalkalender.borsele.nl/afval/afvalkalender/2026/0000ZZ-1.ics"),
        expected("https://afvalkalender.borsele.nl/afval/afvalkalender/2027/0000ZZ-1.ics")
      ])
    }))

  it.effect("an id from before the SDK took additions (three parts, kept in the cache for up to 30 days) still answers, as the same address", () =>
    Effect.gen(function*() {
      const legacy = yield* outcome([site], Retry.noRetries, "0000ZZ:1:")
      const current = yield* outcome([site], Retry.noRetries, "0000ZZ:1::")
      assert.isTrue(legacy.result.startsWith("days: "), legacy.result)
      assert.strictEqual(legacy.result, current.result)
      assert.deepStrictEqual(legacy.seen, current.seen)
      const lettered = yield* outcome([site], Retry.noRetries, "0000ZZ:2:A")
      assert.include(lettered.seen[0]?.url ?? "", "/0000ZZ/2A")
    }))

  it.effect("write the letter after the number, as the site's own links do", () =>
    Effect.gen(function*() {
      const { seen } = yield* outcome([site], Retry.noRetries, "0000ZZ:2:A:")
      assert.deepStrictEqual(seen.map((s) => s.url.replace("https://afvalkalender.borsele.nl", "")), [
        "/afval/afvalkalender/0000ZZ/2A",
        "/afval/afvalkalender/2026/0000ZZ-2A.ics",
        "/afval/afvalkalender/2027/0000ZZ-2A.ics"
      ])
    }))

  it.effect("never ask for a year the page does not link: an unpublished year's file is an empty calendar, not 'no pickups'", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([page(["2026"]), site])
      assert.isTrue(result.startsWith("days: "), result)
      assert.deepStrictEqual(seen.map((s) => s.url.replace(/^.*\/afvalkalender\//, "")), ["0000ZZ/1", "2026/0000ZZ-1.ics"])
    }))

  it.effect("refuse an address id the SDK did not build, without asking", () =>
    Effect.gen(function*() {
      for (const id of ["0000ZZ:1", "0000ZZ:1:a", "0000ZZ:1:AB", "0000ZZ:4:A:2:1", "0000ZZ:1:a:", "0000ZZ:1::a", "../0000ZZ:1::"]) {
        const { layer, seen } = yield* scripted([site])
        const exit = yield* Effect.exit(schedules(id).pipe(Effect.provide(layer)))
        assert.isTrue(exit._tag === "Failure", id)
        assert.deepStrictEqual(yield* seen, [])
      }
    }))
})

describe("the result page, kept for a moment", () => {
  /** A lookup, then the calendar for what it found, in one layer (one isolate): the paths sent, past the site's prefix. */
  const lookupThenCalendar = (replies: ReadonlyArray<Reply>, between: Effect.Effect<void> = Effect.void) =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted(replies)
      const outcomes = yield* Effect.gen(function*() {
        const c = yield* collector
        const [found] = yield* Effect.flatMap(Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 1 })), c.findAddresses)
        yield* between
        const days = yield* Effect.exit(c.schedules({
          addressId: found.id,
          from: PlainDate.PlainDate.make("2026-12-14"),
          to: PlainDate.PlainDate.make("2027-12-31")
        }))
        return days._tag
      }).pipe(Effect.provide(layer))
      return { outcome: outcomes, paths: (yield* seen).map((s) => s.url.replace(/^.*\/afvalkalender\//, "")) }
    })

  it.effect("a lookup's page is the calendar's: a cold question asks for it once", () =>
    Effect.gen(function*() {
      const { outcome, paths } = yield* lookupThenCalendar([site])
      assert.strictEqual(outcome, "Success")
      assert.deepStrictEqual(paths, ["0000ZZ/1", "2026/0000ZZ-1.ics", "2027/0000ZZ-1.ics"])
    }))

  it.effect("after 30 seconds the calendar asks for the page again", () =>
    Effect.gen(function*() {
      const { paths } = yield* lookupThenCalendar([site], TestClock.adjust("31 seconds"))
      assert.deepStrictEqual(paths, ["0000ZZ/1", "0000ZZ/1", "2026/0000ZZ-1.ics", "2027/0000ZZ-1.ics"])
    }))

  it.effect("a lookup always asks: a page kept from an earlier lookup is never its answer", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([site])
      yield* Effect.gen(function*() {
        const c = yield* collector
        const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 1 }))
        yield* c.findAddresses(query)
        yield* c.findAddresses(query)
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual((yield* seen).map((s) => s.url.replace(/^.*\/afvalkalender\//, "")), ["0000ZZ/1", "0000ZZ/1"])
    }))

  it.effect("a failure is never kept: the next calendar asks the site again", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([{ text: "", status: 503 }, site])
      const outcomes = yield* Effect.gen(function*() {
        const ask = schedules("0000ZZ:1::")
        return [(yield* Effect.exit(ask))._tag, (yield* Effect.exit(ask))._tag]
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(outcomes, ["Failure", "Success"])
      assert.deepStrictEqual((yield* seen).map((s) => s.url.replace(/^.*\/afvalkalender\//, "")), [
        "0000ZZ/1",
        "0000ZZ/1",
        "2026/0000ZZ-1.ics",
        "2027/0000ZZ-1.ics"
      ])
    }))
})

describe("the result page", () => {
  it.effect("a 200 that links the address's files is a known address; the site's redirect is an unknown one", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* lookup([page(["2026", "2027"])])).result, "found 0000ZZ:1::")
      const unknown = { text: "Found", status: 302, headers: { location: "/afval/afvalkalender/0000ZZ/1?module=GemeenteGarbage&command=Default" } }
      assert.strictEqual((yield* lookup([unknown])).result, "not found")
    }))

  it.effect.each([
    ["any other redirect", { text: "", status: 302, headers: { location: "https://elsewhere.example/" } }, "unavailable(lasting): address: HTTP 302"],
    ["a moved page", { text: "", status: 301, headers: { location: "/afval/afvalkalender/0000ZZ/1?command=Default" } }, "unavailable(lasting): address: HTTP 301"],
    ["a redirect elsewhere whose URL carries the same text", { text: "", status: 302, headers: { location: "/onderhoud?next=/afval/afvalkalender/0000ZZ/1&command=Default" } }, "unavailable(lasting): address: HTTP 302"],
    ["a redirect to another host with the same path", { text: "", status: 302, headers: { location: "https://login.example/afval/afvalkalender/0000ZZ/1?command=Default" } }, "unavailable(lasting): address: HTTP 302"],
    ["a redirect to another address's page", { text: "", status: 302, headers: { location: "/afval/afvalkalender/0000ZZ/2?command=Default" } }, "unavailable(lasting): address: HTTP 302"],
    ["a redirect where only another parameter says Default", { text: "", status: 302, headers: { location: "/afval/afvalkalender/0000ZZ/1?module=Default" } }, "unavailable(lasting): address: HTTP 302"],
    ["a 404", { text: "Not Found", status: 404 }, "unavailable(lasting): address: HTTP 404"],
    ["a 500", { text: "", status: 500 }, "unavailable(transient): address: HTTP 500"],
    ["a 200 without any calendar file (a changed page, a maintenance page)", { text: "<html>Onderhoud</html>" }, "unavailable(lasting): address: unreadable response"],
    ["a 200 that links another address's files", { text: Testing.page("0000ZZ", "12", ["2027"]) }, "unavailable(lasting): address: unreadable response"]
  ] as const)("%s is never 'not found' or 'found'", ([, reply, expected]) =>
    Effect.gen(function*() {
      assert.strictEqual((yield* lookup([reply])).result, expected)
    }))

  it.effect("a page that no longer knows an address it once did is an error, never 'no pickups'", () =>
    Effect.gen(function*() {
      const unknown = { text: "Found", status: 302, headers: { location: "/afval/afvalkalender/0000ZZ/1?module=GemeenteGarbage&command=Default" } }
      const { result } = yield* outcome([unknown])
      assert.isTrue(result.startsWith("unavailable(lasting): calendar: unreadable response"), result)
      assert.include(result, "\"reason\":\"addressGone\"")
    }))
})

describe("calendar files", () => {
  it.effect("an empty file for a year the page links is an error, never 'no pickups' (the site sends the same file for unknown addresses)", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([page(["2027"]), ics("2027", [])])
      assert.isTrue(result.startsWith("unavailable(lasting): calendar: unreadable response"), result)
    }))

  it.effect.each([
    ["a file holding another year's days", ics("2027", [{ date: "2026-12-21", summary: "Grijze container" }])],
    ["a file with a day of the year after", ics("2027", [{ date: "2028-01-03", summary: "Grijze container" }])],
    ["an event without a name", { text: "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20270111\r\nEND:VEVENT\r\nEND:VCALENDAR" }],
    ["HTML", { text: "<html>onderhoud</html>" }],
    ["a recurring event", { text: "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20270111\r\nSUMMARY:Grijze container\r\nRRULE:FREQ=WEEKLY\r\nEND:VEVENT\r\nEND:VCALENDAR" }]
  ] as const)("%s is an error, never a calendar", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([page(["2027"]), reply])
      assert.isTrue(result.startsWith("unavailable(lasting): calendar: unreadable response"), result)
    }))

  it.effect("Borsele refuses a day of another year even when that year's own file lists it too (the owner's condition)", () =>
    Effect.gen(function*() {
      const day = { date: "2027-01-05", summary: "Papierinzameling" }
      const { result } = yield* outcome([page(["2026", "2027"]), ics("2026", [{ date: "2026-12-21", summary: "Grijze container" }, day]), ics("2027", [day])])
      assert.isTrue(result.startsWith("unavailable(lasting): calendar: unreadable response"), result)
    }))

  it.effect.each([
    ["a redirect, which is never followed", { text: "", status: 302, headers: { location: "https://afvalkalender.borsele.nl/" } }, "unavailable(lasting): calendar: HTTP 302"],
    ["a 404", { text: "Not Found", status: 404 }, "unavailable(lasting): calendar: HTTP 404"],
    ["a 503", { text: "", status: 503 }, "unavailable(transient): calendar: HTTP 503"]
  ] as const)("%s is never 'no pickups'", ([, reply, expected]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([page(["2027"]), reply])
      assert.isTrue(result.startsWith(expected), result)
    }))

  it.effect("a result page is read up to 512 KiB and refused past it, never read on", () =>
    Effect.gen(function*() {
      const padded = (size: number) => {
        const text = Testing.page("0000ZZ", "1", ["2027"])
        return { text: `${text}<!--${"x".repeat(size - text.length - 7)}-->` }
      }
      const cap = 512 * 1024
      const within = yield* outcome([padded(cap), ics("2027", [{ date: "2027-01-11", summary: "Grijze container" }])])
      assert.strictEqual(within.result, "days: 1")
      const over = yield* outcome([padded(cap + 1)])
      assert.isTrue(over.result.startsWith("unavailable(lasting): calendar: unreadable response"), over.result)
      assert.strictEqual(over.seen.length, 1)
    }))

  it.effect("a file larger than the cap is refused, not read on", () =>
    Effect.gen(function*() {
      const huge = ics("2027", Array.from({ length: 4000 }, () => ({ date: "2027-01-11", summary: "Grijze container" })))
      const { result } = yield* outcome([page(["2027"]), huge])
      assert.isTrue(result.startsWith("unavailable(lasting): calendar: unreadable response"), result)
    }))
})

describe("failures", () => {
  it.effect("are retried when asking again can help: 429, 5xx and network errors", () =>
    Effect.gen(function*() {
      const fiber = yield* outcome(
        [{ text: "", status: 429, headers: { "retry-after": "1" } }, { text: "", status: 503 }, { transportError: true }, site],
        Retry.defaultPolicy
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result, seen } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("days: "), result)
      assert.strictEqual(seen.length, 6)
    }))

  it.effect("are not retried when the site asks for a longer wait than a request can take, or when the answer is final", () =>
    Effect.gen(function*() {
      const long = yield* outcome([{ text: "", status: 429, headers: { "retry-after": "60" } }], Retry.defaultPolicy)
      assert.isTrue(long.result.startsWith("unavailable(transient): calendar: HTTP 429"), long.result)
      assert.strictEqual(long.seen.length, 1)
      const refused = yield* outcome([{ text: "Forbidden", status: 403 }], Retry.defaultPolicy)
      assert.strictEqual(refused.seen.length, 1)
      const unreadable = yield* outcome([page(["2027"]), { text: "<html>" }], Retry.defaultPolicy)
      assert.strictEqual(unreadable.seen.length, 2)
    }))

  it.effect("time out as a transient failure", () =>
    Effect.gen(function*() {
      const fiber = yield* outcome([{ hang: true }]).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("unavailable(transient): calendar: timeout"), result)
    }))

  it.effect.each([
    ["a network failure", [{ transportError: true }]],
    ["an HTTP error", [{ text: "0000ZZ 1 Teststraat is not allowed", status: 403 }]],
    ["an unreadable page", [{ text: "<html>0000ZZ-1 Teststraat</html>" }]],
    ["an unreadable file", [page(["2027"]), { text: "BEGIN:VCALENDAR\r\nLOCATION:Teststraat 1, 0000ZZ\r\nRRULE:x" }]]
  ] as const)("%s keeps neither the address nor the body", ([, replies]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome(replies)
      assert.notInclude(result, "0000ZZ")
      assert.notInclude(result, "Teststraat")
    }))
})
