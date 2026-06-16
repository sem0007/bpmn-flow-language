// App entry: pipeline orchestration + thin UI — see spec/09-render.md, spec/00-overview.md.
// No business logic here; stages live in backend modules. This file only glues
// text → XML and wires the DOM (textarea, canvas, buttons, error list).

import './style.css';

import { tokenize } from './bfl/lexer';
import { parse } from './bfl/parser';
import { resolve, validate } from './ir/model';
import { layout, type LayoutOptions } from './layout/layout';
import { labelBounds } from './layout/routing';
import { config } from './layout/config';
import type { Geometry } from './layout/types';
import { emit } from './bpmn/emit';
import {
  renderTo,
  exportBpmn,
  hasDiagram,
  getViewbox,
  getRenderedBounds,
  setViewboxChangeHandler,
  dumpCoordinates,
} from './render/viewer';
import { renderSvg } from './render/svg';
import type { BflError } from './types';

// Default source, bundled at build time → deterministic startup.
import defaultSource from '../examples/sandbox.bfl?raw';
import lifecycleSource from '../examples/lifecycle.bfl?raw';

// Focused example cases, bundled at build time (one connection type each).
const cases = import.meta.glob('../examples/cases/*.bfl', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/** Result of a full pipeline run. `xml` present iff there were no errors. */
interface PipelineResult {
  xml?: string;
  errors: BflError[];
}

/** Narrow an unknown thrown value to a BflError (has numeric `line`). */
function asBflError(e: unknown): BflError {
  if (e && typeof e === 'object' && 'line' in e && 'message' in e) {
    const { line, message } = e as { line: unknown; message: unknown };
    if (typeof line === 'number' && typeof message === 'string') {
      return { line, message };
    }
  }
  const message = e instanceof Error ? e.message : String(e);
  return { line: 0, message };
}

/**
 * Full pipeline: BFL text → XML (+ errors). Pure, no DOM.
 * tokenize → parse → resolve → validate → layout → emit.
 * lexer/parser throw BflError; validate returns BflError[].
 * Any error → no xml, errors non-empty.
 */
async function runPipeline(src: string, opts: LayoutOptions = {}): Promise<PipelineResult> {
  let ir;
  try {
    const tokens = tokenize(src);
    const ast = parse(tokens);
    ir = resolve(ast);
  } catch (e) {
    return { errors: [asBflError(e)] };
  }

  const errors = validate(ir);
  if (errors.length > 0) return { errors };

  try {
    const geom = layout(ir, opts);
    const xml = await emit(ir, geom);
    return { xml, errors: [] };
  } catch (e) {
    return { errors: [asBflError(e)] };
  }
}

// ---- DOM wiring ---------------------------------------------------------

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id} in DOM`);
  return el as T;
};

const input = $<HTMLTextAreaElement>('bfl-input');
const canvas = $<HTMLDivElement>('canvas');
const errorsEl = $<HTMLDivElement>('errors');
const btnRender = $<HTMLButtonElement>('btn-render');
const btnExport = $<HTMLButtonElement>('btn-export');
const btnCoords = $<HTMLButtonElement>('btn-coords');
const coordsOut = $<HTMLTextAreaElement>('coords-out');
const stepH = $<HTMLInputElement>('step-h');
const stepV = $<HTMLInputElement>('step-v');
const dbg = $<HTMLInputElement>('dbg');
const debugOverlay = $<HTMLDivElement>('debug-overlay');
const examplePicker = $<HTMLSelectElement>('example-picker');

// ---- Example picker -----------------------------------------------------

/** A selectable example: readable label + bundled BFL source. */
interface Example {
  label: string;
  source: string;
}

/** "03-branch-multi" → "03 · branch multi" (readable label from filename). */
function labelFromName(name: string): string {
  const [num, ...rest] = name.split('-');
  return `${num} · ${rest.join(' ')}`;
}

// Sorted focused cases + the two big examples; sandbox stays first (default).
const examples: Example[] = [
  { label: 'sandbox', source: defaultSource },
  { label: 'lifecycle', source: lifecycleSource },
  ...Object.entries(cases)
    .map(([path, source]): Example => {
      const name = path.replace(/^.*\/(.+)\.bfl$/, '$1');
      return { label: labelFromName(name), source };
    })
    .sort((a, b) => a.label.localeCompare(b.label)),
];

for (const ex of examples) {
  const opt = document.createElement('option');
  opt.value = ex.source;
  opt.textContent = ex.label;
  examplePicker.appendChild(opt);
}

examplePicker.addEventListener('change', () => {
  input.value = examplePicker.value;
  void onRender();
});

// Step controls: base step (gap between containers) from config; may only increase.
stepH.min = String(config.COL_GAP);
stepV.min = String(config.V_STEP);
stepH.placeholder = String(config.COL_GAP);
stepV.placeholder = String(config.V_STEP);

/** Read current step options from the controls (undefined = use base). */
function stepOptions(): LayoutOptions {
  const opts: LayoutOptions = {};
  const h = Number(stepH.value);
  const v = Number(stepV.value);
  if (Number.isFinite(h) && h > 0) opts.hStep = h;
  if (Number.isFinite(v) && v > 0) opts.vStep = v;
  return opts;
}

/** Render the error list (with line numbers) or clear it. */
function showErrors(errors: BflError[]): void {
  errorsEl.textContent = '';
  if (errors.length === 0) {
    errorsEl.classList.remove('has-errors');
    return;
  }
  errorsEl.classList.add('has-errors');
  const list = document.createElement('ul');
  for (const err of errors) {
    const li = document.createElement('li');
    const where = err.line > 0 ? `line ${err.line}: ` : '';
    li.textContent = `${where}${err.message}`;
    list.appendChild(li);
  }
  errorsEl.appendChild(list);
}

/** Enable/disable export based on whether a diagram is currently shown. */
function syncExportButton(): void {
  btnExport.disabled = !hasDiagram();
}

/** Re-derive ir+geom for the current source/steps (or null if it doesn't parse). */
function computeGeom(): { ir: ReturnType<typeof resolve>; geom: Geometry } | null {
  try {
    const ir = resolve(parse(tokenize(input.value)));
    const geom = layout(ir, stepOptions());
    return { ir, geom };
  } catch {
    return null;
  }
}

/**
 * OUR computed label centers, keyed by the OWNER element id (edge → flow id;
 * figure → node id). bpmn-js drops labels on the line at import; we move each to
 * the center below so the user only nudges when our position is genuinely wrong.
 *   - edge label center = center of `labelBounds(flow.label, edge.labelPos)`.
 *   - figure label center = center of `node.labelBounds`.
 */
function labelCentersFrom(
  ir: ReturnType<typeof resolve>,
  geom: Geometry,
): Map<string, { cx: number; cy: number }> {
  const centers = new Map<string, { cx: number; cy: number }>();
  const flowById = new Map(ir.flows.map((f) => [f.id, f]));
  for (const e of geom.edges) {
    const f = flowById.get(e.id);
    if (!f?.label || !e.labelPos) continue;
    const b = labelBounds(f.label, e.labelPos);
    centers.set(e.id, { cx: b.x + b.w / 2, cy: b.y + b.h / 2 });
  }
  for (const n of geom.nodes) {
    if (!n.labelBounds) continue;
    const b = n.labelBounds;
    centers.set(n.id, { cx: b.x + b.w / 2, cy: b.y + b.h / 2 });
  }
  return centers;
}

/**
 * Debug overlay: a TRANSPARENT annotation layer (columns, gaps, node/label
 * bboxes, waypoints) aligned exactly on top of the real bpmn-js diagram. It
 * reads bpmn-js's current viewbox (zoom/pan) so the regions sit on the same
 * shapes you see — debug and normal modes show the same diagram, debug just
 * adds the computed regions. Re-aligns on every pan/zoom via the viewbox hook.
 */
function updateDebug(pre?: { ir: ReturnType<typeof resolve>; geom: Geometry }): void {
  if (!dbg.checked) {
    debugOverlay.hidden = true;
    debugOverlay.innerHTML = '';
    return;
  }
  try {
    const computed = pre ?? computeGeom();
    if (!computed) throw new Error('layout failed');
    const { ir, geom } = computed;
    const vb = getViewbox();
    if (vb) {
      const scale = vb.scale;
      // bpmn-js's live ACTUAL bounds (only after a successful render) so the user
      // can compare our computed dashed frames against the real solid ones.
      const real = getRenderedBounds();
      debugOverlay.innerHTML = renderSvg(ir, geom, {
        overlay: {
          tx: -vb.x * scale,
          ty: -vb.y * scale,
          scale,
          pxW: vb.outer.width,
          pxH: vb.outer.height,
          real,
        },
      });
    } else {
      // No diagram yet (layout-only) — fall back to the standalone debug render.
      debugOverlay.innerHTML = renderSvg(ir, geom, { debug: true });
    }
    debugOverlay.hidden = false;
  } catch {
    debugOverlay.hidden = true;
    debugOverlay.innerHTML = '';
  }
}

/** Run pipeline for current source, render or show errors. Canvas keeps last good result on error. */
async function onRender(): Promise<void> {
  const result = await runPipeline(input.value, stepOptions());

  if (!result.xml) {
    showErrors(result.errors);
    updateDebug(); // layout-only fallback (or clears overlay)
    syncExportButton();
    return;
  }

  // Recompute ir+geom once → derive OUR label centers so the viewer can move
  // bpmn-js's imported labels onto them; reuse the same geom for the overlay.
  const computed = computeGeom();
  const labelCenters = computed
    ? labelCentersFrom(computed.ir, computed.geom)
    : new Map<string, { cx: number; cy: number }>();

  try {
    const warnings = await renderTo(canvas, result.xml, labelCenters);
    if (warnings.length > 0) {
      // Non-fatal: surface import warnings without blocking the diagram.
      console.warn('bpmn-js import warnings:', warnings);
    }
    showErrors([]);
  } catch (e) {
    showErrors([asBflError(e)]);
  }
  updateDebug(computed ?? undefined); // after render → bpmn-js viewbox current, overlay aligns
  syncExportButton();
}

// Debounced re-render on typing — one input → one render.
let debounceTimer: number | undefined;
function scheduleRender(): void {
  if (debounceTimer !== undefined) clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => {
    debounceTimer = undefined;
    void onRender();
  }, 300);
}

input.addEventListener('input', scheduleRender);
stepH.addEventListener('change', () => void onRender());
stepV.addEventListener('change', () => void onRender());
dbg.addEventListener('change', () => updateDebug());
// Keep the overlay glued to the diagram while the user pans/zooms bpmn-js.
setViewboxChangeHandler(() => updateDebug());

btnRender.addEventListener('click', () => {
  if (debounceTimer !== undefined) {
    clearTimeout(debounceTimer);
    debounceTimer = undefined;
  }
  void onRender();
});

btnExport.addEventListener('click', () => {
  void exportBpmn('lifecycle.bpmn');
});

// Dump live coordinates after the user drags figures by hand → readable text
// the user can copy and share. The bpmn-js pane is an editable Modeler now.
btnCoords.addEventListener('click', () => {
  coordsOut.value = dumpCoordinates();
  coordsOut.hidden = false;
  coordsOut.focus();
  coordsOut.select();
});

// Startup: load default example and render.
input.value = defaultSource;
btnExport.disabled = true;
void onRender();
