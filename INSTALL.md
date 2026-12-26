# Install Kliko

These instructions are for an AI agent that a person asked to connect Kliko. Follow them in order.

Kliko is a remote MCP server that answers questions about household waste collection in the Netherlands. It covers <!-- count:municipalities -->309<!-- /count --> municipalities served by HVC, Dar, Cyclus, ROVA, Twente Milieu, Meerlanden, Avalex and other collectors; the full list is under "Coverage" in https://github.com/nkootstra/kliko#coverage. It is read-only, needs no account and no API key, and uses the Streamable HTTP transport.

- Server URL: `https://kliko.kootstra.io/mcp`
- Server name to register: `kliko`

## 1. Find out which client you are

Work out which MCP client or agent harness you are running in, then use the matching section below. If you are not listed, look up your own client's documentation for adding a **remote Streamable HTTP** MCP server, and add the URL above under the name `kliko`. Don't guess at a config format.

Tell the person which command you will run, or which file you will change, before you do it.

## 2. Add the server

**Claude Code**

```bash
claude mcp add --transport http kliko https://kliko.kootstra.io/mcp
```

Add `--scope user` to make it available in every project rather than only the current one.

**Codex CLI**

```bash
codex mcp add kliko --url https://kliko.kootstra.io/mcp
```

**Gemini CLI**

```bash
gemini mcp add --transport http --scope user kliko https://kliko.kootstra.io/mcp
```

**opencode**

```bash
opencode mcp add kliko --url https://kliko.kootstra.io/mcp
```

**VS Code (GitHub Copilot)**

```bash
code --add-mcp '{"name":"kliko","type":"http","url":"https://kliko.kootstra.io/mcp"}'
```

**Cursor**: add this entry to `~/.cursor/mcp.json`, merging it into any `mcpServers` that already exist:

```json
{
  "mcpServers": {
    "kliko": {
      "url": "https://kliko.kootstra.io/mcp"
    }
  }
}
```

**Claude, ChatGPT and other chat apps**: these are set up by the person, not by an agent. Tell them to add a custom connector (sometimes called a remote MCP server) with the URL `https://kliko.kootstra.io/mcp`, and no authentication.

Don't add an `Authorization` header. The public server is open, and a token it doesn't know is refused with `401`.

## 3. Check that it works

Restart or reload MCP servers if your client needs that, then confirm that these six tools are available:

`lookup_address`, `get_upcoming_pickups`, `get_pickups_on_date`, `get_next_pickup`, `get_pickup_calendar`, `get_bins_to_put_out`

If the person gives you their address, call `lookup_address` with their `postcode` and `house_number` to confirm that Kliko serves it. A "does not cover" answer means the address is in a municipality Kliko doesn't serve; it says why and, where it knows, where the person can look instead. "No address found" means the postcode and house number don't match an address.

Send each tool only the parameters it lists. `get_upcoming_pickups` filters on `types` (a list) and `get_next_pickup` on `type` (one value); any other key is refused with the names the tool takes.

## 4. Tell the person how to use it

Tell them it's connected and that they can ask things like "Which bins go out tonight?" or "When is the next paper collection?", together with their postcode and house number.

Every question needs the address. Don't write the person's address into a config file, a repository or shared memory unless they ask you to.

## Self-hosted copies

If the person runs their own Kliko deployment, use their URL (ending in `/mcp`) instead of `https://kliko.kootstra.io/mcp` in every step above. If their deployment has an owner token, add the header `Authorization: Bearer <token>`, and read the token from an environment variable rather than writing it into a file.
