/**
 * The Kliko stack: the MCP Worker and its KV cache. State lives in your
 * Cloudflare account, so CI and laptops share it.
 *
 *   bun alchemy dev                  # local, under workerd
 *   bun alchemy deploy --stage prod  # production (uses KLIKO_DOMAIN if set)
 *   bun alchemy deploy --stage pr-42 # a preview
 *   bun alchemy destroy --stage pr-42
 */
import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Effect from "effect/Effect"
import KlikoMcp from "./apps/mcp/src/worker.ts"

export default Alchemy.Stack(
  "kliko",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state()
  },
  Effect.gen(function*() {
    const worker = yield* KlikoMcp
    return {
      url: worker.url.as<string>()
    }
  })
)
