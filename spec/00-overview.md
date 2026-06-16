# 00 — Overview: the pipeline and the connecting mechanisms

## Purpose

Describe the BFL architecture as a sequence of **pure functions** and the **data contracts** (the glue) by which they join. Each stage takes one serializable contract and returns the next — no hidden state, no calls to time/randomness.

## Data flow

```
                 lexer            parser           resolver          layout            emit             render/export
   src:string ─────────▶ Token[] ───────▶ AST ───────────▶ IR ───────────▶ Geometry ────────▶ xml:string ─────────▶ DOM / .bpmn
                                                              │                              ▲
                                                              └──────────────────────────────┘
                                                          emit takes (IR, Geometry)
```

| Stage     | Function                           | Input           | Output        | Module                |
|-----------|------------------------------------|-----------------|---------------|-----------------------|
| lexer     | `tokenize(src)`                    | `string`        | `Token[]`     | `src/bfl/lexer.ts`    |
| parser    | `parse(tokens)`                    | `Token[]`       | `AST`         | `src/bfl/parser.ts`   |
| resolver  | `resolve(ast)` + `validate(ir)`    | `AST`           | `IR`          | `src/ir/model.ts`     |
| layout    | `layout(ir)`                       | `IR`            | `Geometry`    | `src/layout/layout.ts`|
| emit      | `emit(ir, geom)`                   | `IR`,`Geometry` | `string` XML  | `src/bpmn/emit.ts`    |
| render    | `renderTo(el, xml)`                | `string`        | `Warning[]`   | `src/render/viewer.ts`|
| export    | `exportBpmn()`                     | —               | `.bpmn` file  | `src/render/viewer.ts`|

Orchestration (`runPipeline`) and the UI live in `src/main.ts`.

## Connecting mechanisms (contracts)

Full definitions are in [`01-contracts.md`](01-contracts.md). In brief:

- **`Token[]`** (lexer → parser): a flat list of lexemes with a `{line,col}` position. Carries everything the parser needs, without referring back to the source string.
- **`AST`** (parser → resolver): the syntax tree — header, pools/lanes, nodes (still "raw", event type not yet inferred), edges. Nodes here are by `shape` (`event|task|gateway|blackbox`), not by `NodeType`.
- **`IR`** (resolver → layout and resolver → emit): the semantic model. Event types are **inferred from connectivity**, references are validated, ids are stable (from `owner.id`). This is the single input for both layout and generation.
- **`Geometry`** (layout → emit): pure geometry — bounds of pools/lanes/nodes and waypoints/labelPos of edges. Knows nothing about BPMN semantics, only coordinates.
- **`xml:string`** (emit → render/export): serialized BPMN 2.0 (semantic + BPMNDI).

Each contract is **serializable to JSON** (except the final XML string) → suitable for snapshot tests at any boundary.

## Cross-cutting principles

### Determinism
- Node/edge identifiers are **stable and derived from the BFL** (`owner.id` for nodes; `f1,f2,…` in order of appearance for edges). No `Math.random`, `Date.now`, or hashes of objects.
- Everywhere a **fixed traversal order**: collections are arrays in source order, not `Set`/`Map` iteration over hash-insertion order. Sorts use explicit, stable keys.
- The same `src` → byte-identical `xml`. This is an invariant verified by snapshot (intro §11).

### Isolation / testability
- Each stage is tested on its own: the input is a contract literal, the output is checked against a snapshot.
- Purity: no stage (except `render`) touches DOM/network/files.

### Error handling
- A single type `BflError{message, line}` (see `01`). The lexer/parser/resolver throw/collect errors **with a line number**. The UI shows them to the user.
- `validate(ir)` returns an array of errors (it does not throw) — so several problems can be shown at once.

## Extension points (lay them into the types, implement later — intro §13)

- **`layout.lock`**: geometry overrides keyed by stable ids, applied after `layout()`. Requires only stable ids — already guaranteed by the IR contract.
- **TD direction**: `IR.dir` already carries `'LR'|'TD'`. In the MVP layout implements only `LR`; the axes are localized in `layout`/`routing`, so `TD` can be added without changing contracts.
- **Swappable layout backend** (elkjs): the `layout(IR) → Geometry` contract is stable — the engine can be replaced without touching emit/render.
- **Reverse conversion `.bpmn → BFL`** and **MCP operations** over the IR — operate on contracts, not geometry. Out of MVP.
