/**
 * A collector's `issue` reaches the live check's public summary (`LiveOutcome`), so no reader may quote what it
 * read. Every SDK here runs over its in-memory site, whose answers hold the test addresses (Teststraat, Testdorp,
 * 00..ZZ), with each answer broken in a way chosen from the run's seed (cut off, a character dropped or doubled, an
 * address written into it), and asked about every fake postcode through the real `Calendar`. Whatever issue a
 * reader gives for what it could not read must hold no word of an address.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, CollectorUnavailable, PlainDate, ResponseCache, Testing, Upstream } from "@kliko/core"
import { MijnAfvalwijzer, Testing as MawTesting } from "@kliko/mijnafvalwijzer"
import { Opzet, Testing as OpzetTesting } from "@kliko/opzet"
import { Rova, Testing as RovaTesting } from "@kliko/rova"
import { Amsterdam, Testing as AmsterdamTesting } from "@kliko/amsterdam"
import { Circulus, Testing as CirculusTesting } from "@kliko/circulus"
import { Rd4, Testing as Rd4Testing } from "@kliko/rd4"
import { DeAfvalApp, Testing as DeAfvalAppTesting } from "@kliko/deafvalapp"
import { Afvalinfolijn, Testing as AfvalinfolijnTesting } from "@kliko/afvalinfolijn"
import { Irado, Testing as IradoTesting } from "@kliko/irado"
import { Burgerportaal, Testing as BurgerportaalTesting } from "@kliko/burgerportaal"
import { ICalendar, Testing as ICalendarTesting } from "@kliko/icalendar"
import { Reinis, Testing as ReinisTesting } from "@kliko/reinis"
import { Omrin, Testing as OmrinTesting } from "@kliko/omrin"
import { MijnAfvalhulp, Testing as MijnAfvalhulpTesting } from "@kliko/mijnafvalhulp"
import { Montferland, Testing as MontferlandTesting } from "@kliko/montferland"
import { Straatbeeld, Testing as StraatbeeldTesting } from "@kliko/straatbeeld"
import { KlikoGroep, Testing as KlikoGroepTesting } from "@kliko/klikogroep"
import { Testing as XimmioTesting, Ximmio } from "@kliko/ximmio"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import * as Collectors from "../src/Collectors.ts"
import {
  afvalhulpHomes,
  afvalhulpRegisterOnly,
  afvalinfolijnHomes,
  amsterdamTable,
  bestData,
  burgerportaalHomes,
  circulusHomes,
  darData,
  deafvalappHomes,
  icalendarSite,
  iradoHomes,
  middelburgData,
  middelburgVlissingenData,
  mijnAfvalwijzerSite,
  opzetData,
  prezeroData,
  rd4Homes,
  register,
  reinisHomes,
  rovaData
} from "./harness.ts"

/** Words of an address, the fakes' own and the one written into a broken answer. */
const ADDRESS_WORDS = [/Teststraat/i, /Testdorp/i, /Kerkpad/i, /\d{4}\s?[A-Z]{2}/, /ZZ\b/]
const WRITTEN = " Kerkpad 7 0000ZZ Testdorp "

/** A number from the seed and a text, the same each time (an SDK's retry gets the same broken answer). */
const roll = (seed: number, text: string): number =>
  Arr.reduce(text.split(""), seed >>> 0, (h, c) => (Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0))

/** The answer broken one way, or left whole half the time so later steps are reached too. */
const broken = (text: string, r: number): string => {
  const at = text.length === 0 ? 0 : r % text.length
  const ways = [
    () => text,
    () => text,
    () => text,
    () => text.slice(0, at),
    () => text.slice(0, at) + text.slice(at + 1),
    () => text.slice(0, at) + WRITTEN + text.slice(at),
    () => text.slice(0, at) + WRITTEN + text.slice(at + 8),
    () => text.slice(0, at) + text.slice(at, at + 40) + text.slice(at)
  ]
  return (ways[(r >>> 8) % ways.length] ?? (() => text))()
}

/** An SDK's fake site whose every answer with a body is broken as {@link broken} chooses. */
const breaking = (seed: number) => (client: HttpClient.HttpClient) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.gen(function*() {
        const response = yield* Effect.orDie(client.execute(request))
        if (response.status === 204 || response.status === 304 || response.status < 200) return response
        const text = yield* Effect.orDie(response.text)
        const body = broken(text, roll(seed, `${request.method} ${url.toString()}`))
        return HttpClientResponse.fromWeb(request, new Response(body, { status: response.status, headers: response.headers }))
      })
    )
  )

const sdks = (seed: number) => {
  const site = breaking(seed)
  return Layer.mergeAll(
    Ximmio.layerWith({}).pipe(Layer.provide(site(XimmioTesting.fakeHttpClient())), Layer.provide(Testing.layerRegister({}))),
    Opzet.layerWith({}).pipe(
      Layer.provide(site(OpzetTesting.fakeHttpClient(opzetData, prezeroData, darData, middelburgVlissingenData, middelburgData, bestData)))
    ),
    MijnAfvalwijzer.layerWith({}).pipe(Layer.provide(site(MawTesting.fakeHttpClient(mijnAfvalwijzerSite))), Layer.provide(Testing.layerRegister({}))),
    Rova.layerWith({}).pipe(Layer.provide(site(RovaTesting.fakeHttpClient(rovaData)))),
    Circulus.layerWith({}).pipe(Layer.provide(site(CirculusTesting.fakeHttpClient(circulusHomes)))),
    Amsterdam.layerWith({}).pipe(Layer.provide(site(AmsterdamTesting.fakeHttpClient(amsterdamTable)))),
    Rd4.layerWith({}).pipe(Layer.provide(site(Rd4Testing.fakeHttpClient(rd4Homes)))),
    DeAfvalApp.layerWith({}).pipe(
      Layer.provide(site(DeAfvalAppTesting.fakeHttpClient(deafvalappHomes))),
      Layer.provide(DeAfvalAppTesting.fakeRegister(deafvalappHomes))
    ),
    Afvalinfolijn.layerWith({}).pipe(Layer.provide(site(AfvalinfolijnTesting.fakeHttpClient(afvalinfolijnHomes)))),
    Irado.layerWith({}).pipe(Layer.provide(site(IradoTesting.fakeHttpClient(iradoHomes)))),
    Reinis.layerWith({}).pipe(Layer.provide(site(ReinisTesting.fakeHttpClient(reinisHomes)))),
    Burgerportaal.layerWith({ apiKey: Option.some(Redacted.make(BurgerportaalTesting.FAKE_API_KEY)) }).pipe(
      Layer.provide(site(BurgerportaalTesting.fakeHttpClient(burgerportaalHomes)))
    ),
    Omrin.layerWith({}).pipe(Layer.provide(site(OmrinTesting.fakeHttpClient()))),
    MijnAfvalhulp.layerWith({}).pipe(
      Layer.provide(site(MijnAfvalhulpTesting.fakeHttpClient(afvalhulpHomes))),
      Layer.provide(MijnAfvalhulpTesting.fakeRegister(afvalhulpHomes, afvalhulpRegisterOnly))
    ),
    ICalendar.layerWith({}).pipe(
      Layer.provide(site(ICalendarTesting.fakeHttpClient(icalendarSite))),
      Layer.provide(ICalendarTesting.fakeRegister(icalendarSite))
    ),
    Montferland.layerWith({}).pipe(Layer.provide(site(MontferlandTesting.fakeHttpClient()))),
    Straatbeeld.layerWith({}).pipe(
      Layer.provide(site(StraatbeeldTesting.fakeHttpClient())),
      Layer.provide(StraatbeeldTesting.fakeRegister())
    ),
    KlikoGroep.layerWith({}).pipe(
      Layer.provide(site(KlikoGroepTesting.fakeHttpClient())),
      Layer.provide(KlikoGroepTesting.fakeRegister())
    )
  )
}

/** Every fake postcode, its first homes with and without a letter or an addition. */
const homes: ReadonlyArray<Address.AddressInput> = Arr.flatMap(Object.keys(register), (postCode) =>
  Arr.flatMap([1, 2, 3, 5, 9, 10, 12], (houseNumber) => [
    { postCode, houseNumber },
    { postCode, houseNumber, houseLetter: "A" },
    { postCode, houseNumber, addition: "1" }
  ]))

/** The issues every collector gave for the homes, asked with the seed's broken answers. */
const issuesFor = (seed: number) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-10T12:00:00Z")))
    const calendar = yield* Calendar.Calendar
    const today = PlainDate.PlainDate.make("2026-12-10")
    const to = PlainDate.addDays(today, 400)
    const found = yield* Effect.forEach(homes, (home) =>
      calendar.resolve(home).pipe(
        Effect.flatMap((at) => calendar.pickups(at, { from: today, to })),
        Effect.as<ReadonlyArray<string>>([]),
        Effect.catch((error) => Effect.succeed(issuesOf(error)))
      ))
    return Arr.flatten(found)
  }).pipe(
    Effect.provide(
      Calendar.layer(Collectors.enabled([])).pipe(
        Layer.provide(sdks(seed)),
        Layer.provide(Testing.layerLocator(register)),
        Layer.provide(ResponseCache.layerNone)
      )
    )
  )

/** The issue of a failure, wrapped by a collector or straight from an SDK. */
const issuesOf = (error: unknown): ReadonlyArray<string> =>
  (error instanceof CollectorUnavailable || error instanceof Upstream.UpstreamDecodeError) && error.issue !== undefined ? [error.issue] : []

/**
 * Omrin and Montferland serve no fake postcode the `Calendar` routes, and Afvalhulp's fake few: their SDKs are asked
 * straight, every fake house number at 0000ZZ, its lookup and then its calendar.
 */
const directIssuesFor = (seed: number) =>
  Effect.gen(function*() {
    const omrin = yield* Omrin
    const montferland = yield* Montferland
    const afvalhulp = yield* MijnAfvalhulp
    const range = { from: PlainDate.PlainDate.make("2026-12-10"), to: PlainDate.PlainDate.make("2027-12-31") }
    const asked = Arr.flatMap(Arr.range(1, 12), (houseNumber) => [
      { postCode: "0000ZZ", houseNumber },
      { postCode: "0000ZZ", houseNumber, houseLetter: "A" },
      { postCode: "0000ZZ", houseNumber, addition: "1" }
    ])
    const each = (query: Address.AddressQuery): ReadonlyArray<Effect.Effect<unknown, unknown>> => [
      Effect.flatMap(omrin.findAddresses(query), (found) => omrin.schedules({ addressId: found.id, ...range })),
      Effect.flatMap(montferland.findAddresses(query), (found) => montferland.calendar({ addressId: found.id, ...range })),
      Effect.flatMap(afvalhulp.findAddresses(query), (found) => afvalhulp.schedules({ addressId: found.address.id, ...range }))
    ]
    const found = yield* Effect.forEach(asked, (input) =>
      Effect.flatMap(Effect.orDie(Address.toQuery(input)), (query) =>
        Effect.forEach(each(query), (step) =>
          step.pipe(Effect.as<ReadonlyArray<string>>([]), Effect.catch((error) => Effect.succeed(issuesOf(error)))))))
    return Arr.flatten(Arr.flatten(found))
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Omrin.layerWith({}).pipe(Layer.provide(breaking(seed)(OmrinTesting.fakeHttpClient()))),
        Montferland.layerWith({}).pipe(Layer.provide(breaking(seed)(MontferlandTesting.fakeHttpClient()))),
        MijnAfvalhulp.layerWith({}).pipe(
          Layer.provide(breaking(seed)(MijnAfvalhulpTesting.fakeHttpClient())),
          Layer.provide(MijnAfvalhulpTesting.fakeRegister())
        )
      )
    )
  )

/** Runs `effect` while the test clock keeps moving, so an SDK's backoff or wait between attempts ends. */
const withClockMoving = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.raceFirst(effect, Effect.forever(Effect.andThen(TestClock.adjust("1 minute"), Effect.yieldNow)))

const allIssuesFor = (seed: number) =>
  Effect.map(
    Effect.all([withClockMoving(issuesFor(seed)), withClockMoving(directIssuesFor(seed))]),
    ([routed, direct]) => [...routed, ...direct]
  )

describe("an SDK's issue holds no word of an address, whatever answer it could not read", () => {
  it.effect.prop("for any seed, every reader of every SDK", { seed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 ** 31 - 1 })) }, ({ seed }) =>
    Effect.gen(function*() {
      const issues = yield* allIssuesFor(seed)
      for (const issue of issues) {
        for (const word of ADDRESS_WORDS) assert.notMatch(issue, word, issue)
      }
    }), { arbitrary: { runs: 50 }, timeout: 120_000 })

  it.effect("is not vacuous: broken answers do give issues, from many readers", () =>
    Effect.gen(function*() {
      const issues = Arr.flatten(yield* Effect.forEach([1, 2, 3, 4], allIssuesFor))
      assert.isAtLeast(Arr.dedupe(issues).length, 10, Arr.dedupe(issues).join("\n"))
    }), 60_000)
})
