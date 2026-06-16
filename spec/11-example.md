# 11 — End-to-end example

One small `.bfl` is shown across **all pipeline contracts** — a clear demonstration of the connecting mechanisms from [`00-overview.md`](00-overview.md). The geometry numbers are illustrative (they depend on `config`); the structure is exact.

*Note: the pixel coordinates below are illustrative — regenerate them from the current pipeline.*

## Syntax example (BFL)

```
flow LR
pool org "Organization"
  lane sales "Sales"
  lane mgmt  "Management"
pool cust "Client" :blackbox

sales.start(Request) --> mgmt.check{Approve?}
mgmt.check -->|yes| sales.do[Do the work] --> sales.fin(Done)
mgmt.check -->|no|  sales.rej(Reject):terminate
sales.do -.->|notification| cust.n
```

Covers: an LR header; a main pool with 2 lanes + a blackbox pool; start/end events; terminateEnd; an exclusiveGateway with two **labeled** branches; sequence flow and message flow.

## Syntax cheat sheet (intro §5)

| Notation                   | Meaning                                            |
|----------------------------|----------------------------------------------------|
| `flow LR` / `flow TD`      | direction (MVP — LR only)                          |
| `pool id "title"`          | a main pool                                        |
| `pool id "title" :blackbox`| a collapsed stub pool                              |
| `  lane id "title"`        | a lane inside a non-empty pool                     |
| `lane.id[Text]`            | a task                                             |
| `lane.id(Text)`            | an event (type — by connectivity)                 |
| `lane.id(Text):terminate`  | terminateEndEvent                                  |
| `lane.id{Text}`            | an exclusive gateway                               |
| `pool.id` (no shape)       | an endpoint in a blackbox pool                     |
| `A --> B`                  | sequence flow                                      |
| `A -.-> B`                 | message flow                                       |
| `A -->\|label\| B`         | a connection with a label                          |
| `A --> B --> C`            | a chain                                            |

---

## 1. Token[] (lexer) — fragment

```jsonc
[
  { kind: "KW_FLOW", value: "flow", line: 1, col: 1 },
  { kind: "DIR",     value: "LR",   line: 1, col: 6 },
  { kind: "NEWLINE", value: "",     line: 1, col: 8 },
  { kind: "KW_POOL", value: "pool", line: 2, col: 1 },
  { kind: "IDENT",   value: "org",  line: 2, col: 6 },
  { kind: "STRING",  value: "Organization", line: 2, col: 10 },
  // lane sales / lane mgmt / pool cust :blackbox ...
  { kind: "NODE", owner: "sales", id: "start", shape: "(", text: "Request",   line: 7, col: 1 },
  { kind: "ARROW_SEQ", value: "-->", line: 7, col: 21 },
  { kind: "NODE", owner: "mgmt", id: "check", shape: "{", text: "Approve?",   line: 7, col: 25 },
  { kind: "NEWLINE", value: "", line: 7 },
  { kind: "NODE", owner: "mgmt", id: "check", shape: "{", text: "Approve?",   line: 8, col: 1 },
  { kind: "ARROW_SEQ", value: "-->", line: 8, col: 11 },
  { kind: "LABEL", value: "yes", line: 8, col: 12 },
  { kind: "NODE", owner: "sales", id: "do", shape: "[", text: "Do the work", line: 8 },
  // ...
  { kind: "NODE", owner: "sales", id: "do", shape: "[", text: "Do the work", line: 11 },
  { kind: "ARROW_MSG", value: "-.->", line: 11 },
  { kind: "LABEL", value: "notification", line: 11 },
  { kind: "NODE", owner: "cust", id: "n", shape: "bb", line: 11 },
  { kind: "EOF", value: "", line: 12 }
]
```
(The node `mgmt.check` appears in the tokens twice — on lines 7 and 8; the parser registers it once, by first appearance.)

## 2. AST (parser)

```jsonc
{
  header: { dir: "LR" },
  pools: [
    { id: "org",  title: "Organization", blackbox: false,
      lanes: [ { id: "sales", title: "Sales" }, { id: "mgmt", title: "Management" } ] },
    { id: "cust", title: "Client", blackbox: true, lanes: [] }
  ],
  nodes: [
    { ownerId: "sales", id: "start", shape: "event",   text: "Request",     line: 7 },
    { ownerId: "mgmt",  id: "check", shape: "gateway", text: "Approve?",    line: 7 },
    { ownerId: "sales", id: "do",    shape: "task",    text: "Do the work", line: 8 },
    { ownerId: "sales", id: "fin",   shape: "event",   text: "Done",        line: 8 },
    { ownerId: "sales", id: "rej",   shape: "event",   text: "Reject", modifier: "terminate", line: 9 },
    { ownerId: "cust",  id: "n",     shape: "blackbox", line: 11 }
  ],
  edges: [
    { from: "sales.start", to: "mgmt.check", kind: "seq", line: 7 },
    { from: "mgmt.check",  to: "sales.do",   kind: "seq", label: "yes", line: 8 },
    { from: "sales.do",    to: "sales.fin",  kind: "seq", line: 8 },
    { from: "mgmt.check",  to: "sales.rej",  kind: "seq", label: "no",  line: 9 },
    { from: "sales.do",    to: "cust.n",     kind: "msg", label: "notification", line: 11 }
  ]
}
```

## 3. IR (resolver) — event types inferred from connectivity

```jsonc
{
  dir: "LR",
  pools: [
    { id: "org",  title: "Organization", blackbox: false, laneIds: ["sales","mgmt"] },
    { id: "cust", title: "Client",       blackbox: true,  laneIds: [] }
  ],
  lanes: [
    { id: "sales", title: "Sales",      poolId: "org" },
    { id: "mgmt",  title: "Management", poolId: "org" }
  ],
  nodes: [
    { id: "sales.start", ownerId: "sales", type: "startEvent",        text: "Request" },
    { id: "mgmt.check",  ownerId: "mgmt",  type: "exclusiveGateway",  text: "Approve?" },
    { id: "sales.do",    ownerId: "sales", type: "task",              text: "Do the work" },
    { id: "sales.fin",   ownerId: "sales", type: "endEvent",          text: "Done" },
    { id: "sales.rej",   ownerId: "sales", type: "terminateEndEvent", text: "Reject" },
    { id: "cust.n",      ownerId: "cust",  type: "blackbox" }
  ],
  flows: [
    { id: "f1", source: "sales.start", target: "mgmt.check", kind: "seq" },
    { id: "f2", source: "mgmt.check",  target: "sales.do",   kind: "seq", label: "yes" },
    { id: "f3", source: "sales.do",    target: "sales.fin",  kind: "seq" },
    { id: "f4", source: "mgmt.check",  target: "sales.rej",  kind: "seq", label: "no" },
    { id: "f5", source: "sales.do",    target: "cust.n",     kind: "msg", label: "notification" }
  ]
}
```
Type inference: `start` — no incoming seq → `startEvent`; `fin` — no outgoing seq → `endEvent`; `rej` — `:terminate` → `terminateEndEvent`.

## 4. Geometry (layout) — uniform grid (numbers are illustrative)

```jsonc
{
  dir: "LR",
  pools: [
    { id: "org",  blackbox: false, bounds: { x: 160, y: 0,   w: 760, h: 240 } },
    { id: "cust", blackbox: true,  bounds: { x: 160, y: 280, w: 760, h: 60  } }   // band below the pool, POOL_GAP=40
  ],
  lanes: [
    { id: "sales", bounds: { x: 190, y: 0,   w: 730, h: 120 } },
    { id: "mgmt",  bounds: { x: 190, y: 120, w: 730, h: 120 } }
  ],
  nodes: [
    { id: "sales.start", bounds: { x: 222, y: 42,  w: 36,  h: 36 } },   // layer 0, lane sales
    { id: "mgmt.check",  bounds: { x: 415, y: 155, w: 50,  h: 50 } },   // layer 1, lane mgmt
    { id: "sales.do",    bounds: { x: 575, y: 25,  w: 130, h: 70 } },   // layer 2, lane sales (wider for text)
    { id: "sales.fin",   bounds: { x: 822, y: 42,  w: 36,  h: 36 } },   // layer 3, lane sales
    { id: "sales.rej",   bounds: { x: 622, y: 162, w: 36,  h: 36 } }    // layer 2, lane mgmt
  ],
  edges: [
    { id: "f1", waypoints: [ {x:258,y:60}, {x:440,y:60}, {x:440,y:155} ] },
    { id: "f2", waypoints: [ {x:465,y:180}, {x:520,y:180}, {x:520,y:60}, {x:575,y:60} ], labelPos: {x:520,y:118} },
    { id: "f3", waypoints: [ {x:705,y:60}, {x:822,y:60} ] },
    { id: "f4", waypoints: [ {x:440,y:205}, {x:622,y:205}, {x:622,y:198} ], labelPos: {x:530,y:205} },
    { id: "f5", waypoints: [ {x:640,y:95}, {x:640,y:280} ], labelPos: {x:648,y:200} }
  ],
  canvas: { x: 0, y: 0, w: 960, h: 360 }
}
```
Uniform grid: column centers 258→458→658→858 (`COL_STEP=200`); `cust.n` has no coordinates — message flow `f5` docks to the top boundary of the blackbox pool `cust` (y=280) at the X of `sales.do`'s center.

## 5. BPMN 2.0 XML (emit) — fragment

```xml
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
                  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
                  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
                  xmlns:di="http://www.omg.org/spec/DD/20100524/DI" id="Definitions_1">
  <bpmn:collaboration id="Collaboration_1">
    <bpmn:participant id="org"  name="Organization" processRef="Process_org"/>
    <bpmn:participant id="cust" name="Client"/>                 <!-- blackbox: no processRef -->
    <bpmn:messageFlow id="f5" name="notification" sourceRef="sales.do" targetRef="cust"/>
  </bpmn:collaboration>
  <bpmn:process id="Process_org">
    <bpmn:laneSet>
      <bpmn:lane id="sales" name="Sales">
        <bpmn:flowNodeRef>sales.start</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>sales.do</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>sales.fin</bpmn:flowNodeRef>
        <bpmn:flowNodeRef>sales.rej</bpmn:flowNodeRef>
      </bpmn:lane>
      <bpmn:lane id="mgmt" name="Management">
        <bpmn:flowNodeRef>mgmt.check</bpmn:flowNodeRef>
      </bpmn:lane>
    </bpmn:laneSet>
    <bpmn:startEvent id="sales.start" name="Request"/>
    <bpmn:exclusiveGateway id="mgmt.check" name="Approve?"/>
    <bpmn:task id="sales.do" name="Do the work"/>
    <bpmn:endEvent id="sales.fin" name="Done"/>
    <bpmn:endEvent id="sales.rej" name="Reject"><bpmn:terminateEventDefinition/></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="sales.start" targetRef="mgmt.check"/>
    <bpmn:sequenceFlow id="f2" name="yes" sourceRef="mgmt.check" targetRef="sales.do"/>
    <bpmn:sequenceFlow id="f3" sourceRef="sales.do" targetRef="sales.fin"/>
    <bpmn:sequenceFlow id="f4" name="no"  sourceRef="mgmt.check" targetRef="sales.rej"/>
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diagram_1">
    <bpmndi:BPMNPlane id="Plane_1" bpmnElement="Collaboration_1">
      <bpmndi:BPMNShape bpmnElement="org" isHorizontal="true"><dc:Bounds x="160" y="0" width="760" height="240"/></bpmndi:BPMNShape>
      <bpmndi:BPMNShape bpmnElement="cust" isHorizontal="true"><dc:Bounds x="160" y="280" width="760" height="60"/></bpmndi:BPMNShape>
      <bpmndi:BPMNShape bpmnElement="sales" isHorizontal="true"><dc:Bounds x="190" y="0" width="730" height="120"/></bpmndi:BPMNShape>
      <bpmndi:BPMNShape bpmnElement="mgmt"  isHorizontal="true"><dc:Bounds x="190" y="120" width="730" height="120"/></bpmndi:BPMNShape>
      <bpmndi:BPMNShape bpmnElement="sales.start"><dc:Bounds x="222" y="42" width="36" height="36"/></bpmndi:BPMNShape>
      <bpmndi:BPMNShape bpmnElement="mgmt.check"><dc:Bounds x="415" y="155" width="50" height="50"/></bpmndi:BPMNShape>
      <bpmndi:BPMNShape bpmnElement="sales.do"><dc:Bounds x="575" y="25" width="130" height="70"/></bpmndi:BPMNShape>
      <bpmndi:BPMNShape bpmnElement="sales.fin"><dc:Bounds x="822" y="42" width="36" height="36"/></bpmndi:BPMNShape>
      <bpmndi:BPMNShape bpmnElement="sales.rej"><dc:Bounds x="622" y="162" width="36" height="36"/></bpmndi:BPMNShape>
      <bpmndi:BPMNEdge bpmnElement="f1"><di:waypoint x="258" y="60"/><di:waypoint x="440" y="60"/><di:waypoint x="440" y="155"/></bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge bpmnElement="f2">
        <di:waypoint x="465" y="180"/><di:waypoint x="520" y="180"/><di:waypoint x="520" y="60"/><di:waypoint x="575" y="60"/>
        <bpmndi:BPMNLabel><dc:Bounds x="520" y="118" width="20" height="14"/></bpmndi:BPMNLabel>
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge bpmnElement="f3"><di:waypoint x="705" y="60"/><di:waypoint x="822" y="60"/></bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge bpmnElement="f4">
        <di:waypoint x="440" y="205"/><di:waypoint x="622" y="205"/><di:waypoint x="622" y="198"/>
        <bpmndi:BPMNLabel><dc:Bounds x="530" y="205" width="22" height="14"/></bpmndi:BPMNLabel>
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge bpmnElement="f5">
        <di:waypoint x="640" y="95"/><di:waypoint x="640" y="280"/>
        <bpmndi:BPMNLabel><dc:Bounds x="648" y="200" width="70" height="14"/></bpmndi:BPMNLabel>
      </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>
```

This XML is what `emit` hands to `render`/`export`: it imports into `bpmn-js` without warnings and opens in Camunda Modeler.
