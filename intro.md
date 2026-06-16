
# Task for Claude Code: BFL — BPMN Flow Language (MVP)

## 1. Goal

Build a tool that deterministically generates a valid BPMN 2.0 diagram from a textual flow description (an extended Mermaid syntax, hereafter **BFL**), with automatic layout, and renders it in `bpmn-js`.

Principle: **we drive meaning (the flow), not coordinates.** The same `.bfl` always produces the same clean diagram. Layout is a pure function of the BFL.

The key layout requirement: **a single sequential flow passing through lanes/pools** (nodes line up in layers along the flow direction; the lane sets the cross-axis coordinate), with arrows routed orthogonally without overlapping blocks.

## 2. MVP scope (what's in)

- Parser BFL → AST → semantic model (IR).
- Layout engine `layout(IR) → geometry` (node coordinates + edge bend points).
- BPMN 2.0 XML generator (semantic + BPMNDI) from IR + geometry.
- Rendering in `bpmn-js` (read-only viewer) + an `.bpmn` export button.
- Support for: one main pool with lanes + external stub pools (black box); events (start/intermediate/end), tasks, exclusive gateways; sequence flow and message flow; labels on arrows; branching and one feedback edge (loop).

## 3. Non-goals (NOT in MVP — separate sprints)

- Manual edits to geometry and persisting them (`layout.lock`).
- Reverse conversion `.bpmn → BFL`.
- MCP integration.
- Subprocesses, multiple lane-bearing pools, boundary events, parallel/inclusive gateways.
- On-canvas editing (we use the Viewer, not the Modeler).

## 4. Technology stack

- **Language:** TypeScript.
- **Build / dev server:** Vite.
- **Rendering:** `bpmn-js` (the `bpmn-js` package, class `NavigatedViewer`).
- **BPMN model / serialization:** `bpmn-moddle` (build the object model and serialize it to XML, rather than gluing strings by hand).
- **Tests:** Vitest (snapshot tests for determinism + layout-invariant checks).

### Important rationale (record it in the README)
The official `bpmn-auto-layout` (bpmn.io) **is not suitable**: it lays out only the process of the first collaboration participant and does not lay out message flows. So we write our own layer for multi-pool layout. Third-party engines (ELK/elkjs, dagre) understand graphs but not BPMN semantics (pools, lanes, sequence vs message) — they can be used as a backend for layered layout in a later step, but for the MVP we implement our own deterministic algorithm (section 7) to keep full control over "the sequential flow between lanes".

## 5. BFL grammar (agreed syntax)

An extension of Mermaid. Close to it, but with pools/lanes and BPMN types.

### 5.1 Header
```
flow LR        # direction: LR (left to right, default) or TD (top to bottom)
```

### 5.2 Declaring pools and lanes
```
pool org "Our organization"
  lane mgmt "Management"
  lane pto  "Engineering"
  lane site "Production"
pool zak "Client / general contractor" :blackbox
pool sk  "Site supervision / oversight"  :blackbox
```
- `pool <id> ["title"] [:blackbox]` — a pool. `:blackbox` = a collapsed stub pool (no lanes and no internal nodes, only participates in message flow).
- `lane <id> "title"` — a lane (only inside a non-empty pool, indented). Declaration order = top-to-bottom lane order.
- Lanes are unique globally by `id` (so that `lane.node` resolves unambiguously).

### 5.3 Nodes — namespace prefix + bracket shape
A node is declared by its first mention in the connections; no separate declaration is needed. The prefix = the lane (or the blackbox pool).
- `lane.id[Text]` — a **task**, rectangle.
- `lane.id(Text)` — an **event**, circle. The event type is inferred from connectivity:
  - no incoming sequence flow → `startEvent`
  - no outgoing sequence flow → `endEvent`
  - otherwise → `intermediateThrowEvent`
  - modifier `(Text):terminate` → terminateEndEvent.
- `lane.id{Text}` — an **exclusive gateway** (exclusiveGateway), diamond.
- A node in a blackbox pool: `pool.id` with no text/shape (e.g. `sk.osv`) — rendered as a message-flow docking point on the pool boundary (in the MVP — just an endpoint on the pool; there are no separate shapes inside the black box).

### 5.4 Connections
- `A --> B` — **sequence flow** (inside a pool, may cross lanes).
- `A -.-> B` — **message flow** (between pools).
- `A -->|label| B` and `A -.->|label| B` — a connection with a label.
- Chains: `A --> B --> C` are allowed.
- A feedback edge (loop) is written with a plain `-->`; the engine detects the back-edge itself (section 7).

### 5.5 Example (a fragment of our process)
```
flow LR
pool org "Our organization"
  lane mgmt   "Management"
  lane tender "Tender / estimating"
  lane pto    "Engineering"
  lane site   "Production · site foreman"
pool zak "Client / general contractor" :blackbox
pool sk  "Site supervision / oversight"  :blackbox

tender.start(Lead / tender) --> mgmt.go[Decision to bid] --> tender.vk[Receive tender docs]
tender.vk --> tender.obj[Take off quantities] --> tender.price[Price the work] --> tender.kp[Estimate and proposal]
tender.kp --> mgmt.appr[Approve the price] --> tender.gtype{Deal type?}
tender.gtype -->|public tender| tender.gos[Submit on the platform]
tender.gtype -->|commercial| mgmt.neg[Negotiations]
tender.gos --> tender.gres{Outcome?}
mgmt.neg --> tender.gres
tender.gres -->|lost| tender.lost(Lost):terminate
tender.gres -->|won| mgmt.sign[Sign the contract] --> mgmt.contract(Contract signed)
mgmt.contract --> pto.rd[Incoming review of design docs] --> pto.ppr[Work plan and safety docs]
pto.aosr[Prepare inspection and as-built docs] --> pto.gate{Section closed?}
pto.gate -->|more sections| site.smr[Construction works and logs]
pto.gate -->|all closed| pto.ks[Close out the certificates] --> pto.accept[Acceptance and handover] --> pto.done(Object delivered)

zak.p -.->|tender + design docs| tender.vk
tender.kp -.->|proposal / bid| zak.p
site.hide[Present concealed works] -.->|inspection| sk.osv
sk.osv -.->|signatures| pto.aosr
```

## 6. Architecture and data flow

```
flow.bfl
  → [lexer] tokens
  → [parser] AST
  → [resolver] IR (semantic model: pools, lanes, nodes, flows; types inferred)
  → [layout] geometry (node bounds + edge waypoints + pool/lane bounds)
  → [emit] bpmn-moddle model → BPMN 2.0 XML (semantic + BPMNDI)
  → [render] bpmn-js NavigatedViewer.importXML
  → [export] download .bpmn
```

Each step is a pure function, tested in isolation. `IR` and `geometry` are serializable structures (handy for snapshots).

## 7. Layout algorithm (core, specification)

Goal: a sequential flow along the direction axis, the lane sets the cross axis; orthogonal routing without overlaps. Described for `flow LR` (for `TD` — swap the axes).

### 7.1 Layers (X axis) — from connections, automatically
1. Build a graph from sequence flow only.
2. Determine **back-edges**: an edge is a back-edge if its target is already an ancestor of its source (a cycle). Find them with a depth-first traversal; back-edges are excluded from layer computation and marked for "loop" routing.
3. `layer(n)` = the length of the longest path from any start node to `n` along direct sequence flow. (Start nodes: those with no incoming direct sequence flow.)
4. `x(n) = MARGIN_X + layer(n) * (COL_W + COL_GAP)`.

### 7.2 Lanes (Y axis)
1. Lanes are horizontal bands in declaration order. Band height `LANE_H` (fixed, e.g. 120).
2. `y(n) = lane.top + (LANE_H - nodeHeight)/2` (node centered on the lane's mid-line).
3. Blackbox-pool nodes get no coordinates (they have no "shapes"); message flow docks to the pool boundary.

### 7.3 Collision resolution
- If two nodes in the same lane have the same `layer`, shift the later one (by flow order) to `layer+1` and cascade-shift its descendants.
- Nodes of different lanes on the same layer are fine (same X, different Y).

### 7.4 Pool/lane geometry
- Main pool: width = `max(x+w) + MARGIN`, height = `Σ LANE_H`. On the left — the pool header (vertical) + lane headers.
- Black box pools: full-width horizontal bands, height `BB_H` (e.g. 60), placed above the main pool (if the pool has incoming message flow from above) and below it, with a gap of `POOL_GAP`. Order: the first declared blackbox on top, the rest below (or per config).

### 7.5 Edge routing (orthogonal)
- **Sequence, same lane, adjacent layers:** a straight horizontal segment (source right edge → target left edge).
- **Sequence, different lanes:** 3 bends — exit sideways, a vertical in the **channel** between layers, entry into the target. The channel = a reserved vertical strip in the `COL_GAP` gap; each crossing edge is assigned its own horizontal offset within the channel so the verticals don't merge.
- **Back-edge (loop):** route below the lower boundary of the source lane (or above — per config), horizontally back, up into the target. A separate horizontal channel under the lanes.
- **Message flow:** a vertical from the top/bottom center of the node to the boundary of the corresponding blackbox pool at the same X; dashed style, open arrowhead.
- Invariant: no edge passes through the bounding box of a foreign node.

### 7.6 Parameters (move to config)
`MARGIN_X, MARGIN_Y, COL_W, COL_GAP, LANE_H, BB_H, POOL_GAP, node sizes by type (task 130×70, event 36×36, gateway 50×50), header widths`.

## 8. BPMN generation (emit)

Via `bpmn-moddle`. Structure:
- `bpmn:definitions` → `bpmn:collaboration` with a `bpmn:participant` per pool.
  - main pool: `processRef` → `bpmn:process` with `bpmn:laneSet` (one `bpmn:lane` per lane, with `flowNodeRef`), nodes, and `bpmn:sequenceFlow`.
  - blackbox pools: a participant without `processRef` (or with an empty process), `isHorizontal=true`.
  - `bpmn:messageFlow` — in the collaboration.
- `bpmndi:BPMNDiagram` → `BPMNPlane`:
  - `BPMNShape` per participant/lane/node with `dc:Bounds` from geometry (`isHorizontal=true` for pools/lanes).
  - `BPMNEdge` per flow with `di:waypoint` from routing.
  - labels: `name` on the flow + when needed a `BPMNLabel` with `Bounds` at the middle waypoint.

The result must import into `bpmn-js` without warnings and open in Camunda Modeler / bpmn.io.

## 9. Project structure

```
bfl/
  package.json
  vite.config.ts
  index.html
  src/
    bfl/
      lexer.ts
      parser.ts
      ast.ts
    ir/
      model.ts          # IR types + resolver (event-type inference, reference validation)
    layout/
      layout.ts         # the algorithm of section 7
      config.ts         # parameters of section 7.6
      routing.ts        # channels and waypoints
    bpmn/
      emit.ts           # IR+geometry → bpmn-moddle → XML
    render/
      viewer.ts         # bpmn-js NavigatedViewer + .bpmn export
    main.ts             # wiring: BFL textarea → pipeline → render
  examples/
    lifecycle.bfl       # full example from our process
  test/
    fixtures/*.bfl
    *.test.ts
```

MVP UI: BFL textarea on the left, bpmn-js canvas on the right; redraw on change; "Render" and "Export .bpmn" buttons. `examples/lifecycle.bfl` is loaded by default.

## 10. Milestones (incremental)

1. **Parser.** lexer + parser + AST; errors with line numbers. Grammar tests.
2. **IR + resolver.** Event-type inference from connectivity, validation (unknown lane, duplicate id, dangling reference). Tests.
3. **Layout: linear case.** One pool, one lane, a straight chain. Invariant: no overlaps.
4. **Layout: lanes + branching + loop.** Layers, collisions, channels, back-edge.
5. **Layout: message flow + blackbox pools.**
6. **Emit BPMN + bpmn-js render + export.** Import with no warnings.
7. **Full example `lifecycle.bfl`** renders cleanly.

## 11. Acceptance criteria

- **Determinism:** the same `.bfl` → byte-identical `.bpmn` (snapshot test).
- **Validity:** the generated XML imports into `bpmn-js` with zero warnings; opens in Camunda Modeler.
- **Layout invariants** (automated geometry tests):
  - node bounding boxes do not overlap;
  - no edge passes through a foreign node;
  - all nodes of a lane lie inside the lane's band;
  - verticals of different edges in the same channel do not coincide.
- **Flow is sequential:** for a straight chain `layer` strictly increases; nodes do not "jump" backward in X (except those marked as back-edges).
- **The full example** `lifecycle.bfl` reads visually as a single left-to-right flow through the lanes, with message flows as tidy verticals to the blackbox pools.
- The parser produces clear errors with line numbers on malformed BFL.

## 12. Test fixtures (minimum)

1. `linear.bfl` — start → task → task → end (one lane).
2. `branch.bfl` — gateway with two outgoing branches and a merge.
3. `loop.bfl` — back-edge (loop backward).
4. `message.bfl` — a main-pool node ↔ a blackbox pool via `-.->`.
5. `lifecycle.bfl` — the full process (section 5.5, extended to the end).

## 13. Notes for the future (out of MVP, leave extension points)

- A `layout.lock` layer: geometry overrides keyed by stable `id`s of nodes/edges, applied after `layout()`. Hence node `id`s must be stable and derived from the BFL (`lane.id`), not generated randomly.
- The layout backend can be swapped to elkjs (layered + orthogonal routing), keeping the `layout(IR) → geometry` contract.
- Reverse conversion `.bpmn → BFL` (via `bpmn-moddle`) to import third-party diagrams.
- MCP operations over BFL: `read/parse/mutate/layout/export` — operating on the IR, not the geometry.
