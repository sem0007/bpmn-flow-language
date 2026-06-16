# 05 — Sizing (`src/layout/sizing.ts`)

## Purpose

Deterministically compute a node's size **to fit its text** — without canvas/DOM, so the result is byte-identical on any machine (the determinism requirement, intro §11). Used by layout when assigning bounds.

- **Input:** `text: string`, `type: NodeType`
- **Output:** `{ w: number; h: number }`

## Principle

Size is computed from the **character count and line count** using fixed metrics from `config` (approximate character width, line height) — not from real font metrics. This is a deliberately coarse but stable model.

- **event** (`startEvent`/`endEvent`/`intermediate`/`terminateEnd`): a fixed circle `EVENT_SIZE × EVENT_SIZE` (e.g. 36×36) — the event's text is drawn as a label beside it and does not affect the shape size.
- **gateway** (`exclusiveGateway`): a fixed diamond `GATEWAY_SIZE × GATEWAY_SIZE` (e.g. 50×50) — the condition text is drawn as a label.
- **task**: a rectangle of **fixed height** `NODE_H`; **only the width grows** to fit the text (one line, no wrapping): `w = max(TASK_MIN_W, len(text)*CHAR_W + 2*PAD_X)`, `h = NODE_H`. The principle: "doesn't fit → the block is wider, not taller". A larger width widens the column container and shifts the subsequent columns (see [`06-layout.md`](06-layout.md)).
- **blackbox**: has no size (a node without a shape) — `measureNode` is not called for it; layout skips it.

`wrapText` remains (exported) — it is used to wrap **edge labels** by `LABEL_MAX_CHARS` in routing, not for tasks.

## Functions

```ts
/** Node size from text and type. Pure, deterministic. */
function measureNode(text: string | undefined, type: NodeType): { w: number; h: number }

/**
 * Wraps text into lines with a "greedy" algorithm: words go into a line while
 * the length ≤ maxChars; a long word may exceed it (we don't break a word in the MVP).
 * Returns an array of lines (≥1).
 */
function wrapText(text: string, maxChars: number): string[]
```

## Relation to the grid (important)

A node's size affects its bounds but **not the grid step**. The column step `COL_STEP` is fixed and taken from `config` with headroom for `TASK_MAX_W` (see [`06-layout.md`](06-layout.md)), so a large task does not "push apart" the grid — the node is simply centered in its cell. This implements the requirement "uniform step + size-to-text at the same time".

## Metrics (from `config`, see 06)

`CHAR_W, LINE_H, PAD_X, PAD_Y, TASK_MIN_W/H, TASK_MAX_W/H, TASK_MAX_CHARS, EVENT_SIZE, GATEWAY_SIZE`.

## Invariants

- A pure function: one `(text,type)` → one result, with no access to DOM/time/randomness.
- `w,h ≥` the type minimums; for task `w ≤ TASK_MAX_W`.

## Open questions

- `TODO`: growing the gateway diamond to fit long text vs a fixed size + an external label. By default — fixed.
- `TODO`: character-level wrapping inside an overly long word (currently a word is not broken).
