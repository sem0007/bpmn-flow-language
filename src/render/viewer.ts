// Render + export layer — see spec/09-render.md.
// EDITABLE bpmn-js Modeler: imports XML, lets the user drag figures by hand,
// exposes import warnings, dumps live coordinates, and exports the diagram.
// (Switched from NavigatedViewer so shapes can be moved and re-measured.)

import Modeler from 'bpmn-js/lib/Modeler';
import RuleProvider from 'diagram-js/lib/features/rules/RuleProvider';

/** Import warning surfaced by bpmn-js (target: empty). */
export type Warning = string;

/**
 * Our computed CENTER for the label owned by an element, keyed by the OWNER id
 * (edge label → flow/sequenceFlow id e.g. `f7`; figure external label → node id
 * e.g. `disp.g`). After import we move each bpmn-js label so its center matches.
 */
export type LabelCenters = Map<string, { cx: number; cy: number }>;

/**
 * Editing is restricted: the user may MOVE LABELS (texts), drag edge BENDPOINTS,
 * and RESIZE LANES / POOLS. Other figures (events/tasks/gateways) can't be moved,
 * resized, created or deleted — so the diagram stays intact while the user nudges
 * texts/arrow bends and adjusts lane sizes to show the desired layout.
 */
class RestrictEditingRules extends RuleProvider {
  static override $inject = ['eventBus'];
  override init(): void {
    const onlyLabels = (shapes?: { type?: string; labelTarget?: unknown }[]): boolean =>
      Array.isArray(shapes) &&
      shapes.length > 0 &&
      shapes.every((s) => s.type === 'label' || s.labelTarget != null);
    const isLaneish = (t?: string): boolean => t === 'bpmn:Lane' || t === 'bpmn:Participant';
    this.addRule('elements.move', 2000, (ctx: { shapes?: unknown[] }) =>
      onlyLabels(ctx.shapes as { type?: string; labelTarget?: unknown }[]),
    );
    // Lanes/pools may be resized (defer to bpmn-js's lane-resize constraints);
    // every other figure stays a fixed size.
    this.addRule('shape.resize', 2000, (ctx: { shape?: { type?: string } }) =>
      isLaneish(ctx.shape?.type) ? undefined : false,
    );
    this.addRule(['shape.create', 'shape.append', 'connection.create'], 2000, () => false);
    this.addRule(['elements.delete', 'connection.reconnect'], 2000, () => false);
    // bendpoint moves / waypoint updates keep their default (allowed).
  }
}

const RestrictEditingModule = {
  __init__: ['restrictEditingRules'],
  restrictEditingRules: ['type', RestrictEditingRules],
};

/** Singleton modeler — created once, reused across re-renders. */
let viewer: Modeler | null = null;

/** Last successfully imported XML, kept for export. */
let lastXml: string | null = null;

/** Called whenever bpmn-js pans/zooms — lets the debug overlay re-align. */
let viewboxHandler: (() => void) | null = null;

/** Register a callback fired on every bpmn-js viewbox change (pan/zoom/fit). */
export function setViewboxChangeHandler(cb: () => void): void {
  viewboxHandler = cb;
}

/** Diagram→screen mapping: screen = (diagram − {x,y}) · scale, over an `outer` px viewport. */
export interface Viewbox {
  x: number;
  y: number;
  scale: number;
  outer: { width: number; height: number };
}

/** One real rendered bound queried live from bpmn-js (diagram coordinates). */
export interface RenderedBound {
  id: string;
  kind: 'shape' | 'label';
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Minimal shape of a bpmn-js diagram element (only the fields we read). */
interface RegistryElement {
  id: string;
  type?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  label?: RegistryElement;
}

const hasNumericBox = (e: RegistryElement): boolean =>
  typeof e.x === 'number' &&
  typeof e.y === 'number' &&
  typeof e.width === 'number' &&
  typeof e.height === 'number';

/**
 * Live ACTUAL bounds of every rendered element, read from bpmn-js's
 * `elementRegistry`. These are the representation TRUTH (what the user sees) in
 * the SAME diagram coordinate space as our computed geometry, so they map
 * through the identical overlay transform. For each element with a numeric box
 * we emit a `shape`; an external label (`element.label`) — or an element that is
 * itself a label (`type === 'label'`) — yields an additional `label` entry.
 * Returns [] before the first successful import. Used by the debug overlay to
 * compare our computed (dashed) frames against bpmn-js's real (solid) frames.
 */
export function getRenderedBounds(): RenderedBound[] {
  if (!viewer) return [];
  const registry = viewer.get<{ getAll(): RegistryElement[] }>('elementRegistry');
  const out: RenderedBound[] = [];
  for (const el of registry.getAll()) {
    if (!hasNumericBox(el)) continue;
    const kind: 'shape' | 'label' = el.type === 'label' ? 'label' : 'shape';
    out.push({ id: el.id, kind, x: el.x!, y: el.y!, w: el.width!, h: el.height! });
    // Attached external label carried on the element (events/gateways): its own box.
    if (kind === 'shape' && el.label && hasNumericBox(el.label)) {
      const l = el.label;
      out.push({ id: l.id, kind: 'label', x: l.x!, y: l.y!, w: l.width!, h: l.height! });
    }
  }
  return out;
}

/** Current bpmn-js viewbox (null before the first import). */
export function getViewbox(): Viewbox | null {
  if (!viewer) return null;
  const canvas = viewer.get<{ viewbox(): Viewbox }>('canvas');
  const vb = canvas.viewbox();
  return { x: vb.x, y: vb.y, scale: vb.scale, outer: vb.outer };
}

/** Lazily create (or reuse) the modeler bound to `el`. */
function getViewer(el: HTMLElement): Modeler {
  if (viewer) return viewer;
  viewer = new Modeler({
    container: el,
    additionalModules: [RestrictEditingModule],
  });
  // Turn OFF grid snapping (the coarse grid that makes dragged labels jump) while
  // keeping element move + alignment snapping intact. Service is optional.
  const grid = viewer.get<{ setActive?(active: boolean): void }>('gridSnapping', false);
  grid?.setActive?.(false);
  const eventBus = viewer.get<{ on(e: string, fn: () => void): void }>('eventBus');
  // Re-align the debug overlay on pan/zoom AND after the user drags an element
  // (so the live bpmn-js bounds in the overlay follow the moved figure).
  eventBus.on('canvas.viewbox.changed', () => viewboxHandler?.());
  eventBus.on('elements.changed', () => viewboxHandler?.());
  return viewer;
}

/** One element's position snapshot — box (shape/label) or edge waypoints. */
interface Snap {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  wp?: { x: number; y: number }[];
}

/** Baseline = element positions right AFTER import (before any user drag). */
let baseline = new Map<string, Snap>();

/** Snapshot current positions of every element (shapes, labels, edges). */
function snapshotElements(): Map<string, Snap> {
  const m = new Map<string, Snap>();
  if (!viewer) return m;
  const registry = viewer.get<{ getAll(): RegistryElement[] }>('elementRegistry');
  for (const el of registry.getAll()) {
    const wps = (el as { waypoints?: { x: number; y: number }[] }).waypoints;
    if (wps && wps.length) {
      m.set(el.id, { wp: wps.map((p) => ({ x: p.x, y: p.y })) });
    } else if (hasNumericBox(el)) {
      m.set(el.id, { x: el.x, y: el.y, w: el.width, h: el.height });
    }
  }
  return m;
}

/**
 * Dump ONLY the elements the user actually moved — current positions compared
 * against the post-import baseline. Texts (labels) and arrow bends (waypoints)
 * the user dragged show up; everything untouched is omitted. Copy-pasteable.
 */
export function dumpCoordinates(): string {
  if (!viewer) return '(no diagram)';
  const cur = snapshotElements();
  const r = (n: number): number => Math.round(n);
  const eq = (a: number, b: number): boolean => Math.abs(a - b) < 1;
  const lines: string[] = [];
  for (const [id, c] of cur) {
    const base = baseline.get(id);
    if (c.wp) {
      const bw = base?.wp;
      const changed =
        !bw || bw.length !== c.wp.length || c.wp.some((p, i) => !eq(p.x, bw[i]!.x) || !eq(p.y, bw[i]!.y));
      if (changed) lines.push(`${id}: ${c.wp.map((p) => `(${r(p.x)},${r(p.y)})`).join(' → ')}`);
    } else if (c.x !== undefined) {
      const changed =
        !base || !eq(c.x, base.x!) || !eq(c.y!, base.y!) || !eq(c.w!, base.w!) || !eq(c.h!, base.h!);
      if (changed) lines.push(`${id}  x=${r(c.x)} y=${r(c.y!)}  ${r(c.w!)}×${r(c.h!)}`);
    }
  }
  if (!lines.length) return '# No changes — nothing was moved';
  return ['# CHANGED elements (what you moved)', ...lines.sort()].join('\n');
}

/**
 * bpmn-js modeling + registry surface we use to reposition labels after import.
 */
interface LabelEl extends RegistryElement {
  label?: RegistryElement;
}
interface Modeling {
  moveShape(shape: RegistryElement, delta: { x: number; y: number }): void;
}

/**
 * After import, move every EDGE label and FIGURE external label so its CENTER
 * matches OUR computed center (`labelCenters`, keyed by the owner element id).
 * bpmn-js drops labels onto the line on import; our centers are the verified
 * positions, so we nudge each label by delta = ourCenter − currentCenter. Each
 * label is moved independently (try/catch); missing owners/labels are skipped.
 */
function placeLabels(v: Modeler, labelCenters: LabelCenters): void {
  if (labelCenters.size === 0) return;
  const registry = v.get<{ get(id: string): LabelEl | undefined }>('elementRegistry');
  const modeling = v.get<Modeling>('modeling');
  for (const [ownerId, c] of labelCenters) {
    try {
      const label = registry.get(ownerId)?.label;
      if (!label || !hasNumericBox(label)) continue;
      const curCx = label.x! + label.width! / 2;
      const curCy = label.y! + label.height! / 2;
      const dx = c.cx - curCx;
      const dy = c.cy - curCy;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      modeling.moveShape(label, { x: dx, y: dy });
    } catch {
      // skip a label that can't be moved (missing owner / no label / locked)
    }
  }
}

/**
 * Import `xml` into the editable viewer inside `el`.
 * Returns the list of import warnings (target: empty).
 * On success the diagram is fitted to the viewport, edge/figure labels are moved
 * to OUR computed centers (`labelCenters`), and `xml` is retained for export.
 */
export async function renderTo(
  el: HTMLElement,
  xml: string,
  labelCenters: LabelCenters = new Map(),
): Promise<Warning[]> {
  const v = getViewer(el);
  const { warnings } = await v.importXML(xml);
  lastXml = xml;

  // Reposition labels to our computed centers BEFORE fitting/baselining so the
  // diagram fits around the corrected positions and the coords dump shows deltas
  // from these (not from bpmn-js's on-the-line drop).
  placeLabels(v, labelCenters);

  const canvas = v.get<{ zoom(mode: string): void }>('canvas');
  canvas.zoom('fit-viewport');

  // Capture the (label-corrected) positions as the baseline so a later coordinate
  // dump reports only what the user dragged.
  baseline = snapshotElements();

  return warnings ?? [];
}

/** True once a diagram has been imported successfully (gate for export). */
export function hasDiagram(): boolean {
  return lastXml !== null;
}

/**
 * Serialize the currently displayed diagram and trigger a `.bpmn` download.
 * Uses the viewer's `saveXML` so the exported bytes match what was imported
 * (re-serialized, formatted). No-op if nothing has been rendered yet.
 */
export async function exportBpmn(filename = 'diagram.bpmn'): Promise<void> {
  if (!viewer || lastXml === null) return;

  const { xml, error } = await viewer.saveXML({ format: true });
  if (error || !xml) throw error ?? new Error('Failed to serialize BPMN XML');

  const blob = new Blob([xml], { type: 'application/xml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.bpmn') ? filename : `${filename}.bpmn`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
