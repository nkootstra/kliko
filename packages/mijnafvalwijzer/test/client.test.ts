/**
 * The SDK and its collectors over the in-memory site: what a person sees for
 * an address, with letters and additions, and across the turn of the year.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, type AddressRegister, Municipality, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as TestClock from "effect/testing/TestClock"
import { collectors, MijnAfvalwijzer, PAGE_TTL, Registry, Retry, toCollector } from "../src/index.ts"
import { type Reply, scripted, testPage } from "./helpers.ts"

const cure = Arr.headNonEmpty(Registry.entries)
const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (path: string) => Address.AddressId.make(path)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })

describe("findAddresses", () => {
  it.effect("finds the address the site knows, as typed, with its street and town", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(cure)
      const [address] = yield* api.findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(address, {
        id: id("/nl/0000ZZ/1/"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest())))

  it.effect("a page whose heading names no town gives the address with a blank town, never a guessed one", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(cure)
      const [address] = yield* api.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 7 }))
      assert.strictEqual(address.city, "")
      assert.strictEqual(address.street, "Teststraat")
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest({
      "/nl/0000ZZ/7/": { street: "Teststraat", town: "", entries: [{ date: "2027-01-07", code: "restafval", label: "Restafval" }] }
    }))))

  it.effect("a page whose heading names no town and that has no calendar is unavailable, never 'no kerbside pickups'", () =>
    Effect.gen(function*() {
      const collector = toCollector(cure, (yield* MijnAfvalwijzer).forEntry(cure), (yield* MijnAfvalwijzer).register)
      const outcome = yield* collector.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 7 })).pipe(
        Effect.map(() => "found"),
        Effect.catchTags({
          AddressNotFound: (e) => Effect.succeed(e._tag),
          CollectorUnavailable: (e) => Effect.succeed(e._tag)
        })
      )
      assert.strictEqual(outcome, "CollectorUnavailable")
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest({ "/nl/0000ZZ/7/": { street: "Teststraat", town: "", entries: [] } }))))

  it.effect("asks for exactly the letter typed, and never drops it to find a calendar", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(cure)
      const [lettered] = yield* api.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.strictEqual(lettered.id, "/nl/0000ZZ/2/A")
      assert.strictEqual(lettered.houseLetter, "A")
      // Only 2A exists: the bare number and another letter are unknown.
      const bare = yield* Effect.flip(api.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2 })))
      const other = yield* Effect.flip(api.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "B" })))
      assert.strictEqual(bare._tag, "AddressNotFound")
      assert.strictEqual(other._tag, "AddressNotFound")
      // And 1 exists, but 1-2 does not.
      const unit = yield* Effect.flip(api.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1, addition: "2" })))
      assert.strictEqual(unit._tag, "AddressNotFound")
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest())))

  it.effect("writes a letter with an addition as the site does: A-2", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([{ page: testPage, path: "/nl/0000ZZ/5/A-2" }])
      yield* Effect.gen(function*() {
        const api = (yield* MijnAfvalwijzer).forEntry(cure)
        const [address] = yield* api.findAddresses(
          yield* query({ postCode: "0000ZZ", houseNumber: 5, houseLetter: "A", addition: "2" })
        )
        assert.strictEqual(address.addition, "2")
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(Arr.map(yield* seen, (s) => s.url), ["https://www.mijnafvalwijzer.nl/nl/0000ZZ/5/A-2"])
    }))

  const unknown = { text: "", status: 302, headers: { location: "https://www.mijnafvalwijzer.nl/error" } }
  const urlsFor = (replies: ReadonlyArray<Reply>, input: Address.AddressInput, register?: AddressRegister.Interface) =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted(replies, Retry.noRetries, register)
      const outcome = yield* Effect.gen(function*() {
        const collector = toCollector(cure, (yield* MijnAfvalwijzer).forEntry(cure), (yield* MijnAfvalwijzer).register)
        return yield* collector.findAddresses(yield* query(input)).pipe(
          Effect.map(([address]) => `found ${address.id} ${address.houseLetter}/${address.addition}`),
          Effect.catchTags({
            AddressNotFound: (e) => Effect.succeed(e._tag),
            CollectorUnavailable: (e) => Effect.succeed(`${e._tag}(${e.transient ? "transient" : "lasting"})`)
          })
        )
      }).pipe(Effect.provide(layer))
      return { outcome, urls: Arr.map(yield* seen, (s) => s.url.replace("https://www.mijnafvalwijzer.nl", "")) }
    })
  const unit = { postCode: "0000ZZ", houseNumber: 5, houseLetter: "A", addition: "2" }

  it.effect("a unit the site does not know as A-2 is asked once more as A2, and found there", () =>
    Effect.gen(function*() {
      const { outcome, urls } = yield* urlsFor([unknown, { page: testPage, path: "/nl/0000ZZ/5/A2" }], unit)
      assert.strictEqual(outcome, "found /nl/0000ZZ/5/A2 A/2")
      assert.deepStrictEqual(urls, ["/nl/0000ZZ/5/A-2", "/nl/0000ZZ/5/A2"])
    }))

  it.effect("a unit known by neither spelling is not found, after exactly two requests", () =>
    Effect.gen(function*() {
      const { outcome, urls } = yield* urlsFor([unknown, unknown], unit)
      assert.strictEqual(outcome, "AddressNotFound")
      assert.deepStrictEqual(urls, ["/nl/0000ZZ/5/A-2", "/nl/0000ZZ/5/A2"])
    }))

  it.effect("only the site's own 'unknown address' moves on: a failure on either spelling is an outage, never not found", () =>
    Effect.gen(function*() {
      const second = yield* urlsFor([unknown, { text: "", status: 503 }], unit)
      assert.strictEqual(second.outcome, "CollectorUnavailable(transient)")
      assert.deepStrictEqual(second.urls, ["/nl/0000ZZ/5/A-2", "/nl/0000ZZ/5/A2"])
      const first = yield* urlsFor([{ text: "", status: 503 }, { page: testPage, path: "/nl/0000ZZ/5/A2" }], unit)
      assert.strictEqual(first.outcome, "CollectorUnavailable(transient)")
      assert.deepStrictEqual(first.urls, ["/nl/0000ZZ/5/A-2"])
    }))

  const listing = (houseLetter: string, addition: string): AddressRegister.RegisteredAddress => ({
    houseNumber: "5",
    houseLetter,
    addition,
    street: "Teststraat",
    city: "Testdorp",
    municipality: Municipality.make("0772", "Eindhoven").code
  })

  it.effect("A2 is never asked where the register has number 5 with addition A2 as well as 5A-2: not found", () =>
    Effect.gen(function*() {
      const register = yield* CoreTesting.makeRegister({ "0000ZZ": [listing("A", "2"), listing("", "A2")] })
      const { outcome, urls } = yield* urlsFor([unknown, { page: testPage, path: "/nl/0000ZZ/5/A2" }], unit, register)
      assert.strictEqual(outcome, "AddressNotFound")
      assert.deepStrictEqual(urls, ["/nl/0000ZZ/5/A-2"], "no A2 request")
    }))

  it.effect("a register outage on the way to A2 is unavailable, never not found or an unguarded A2", () =>
    Effect.gen(function*() {
      const register = yield* CoreTesting.makeRegister({ "0000ZZ": [listing("A", "2")] })
      yield* register.setDown(true)
      const { outcome, urls } = yield* urlsFor([unknown, { page: testPage, path: "/nl/0000ZZ/5/A2" }], unit, register)
      assert.strictEqual(outcome, "CollectorUnavailable(transient)")
      assert.deepStrictEqual(urls, ["/nl/0000ZZ/5/A-2"])
    }))

  it.effect("with only 5A-2 in the register, A2 is asked and found, after one register read", () =>
    Effect.gen(function*() {
      const register = yield* CoreTesting.makeRegister({ "0000ZZ": [listing("A", "2")] })
      const { outcome, urls } = yield* urlsFor([unknown, { page: testPage, path: "/nl/0000ZZ/5/A2" }], unit, register)
      assert.strictEqual(outcome, "found /nl/0000ZZ/5/A2 A/2")
      assert.deepStrictEqual(urls, ["/nl/0000ZZ/5/A-2", "/nl/0000ZZ/5/A2"])
      assert.strictEqual(yield* register.calls, 1)
    }))

  it.effect("the register is never read when the site knows A-2, or for a unit with one spelling", () =>
    Effect.gen(function*() {
      const register = yield* CoreTesting.makeRegister({})
      yield* urlsFor([{ page: testPage, path: "/nl/0000ZZ/5/A-2" }], unit, register)
      yield* urlsFor([unknown], { postCode: "0000ZZ", houseNumber: 5, houseLetter: "A" }, register)
      assert.strictEqual(yield* register.calls, 0)
    }))

  it.effect.each([
    ["a bare number", { postCode: "0000ZZ", houseNumber: 5 }, "/nl/0000ZZ/5/"],
    ["a letter alone", { postCode: "0000ZZ", houseNumber: 5, houseLetter: "A" }, "/nl/0000ZZ/5/A"],
    ["an addition alone", { postCode: "0000ZZ", houseNumber: 5, addition: "2" }, "/nl/0000ZZ/5/2"]
  ] as const)("%s has one spelling: unknown after one request, nothing dropped or joined", ([, input, path]) =>
    Effect.gen(function*() {
      const { outcome, urls } = yield* urlsFor([unknown, { page: testPage, path: "/nl/0000ZZ/5/" }], input)
      assert.strictEqual(outcome, "AddressNotFound")
      assert.deepStrictEqual(urls, [path])
    }))

  it.effect("a page that names another address is unreadable, never a substitute", () =>
    Effect.gen(function*() {
      const { layer } = yield* scripted([{ page: testPage, path: "/nl/0000ZZ/9/" }])
      const error = yield* Effect.gen(function*() {
        const collector = toCollector(cure, (yield* MijnAfvalwijzer).forEntry(cure), (yield* MijnAfvalwijzer).register)
        return yield* Effect.flip(collector.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 })))
      }).pipe(Effect.provide(layer))
      assert.strictEqual(error._tag, "CollectorUnavailable")
    }))
})

describe("schedules", () => {
  it.effect("groups the page's dates by type within the range, across the turn of the year", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(cure)
      const result = yield* api.schedules({ addressId: id("/nl/0000ZZ/1/"), ...range("2026-12-28", "2027-01-20") })
      assert.deepStrictEqual(Arr.map(result, (s) => `${PickupType.key(s.type)} ${s.dates.join(",")}`), [
        "GREEN 2027-01-05,2027-01-19",
        "GREY 2026-12-29,2027-01-12",
        "PACKAGES 2026-12-29,2027-01-12",
        "PAPER 2027-01-07",
        "TREE 2027-01-12"
      ])
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest())))

  it.effect("fills the cache window with every published date, not a truncated list", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(cure)
      const result = yield* api.schedules({ addressId: id("/nl/0000ZZ/1/"), ...range("2026-12-01", "2028-02-04") })
      const grey = Arr.findFirst(result, (s) => PickupType.key(s.type) === "GREY")
      assert.strictEqual(grey._tag, "Some")
      if (grey._tag === "Some") {
        assert.strictEqual(grey.value.dates.length, 28)
        assert.strictEqual(grey.value.dates.at(-1), "2027-12-28")
      }
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest())))

  it.effect("an address without a calendar has no pickups", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(cure)
      assert.deepStrictEqual(yield* api.schedules({ addressId: id("/nl/0000ZZ/3/"), ...range("2026-12-01", "2027-12-31") }), [])
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest())))

  it.effect("an address the site no longer knows is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const collector = toCollector(cure, (yield* MijnAfvalwijzer).forEntry(cure), (yield* MijnAfvalwijzer).register)
      const error = yield* Effect.flip(collector.schedules({ addressId: id("/nl/0000ZZ/7/"), ...range("2026-12-01", "2027-12-31") }))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.isFalse(error.transient)
      assert.strictEqual(error._tag === "CollectorUnavailable" ? error.reason : error._tag, "addressGone")
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest())))

  it.effect("refuses an address id it did not make", () =>
    Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(cure)
      for (const bad of ["https://evil.example/nl/0000ZZ/1/", "/nl/0000ZZ/1/../../x", "/error", "0000ZZ"]) {
        const error = yield* Effect.flip(api.schedules({ addressId: id(bad), ...range("2026-12-01", "2027-12-31") }))
        assert.strictEqual(error._tag, "InvalidParameters")
      }
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest())))

  it.effect("a lookup and the calendar after it share one request", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([{ page: testPage }])
      yield* Effect.gen(function*() {
        const api = (yield* MijnAfvalwijzer).forEntry(cure)
        const [address] = yield* api.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 }))
        yield* api.schedules({ addressId: address.id, ...range("2026-12-01", "2027-12-31") })
      }).pipe(Effect.provide(layer))
      assert.strictEqual((yield* seen).length, 1)
    }))

  it.effect("a page is kept for PAGE_TTL, 30 seconds: asked once within it, again after it", () =>
    Effect.gen(function*() {
      assert.isTrue(Duration.equals(PAGE_TTL, Duration.seconds(30)))
      const { layer, seen } = yield* scripted([{ page: testPage }])
      yield* Effect.gen(function*() {
        const api = (yield* MijnAfvalwijzer).forEntry(cure)
        const ask = api.schedules({ addressId: id("/nl/0000ZZ/1/"), ...range("2026-12-01", "2027-12-31") })
        yield* ask
        yield* TestClock.adjust("29 seconds")
        yield* ask
        assert.strictEqual((yield* seen).length, 1)
        yield* TestClock.adjust("2 seconds")
        yield* ask
      }).pipe(Effect.provide(layer))
      assert.strictEqual((yield* seen).length, 2)
    }))

  it.effect("at most 32 pages are kept: the 33rd drops the least recently read", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([{ page: testPage }])
      const asked = yield* Effect.gen(function*() {
        const api = (yield* MijnAfvalwijzer).forEntry(cure)
        const ask = (n: number) => api.schedules({ addressId: id(`/nl/0000ZZ/${n}/`), ...range("2026-12-01", "2027-12-31") })
        yield* Effect.forEach(Arr.range(1, 32), ask, { discard: true })
        yield* ask(1)
        const within = (yield* seen).length
        yield* ask(33)
        yield* ask(2)
        return [within, (yield* seen).length]
      }).pipe(Effect.provide(layer))
      // 32 read, page 1 still kept; page 33 drops page 2 (page 1 was read again), so page 2 is asked again.
      assert.deepStrictEqual(asked, [32, 34])
    }))

  it.effect("a failed read is not reused", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([{ text: "", status: 404 }, { page: testPage }])
      const exits = yield* Effect.gen(function*() {
        const api = (yield* MijnAfvalwijzer).forEntry(cure)
        const q = yield* query({ postCode: "0000ZZ", houseNumber: 1 })
        return [yield* Effect.exit(api.findAddresses(q)), yield* Effect.exit(api.findAddresses(q))]
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(Arr.map(exits, Exit.isSuccess), [false, true])
      assert.strictEqual((yield* seen).length, 2)
    }))
})

describe("collectors", () => {
  it.effect("one per registry entry, with its id, name and coverage", () =>
    Effect.gen(function*() {
      const list = yield* collectors
      assert.deepStrictEqual(Arr.map(list, (c) => c.id), Arr.map(Registry.entries, (e) => e.id))
      assert.deepStrictEqual(Arr.headNonEmpty(list).coverage.served, cure.served)
    }).pipe(Effect.provide(MijnAfvalwijzer.layerTest())))
})
