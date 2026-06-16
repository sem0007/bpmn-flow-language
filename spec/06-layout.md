# 06 — Layout (`src/layout/config.ts`, `src/layout/layout.ts`)

## Purpose

From `IR`, build the geometry `Geometry` (bounds of pools/lanes/nodes; edges are in [`07-routing.md`](07-routing.md)). Implemented for **LR**: the flow axis is X (layers), the cross axis is Y (lanes). Layout is a **pure function of the IR** (the core of the "drive meaning, not coordinates" principle).

- **Input:** `IR`
- **Output:** `Geometry` (the `edges` field is filled by routing, called from `layout`)

## Key requirements (intro §7 + user refinements)

- **Containers + step.** Columns (layers) and lanes are containers sized by their content; between them there is a **configurable step** (`hStep`/`vStep`) — the arrow pass-through zone.
- **Column width fits the content.** `colW = maxNodeW + 2*COL_PAD` (no fixed minimum). A column made only of small shapes (events/gateways without text) is **narrow**; a column with a task is **wide**.
- **Alignment: tasks at the left edge, small shapes centered in the column.** In a mixed column (shape + block) the column is wide, and the shape is centered.
- **Gap between columns = `gap + text zone + gap`** if a labeled arrow enters the column (room for the label, centered); otherwise just `gap`. **Back-edges (loops) participate too** in the gap computation (they reuse an existing one via `max`) and enter the target through this gap, with the label "before the node".
- **A small shape's external label** (event/gateway): placed in the **bottom-left** corner (its right edge ≈ shape center − 4px), grows leftward → does not cross the vertical arrow from the shape's bottom corner; the column reserves width `figW + textW` for it (`NodeGeom.labelBounds`).
- **Lane height is computed**: `LANE_H = NODE_H + 2*(LABEL_H + LABEL_GAP + vStep)` — the node is centered, with room above/below for the external label and the arrow zone. Increased via `vStep`.
- **The loop band is INSIDE the pool**: pool height = `laneCount*LANE_H + backBand` (`backBand = 30 + N*24`, N = number of back-edges). Loop channels run in the pool's bottom band → return lines do not leave the pool. Lower blackbox pools are below the pool.
- **Node size: fixed height, width to text** (see [`05-sizing.md`](05-sizing.md)) — a wide block widens the column and **shifts the subsequent ones**, it does not grow taller.
- **Two pool types**: main (with lanes) + blackbox (full-width bands).
- A sequential left-to-right flow; nodes do not "jump" backward in X (except back-edges).

## `config.ts` — parameters (intro §7.6)

Model: **columns/lanes are content-sized containers; the STEP between them is the arrow pass-through zone** (configurable). Node height is fixed — text growth widens the width, not the height.

```ts
const config = {
  MARGIN_X: 40, MARGIN_Y: 20,
  POOL_HEADER_W: 30, LANE_HEADER_W: 30, // left-side header tabs of the pool/lane
  BB_H: 60, POOL_GAP: 40,               // blackbox band; gap to the main pool
  // containers and steps
  COL_W_MIN: 120,   // min width of a column container (base size)
  COL_GAP: 60,      // base HORIZONTAL step — gap between columns
  NODE_H: 60,       // fixed row/block height (only the width grows)
  V_STEP: 60,       // base VERTICAL step; lane height = NODE_H + V_STEP
  EVENT_SIZE: 36, GATEWAY_SIZE: 50, TASK_MIN_W: 100,
  CHAR_W: 7, PAD_X: 12,                 // text metrics
  LABEL_H: 16, LABEL_GAP: 6, LABEL_MAX_CHARS: 18, // edge labels
};
```

## `layout(ir, opts?): Geometry` — stages

```ts
interface LayoutOptions {
  hStep?: number; // horizontal step = gap between columns (≥ config.COL_GAP)
  vStep?: number; // vertical step = arrow zone between rows (≥ config.V_STEP)
}
function layout(ir: IR, opts?: LayoutOptions): Geometry
```

**Configurable step.** A container (column/lane) is content-sized; **the step is the gap between containers, where the arrows run**. `hStep` — the gap between columns; `vStep` — the vertical zone (lane height = `NODE_H + vStep`). The base comes from `config`; the options only **increase** it (clamp from below). The UI passes them through from the controls (see [`09-render.md`](09-render.md)).

**Variable column widths + left alignment.** Column width `colW[l] = max(COL_W_MIN, max node width in layer l)`. Positions: `colX[0]=gridLeft`, `colX[l]=colX[l-1]+colW[l-1]+hStep`. Nodes are **left-aligned** in the column (`x = colX[layer]`), and vertically centered in the lane. A wider block widens its column and **shifts the subsequent ones**.

### 1. Graph and back-edges (intro §7.1)

```ts
/** Adjacency lists by SEQUENCE flow only (msg is ignored). */
function buildSeqGraph(ir: IR): { adj: Map<string,string[]>; nodes: IrNode[] }

/**
 * Back-edges via DFS: an edge u→v is a back-edge if v is an ancestor of u in the
 * current traversal stack (a cycle). Returns the set of such edge ids.
 * Back-edges are excluded from layer computation and routed as a "loop" (07).
 */
function findBackEdges(graph): Set<string /*flowId*/>
```

### 2. Layers along X (intro §7.1)

```ts
/**
 * layer(n) = the longest path from any start to n along direct (non-back) seq.
 * Starts are nodes with no incoming direct seq. A topological pass over the DAG
 * (the graph without back-edges is guaranteed acyclic).
 */
function assignLayers(graph, backEdges): Map<string, number>
```

X coordinate — variable-width columns, variable gaps:
```
colW[l]    = (max node width in layer l) + 2*COL_PAD
gapTextW[l]= max label width of seq edges entering layer l (0 if none)
gapBefore(l)= gapTextW[l] > 0 ? 2*hStep + gapTextW[l] : hStep     // gap+text+gap | gap
colX[0]    = gridLeft;  colX[l] = colX[l-1] + colW[l-1] + gapBefore(l)
x(task)    = colX[layer] + COL_PAD                 // block — at the left edge
x(figure)  = colX[layer] + (colW[layer]-w)/2       // small shape — centered
```
Blackbox nodes get no layers/X (no shape). Columns → `Geometry.cols` (for the debug overlay).

### 3. Lanes along Y (intro §7.2)

```ts
/** Lane bands top to bottom in the order of the main pool's laneIds. */
function placeInLanes(ir, layers, sizes): { nodes: NodeGeom[]; lanes: LaneGeom[] }
```
```
LANE_H      = NODE_H + 2*(LABEL_H + LABEL_GAP + vStep)   // computed
lane[k].top = MARGIN_Y + k*LANE_H
lane.mid    = lane.top + LANE_H/2
y(node)     = lane.mid - h(node)/2               // centered on the lane mid-line (fixed height)
```

### 4. Collision resolution (intro §7.3)

```ts
/**
 * If two nodes of the same lane land on the same layer — shift the later one
 * (by flow order) to layer+1 and cascade-shift its seq descendants.
 * Nodes of different lanes on the same layer are fine (same X, different Y).
 */
function resolveCollisions(layers, ir): Map<string, number>
```

### 5. Pool and lane bounds (intro §7.4)

```ts
function poolAndLaneBounds(ir, nodeGeom): { pools: PoolGeom[]; lanes: LaneGeom[]; canvas: Bounds }
```
- **Main pool**: width = `max(node.x+node.w) + MARGIN_X` (+ the left-side header tabs), height = `Σ LANE_H`. On the left — the pool's vertical header tab (`POOL_HEADER_W`) and the lane tabs (`LANE_HEADER_W`).
- **Blackbox pools**: full-width horizontal bands across the main pool, height `BB_H`. Placement: the first declared blackbox **above** the main pool (if it has incoming message flow), the rest **below**, with a `POOL_GAP` gap. (Order — per config/declaration order.)
- `canvas` — the overall bounding box (for the viewport and invariant tests).

### 6. Edges

`layout` calls `routeEdges(ir, geom)` ([`07-routing.md`](07-routing.md)) and puts the result into `Geometry.edges`.

## Invariants (checked in [`10-tests.md`](10-tests.md))

- Uniform column step: `cx(l+1) − cx(l) = COL_STEP` for all l.
- Node bounding boxes do not overlap; each node is inside the bounds of its lane.
- On a straight chain, `layer` strictly increases.
- Determinism: one IR → an identical Geometry.

## Open questions

- `TODO`: choosing the side for each blackbox pool (top/bottom) — by message-flow direction or fixed by declaration order. By default: the first on top, the rest below.
- `TODO`: "compacting" layers for sparse branches (minimizing width) — out of MVP.
