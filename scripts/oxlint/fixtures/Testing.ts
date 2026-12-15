// The oxlint corpus for a package's `Testing.ts`, the in-memory upstream that
// writes fake answers: the rules it is let off must report nothing here.
// apps/mcp/test/rules.test.ts runs it. Not application code: never imported.
import { PlainDate } from "@kliko/core"

// json: a fake answer is written with JSON.stringify, and read back with JSON.parse.
export const json1 = (body: unknown) => new Response(JSON.stringify(body))
export const json2 = (text: string): unknown => JSON.parse(text)

// brand-make: a fake calendar's fixed days.
export const brandMake1 = PlainDate.PlainDate.make("2027-01-09")
