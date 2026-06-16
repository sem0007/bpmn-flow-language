# 04 — Resolver (`src/ir/model.ts`)

## Purpose

Turn the syntactic `AST` into the semantic model `IR` (see [`01-contracts.md`](01-contracts.md) § IR): infer event types from connectivity, assign stable ids to edges, validate references. The IR is the single input for both layout and BPMN generation.

- **Input:** `AST`
- **Output:** `IR`
- **Validation:** `validate(ir): BflError[]` — collects errors, does not throw (so several can be shown at once).

## Functions

```ts
/** AST → IR: pools/lanes/nodes/flows + event-type inference. */
function resolve(ast: AST): IR

/** Semantic checks over the IR. An empty array = valid. */
function validate(ir: IR): BflError[]
```

Internal:

```ts
/**
 * Node type from shape + topology.
 * task    → 'task'
 * gateway → 'exclusiveGateway'
 * blackbox→ 'blackbox'
 * event   → from connectivity (see below)
 */
function nodeType(node: AstNode, seqIn: Set<string>, seqOut: Set<string>): NodeType

/** Sets of node ids that have incoming/outgoing SEQUENCE flow (msg is not counted). */
function seqDegree(ast: AST): { seqIn: Set<string>; seqOut: Set<string> }
```

## Event-type inference (intro §5.3)

Only for `shape='event'`, by **sequence** flow (message flow has no effect):

| Condition                                 | Type                       |
|-------------------------------------------|----------------------------|
| modifier `:terminate`                     | `terminateEndEvent`        |
| no incoming seq                           | `startEvent`               |
| no outgoing seq                           | `endEvent`                 |
| otherwise (both incoming and outgoing)    | `intermediateThrowEvent`   |

`:terminate` takes priority (always a terminate end event, even if it formally has outgoing edges — validation flags that case as a warning, `TODO`).

## Assembling the IR

- `dir = ast.header.dir`.
- `pools`: from `AstPool` → `IrPool{laneIds}` (lane order preserved).
- `lanes`: unfolded from the pools into a flat `IrLane[]` with `poolId`.
- `nodes`: `AstNode` → `IrNode{id:"owner.id", type}`. For `blackbox` — `type='blackbox'`, no `text`.
- `flows`: `AstEdge` → `IrFlow{id:"f"+n}` in order of appearance (n from 1). `kind`/`label` are carried over.

## Validation (`validate`)

Each error is a `BflError` with the `line` of the source construct:

1. **Unknown owner**: `node.ownerId` is not declared as a lane (or as a blackbox pool for a blackbox node).
2. **A blackbox node with a shape**: the node refers to a blackbox pool but has a shape (`task/event/gateway`) — a blackbox holds only `bb` endpoints.
3. **Duplicate id**: two nodes with the same full id and different semantics; a duplicate pool/lane id.
4. **Dangling reference**: `flow.source`/`flow.target` does not exist among the nodes.
5. **Lane outside a non-empty pool**: a lane declared on a blackbox pool.
6. **Sequence flow to/from a blackbox**: blackbox nodes participate only in `msg` (intro §5.4). A `seq` touching a blackbox node → error.
7. **Message flow within one pool**: `msg` must run between different pools; `msg` inside the main pool → error (or a `TODO`-warning).
8. **A gateway branch without a label** (warning): on an `exclusiveGateway` with ≥2 outgoing seq, each branch should have a non-empty `label`. A violation does not block generation but is added to the list (level `warning`, `TODO`: introduce a severity field).

## IR invariants (guaranteed by the resolver)

- All `flow.source/target` exist; ids are unique.
- Event types are consistent with the seq topology.
- Array order is deterministic (source order).
- ids are stable (`owner.id`) — groundwork for `layout.lock`.

## Open questions

- `TODO`: introduce `BflError.severity: 'error'|'warning'` — currently everything is in one list; a branch-without-label and msg-within-pool are warnings.
- `TODO`: behavior of `:terminate` on a node with outgoing seq — warning or ignore the outgoing edges.
