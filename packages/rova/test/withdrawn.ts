import { Municipality } from "@kliko/core"
import type { Registry } from "../src/index.ts"
/**
 * Municipalities left out because ROVA's address API stopped answering for them while ROVA still lists them, with
 * ROVA's number (the owner's decision of 18 December 2026 for Oost Gelre). Each must be in `excluded`
 * (`registry.test.ts`). The watch asks ROVA about random homes there as if it served them, and fails with "due" once
 * one resolves again, so it is verified and served again, not forgotten. Counts only.
 */
export const WITHDRAWN: ReadonlyArray<Registry.RovaMunicipality> = [{ rovaId: 12, municipality: Municipality.make("1586", "Oost Gelre") }]
