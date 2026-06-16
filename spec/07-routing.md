# 07 — Routing (`src/layout/routing.ts`)

## Purpose

Build orthogonal polylines (waypoints) for all edges and the positions of their labels, **without crossing foreign nodes** and without merging parallel verticals. Called from `layout` after the nodes are placed.

- **Input:** `IR`, a partially filled `Geometry` (nodes/lanes/pools present, no `edges`)
- **Output:** `EdgeGeom[]` (see [`01-contracts.md`](01-contracts.md))

## Requirements (intro §7.5 + user refinements)

- All segments are horizontal/vertical (orthogonal).
- Lines **do not cross** the bounding box of a foreign node.
- **Arrows leave from all corners of the diamond, converging into a point.** An outgoing arrow starts from a corner of the source: the right corner — target in the same row; the **bottom** corner — target below; the **top** corner — target above. A gateway with branches up/straight/down produces three arrows from three corners. Branches in the same direction share a common "trunk". Entry is always into the **left center** of the target (several incoming edges converging into one point is allowed).
- **Arrows respect node order**: target above → top corner (up), target below → bottom corner (down) → branches don't cross.
- **The label sits in the gap before the target**: centered on the "shelf" (the horizontal in the `COL_GAP` gap before the target), above the line; the X center = the middle of the gap → labels of all branches to one column are aligned (the column's blocks are left-aligned). Wrapped by `LABEL_MAX_CHARS`.

## Functions

```ts
/** All IR edges → EdgeGeom[]. */
function routeEdges(ir: IR, geom: Geometry, ctx?: RouteContext): EdgeGeom[]
```

Internal:

```ts
/**
 * Forward seq A→B. Entry is always into the LEFT CENTER of the target (the convergence
 * point). Exit from a corner of the source by direction:
 *  - same row → right corner, a straight segment;
 *  - target below → bottom corner, a vertical trunk down (along the source's centerX),
 *    then a horizontal into the target;
 *  - target above → top corner, a trunk up, then into the target.
 * Several branches of one source share a corner ⇒ they converge into a point (as in the reference).
 * If a trunk along centerX would cross a foreign node (a box directly under/over the source,
 * or in the target's row before it) — fallback: exit from the right corner + a vertical in the
 * gap directly before the target (a detour). `others` — the boxes of all nodes except A and B.
 */
function routeForward(a: NodeGeom, b: NodeGeom, others: Bounds[]): Point[]

/** Checks of an orthogonal segment crossing the boxes (obstacle avoidance). */
function segmentCrossesBox(p1: Point, p2: Point, box: Bounds): boolean
function crossesAny(p1: Point, p2: Point, boxes: Bounds[]): boolean

/**
 * Same lane, skipping layers: a straight line would cross the intermediate boxes →
 * a detour through a horizontal channel at the top of the lane, entering the top center of the target.
 */
function routeSkipSameLane(a: NodeGeom, b: NodeGeom, channelY: number): Point[]

/**
 * Back-edge (loop): down from the source, back in the band under the lanes (loopY),
 * up in the GAP before the target (gapX) and into its left center — like forward.
 * The label is in this gap, "before the node" (labelInGap). The band is reserved in layout.
 */
function routeBackEdge(a: NodeGeom, b: NodeGeom, loopY: number, gapX: number): Point[]

/** Message flow: a vertical from the top/bottom center of the node to the blackbox-pool boundary at the same X. */
function routeMessage(node: NodeGeom, bbPool: PoolGeom): Point[]

/** Wrap the label by a character limit (LABEL_MAX_CHARS) → lines + block dimensions. */
function labelBox(label: string): { lines: string[]; w: number; h: number }

/**
 * Label of a seq branch: centered in the GAP (text zone) before the target column, above
 * the line. X center = the middle of the gap `(prevCol.right + col.x)/2` (the gap is already
 * computed as "gap+text+gap" in layout) → labels are aligned to the column.
 */
function labelInGap(b: NodeGeom, label: string, cols: ColGeom[]): Point

/** Label of msg/back/skip: centered on the last horizontal segment; for msg — beside the vertical. */
function placeLabel(wp: Point[], label: string): Point
```

## Case selection (for seq flow)

| Condition                                            | Function             |
|------------------------------------------------------|----------------------|
| same lane, skipping layers (`lb − la > 1`)           | `routeSkipSameLane`  |
| edge marked as a back-edge                           | `routeBackEdge`      |
| `kind === 'msg'`                                      | `routeMessage`       |
| otherwise (straight / up / down)                     | `routeForward`       |

## Convergence and obstacle avoidance

- **Entry — into a single point.** All forward edges end at `(B.left, B.centerY)`. Several incoming edges converge there (a merge node, a merge gateway) — this is normal.
- **Exit — from a corner, a shared trunk.** Branches to targets below exit from the source's bottom corner and share the vertical at `A.centerX`; those to targets above — from the top one. A straight one (same row) — from the right corner.
- **Detour.** If the trunk along `A.centerX` crosses a foreign node, the edge switches to a fallback route: exit from the right corner, a vertical in the `COL_GAP/2` gap before the target. Guarantees the "edge not through a foreign node" invariant.
- Back-edges share a separate horizontal channel under the lanes; with several loops — their own `loopY` levels.

## Labels

- **seq branches** (incl. gateway conditions): `labelInGap` — centered on the "shelf" in the gap before the target (`x = b.left − COL_GAP/2`), above the line with a `LABEL_GAP`. For all branches to one (left-aligned) column the labels sit in the same place. Wrapped by `LABEL_MAX_CHARS`.
- **msg / back / skip**: `placeLabel` — centered on the last horizontal segment; for msg (no horizontal) — beside the vertical.

## Unified arrow model and label exclusion (Pass B)

All edges are normalized into ONE internal model `Arrow`, after which a shared
post-pass shifts lines around foreign label boxes. The external contract
`EdgeGeom = {id, waypoints, labelPos?}` does NOT change (`labelPos` — the top-left
corner of the label box).

```ts
type ArrowKind = 'forward' | 'back' | 'skip' | 'msg';
interface ArrowLabel { text: string; box: Bounds; }      // box = the label box
interface Arrow {
  id: string;
  kind: ArrowKind;
  waypoints: Point[];
  travelDir: 'up' | 'down' | 'flat';                       // direction of travel
  label?: ArrowLabel;
}
```

### Pipeline

1. **Pass A — waypoint generators** (`routeForward`/`routeBackEdge`/
   `routeSkipSameLane`/`routeMessage`) — the first line of NODE avoidance. Then, for
   a labeled arrow, the same formulas (`labelInGap`/`labelBackEdge`/
   `placeLabel`) compute a FIXED label box; `labelPos` = its top-left
   corner. The boxes are fixed BEFORE Pass B.
2. **travelDir** by kind: forward — `sign(target.cy − source.cy)` → up/down/flat;
   skip — `up`; back — `exitUp ? up : down`; msg — toward the blackbox (up if the band
   is above the shape, otherwise down).
3. **Pass B — shifting by label exclusion**: in IR order, for each arrow,
   up to `MAX_ITERS = 8` times it finds the FIRST (by index) HORIZONTAL that crosses
   a FOREIGN label box, and shifts it along travelDir around the box.

### The obstacle set

- **NODES** — the boxes of all nodes.
- **Foreign label boxes** — the label boxes of all OTHER arrows (one's own label is not
  an obstacle). The boxes are fixed → moving lines does not move the boxes ⇒ no
  cascades, guaranteed convergence.

### The predicate and the up/down rule

- The crossing — `segmentCrossesBox` (strict overlap, as for nodes).
- Shifting a horizontal along travelDir: `down` → `box.y + box.h + LABEL_CLEAR`;
  `up` → `box.y − LABEL_CLEAR`; `flat` → the smaller shift, ties broken downward
  (`LABEL_CLEAR = LABEL_GAP = 6`).
- Both endpoints of the horizontal move (the adjacent VERTICALS lengthen). The pinned
  first point (the source exit) and the last point (entry into the left edge of the
  target) are NEVER moved. If the entry "shelf" itself conflicts — the bend BEFORE
  it is moved, the entry stays pinned.
- After shifting Y, it is re-checked against NODES; on a crossing — a further step in the
  same direction by `V_STEP/4` until cleared or `MAX_ITERS`.
- **Determinism**: the first conflict by index, a fixed direction,
  a fixed step — monotone, without oscillations.
- **CLAMP**: on reaching `MAX_ITERS` or leaving the pool band — clamp inside the
  band and stop (a residual crossing is acceptable instead of leaving the pool).
- **Verticals never move sideways** (this preserves forward convergence into the
  left-center of the target and the gateway's shared trunk). msg verticals do not shift
  at all, but their label box stays an obstacle for others.

### The invariant and residual crossings

- **Invariant**: no HORIZONTAL of an edge crosses a foreign label box
  (`10-tests.md`, holds on all fixtures). This is the measure that Pass B
  controls.
- **Residual crossings (caveat)**: verticals by construction do not move sideways.
  On `complex`, 4 VERTICAL segments (convergence trunks / target entry: f23↔f12,
  f23↔f18, f27↔f26, f28↔f25) pass through label boxes that sit right on the
  convergence column before the shared target. This is an accepted residue (it cannot be
  removed without a sideways shift of the vertical) — the test is explicitly limited to
  horizontals, rather than quietly weakened.

## Invariants (checked in [`10-tests.md`](10-tests.md))

- All segments are orthogonal.
- No segment crosses the bbox of a node that is not an endpoint of that edge (ensured by the fallback detour).
- Every edge with a `label` has `labelPos` set; for gateway branches the `label` is non-empty (guaranteed by the resolver/validation).
- Determinism: one `Geometry` (without edges) → identical `EdgeGeom[]`.

## Open questions

- `TODO`: when several branches switched to the fallback detour into one gap, spread their verticals along X (currently a rare case).
- `TODO`: the exit side of a message flow (up/down) is chosen by whether the target blackbox pool lies above or below.
