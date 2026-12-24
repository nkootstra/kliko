/**
 * The fakes' municipalities served where no registry entry serves them yet (none is served until a live test
 * proves it), shared by the workerd check (`harness.ts`) and the upstream conformance test.
 */
import * as Burgerportaal from "@kliko/burgerportaal"
import { Municipality } from "@kliko/core"
import * as Montferland from "@kliko/montferland"
import * as Effect from "effect/Effect"

/** Every BurgerPortaal organisation serving the fake's municipality, so the checks see a served one answered. */
export const servingUtrecht: readonly [Burgerportaal.Registry.Entry, ...Array<Burgerportaal.Registry.Entry>] = [
  { ...Burgerportaal.Registry.entries[0], served: [Municipality.make("0344", "Utrecht")] },
  ...Burgerportaal.Registry.entries.slice(1).map((entry) => ({ ...entry, served: [Municipality.make("0344", "Utrecht")] }))
]

/** Montferland's entry serving the fake's municipality. */
export const montferlandServing = Effect.map(Effect.service(Montferland.Montferland), (sdk) => [
  Montferland.toCollector({ ...Montferland.Registry.entries[0], served: [Municipality.make("1955", "Montferland")], excluded: [] }, sdk)
])
