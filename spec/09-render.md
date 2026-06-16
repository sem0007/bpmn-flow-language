# 09 — Render + UI + Export (`src/render/viewer.ts`, `src/main.ts`)

## Purpose

Show the generated BPMN in `bpmn-js` (read-only) and provide `.bpmn` export. `main.ts` wires the whole pipeline and the MVP UI together.

## `src/render/viewer.ts`

```ts
/**
 * Imports the XML into a bpmn-js NavigatedViewer (read-only) inside the element el.
 * Returns the list of import warnings (the goal is empty).
 */
async function renderTo(el: HTMLElement, xml: string): Promise<Warning[]>

/** Current XML → download as a .bpmn file (saveXML → Blob → <a download>). */
async function exportBpmn(filename?: string): Promise<void>
```

- Uses the **`NavigatedViewer`** class from `bpmn-js` (navigation/zoom, no editing — Viewer, not Modeler; intro §4).
- `importXML` returns `{ warnings }`; we surface it for the "zero warnings" check (intro §11).
- The viewer is created once and reused between redraws (`importXML` replaces the content); it keeps the last XML for export.

## `src/main.ts` — wiring and UI

MVP UI (intro §9): a BFL `<textarea>` on the left, a `#canvas` on the right; "Render" and "Export .bpmn" buttons; an error area; **step controls** (`#step-h`, `#step-v`) — numeric fields to increase the horizontal/vertical layout step (min/placeholder = the base step from `config`; empty field = the base). Changing a field → a redraw with `LayoutOptions` (see [`06-layout.md`](06-layout.md)).

**Debug overlay** (`#dbg` checkbox + `#debug-overlay`): when enabled, an SVG of the computed regions is drawn over the canvas via the shared renderer `renderSvg(ir, geom, {debug:true})` (`src/render/svg.ts`) — column containers (`Geometry.cols`), gaps (the step), node bboxes with sizes, label boxes, edge waypoints + a legend. Computed from `layout` independently of `emit` (works even when generation fails). The same renderer is also used by the dev preview (`tools/preview.ts --debug`).

```ts
/** Full pipeline: BFL text → XML (+ errors). Pure, no DOM. */
function runPipeline(src: string, opts?: LayoutOptions): { xml?: string; errors: BflError[] }
//   = emit(... layout(ir, opts) ... resolve(parse(tokenize(src))) ...), catching BflError
//   opts — the layout step from the #step-h/#step-v controls

/** Handler: run the pipeline, render or show errors. */
async function onRender(): Promise<void>
```

Behavior:
- On startup — load `examples/lifecycle.bfl` into the textarea and render.
- Redraw on textarea change (debounced) and on the "Render" button.
- `BflError` errors are shown **with a line number** in the error area; on an error the canvas is not updated (or it shows the last successful result).
- "Export .bpmn" is enabled only on a successful generation.

## Error pipeline

`runPipeline` catches `BflError` from the lexer/parser (thrown) and collects them from `validate(ir)` (returned). Any error → `xml` is absent, `errors` is non-empty. The UI renders the list.

## Dev preview without a browser (`tools/preview.ts`)

To see the layout result without a browser (for iteration/review), there is a script:

```
bun tools/preview.ts [file.bfl] [hStep] [vStep] [maxPx]   # default examples/sandbox.bfl
```

It runs the pipeline up to `Geometry`, draws **its own SVG** (pools/lanes/nodes by type/edges/labels) and rasterizes it to `preview.png` via `qlmanage` (WebKit — full SVG support; ImageMagick drops `<polyline>`). `examples/sandbox.bfl` is an editable "sandbox" flow (a copy of lifecycle): edit it → `preview.png` shows the result. Not part of the build; the artifacts are in `.gitignore`.

## Invariants / criteria

- Importing `lifecycle.bfl` → **zero warnings** in the bpmn-js console (intro §11).
- The same input → the same render and the same exported file.
- The exported `.bpmn` opens in bpmn.io / Camunda Modeler.

## Open questions

- `TODO`: highlight the source line of an error in the textarea (out of MVP, the line number in the list is enough).
- `TODO`: auto-fit/zoom-to-fit after import (`canvas.zoom('fit-viewport')`).
