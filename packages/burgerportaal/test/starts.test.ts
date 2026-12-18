import { describe, expect, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import { Registry } from "../src/index.ts"
import { startReminders } from "./starts.ts"

const day = (iso: string) => PlainDate.PlainDate.make(iso)

describe("BurgerPortaal's start reminders", () => {
  it("lists every dated start in the registry, with its organisation, CBS code and day", () => {
    const reminders = startReminders(Registry.entries, day("2026-12-17"))
    const starts = Arr.flatMap(Registry.entries, (entry) => entry.starts)
    expect(reminders.length).toBe(starts.length)
    expect(reminders.length).toBeGreaterThan(0)
    expect(Arr.map(reminders, (r) => r.code)).toEqual(Arr.map(starts, (s) => s.municipality.code))
    expect(Arr.every(reminders, (r) => r.watch.includes(" starts in ") && !r.passed)).toBe(true)
  })

  it("has passed from the day after the first day, never on it or before", () => {
    const entries = Arr.map(Registry.entries, (entry) => ({
      ...entry,
      starts: Arr.map(entry.starts, (start) => ({ ...start, firstDay: day("2027-01-04") }))
    }))
    const passedOn = (iso: string) => Arr.map(startReminders(entries, day(iso)), (r) => r.passed)
    expect(passedOn("2027-01-03")).toEqual(Arr.map(passedOn("2027-01-03"), () => false))
    expect(passedOn("2027-01-04")).toEqual(Arr.map(passedOn("2027-01-04"), () => false))
    expect(passedOn("2027-01-05")).toEqual(Arr.map(passedOn("2027-01-05"), () => true))
  })

  it("lists nothing when no entry starts anywhere", () => {
    const none = Arr.map(Registry.entries, (entry) => ({ ...entry, starts: [] }))
    expect(startReminders(none, day("2027-01-05"))).toEqual([])
  })
})
