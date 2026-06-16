# BFL — BPMN Flow Language

> **Status: active development.** APIs, layout output, and the DSL surface are still
> evolving and may change between commits.
>
> **Built largely with AI agents.** Much of this codebase — engine, specs, tests, and
> docs — is written and maintained with the help of AI coding agents, under human
> review. Expect the structure and conventions to reflect that workflow.

BFL is a small, **deterministic** TypeScript tool that compiles a concise text DSL
into **BPMN 2.0 XML** and renders it with [`bpmn-js`](https://github.com/bpmn-io/bpmn-js).
You write a process as a few lines of text; BFL lays it out and produces a valid,
byte-stable BPMN diagram.

```
flow LR
pool comp "Two-way branch"
  lane work "Operator"

work.start(Start) --> work.check[Check the request] --> work.g{Request valid?}
work.g -->|yes, continue| work.ok[Fulfill the request]
work.g -->|no, reject|   work.bad[Reject the request]
work.ok  --> work.done(Completed)
work.bad --> work.done
```

## Why

Drawing BPMN by hand is slow and hard to diff. BFL treats a process as **source code**:
text in, deterministic diagram out. The same `.bfl` input always produces
**byte-identical** BPMN XML — so diagrams live in version control, review like code, and
never drift because of a layout engine's randomness.

## Pipeline

```
.bfl text → tokenize → parse → resolve → validate → layout → emit → render (bpmn-js)
```

Each stage is a pure function over an explicit data contract (see [`spec/`](spec/)).
No randomness, no wall-clock, stable id tiebreaks → reproducible output.

## Quick start

Requires [Bun](https://bun.sh).

```bash
bun install
bun run dev        # Vite dev server — live editor + viewer
bun run test       # Vitest: unit + snapshot + layout-invariant tests
bun run build      # typecheck + production build
```

## BFL in one minute

| You write | Meaning | BPMN |
|---|---|---|
| `flow LR` | layout direction (default `LR`) | — |
| `pool id "Title"` | a participant | `bpmn:Participant` + `bpmn:Process` |
| `pool id "Title" :blackbox` | external participant (no internals) | `bpmn:Participant` |
| `lane id "Title"` | a lane inside a pool | `bpmn:Lane` |
| `owner.id(text)` | event — start / intermediate / end (by connectivity) | `bpmn:*Event` |
| `owner.id(text):terminate` | terminating end event | `bpmn:EndEvent` + terminate def |
| `owner.id[text]` | task | `bpmn:Task` |
| `owner.id{text?}` | exclusive gateway | `bpmn:ExclusiveGateway` |
| `A --> B` | sequence flow (within a pool) | `bpmn:SequenceFlow` |
| `A -.-> B` | message flow (between pools) | `bpmn:MessageFlow` |
| `A -->\|label\| B` | flow with a label / condition | flow `name` |
| `# ...` or `// ...` | comment | — |

A node is **declared at first mention** (with its shape); afterwards you reference it by
`owner.id`. Chains expand into individual edges: `A --> B --> C` is `A→B` and `B→C`.
A flow back to an earlier node in the same lane is a **loop**; a flow forward past
intermediate nodes is a **skip**.

There's a deeper guide — BPMN 2.0 basics plus how to read, recognize, and write BFL — in
the bundled skill at [`.claude/skills/bpmn-bfl/SKILL.md`](.claude/skills/bpmn-bfl/SKILL.md),
and worked examples in [`examples/cases/`](examples/cases/).

## What's supported (MVP)

- **Nodes:** start / intermediate / end / terminate events, tasks, exclusive (XOR) gateways, blackbox endpoints.
- **Flows:** sequence flows (in-pool), message flows (cross-pool).
- **Containers:** one main pool with lanes, plus blackbox pools.
- **Layout:** deterministic layered layout, orthogonal routing, loops / skips / convergence.

**Not yet (planned / out of scope):** subprocesses, parallel & inclusive gateways,
boundary events, timers, and `TD` (top-down) layout.

## Roadmap

- **More native node types** — broaden BPMN coverage beyond the MVP set (additional
  events and gateway kinds).
- **Kroki rendering module** — render diagrams straight from text via a
  [Kroki](https://kroki.io)-style service, so a `.bfl` (or its BPMN output) can be turned
  into an image from a simple text request.

## Layout

The engine is a pure, deterministic layered layout (Sugiyama-style longest-path layering
+ collision resolution), with a zone model that splits each inter-column gap into a
**text interval** (labels) and an **arrow corridor** (converging verticals), plus per-lane
top/bottom channel bands for loops, skips, and convergence. Design notes and the routing
condition matrix live in [`spec/12-principles.md`](spec/12-principles.md) and
[`spec/13-conditions.md`](spec/13-conditions.md).

## MCP server

BFL ships an [MCP](https://modelcontextprotocol.io) server (`mcp/server.ts`) that
exposes the pipeline to AI agents and editors over stdio. It wraps the same headless
pipeline — no separate logic.

**Tools:**

| Tool | Input | Does |
|---|---|---|
| `validate` | `{ bfl }` | Validates BFL; returns errors with line numbers **and concrete syntax advice**. |
| `syntax_help` | — | Returns the BFL grammar cheat-sheet. |
| `emit` | `{ bfl }` | Compiles BFL → BPMN 2.0 XML (or the error list). |
| `view` | `{ bfl }` | Renders the BFL as an **interactive bpmn-js diagram and opens it in the browser** (starts the Vite app on first use). |

**Run it:**

```bash
bun run mcp        # or: bun mcp/server.ts
```

**Register it** with an MCP client (Claude Code / Desktop / any MCP host) — a ready
[`.mcp.json`](.mcp.json) is included:

```json
{
  "mcpServers": {
    "bpmn-bfl": { "command": "bun", "args": ["mcp/server.ts"] }
  }
}
```

Typical loop: `validate` your BFL → read the advice and fix it → `view` to open the
live diagram in the browser.

## License

[MIT](LICENSE).
