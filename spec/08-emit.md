# 08 — Emit (`src/bpmn/emit.ts`)

## Purpose

From `IR` + `Geometry`, assemble a `bpmn-moddle` object model and serialize it to BPMN 2.0 XML (semantic + BPMNDI). **We build a model rather than gluing strings** (intro §8) — this guarantees valid namespaces and correct serialization.

- **Input:** `IR`, `Geometry`
- **Output:** `Promise<string>` (XML)

## Function

```ts
/** IR + geometry → BPMN 2.0 XML. */
async function emit(ir: IR, geom: Geometry): Promise<string>
```

Internal helpers build moddle subtrees and assemble them into `bpmn:definitions`:

```ts
function buildCollaboration(ir): ModdleElement   // participants + messageFlows
function buildProcess(ir): ModdleElement         // laneSet + flowNodes + sequenceFlows
function buildDiagram(ir, geom): ModdleElement   // BPMNDiagram/Plane: shapes + edges
function nodeElement(node: IrNode): ModdleElement // start/end/terminate/intermediate/task/gateway
```

## XML structure (intro §8)

### Semantic
- `bpmn:definitions` (namespaces bpmn/bpmndi/dc/di) →
  - `bpmn:collaboration`:
    - a `bpmn:participant` per pool;
      - main: `processRef` → `bpmn:process`;
      - blackbox: a participant **without** `processRef`.
    - a `bpmn:messageFlow` per `flow.kind==='msg'` (`sourceRef`=node, `targetRef`=blackbox **pool**).
  - `bpmn:process` (main):
    - `bpmn:laneSet` → a `bpmn:lane` per lane, with a list of `bpmn:flowNodeRef` (the lane's node ids);
    - node elements: `bpmn:startEvent`, `bpmn:endEvent` (with `bpmn:terminateEventDefinition` for terminate), `bpmn:intermediateThrowEvent`, `bpmn:task`, `bpmn:exclusiveGateway`;
    - a `bpmn:sequenceFlow` per `flow.kind==='seq'` (`name`=label).

### BPMNDI
- `bpmndi:BPMNDiagram` → `bpmndi:BPMNPlane bpmnElement="Collaboration_1"`:
  - a `bpmndi:BPMNShape` per participant/lane/node with `dc:Bounds` from `Geometry`; `isHorizontal="true"` for pools and lanes.
  - a `bpmndi:BPMNEdge` per flow with `di:waypoint` from `EdgeGeom.waypoints`.
  - labels: `name` on the flow + a `bpmndi:BPMNLabel` with `dc:Bounds` from `EdgeGeom.labelPos` (when there is a label).

## Type mapping

| `IrNode.type`            | BPMN element                                           |
|--------------------------|--------------------------------------------------------|
| `startEvent`             | `bpmn:startEvent`                                       |
| `intermediateThrowEvent` | `bpmn:intermediateThrowEvent`                          |
| `endEvent`               | `bpmn:endEvent`                                         |
| `terminateEndEvent`      | `bpmn:endEvent` + `bpmn:terminateEventDefinition`      |
| `task`                   | `bpmn:task`                                             |
| `exclusiveGateway`       | `bpmn:exclusiveGateway`                                 |
| `blackbox`               | no shape; participates as the `targetRef` of a messageFlow to the pool|

## Lanes and labels in the DI (important)

- Every `bpmn:lane` **must** be registered so that its `bpmndi:BPMNShape` gets a `bpmnElement` — otherwise bpmn-js will not link the shape to the lane and **will not render the lanes**. (We register the lane elements in `reg` when creating the laneSet.)
- A `BPMNShape` of a shape with `NodeGeom.labelBounds` gets a `bpmndi:BPMNLabel` with those bounds (the external label of an event/gateway).

## Determinism (critical — intro §11)

- All collections are traversed in IR order (source order). No `Object.keys`/`Set` iteration over a non-deterministic key.
- Element ids = the stable ids from the IR (`owner.id`, `f1…`), plus fixed wrapper ids (`Collaboration_1`, `Process_org`, `Diagram_1`, `Plane_1`).
- `bpmn-moddle` serializes attributes in a fixed schema order → one `(IR,Geometry)` yields **byte-identical** XML. This is exactly the snapshot invariant.

## Criterion

The result imports into `bpmn-js` **without warnings** and opens in Camunda Modeler / bpmn.io (intro §11). Smoke test: re-parse the output through `bpmn-moddle.fromXML` without errors.

## Open questions

- `TODO`: link `bpmn:sequenceFlow` to the nodes' `incoming/outgoing` (some validators require it) — add it if bpmn-js gives warnings without it.
- `TODO`: precise `dc:Bounds` for `BPMNLabel` (label width/height) — estimate via the same text metrics as in sizing.
