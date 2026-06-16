# 03 — Parser (`src/bfl/parser.ts`)

## Purpose

Build the syntax tree `AST` from the tokens (see [`01-contracts.md`](01-contracts.md) § AST). The parser expands chains `A --> B --> C` into separate edges and registers nodes by first appearance. The event type is **not inferred here** — that's the resolver's job.

- **Input:** `Token[]`
- **Output:** `AST`
- **Errors:** `BflError` (thrown) with a line number.

## Source structure (intro §5)

```
flow LR                      # header (optional; default LR)
pool <id> "title" [:blackbox]
  lane <id> "title"          # 0+ lanes, only in a non-empty pool
...
<edge-chain>                 # 0+ connection lines
```

The parser runs two modes by line: **declarations** (`pool`/`lane`) and **connections** (lines with nodes and arrows). Any line order is allowed after the header, but a `lane` must follow its `pool` (it binds to the last declared pool).

## Functions

```ts
/** Main: tokens → AST. */
function parse(tokens: Token[]): AST
```

Internal (a cursor over `Token[]`, `peek()/next()/expect(kind)`):

```ts
/** flow LR|TD. If the line is absent — header.dir = 'LR' by default. */
function parseHeader(): AstHeader

/**
 * pool <id> "title" [:blackbox] and the lane lines that follow it.
 * Returns an AstPool with the gathered lanes (empty for blackbox).
 * Error: a lane inside a blackbox pool; a lane without a preceding pool.
 */
function parsePoolBlock(): AstPool

/** lane <id> "title" → AstLane. */
function parseLane(): AstLane

/**
 * A connection line: NODE (ARROW NODE)+ with an optional |label| before the target.
 * Expands the chain into an array of AstEdge; registers each encountered NODE
 * via registerNode (idempotent by full id).
 */
function parseEdgeChain(): AstEdge[]

/**
 * Converts NodeToken → AstNode (shape '(' → 'event', '[' → 'task',
 * '{' → 'gateway', 'bb' → 'blackbox') and registers it on first appearance.
 * Returns the full id "owner.id" for building edges.
 * A repeated appearance of the same id does not duplicate the node; a shape conflict → error.
 */
function registerNode(tok: NodeToken, mod?: NodeMod): string
```

## Assembly rules

- **A node declaration = its first mention** (intro §5.3). No separate declaration is required. Repeated mentions only reference it.
- **A chain** `A --> B --> C` → edges `A→B`, `B→C`. The edge kind comes from the arrow between each pair (`ARROW_SEQ`→`seq`, `ARROW_MSG`→`msg`); within one chain the arrows may differ.
- **A label** `|...|` goes between the arrow and the target node → written into `AstEdge.label` of the corresponding edge.
- **The modifier** `:terminate` applies to the node to its left → `AstNode.modifier='terminate'`.
- `header.dir` defaults to `'LR'` if the header is absent.

## Edge cases and errors (with line numbers)

- An arrow with no target node (`A -->` at end of line) → error.
- `|label|` without an arrow or without a target → error.
- A `lane` outside a pool / inside a blackbox pool → error.
- A duplicate node with a different shape (`x.a[..]` and later `x.a(..)`) → error "node shape conflict".
- An unexpected token in a position (e.g. `STRING` where `NODE` is expected) → error stating what was expected.
- A duplicate `pool`/`lane` id — the parser may let it through (the resolver checks it), or raise an error immediately, `TODO` (see below).

## Invariants

- `AST.nodes` — in order of first appearance; `AST.edges`/`AST.pools` — in source order.
- Every `AstEdge.from/to` syntactically has the form `owner.id`.
- Determinism: one `Token[]` → an identical `AST`.

## Open questions

- `TODO`: catch a duplicate id in the parser or the resolver. Decision: **in the resolver** (it has full context and a single `validate` format); the parser lets it through.
