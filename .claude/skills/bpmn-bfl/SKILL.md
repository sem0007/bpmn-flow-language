---
name: bpmn-bfl
description: BPMN 2.0 basics and the BFL language — how to read, recognize, and correctly write .bfl (a text DSL → BPMN 2.0 XML). Attach it when working with .bfl files, BPMN diagrams, or questions about the notation and process elements.
---

# BPMN 2.0 + BFL — reading, recognizing, writing

A reference for the BPMN 2.0 notation and for the **BFL (BPMN Flow Language)** — the text
DSL of the `bpmn-flow-language` project, which compiles to BPMN 2.0 XML and is rendered
via `bpmn-js`.

## When to apply

- You need to **write** or **fix** a `.bfl` file.
- You need to **read/recognize** an existing `.bfl` or a BPMN diagram.
- A question about BPMN process elements (events, tasks, gateways, pools, flows).

The engine pipeline (details — in `spec/`):
`tokenize → parse → resolve → validate → layout → emit → render`.
BFL is the input (`tokenize`); BPMN 2.0 XML is the output (`emit`).

---

## 1. BPMN 2.0 basics (the minimum)

**BPMN** (Business Process Model and Notation) is the standard graphical notation for
business processes. Key entities:

- **Pool (Participant / Pool)** — a separate process participant (organization,
  system, client). Contains **lanes**.
- **Lane** — a role/department inside a pool; a horizontal band in which the nodes
  lie.
- **Process** — the contents of the main pool: nodes + flows.

**Base nodes:**

| Element | BPMN | Purpose |
|---|---|---|
| Start event | `StartEvent` | entry into the process (no incoming flows) |
| Intermediate event | `IntermediateThrowEvent` | a milestone in the middle (has both entry and exit) |
| End event | `EndEvent` | the end of a branch (no outgoing flows) |
| Terminate event | `EndEvent` + `TerminateEventDefinition` | aborts the whole process |
| Task | `Task` | a unit of work (an action) |
| Exclusive gateway | `ExclusiveGateway` | conditional branch/merge (XOR) |
| Blackbox pool | `Participant` without a process | an external participant, visible only as a "black box" |

**Flows:**

- **Sequence flow** (control flow) — a connection between nodes **inside one pool**.
- **Message flow** (message flow) — a connection **between different pools** (incl. with a blackbox).

**BPMN correctness rules:**

- A process has a start event and at least one end.
- An exclusive gateway branches the flow into mutually exclusive branches or merges them.
- Sequence flow — only inside a pool; message flow — only between pools.
- Every outgoing gateway branch must have a condition label.

**What is supported in this project (MVP):** exactly **6 node types**
(`startEvent`, `intermediateThrowEvent`, `endEvent`, `terminateEndEvent`, `task`,
`exclusiveGateway`) + `blackbox` nodes, and **2 flow types** (`seq`, `msg`).
Verified against `src/ir/model.ts` (the `NodeType` type) and `src/bpmn/emit.ts`.

**Out of MVP** (don't write this in `.bfl` — not supported): subprocesses,
parallel/inclusive gateways (AND/OR), boundary events, timers, manual geometry
override. Direction is for now only `LR` (left to right); `TD` is reserved.
See `intro.md §2`.

---

## 2. The BFL language — how to read and recognize

BFL is line-based text. One file describes one process. Nodes are **declared on first
mention** (the shape is set once), then referenced by `owner.id`.

### Grammar line by line

```
flow LR                          # direction header (optional, defaults to LR)

pool <id> "Title"                # a pool with lanes
  lane <id> "Title"              # a lane (only inside a non-blackbox pool)
pool <id> "Title" :blackbox      # an external pool (no lanes and no shape nodes)

owner.id(text)                   # an event
owner.id[text]                   # a task
owner.id{text?}                  # a gateway
owner.id                         # a blackbox node (owner is a blackbox pool)
owner.id(text):terminate         # a terminate event

A --> B                          # sequence flow (control flow)
A -.-> B                         # message flow
A -->|label| B                   # a flow with a label/condition
A --> B --> C                    # a chain: expands into edges A→B, B→C

# comment              // also a comment
```

- **`owner`** — a lane id (for regular nodes) or a blackbox-pool id (for blackbox nodes).
- **A node's full id** = `owner.id` (e.g. `work.t1`, `fin.pay`).
- **The text** inside the brackets is arbitrary (any characters, spaces, `?`), without a closing
  bracket and without a line break.
- **A label** `|...|` goes between the arrow and the target, trimmed of surrounding spaces.
- Arrows have only two forms: `-->` (seq) and `-.->` (msg). Anything else → a lexer error.

### Recognition table: shape → BPMN type

The event type is inferred **from connectivity** (the resolver, `src/ir/model.ts` `nodeType()`):

| BFL notation | Shape | BPMN type | How to recognize |
|---|---|---|---|
| `owner.id(text)` | event | `startEvent` | **no incoming** seq flows |
| `owner.id(text)` | event | `endEvent` | **no outgoing** seq flows |
| `owner.id(text)` | event | `intermediateThrowEvent` | has **both an entry and an exit** |
| `owner.id(text):terminate` | event+mod | `terminateEndEvent` | the `:terminate` modifier |
| `owner.id[text]` | task | `task` | square brackets |
| `owner.id{text?}` | gateway | `exclusiveGateway` | curly braces |
| `owner.id` (no brackets) | blackbox | `blackbox` | the owner is a `:blackbox` pool |

### How to recognize routing patterns

- **Chain:** `A --> B --> C` — these are two edges (`A→B`, `B→C`), not a "triple connection".
  A label attaches to the nearest preceding edge: `A -->|x| B -->|y| C`.
- **Loop:** an edge pointing to an **earlier** node of the same lane
  (`g -->|no| prep`, where `prep` is declared above). Recognized as a backward return.
- **Skip:** an edge forward **through** intermediate nodes of the same lane.
- **Convergence (convergence / hub):** several edges enter one "merge" node
  (several lines end at `hub.join`).

### Determinism

The same `.bfl` → a **byte-identical** `.bpmn`. Node ids are stable (`owner.id`),
edge ids are issued in declaration order (`f1`, `f2`, …). No randomness/time.
See `spec/12-principles.md §0`.

---

## 3. How to write BFL correctly

### A correct-notation checklist

- Declare each node **with its shape on first mention**; afterwards reference it `owner.id` without brackets.
- **Don't change the shape** of the same id (you can't have `work.x[..]` and later `work.x(..)`) — a shape conflict.
- A regular node's `owner` is an **existing lane**; a blackbox node's `owner` is a **blackbox pool**.
- `lane` — **only inside a non-blackbox pool**; a `:blackbox` pool has no lanes and no shapes.
- **Don't leave lone nodes** without connections — every meaningful line contains at least one edge.
- An exclusive gateway with ≥2 outgoing branches must have **a label on every branch** (`-->|...|`).
- `seq` (`-->`) — inside a pool; `msg` (`-.->`) — between pools (you can't have a seq to/from a blackbox node).

### Examples (working, verbatim from `examples/cases/`)

**A linear process** — start → tasks → finish:

```
flow LR
pool comp "Linear process"
  lane work "Operator"

work.start(Start) --> work.t1[Receive request] --> work.t2[Process request] --> work.t3[Prepare response]
work.t3 --> work.done(Done)
```

**Branching on a gateway** — two mutually exclusive branches converging into a finish:

```
flow LR
pool comp "Two-way branch"
  lane work "Operator"

work.start(Start) --> work.check[Check the request] --> work.g{Request valid?}
work.g -->|yes, continue| work.ok[Fulfill the request]
work.g -->|no, reject| work.bad[Reject the request]
work.ok --> work.done(Done)
work.bad --> work.done
```

**A loop within one lane** — a gateway branch returns to an earlier node:

```
flow LR
pool comp "Loop within one lane"
  lane work "Operator"

work.start(Start) --> work.prep[Prepare a draft] --> work.review[Review the draft]
work.review --> work.g{Draft accepted?}
work.g -->|no, revise| work.prep
work.g -->|yes, approve| work.done(Done)
```

**Message exchange between pools** — several lanes + blackbox pools + `-.->`:

```
flow LR
pool comp "Message exchange"
  lane sale "Sales"
  lane fin  "Finance"
pool client "Client" :blackbox
pool vendor "Vendor" :blackbox

sale.lead(Request arrives) --> sale.qual[Qualify the request] --> fin.invoice[Issue an invoice]
fin.invoice --> fin.pay{Payment received?}
fin.pay -->|yes, close| fin.close(Deal closed)
fin.pay -->|no, remind| fin.invoice

sale.lead -.->|receipt notification| client.c
client.c -.->|payment confirmation| fin.pay
sale.qual -.->|materials request| vendor.v
vendor.v -.->|shipping documents| fin.invoice
```

**Convergence from several lanes into one hub:**

```
flow LR
pool comp "Convergence from two sides"
  lane a "Lane A"
  lane b "Lane B"
  lane hub "Merge"
  lane d "Lane D"
  lane e "Lane E"

a.s1(Start A) --> a.t1[Source A] --> hub.join[Merge results]
b.s2(Start B) --> b.t2[Source B] --> hub.join
d.s4(Start D) --> d.t4[Source D] --> hub.join
e.s5(Start E) --> e.t5[Source E] --> hub.join
hub.join --> hub.done(Done)
```

### Common errors (symptom → cause)

| Message | Cause |
|---|---|
| `unterminated bracket '('` | `)`/`]`/`}` or the label `|` is not closed |
| `unknown arrow form` | the arrow is neither `-->` nor `-.->` |
| `node shape conflict '...'` | one id declared with different shapes |
| `lane '...' in a blackbox pool` | a `lane` inside a `:blackbox` pool |
| `node '...' without a shape outside a blackbox pool` | a bare node whose owner is a regular lane |
| `node '...' with a shape refers to a blackbox pool` | a blackbox node given a bracket shape |
| `sequence flow ... touches a blackbox node` | a `-->` to/from a blackbox (use `-.->`) |
| `lone node without a connection` | a line with a node but no arrows |

---

## 4. BFL → BPMN 2.0: the mapping

Emit (`src/bpmn/emit.ts`, `spec/08-emit.md`) builds the object model via
`bpmn-moddle`:

| BFL | IR type | BPMN 2.0 |
|---|---|---|
| `(...)` start | `startEvent` | `bpmn:StartEvent` |
| `(...)` middle | `intermediateThrowEvent` | `bpmn:IntermediateThrowEvent` |
| `(...)` finish | `endEvent` | `bpmn:EndEvent` |
| `(...):terminate` | `terminateEndEvent` | `bpmn:EndEvent` + `bpmn:TerminateEventDefinition` |
| `[...]` | `task` | `bpmn:Task` |
| `{...?}` | `exclusiveGateway` | `bpmn:ExclusiveGateway` |
| bare node | `blackbox` | an endpoint in `bpmn:Participant` (no shape) |
| `-->` | `seq` | `bpmn:SequenceFlow` |
| `-.->` | `msg` | `bpmn:MessageFlow` (to the **pool** for the blackbox end) |
| `pool` | — | `bpmn:Participant` (+ `bpmn:Process` for the main one) |
| `lane` | — | `bpmn:Lane` in `bpmn:LaneSet` |

The geometry (`Geometry` from `layout`) is placed into `bpmndi:BPMNShape` / `bpmndi:BPMNEdge`
with `dc:Bounds` and `di:waypoint`. Edge labels → `bpmndi:BPMNLabel`.

---

## 5. Where to look next

- `spec/00-overview.md` — the pipeline and the contracts between stages.
- `spec/01-contracts.md` — all data types (Token / AST / IR / Geometry).
- `spec/08-emit.md` — the specifics of emitting to BPMN 2.0 XML.
- `spec/12-principles.md` — the cross-cutting principles (determinism, the space model, arrows).
- `spec/13-conditions.md` — the condition matrix for edge routing.
- `examples/cases/*.bfl` — the full set of example fixtures.

> A project principle: the documentation does not invent syntax. Every example and every
> table cell is verified against the sources (`src/bfl/lexer.ts`, `src/ir/model.ts`,
> `src/bpmn/emit.ts`, `examples/cases/`), not from memory.
