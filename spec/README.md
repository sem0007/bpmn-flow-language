# BFL — SPEC

Specification of the **BFL (BPMN Flow Language)** tool: a text DSL (extended Mermaid) → deterministic layout → valid BPMN 2.0 XML → rendered in `bpmn-js`.

The primary source of requirements is [`../intro.md`](../intro.md). This folder details it down to the level of functions and data contracts that the code is written against. **There is no code here — only the specification.**

## Principle

> We drive the meaning of the flow, not the coordinates. The same `.bfl` → byte-identical `.bpmn`. Layout is a pure function of the semantic model (IR).

## Pipeline

```
.bfl → lexer(Token[]) → parser(AST) → resolver(IR) → layout(Geometry) → emit(XML) → render / export
```

## Reading order

1. [`00-overview.md`](00-overview.md) — the pipeline and the connecting mechanisms (contracts between stages).
2. [`01-contracts.md`](01-contracts.md) — all data types (single source of truth).
3. [`02-lexer.md`](02-lexer.md) — tokenization.
4. [`03-parser.md`](03-parser.md) — AST.
5. [`04-resolver.md`](04-resolver.md) — IR + validation.
6. [`05-sizing.md`](05-sizing.md) — node size for its text.
7. [`06-layout.md`](06-layout.md) — layers, lanes, grid.
8. [`07-routing.md`](07-routing.md) — orthogonal edge routing.
9. [`08-emit.md`](08-emit.md) — BPMN generation via `bpmn-moddle`.
10. [`09-render.md`](09-render.md) — `bpmn-js` rendering + UI + export.
11. [`10-tests.md`](10-tests.md) — test strategy and invariants.
12. [`11-example.md`](11-example.md) — an end-to-end example across all contracts.
13. [`12-principles.md`](12-principles.md) — a digest of cross-cutting principles (direction/sorting/stack/pass-through zones) + safety-net invariants.
14. [`13-conditions.md`](13-conditions.md) — a condition matrix: a catalog of line sortings/crossings and their deterministic resolution.

## MVP scope (agreed)

- Layout direction — **LR** only (TD is an extension point).
- Toolchain — **bun** + Vite + Vitest + TypeScript.
- Two pool types: main (with lanes) + blackbox.
- Uniform grid on both axes; node size adapts to its text (deterministically, without canvas/DOM).
- Lines are orthogonal, without crossings; labels at gateways and on every outgoing branch.

Out of MVP (intro §3): manual geometry edits (`layout.lock`), reverse conversion `.bpmn → BFL`, MCP, subprocesses, multiple lane-bearing pools, boundary events, parallel/inclusive gateways, on-canvas editing.
