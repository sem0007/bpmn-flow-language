// Routing — see spec/07-routing.md. Orthogonal waypoints + label positions.
//
// Forward seq routing converges: every edge ENTERS its target at the target's
// left-center (a single point — multiple arrows may meet there), and EXITS its
// source from one of its corners chosen by vertical direction (right corner for
// same row, bottom corner for a lower target, top corner for a higher one). All
// branches of one gateway thus leave from the same corner and share a vertical
// trunk — they fan out only at each target's row. Branch labels sit centered
// above the horizontal run INTO the target (after the bend), wrapped to a char
// limit.

import type { IR, IrFlow } from '../ir/model';
import type { Bounds, ColGeom, EdgeGeom, GapZone, Geometry, NodeGeom, Point, PoolGeom } from './types';
import { config } from './config';
import { wrapTextWidth } from './sizing';

const C = config;
const EPS = 1; // same-row tolerance

export interface RouteContext {
  backEdges: Set<string>; // flow ids
  layers: Map<string, number>; // node id → layer
}

// --- Unified Arrow model (internal) -----------------------------------------
// Every routed edge — forward seq, back-edge/loop, same-lane skip, message —
// is normalised into ONE Arrow. A labeled arrow carries a protective exclusion
// `box` (the label box, top-left = EdgeGeom.labelPos). Pass B then displaces
// any arrow whose horizontal segment crosses a FOREIGN label box, up or down by
// its `travelDir`. The external EdgeGeom contract is unchanged.

type ArrowKind = 'forward' | 'back' | 'skip' | 'msg';

interface ArrowLabel {
  text: string;
  box: Bounds; // label box; top-left becomes EdgeGeom.labelPos
}

interface Arrow {
  id: string;
  kind: ArrowKind;
  waypoints: Point[];
  travelDir: 'up' | 'down' | 'flat';
  label?: ArrowLabel;
}

function center(n: NodeGeom): Point {
  return { x: n.bounds.x + n.bounds.w / 2, y: n.bounds.y + n.bounds.h / 2 };
}

/** Does an orthogonal segment cross any of the boxes (strict overlap)? */
function segmentCrossesBox(p1: Point, p2: Point, box: Bounds): boolean {
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);
  return minX < box.x + box.w && box.x < maxX && minY < box.y + box.h && box.y < maxY;
}
function crossesAny(p1: Point, p2: Point, boxes: Bounds[]): boolean {
  return boxes.some((b) => segmentCrossesBox(p1, p2, b));
}

/**
 * Forward seq A→B. Enter at B's left-center (a single convergence point).
 * - same row → exit A's right corner, straight in.
 * - else exit A's bottom/top CORNER and drop/raise a vertical trunk at A's
 *   centerX, then horizontal into B. Multiple branches of one source share that
 *   corner ⇒ they converge (reference look).
 * - if that trunk would cross another node (a box sits directly below/above A,
 *   or in B's row before B), fall back: exit A's right corner, vertical in the
 *   channel just before B, horizontal in — clears the obstacle.
 * `others` = bounds of all nodes except A and B.
 */
function routeForward(a: NodeGeom, b: NodeGeom, others: Bounds[], corridorX: number): Point[] {
  const ac = center(a);
  const bc = center(b);
  const entry: Point = { x: b.bounds.x, y: bc.y };
  if (Math.abs(ac.y - bc.y) <= EPS) {
    return [{ x: a.bounds.x + a.bounds.w, y: ac.y }, entry];
  }
  const exitY = bc.y > ac.y ? a.bounds.y + a.bounds.h : a.bounds.y; // bottom/top corner
  const trunk: Point[] = [{ x: ac.x, y: exitY }, { x: ac.x, y: bc.y }, entry];
  const trunkClear =
    !crossesAny(trunk[0]!, trunk[1]!, others) && !crossesAny(trunk[1]!, trunk[2]!, others);
  if (trunkClear) return trunk;
  // fallback: exit right corner, vertical in the ARROW corridor before the target.
  const chX = corridorX;
  return [
    { x: a.bounds.x + a.bounds.w, y: ac.y },
    { x: chX, y: ac.y },
    { x: chX, y: bc.y },
    entry,
  ];
}

/**
 * Forward edge into a SHARED target, separated onto its own horizontal shelf so
 * it doesn't lie collinear with sibling edges at the target's left-centre. Drop
 * (or raise) a trunk at the source centre down to `shelfY`, run along it (the
 * bend + label live here), then a short vertical jog back UP/DOWN to the
 * target's centre — preserving the COMMON entry point shared by all siblings.
 */
function routeForwardConverge(a: NodeGeom, b: NodeGeom, shelfY: number, jogX: number): Point[] {
  const ac = center(a);
  const bc = center(b);
  const entry: Point = { x: b.bounds.x, y: bc.y };
  // jogX — center of the arrow corridor before the target (merge verticals gather here)
  const exitY = shelfY > ac.y ? a.bounds.y + a.bounds.h : a.bounds.y;
  return [
    { x: ac.x, y: exitY },
    { x: ac.x, y: shelfY },
    { x: jogX, y: shelfY },
    { x: jogX, y: bc.y },
    entry,
  ];
}

/**
 * Same lane, skipping layers: a straight line would cross intermediate boxes.
 * Detour up to a horizontal channel near the lane top, across, then down into
 * the target's top-center.
 */
function routeSkipSameLane(a: NodeGeom, b: NodeGeom, channelY: number): Point[] {
  const ax = a.bounds.x + a.bounds.w / 2;
  const bx = b.bounds.x + b.bounds.w / 2;
  return [
    { x: ax, y: a.bounds.y },
    { x: ax, y: channelY },
    { x: bx, y: channelY },
    { x: bx, y: b.bounds.y },
  ];
}

/** Find the gap before the column containing node b (by arrowRight = colX match). */
function gapBeforeNode(b: NodeGeom, cols: ColGeom[], gaps?: GapZone[]): GapZone | undefined {
  if (!gaps) return undefined;
  const i = cols.findIndex((c) => b.bounds.x >= c.x - 0.5 && b.bounds.x < c.x + c.w + 0.5);
  if (i < 0) return undefined;
  const colX = cols[i]!.x;
  return gaps.find((g) => Math.abs(g.arrowRight - colX) < 0.5);
}

/** X-center of the TEXT interval of the gap before the target (where labels sit). */
function gapCenterBefore(b: NodeGeom, cols: ColGeom[], gaps?: GapZone[]): number {
  const g = gapBeforeNode(b, cols, gaps);
  if (g) return g.center;
  const i = cols.findIndex((c) => b.bounds.x >= c.x - 0.5 && b.bounds.x < c.x + c.w + 0.5);
  const prev = i > 0 ? cols[i - 1] : undefined;
  const cur = i >= 0 ? cols[i] : undefined;
  return prev && cur ? (prev.x + prev.w + cur.x) / 2 : b.bounds.x - C.COL_GAP / 2;
}

/** X-center of the ARROW corridor before the target (where jog verticals land). */
function corridorBefore(b: NodeGeom, cols: ColGeom[], gaps?: GapZone[]): number {
  const g = gapBeforeNode(b, cols, gaps);
  if (g) return (g.arrowLeft + g.arrowRight) / 2;
  const i = cols.findIndex((c) => b.bounds.x >= c.x - 0.5 && b.bounds.x < c.x + c.w + 0.5);
  const colX = i >= 0 ? cols[i]!.x : b.bounds.x;
  return colX - C.ARROW_W / 2;
}

/**
 * Back-edge (loop). The route: leave the source up/down into the ADJACENT lane
 * (channelY), turn left and run backward (label sits here), at the HALF gap
 * before the target (gapX) turn vertically — going around the target above/below
 * — and enter its LEFT side.
 *   channelY — Y of the channel in the adjacent lane; gapX — half the gap before the target.
 */
function routeBackEdge(
  a: NodeGeom,
  b: NodeGeom,
  channelY: number,
  gapX: number,
  entryY: number,
  obstacles: Bounds[],
  gapXs: number,
): Point[] {
  const ax = a.bounds.x + a.bounds.w / 2;
  const aExit = channelY < a.bounds.y ? a.bounds.y : a.bounds.y + a.bounds.h; // channel above → exit upward
  // Simple route: straight up/down at the source centre, then along the channel.
  if (!obstacles.some((o) => segmentCrossesBox({ x: ax, y: aExit }, { x: ax, y: channelY }, o))) {
    return [
      { x: ax, y: aExit }, // exit up/down
      { x: ax, y: channelY }, // into the adjacent lane
      { x: gapX, y: channelY }, // left, backward (label here)
      { x: gapX, y: entryY }, // turn at the half gap, going around the target above/below
      { x: b.bounds.x, y: entryY }, // enter the left side (above/below center)
    ];
  }
  // Long cross-lane run would cross stacked nodes → step just outside the source,
  // then run the long vertical in the GAP before the source column (node-free).
  const nearY =
    aExit < a.bounds.y + a.bounds.h / 2
      ? a.bounds.y - C.V_STEP / 2 // exit up → step above
      : a.bounds.y + a.bounds.h + C.V_STEP / 2; // exit down → step below
  return [
    { x: ax, y: aExit },
    { x: ax, y: nearY },
    { x: gapXs, y: nearY }, // into the source-side gap
    { x: gapXs, y: channelY }, // long vertical in the gap (clears all lanes)
    { x: gapX, y: channelY }, // channel toward the target (label sits here)
    { x: gapX, y: entryY },
    { x: b.bounds.x, y: entryY },
  ];
}

/**
 * Message flow: a vertical from the top/bottom-center of a main-pool node to the
 * boundary of the corresponding blackbox pool at the same X.
 */
function routeMessage(node: NodeGeom, bbPool: PoolGeom): Point[] {
  const nx = node.bounds.x + node.bounds.w / 2;
  const nodeTop = node.bounds.y;
  const nodeBottom = node.bounds.y + node.bounds.h;
  const bbTop = bbPool.bounds.y;
  const bbBottom = bbPool.bounds.y + bbPool.bounds.h;
  if (bbBottom <= nodeTop) {
    return [
      { x: nx, y: nodeTop },
      { x: nx, y: bbBottom },
    ];
  }
  return [
    { x: nx, y: nodeBottom },
    { x: nx, y: bbTop },
  ];
}

/**
 * Label-box dimensions (shared by edges and shapes). Wrapping BY WIDTH
 * `LABEL_WRAP_W` in a small font `LABEL_CHAR_W` (NOT by character count), so that
 * short labels ("Request type?") stay on a SINGLE line, as in bpmn-js.
 * Line height = `LABEL_H` (calibrated to bpmn-js ~14px). Box width by the longest
 * line. Slightly ≥ the real bpmn-js box (containment).
 */
function labelBoxSized(label: string): { lines: string[]; w: number; h: number } {
  let lines = wrapTextWidth(label, C.LABEL_WRAP_W, C.LABEL_CHAR_W);
  // Cap at LABEL_MAX_LINES; anything beyond is hidden behind an ellipsis so a
  // very long label never blows up the box (and the lane/gap reserved for it).
  if (lines.length > C.LABEL_MAX_LINES) {
    lines = lines.slice(0, C.LABEL_MAX_LINES);
    lines[lines.length - 1] = `${lines[lines.length - 1]} …`;
  }
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  return { lines, w: Math.max(20, Math.ceil(longest * C.LABEL_CHAR_W)), h: lines.length * C.LABEL_H };
}

/** Wrap an EDGE label by width → lines + block dimensions. */
export function labelBox(label: string): { lines: string[]; w: number; h: number } {
  return labelBoxSized(label);
}

/**
 * The visible label text, TRUNCATED to LABEL_MAX_LINES lines (with "…") — exactly
 * what fits in our box. Emitted to bpmn-js as `name` so the rendered label
 * matches the reserved box and does not overflow / break the layout.
 */
export function displayLabel(text: string): string {
  return labelBox(text).lines.join('\n');
}

/**
 * Wrap an EXTERNAL SHAPE label (event/gateway). Same metrics as edge labels:
 * bpmn-js draws both in a small font and wraps by width ~90px.
 */
export function figLabelBox(label: string): { lines: string[]; w: number; h: number } {
  return labelBoxSized(label);
}

/**
 * Seq-branch label: centered on the arrow's "shelf" — the horizontal in the GAP
 * before the target, above the line. X-center = middle of the base gap `COL_GAP`
 * before the target → for all branches into the same column (blocks left-aligned)
 * the labels sit in one place, "evenly". Multi-line wrap by `LABEL_MAX_CHARS`.
 */
function labelInGap(b: NodeGeom, label: string, cols: ColGeom[], gaps?: GapZone[]): Bounds {
  const box = labelBox(label);
  const shelfY = b.bounds.y + b.bounds.h / 2;
  return {
    x: gapCenterBefore(b, cols, gaps) - box.w / 2,
    y: shelfY - box.h - C.LABEL_GAP,
    w: box.w,
    h: box.h,
  };
}

/**
 * Converging-forward label box: on the shelf (first horizontal segment at
 * shelfY), above the line. PRIMARY (far spine) — at the LEFT end of the shelf (at
 * the bend, far from the target). Non-primary (near source) — centered in the
 * RESERVED text gap before the target (`gapCenterBefore`: layout keeps room for
 * text there, see gapTextW), pinned to the shelf; so the label always lands in the
 * text interval, not at an arbitrary spot near the turn.
 */
function labelAtShelf(
  wp: Point[],
  shelfY: number,
  primary: boolean,
  b: NodeGeom,
  label: string,
  cols: ColGeom[],
  gaps?: GapZone[],
): Bounds {
  const box = labelBox(label);
  if (primary) {
    // PRIMARY: first horizontal segment of the route (regardless of its y),
    // label near where the edge LEAVES its source (left end of that segment).
    for (let i = 1; i < wp.length; i++) {
      const p1 = wp[i - 1]!;
      const p2 = wp[i]!;
      if (Math.abs(p1.y - p2.y) <= EPS) {
        const segY = p1.y;
        const x = Math.min(p1.x, p2.x) + C.LABEL_GAP;
        return { x, y: segY - box.h - C.LABEL_GAP, w: box.w, h: box.h };
      }
    }
  } else {
    // NON-PRIMARY: first horizontal segment at shelfY, centred in the reserved
    // text gap before the target.
    for (let i = 1; i < wp.length; i++) {
      const p1 = wp[i - 1]!;
      const p2 = wp[i]!;
      if (Math.abs(p1.y - p2.y) <= EPS && Math.abs(p1.y - shelfY) <= EPS) {
        const left = Math.min(p1.x, p2.x);
        const right = Math.max(p1.x, p2.x);
        const want = gapCenterBefore(b, cols, gaps) - box.w / 2;
        // keep the box within the shelf (so the label sits on the line)
        const x = Math.max(left + C.LABEL_GAP, Math.min(want, right - box.w - C.LABEL_GAP));
        return { x, y: shelfY - box.h - C.LABEL_GAP, w: box.w, h: box.h };
      }
    }
  }
  return labelInGap(b, label, cols, gaps); // fallback: no shelf at shelfY
}

/** Back-edge label box: in the gap before the source column, above the channel. */
function labelBackEdge(
  a: NodeGeom,
  label: string,
  channelY: number,
  cols: ColGeom[],
  gaps?: GapZone[],
): Bounds {
  const box = labelBox(label);
  return {
    x: gapCenterBefore(a, cols, gaps) - box.w / 2,
    y: channelY - box.h - 3,
    w: box.w,
    h: box.h,
  };
}

/**
 * SKIP-edge label: above the top channel, at its LEFT end — in the text area to
 * the RIGHT of the source node (not at the channel center and not at the target).
 * So the label is always next to "its" source and easy to read.
 */
function labelSkip(a: NodeGeom, wp: Point[], label: string): Bounds {
  const box = labelBox(label);
  for (let i = 1; i < wp.length; i++) {
    const p1 = wp[i - 1]!;
    const p2 = wp[i]!;
    if (Math.abs(p1.y - p2.y) <= EPS) {
      return {
        x: a.bounds.x + a.bounds.w + C.LABEL_GAP, // right of the source
        y: p1.y - box.h - C.LABEL_GAP, // above the channel
        w: box.w,
        h: box.h,
      };
    }
  }
  return placeLabel(wp, label);
}

/**
 * Label position for msg/back/skip: centered on the LAST horizontal segment of
 * the polyline, above the line. For msg (no horizontal) — beside the vertical.
 */
function placeLabel(wp: Point[], label: string): Bounds {
  const box = labelBox(label);
  // last horizontal segment
  for (let i = wp.length - 1; i > 0; i--) {
    const p1 = wp[i - 1]!;
    const p2 = wp[i]!;
    if (Math.abs(p1.y - p2.y) <= EPS) {
      const midX = (p1.x + p2.x) / 2;
      return { x: midX - box.w / 2, y: p1.y - box.h - C.LABEL_GAP, w: box.w, h: box.h };
    }
  }
  // no horizontal segment (msg): place beside the vertical at its midpoint
  const p1 = wp[0]!;
  const p2 = wp[wp.length - 1]!;
  return { x: p1.x + C.LABEL_GAP, y: (p1.y + p2.y) / 2 - box.h / 2, w: box.w, h: box.h };
}

/** All IR edges → EdgeGeom[]. */
export function routeEdges(ir: IR, geom: Geometry, ctx?: RouteContext): EdgeGeom[] {
  const nodeById = new Map(geom.nodes.map((n) => [n.id, n]));
  const irNodeById = new Map(ir.nodes.map((n) => [n.id, n]));
  const poolById = new Map(geom.pools.map((p) => [p.id, p]));
  const layers = ctx?.layers ?? new Map<string, number>();
  const backEdges = ctx?.backEdges ?? new Set<string>();

  const arrows = new Map<string, Arrow>();
  const allNodes = geom.nodes;

  const sameLaneSkip = new Map<string, number>(); // laneId → detour count

  // Back-edge STACK ORDER = by TARGET distance from the source: the nearest
  // target gets the shallowest channel (ci=0), the farthest target is the last
  // (deepest) element of the stack. Computed per source lane, deterministic
  // (span ascending, flow-id tiebreak) — independent of BFL declaration order.
  const backEdgeCi = new Map<string, number>();
  {
    // Group loops by (TARGET lane + side): the loop channel lives in the TARGET
    // lane on its far side, so stacked channels that share a target lane+side are
    // what actually collide — not loops sharing a source lane.
    const byLane = new Map<string, { fid: string; span: number }[]>();
    for (const f of ir.flows) {
      if (f.kind !== 'seq' || !backEdges.has(f.id)) continue;
      const a = nodeById.get(f.source);
      const b = nodeById.get(f.target);
      if (!a || !b) continue;
      const srcLaneId = irNodeById.get(f.source)?.ownerId ?? '';
      const tgtLaneId = irNodeById.get(f.target)?.ownerId ?? '';
      const si = geom.lanes.findIndex((l) => l.id === srcLaneId);
      const ti = geom.lanes.findIndex((l) => l.id === tgtLaneId);
      const exitUp = ti < si || (ti === si && si > 0);
      const key = `${tgtLaneId}|${exitUp ? 'up' : 'down'}`;
      const span = a.bounds.x - b.bounds.x; // larger ⇒ farther target ⇒ deeper
      const arr = byLane.get(key) ?? [];
      arr.push({ fid: f.id, span });
      byLane.set(key, arr);
    }
    for (const arr of byLane.values()) {
      arr.sort((p, q) => p.span - q.span || (p.fid < q.fid ? -1 : 1));
      arr.forEach((e, i) => backEdgeCi.set(e.fid, i));
    }
  }

  // --- Forward convergence separation -------------------------------------
  // When ≥2 forward edges from DIFFERENT sources enter the same target, their
  // entry shelves are collinear at the target's left-centre and overlap. We
  // separate them: a STRAIGHT same-row predecessor (the spine) — or, failing
  // that, the FARTHEST source — keeps the centre shelf; the rest get their own
  // shelf offset to their source side (above/below), re-entering the COMMON
  // centre via a short jog. Offset grows with source distance (farther ⇒
  // farther shelf, bend & label), stacked per side at a steady LOOP_STEP.
  type ConvInfo = { shelfY: number; primary: boolean };
  const convByFlow = new Map<string, ConvInfo>();
  {
    const isForward = (f: IrFlow): boolean => {
      if (f.kind !== 'seq' || backEdges.has(f.id)) return false;
      const sLane = irNodeById.get(f.source)?.ownerId;
      const tLane = irNodeById.get(f.target)?.ownerId;
      const la = layers.get(f.source) ?? 0;
      const lb = layers.get(f.target) ?? 0;
      return !(sLane === tLane && lb - la > 1); // same-lane skip routes elsewhere
    };
    const byTarget = new Map<string, IrFlow[]>();
    for (const f of ir.flows) {
      if (!isForward(f) || !nodeById.get(f.source) || !nodeById.get(f.target)) continue;
      const arr = byTarget.get(f.target) ?? [];
      arr.push(f);
      byTarget.set(f.target, arr);
    }
    for (const flows of byTarget.values()) {
      if (flows.length < 2) continue;
      const b = nodeById.get(flows[0]!.target)!;
      const bc = center(b);
      const items = flows.map((f) => {
        const ac = center(nodeById.get(f.source)!);
        const straight = Math.abs(ac.y - bc.y) <= EPS;
        return { f, dist: Math.abs(bc.x - ac.x), straight, up: ac.y < bc.y - EPS };
      });
      const tie = (p: { f: IrFlow }, q: { f: IrFlow }): number => (p.f.id < q.f.id ? -1 : 1);
      const straight = items.filter((i) => i.straight).sort((p, q) => p.dist - q.dist || tie(p, q));
      const angled = items.filter((i) => !i.straight).sort((p, q) => q.dist - p.dist || tie(p, q));
      const ordered = [...straight, ...angled]; // primary = ordered[0]
      convByFlow.set(ordered[0]!.f.id, { shelfY: bc.y, primary: true });
      const base = b.bounds.h / 2 + C.V_STEP / 2;
      const cnt = { up: 0, down: 0 };
      // remaining: nearest first ⇒ smaller offset (closer to centre)
      for (const it of ordered.slice(1).sort((p, q) => p.dist - q.dist || tie(p, q))) {
        const k = it.up ? cnt.up++ : cnt.down++;
        const shelfY = it.up ? bc.y - base - k * C.LOOP_STEP : bc.y + base + k * C.LOOP_STEP;
        convByFlow.set(it.f.id, { shelfY, primary: false });
      }
    }
  }

  // Build an Arrow (uniform model). `dir` is the travel direction; `label` box,
  // when given, is the protective exclusion box (its top-left = labelPos).
  const emit = (
    f: IrFlow,
    kind: ArrowKind,
    wp: Point[],
    dir: 'up' | 'down' | 'flat',
    box?: Bounds,
  ): void => {
    const arr: Arrow = { id: f.id, kind, waypoints: wp, travelDir: dir };
    if (f.label && box) arr.label = { text: f.label, box };
    arrows.set(f.id, arr);
  };

  for (const f of ir.flows) {
    if (f.kind === 'msg') {
      const a = nodeById.get(f.source);
      const irTgt = irNodeById.get(f.target);
      let bbPool: PoolGeom | undefined;
      if (irTgt && irTgt.type === 'blackbox') bbPool = poolById.get(irTgt.ownerId);
      let figure = a;
      if (!figure) {
        const b = nodeById.get(f.target);
        const irSrc = irNodeById.get(f.source);
        if (irSrc && irSrc.type === 'blackbox') bbPool = poolById.get(irSrc.ownerId);
        figure = b;
      }
      if (figure && bbPool) {
        const wp = routeMessage(figure, bbPool);
        // travelDir toward the blackbox: up if bb above the figure, else down.
        const dir = bbPool.bounds.y + bbPool.bounds.h <= figure.bounds.y ? 'up' : 'down';
        emit(f, 'msg', wp, dir, f.label ? placeLabel(wp, f.label) : undefined);
      } else {
        emit(
          f,
          'msg',
          figure
            ? [
                { x: figure.bounds.x, y: figure.bounds.y },
                { x: figure.bounds.x, y: figure.bounds.y + figure.bounds.h },
              ]
            : [
                { x: 0, y: 0 },
                { x: 0, y: 0 },
              ],
          'down',
        );
      }
      continue;
    }

    // seq flow
    const a = nodeById.get(f.source);
    const b = nodeById.get(f.target);
    if (!a || !b) {
      emit(f, 'forward', [{ x: 0, y: 0 }, { x: 0, y: 0 }], 'flat');
      continue;
    }

    if (backEdges.has(f.id)) {
      // exit side (up/down) is chosen by where the TARGET is relative to the
      // source: target above → exit up (channel in the lane above); target below
      // → exit down. Same lane → up unless source is the top lane.
      const srcLaneId = irNodeById.get(f.source)?.ownerId ?? '';
      const tgtLaneId = irNodeById.get(f.target)?.ownerId ?? '';
      const si = geom.lanes.findIndex((l) => l.id === srcLaneId);
      const ti = geom.lanes.findIndex((l) => l.id === tgtLaneId);
      const ci = backEdgeCi.get(f.id) ?? 0;
      const exitUp = ti < si || (ti === si && si > 0);
      // The channel lies in the TARGET lane, on the side of the target FAR from
      // the source, offset from the lane edge by 1/4 of the vertical gap between
      // node and edge (not pressed to the edge). The loop stack shifts deeper into the lane.
      const tl = geom.lanes[ti] ?? geom.lanes[si];
      // EVEN step between the loop stack: each next channel is offset by a
      // constant LOOP_STEP (sized for the loop-label height + a gap), so that
      // channels of nested loops are evenly spaced (ground truth: every 70px).
      const step = C.LOOP_STEP;
      // The channel hugs the TARGET — at a FIXED base offset V_STEP/2 from the
      // node EDGE (not a fraction of the lane padding: otherwise on tall lanes the
      // channel would drift far and the top loop's label would overflow). The stack
      // goes deeper by an EVEN LOOP_STEP (deeper — for a longer/earlier loop).
      const base = C.V_STEP / 2;
      // The DOWN channel runs BELOW the target-lane nodes, where shapes (events/
      // gateways) have EXTERNAL labels. So the line doesn't cut text like "Stage
      // check result?" and similar, we drop the down channel BELOW the label band:
      // offset ≥ the height of the tallest shape label in this lane + a gap. (The
      // UP channel above a node has no labels, so V_STEP/2 remains.)
      const tgtLaneFigH = geom.nodes.reduce(
        (m, n) =>
          (irNodeById.get(n.id)?.ownerId ?? '') === tgtLaneId && n.labelBounds
            ? Math.max(m, n.labelBounds.h)
            : m,
        0,
      );
      const baseDown = Math.max(base, tgtLaneFigH + C.LABEL_GAP);
      let channelY: number;
      if (tl && exitUp) {
        channelY = b.bounds.y - base - ci * step; // above the target, at its top edge
      } else if (tl) {
        channelY = b.bounds.y + b.bounds.h + baseDown + ci * step; // below the target, beneath the labels
      } else {
        channelY = a.bounds.y + a.bounds.h + baseDown;
      }
      // Entry into the target — in the ARROW corridor before its column; the long
      // backward run — in the corridor before the source column (the loop label is
      // further left, in the source's text interval, so there's no overlap).
      const gapX = corridorBefore(b, geom.cols, geom.gaps);
      const gapXs = corridorBefore(a, geom.cols, geom.gaps);
      // enter the target's COMMON entry — its left center (as for direct edges)
      const entryY = b.bounds.y + b.bounds.h / 2;
      const obstacles = allNodes
        .filter((n) => n.id !== f.source && n.id !== f.target)
        .map((n) => n.bounds);
      const wp = routeBackEdge(a, b, channelY, gapX, entryY, obstacles, gapXs);
      // the label in the GAP before the source column (room for text is already
      // reserved there, see layout.gapTextW), ALWAYS above the channel line. The
      // channel runs through this gap, while the source column with its shape label
      // is further right, so there's no overlap.
      const box = f.label ? labelBackEdge(a, f.label, channelY, geom.cols, geom.gaps) : undefined;
      emit(f, 'back', wp, exitUp ? 'up' : 'down', box);
      continue;
    }

    const srcLane = irNodeById.get(f.source)?.ownerId;
    const sameLane = srcLane === irNodeById.get(f.target)?.ownerId;
    const la = layers.get(f.source) ?? 0;
    const lb = layers.get(f.target) ?? 0;
    const corridorX = corridorBefore(b, geom.cols, geom.gaps); // center of the arrow corridor
    const others = allNodes
      .filter((n) => n.id !== f.source && n.id !== f.target)
      .map((n) => n.bounds);

    // same-lane layer-skip: a STRAIGHT route would cross intermediate boxes — but
    // only detour if the direct route actually hits a node; otherwise route it as
    // an ordinary forward edge (no needless up-and-over).
    let needSkip = sameLane && lb - la > 1;
    if (needSkip) {
      const direct = routeForward(a, b, others, corridorX);
      const clear = !direct.some((p, i) => i > 0 && crossesAny(direct[i - 1]!, p, others));
      if (clear) needSkip = false;
    }

    if (needSkip) {
      // same lane, skips layers → straight line would cross intermediate boxes
      const laneGeom = geom.lanes.find((l) => l.id === srcLane);
      const detourCount = sameLaneSkip.get(srcLane ?? '') ?? 0;
      sameLaneSkip.set(srcLane ?? '', detourCount + 1);
      const laneTop = laneGeom ? laneGeom.bounds.y : a.bounds.y - 20;
      // Reserve room ABOVE the channel for the skip label (it sits above the
      // channel line) so it doesn't spill past the lane top.
      const skipLabelH = f.label ? labelBox(f.label).h + C.LABEL_GAP : 0;
      const channelY = laneTop + skipLabelH + 8 + detourCount * 10;
      const wp = routeSkipSameLane(a, b, channelY);
      emit(f, 'skip', wp, 'up', f.label ? labelSkip(a, wp, f.label) : undefined);
    } else {
      const conv = convByFlow.get(f.id);
      const wp =
        conv && !conv.primary
          ? routeForwardConverge(a, b, conv.shelfY, corridorX)
          : routeForward(a, b, others, corridorX);
      // forward travel direction by vertical sign of source→target centres.
      const dy = center(b).y - center(a).y;
      const dir = dy > EPS ? 'down' : dy < -EPS ? 'up' : 'flat';
      // Converging edges: label ON THE BEND of their own shelf (decongests the
      // shared entry). Single-incoming edges: centred in the gap-«shelf» as before.
      const box = f.label
        ? conv
          ? labelAtShelf(wp, conv.shelfY, conv.primary, b, f.label, geom.cols, geom.gaps)
          : labelInGap(b, f.label, geom.cols, geom.gaps)
        : undefined;
      emit(f, 'forward', wp, dir, box);
    }
  }

  // --- Pass B: label-exclusion displacement -------------------------------
  const nodeBoxes = allNodes.map((n) => n.bounds);
  passBDisplace(ir, arrows, nodeBoxes);

  // Materialise EdgeGeom in IR flow order (determinism). labelPos = box top-left.
  return ir.flows.map((f) => {
    const arr = arrows.get(f.id)!;
    const eg: EdgeGeom = { id: arr.id, waypoints: arr.waypoints };
    if (arr.label) eg.labelPos = { x: arr.label.box.x, y: arr.label.box.y };
    return eg;
  });
}

// Kinds for which Pass B displacement is active.
const PASS_B_KINDS: ReadonlySet<ArrowKind> = new Set<ArrowKind>(['forward', 'skip', 'back', 'msg']);

/**
 * Pass B — label-exclusion displacement. Label boxes are FIXED here (computed in
 * Pass A), so moving a line never moves a box ⇒ no cascades, guaranteed
 * termination. For each arrow, in IR order, find the FIRST horizontal segment
 * crossing a FOREIGN label box and displace it up/down by travelDir, going
 * around the box. Verticals are never moved sideways (preserves forward
 * convergence and the shared gateway trunk). The pinned first waypoint (source
 * exit) and last waypoint (target entry, on the target left edge) never move.
 */
function passBDisplace(ir: IR, arrows: Map<string, Arrow>, nodeBoxes: Bounds[]): void {
  const MAX_ITERS = 8;
  for (const f of ir.flows) {
    const arr = arrows.get(f.id)!;
    if (!PASS_B_KINDS.has(arr.kind)) continue;
    // msg verticals are never displaced (their box is still an obstacle below).
    if (arr.kind === 'msg') continue;

    // Foreign label boxes = all OTHER arrows' label boxes.
    const foreign: Bounds[] = [];
    for (const other of arrows.values()) {
      if (other.id === arr.id || !other.label) continue;
      foreign.push(other.label.box);
    }
    if (foreign.length === 0) continue;

    for (let iter = 0; iter < MAX_ITERS; iter++) {
      const wp = arr.waypoints;
      // first horizontal segment (by index) crossing a foreign label box
      let segIdx = -1;
      let hitBox: Bounds | undefined;
      for (let i = 0; i < wp.length - 1; i++) {
        const p1 = wp[i]!;
        const p2 = wp[i + 1]!;
        if (Math.abs(p1.y - p2.y) > EPS) continue; // horizontal only
        const box = foreign.find((bx) => segmentCrossesBox(p1, p2, bx));
        if (box) {
          segIdx = i;
          hitBox = box;
          break;
        }
      }
      if (segIdx < 0 || !hitBox) break; // clear

      // Never move the pinned first/last waypoint. If the conflicting horizontal
      // is the entry shelf (touches the last waypoint), shift the bend BEFORE it
      // instead, keeping the final entry point pinned. Endpoints to move:
      const i1 = segIdx;
      const i2 = segIdx + 1;
      const isFirstSeg = i1 === 0;
      const isLastSeg = i2 === wp.length - 1;
      // Indices of the two y-values we will move (the horizontal's endpoints),
      // but pinned endpoints are excluded.
      const moveIdx: number[] = [];
      if (!isFirstSeg) moveIdx.push(i1);
      if (!isLastSeg) moveIdx.push(i2);
      if (moveIdx.length === 0) break; // both endpoints pinned — cannot displace

      // target y by travelDir
      let newY: number;
      if (arr.travelDir === 'down') {
        newY = hitBox.y + hitBox.h + C.LABEL_CLEAR;
      } else if (arr.travelDir === 'up') {
        newY = hitBox.y - C.LABEL_CLEAR;
      } else {
        // flat: smaller move, ties → down
        const curY = wp[i1]!.y;
        const downY = hitBox.y + hitBox.h + C.LABEL_CLEAR;
        const upY = hitBox.y - C.LABEL_CLEAR;
        newY = Math.abs(downY - curY) <= Math.abs(upY - curY) ? downY : upY;
      }

      // Re-test against NODE boxes; step further same direction by V_STEP/4 until
      // clear or out of iterations. Sign of step follows displacement direction.
      const stepSign = arr.travelDir === 'up' ? -1 : arr.travelDir === 'down' ? 1 : newY >= wp[i1]!.y ? 1 : -1;
      const step = (C.V_STEP / 4) * stepSign;
      for (let guard = 0; guard < MAX_ITERS; guard++) {
        const crosses = nodeBoxes.some((nb) => {
          // x-extent of the (about to be moved) horizontal segment
          const ax = wp[i1]!.x;
          const bx = wp[i2]!.x;
          return segmentCrossesBox({ x: ax, y: newY }, { x: bx, y: newY }, nb);
        });
        if (!crosses) break;
        newY += step;
      }

      // CLAMP inside the pool band: keep within node-box vertical span is not
      // available here; we clamp against the union of node boxes' y-range as a
      // proxy for the pool band to avoid leaving the diagram. Accept residual.
      newY = clampToBand(newY, nodeBoxes);

      // Apply: move the horizontal endpoints' y (adjacent verticals lengthen).
      for (const idx of moveIdx) wp[idx]!.y = newY;
    }
  }
}

/** Clamp a y to the vertical band spanned by all node boxes (pool proxy). */
function clampToBand(y: number, nodeBoxes: Bounds[]): number {
  if (nodeBoxes.length === 0) return y;
  let top = Infinity;
  let bot = -Infinity;
  for (const nb of nodeBoxes) {
    top = Math.min(top, nb.y);
    bot = Math.max(bot, nb.y + nb.h);
  }
  // allow a margin of one V_STEP beyond node boxes (channels live there)
  const lo = top - C.V_STEP;
  const hi = bot + C.V_STEP;
  return Math.max(lo, Math.min(hi, y));
}

/** Approx label box (wrapped) for BPMNLabel bounds — matches placeLabel sizing. */
export function labelBounds(label: string, pos: Point): Bounds {
  const box = labelBox(label);
  return { x: pos.x, y: pos.y, w: box.w, h: box.h };
}
