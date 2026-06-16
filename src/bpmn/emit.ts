// Emit — see spec/08-emit.md. IR + Geometry → BPMN 2.0 XML via bpmn-moddle.
// Build an object model; do not glue strings. Deterministic ordering = IR order.
//
// bpmn-moddle reference properties (bpmnElement, sourceRef, targetRef, processRef,
// flowNodeRef, incoming, outgoing) must hold the referenced ModdleElement *objects*,
// not id strings — otherwise they serialize as "undefined". We register every
// semantic element by id and wire object references throughout.

import BpmnModdle from 'bpmn-moddle';
import type { ModdleElement } from 'bpmn-moddle';
import type { IR, IrNode } from '../ir/model';
import type { Bounds, EdgeGeom, Geometry, Point } from '../layout/types';
import { labelBounds, displayLabel } from '../layout/routing';

const COLLABORATION_ID = 'Collaboration_1';
const DIAGRAM_ID = 'Diagram_1';
const PLANE_ID = 'Plane_1';

function processIdOf(poolId: string): string {
  return `Process_${poolId}`;
}

/** IR + geometry → BPMN 2.0 XML. */
export async function emit(ir: IR, geom: Geometry): Promise<string> {
  const moddle = new BpmnModdle();

  /** Registry: BPMN element id → semantic ModdleElement (for object refs). */
  const reg = new Map<string, ModdleElement>();

  const dcBounds = (b: Bounds): ModdleElement =>
    moddle.create('dc:Bounds', { x: b.x, y: b.y, width: b.w, height: b.h });

  const mainPool = ir.pools.find((p) => !p.blackbox);
  const nodeById = new Map(ir.nodes.map((n) => [n.id, n]));

  // --- process (build first so participants/refs can point to it) ---
  let process: ModdleElement | undefined;
  if (mainPool) {
    process = buildProcess(moddle, ir, mainPool.id, mainPool.laneIds, reg);
    reg.set(processIdOf(mainPool.id), process);
  }

  // --- collaboration: participants + message flows ---
  const participants: ModdleElement[] = ir.pools.map((p) => {
    const attrs: Record<string, unknown> = { id: p.id, name: p.title };
    if (!p.blackbox && process) attrs.processRef = process;
    const part = moddle.create('bpmn:Participant', attrs);
    reg.set(p.id, part); // pools are referenced by their own id
    return part;
  });

  const messageFlows: ModdleElement[] = [];
  for (const f of ir.flows) {
    if (f.kind !== 'msg') continue;
    const src = nodeById.get(f.source);
    const tgt = nodeById.get(f.target);
    // blackbox endpoint resolves to its POOL participant
    const sourceId = src && src.type === 'blackbox' ? src.ownerId : f.source;
    const targetId = tgt && tgt.type === 'blackbox' ? tgt.ownerId : f.target;
    const attrs: Record<string, unknown> = { id: f.id };
    const sourceRef = reg.get(sourceId);
    const targetRef = reg.get(targetId);
    if (sourceRef) attrs.sourceRef = sourceRef;
    if (targetRef) attrs.targetRef = targetRef;
    if (f.label) attrs.name = displayLabel(f.label);
    const mf = moddle.create('bpmn:MessageFlow', attrs);
    reg.set(f.id, mf); // register so the BPMNEdge gets bpmnElement → bpmn-js renders it
    messageFlows.push(mf);
  }

  const collaboration = moddle.create('bpmn:Collaboration', {
    id: COLLABORATION_ID,
    participants,
    messageFlows,
  });
  reg.set(COLLABORATION_ID, collaboration);

  // --- diagram ---
  const plane = buildPlane(moddle, ir, geom, dcBounds, reg);
  const diagram = moddle.create('bpmndi:BPMNDiagram', { id: DIAGRAM_ID, plane });

  const rootElements: ModdleElement[] = [collaboration];
  if (process) rootElements.push(process);
  const definitions = moddle.create('bpmn:Definitions', {
    id: 'Definitions_1',
    rootElements,
    diagrams: [diagram],
  });

  const { xml } = await moddle.toXML(definitions, { format: true });
  return xml;
}

function buildProcess(
  moddle: BpmnModdle,
  ir: IR,
  poolId: string,
  laneIds: string[],
  reg: Map<string, ModdleElement>,
): ModdleElement {
  const laneSet = new Set(laneIds);
  const figures = ir.nodes.filter((n) => n.type !== 'blackbox' && laneSet.has(n.ownerId));

  // sequence flows first (so nodes can reference them via incoming/outgoing)
  const seqFlows: ModdleElement[] = [];
  const incoming = new Map<string, ModdleElement[]>();
  const outgoing = new Map<string, ModdleElement[]>();
  const pushTo = (m: Map<string, ModdleElement[]>, key: string, val: ModdleElement): void => {
    const arr = m.get(key);
    if (arr) arr.push(val);
    else m.set(key, [val]);
  };

  // Pre-create node elements so flows can reference them as objects.
  const nodeEls: ModdleElement[] = [];
  for (const n of figures) {
    const el = nodeElement(moddle, n);
    reg.set(n.id, el);
    nodeEls.push(el);
  }

  for (const f of ir.flows) {
    if (f.kind !== 'seq') continue;
    const sourceRef = reg.get(f.source);
    const targetRef = reg.get(f.target);
    const attrs: Record<string, unknown> = { id: f.id };
    if (sourceRef) attrs.sourceRef = sourceRef;
    if (targetRef) attrs.targetRef = targetRef;
    if (f.label) attrs.name = displayLabel(f.label);
    const sf = moddle.create('bpmn:SequenceFlow', attrs);
    reg.set(f.id, sf);
    seqFlows.push(sf);
    pushTo(outgoing, f.source, sf);
    pushTo(incoming, f.target, sf);
  }

  // wire incoming/outgoing object refs onto node elements
  for (const n of figures) {
    const el = reg.get(n.id)!;
    const inc = incoming.get(n.id);
    const out = outgoing.get(n.id);
    if (inc && inc.length) el.incoming = inc;
    if (out && out.length) el.outgoing = out;
  }

  // lane set referencing node objects
  const lanes: ModdleElement[] = laneIds.map((laneId) => {
    const lane = ir.lanes.find((l) => l.id === laneId);
    const refs = figures.filter((n) => n.ownerId === laneId).map((n) => reg.get(n.id)!);
    const el = moddle.create('bpmn:Lane', {
      id: laneId,
      name: lane?.title ?? laneId,
      flowNodeRef: refs,
    });
    reg.set(laneId, el); // register so the BPMNShape gets bpmnElement → bpmn-js renders the lane
    return el;
  });
  const laneSetEl = moddle.create('bpmn:LaneSet', { id: `LaneSet_${poolId}`, lanes });

  const flowElements: ModdleElement[] = [...nodeEls, ...seqFlows];

  return moddle.create('bpmn:Process', {
    id: processIdOf(poolId),
    isExecutable: false,
    laneSets: [laneSetEl],
    flowElements,
  });
}

function nodeElement(moddle: BpmnModdle, node: IrNode): ModdleElement {
  const attrs: Record<string, unknown> = { id: node.id };
  // Task text lives INSIDE the box (which grows to fit). Figure external labels
  // (events/gateways) are capped to LABEL_MAX_LINES so the rendered caption never
  // exceeds its reserved box.
  if (node.text) attrs.name = node.type === 'task' ? node.text : displayLabel(node.text);

  switch (node.type) {
    case 'startEvent':
      return moddle.create('bpmn:StartEvent', attrs);
    case 'intermediateThrowEvent':
      return moddle.create('bpmn:IntermediateThrowEvent', attrs);
    case 'endEvent':
      return moddle.create('bpmn:EndEvent', attrs);
    case 'terminateEndEvent': {
      const def = moddle.create('bpmn:TerminateEventDefinition', {});
      attrs.eventDefinitions = [def];
      return moddle.create('bpmn:EndEvent', attrs);
    }
    case 'task':
      return moddle.create('bpmn:Task', attrs);
    case 'exclusiveGateway':
      return moddle.create('bpmn:ExclusiveGateway', attrs);
    case 'blackbox':
      return moddle.create('bpmn:Task', attrs);
  }
}

function buildPlane(
  moddle: BpmnModdle,
  ir: IR,
  geom: Geometry,
  dcBounds: (b: Bounds) => ModdleElement,
  reg: Map<string, ModdleElement>,
): ModdleElement {
  const planeElements: ModdleElement[] = [];

  const shape = (id: string, bounds: Bounds, horizontal: boolean, labelBounds?: Bounds): void => {
    const attrs: Record<string, unknown> = { id: `${id}_di`, bounds: dcBounds(bounds) };
    const ref = reg.get(id);
    if (ref) attrs.bpmnElement = ref;
    if (horizontal) attrs.isHorizontal = true;
    if (labelBounds) attrs.label = moddle.create('bpmndi:BPMNLabel', { bounds: dcBounds(labelBounds) });
    planeElements.push(moddle.create('bpmndi:BPMNShape', attrs));
  };

  for (const p of geom.pools) shape(p.id, p.bounds, true);
  for (const l of geom.lanes) shape(l.id, l.bounds, true);
  for (const n of geom.nodes) shape(n.id, n.bounds, false, n.labelBounds);

  const flowLabel = new Map(ir.flows.map((f) => [f.id, f.label]));
  for (const e of geom.edges) {
    planeElements.push(buildEdge(moddle, e, flowLabel.get(e.id), dcBounds, reg));
  }

  const planeAttrs: Record<string, unknown> = {
    id: PLANE_ID,
    planeElement: planeElements,
  };
  const collabRef = reg.get(COLLABORATION_ID);
  if (collabRef) planeAttrs.bpmnElement = collabRef;
  return moddle.create('bpmndi:BPMNPlane', planeAttrs);
}

function buildEdge(
  moddle: BpmnModdle,
  e: EdgeGeom,
  label: string | undefined,
  dcBounds: (b: Bounds) => ModdleElement,
  reg: Map<string, ModdleElement>,
): ModdleElement {
  const waypoints: ModdleElement[] = e.waypoints.map((p: Point) =>
    moddle.create('dc:Point', { x: p.x, y: p.y }),
  );
  const attrs: Record<string, unknown> = {
    id: `${e.id}_di`,
    waypoint: waypoints,
  };
  const ref = reg.get(e.id);
  if (ref) attrs.bpmnElement = ref;
  if (label && e.labelPos) {
    const lb: Bounds = labelBounds(label, e.labelPos);
    const bpmnLabel = moddle.create('bpmndi:BPMNLabel', { bounds: dcBounds(lb) });
    attrs.label = bpmnLabel;
  }
  return moddle.create('bpmndi:BPMNEdge', attrs);
}
