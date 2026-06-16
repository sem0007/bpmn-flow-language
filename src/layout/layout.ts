// Layout — see spec/06-layout.md. IR → Geometry (LR only). Pure & deterministic.

import type { IR, IrFlow, IrNode } from '../ir/model';
import type { Bounds, GapZone, Geometry, LaneBand, LaneGeom, NodeGeom, PoolGeom } from './types';
import { config } from './config';
import { measureNode } from './sizing';
import { routeEdges, labelBox, figLabelBox } from './routing';

const C = config;

interface SeqGraph {
  adj: Map<string, string[]>; // sourceId → targetIds (seq only, in flow order)
  flowOf: Map<string, string>; // "src->tgt" → flowId
  nodes: IrNode[]; // figure nodes only (non-blackbox), in IR order
}

/** Adjacency lists over SEQUENCE flow only (msg ignored). */
function buildSeqGraph(ir: IR): SeqGraph {
  const figureNodes = ir.nodes.filter((n) => n.type !== 'blackbox');
  const figureIds = new Set(figureNodes.map((n) => n.id));
  const adj = new Map<string, string[]>();
  const flowOf = new Map<string, string>();
  for (const n of figureNodes) adj.set(n.id, []);
  for (const f of ir.flows) {
    if (f.kind !== 'seq') continue;
    if (!figureIds.has(f.source) || !figureIds.has(f.target)) continue;
    adj.get(f.source)!.push(f.target);
    flowOf.set(`${f.source}->${f.target}`, f.id);
  }
  return { adj, flowOf, nodes: figureNodes };
}

/**
 * Back-edges via DFS: an edge u→v is a back-edge if v is an ancestor of u in the
 * current traversal stack (a cycle). Returns the set of flowIds of such edges.
 */
function findBackEdges(graph: SeqGraph): Set<string> {
  const back = new Set<string>();
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited,1=in-stack,2=done
  for (const n of graph.nodes) state.set(n.id, 0);

  const dfs = (u: string): void => {
    state.set(u, 1);
    for (const v of graph.adj.get(u) ?? []) {
      const st = state.get(v);
      if (st === 1) {
        // v is an ancestor in the current path → back-edge
        back.add(graph.flowOf.get(`${u}->${v}`)!);
      } else if (st === 0) {
        dfs(v);
      }
    }
    state.set(u, 2);
  };

  // Deterministic order: IR node order.
  for (const n of graph.nodes) {
    if (state.get(n.id) === 0) dfs(n.id);
  }
  return back;
}

/**
 * layer(n) = longest path from any start to n over forward (non-back) seq edges.
 * Topological pass over the DAG (the graph without back-edges is acyclic).
 */
function assignLayers(graph: SeqGraph, backEdges: Set<string>): Map<string, number> {
  // forward adjacency excluding back-edges
  const fwd = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  for (const n of graph.nodes) {
    fwd.set(n.id, []);
    indeg.set(n.id, 0);
  }
  for (const [u, targets] of graph.adj) {
    for (const v of targets) {
      const fid = graph.flowOf.get(`${u}->${v}`);
      if (fid && backEdges.has(fid)) continue;
      fwd.get(u)!.push(v);
      indeg.set(v, (indeg.get(v) ?? 0) + 1);
    }
  }

  const layer = new Map<string, number>();
  for (const n of graph.nodes) layer.set(n.id, 0);

  // Kahn's topological order, longest-path relaxation.
  const queue: string[] = [];
  for (const n of graph.nodes) if ((indeg.get(n.id) ?? 0) === 0) queue.push(n.id);
  const localIndeg = new Map(indeg);
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++]!;
    const lu = layer.get(u)!;
    for (const v of fwd.get(u) ?? []) {
      if (layer.get(v)! < lu + 1) layer.set(v, lu + 1);
      localIndeg.set(v, localIndeg.get(v)! - 1);
      if (localIndeg.get(v)! === 0) queue.push(v);
    }
  }
  return layer;
}

/**
 * If two nodes of the same lane land on the same layer, push the later one
 * (by flow order) to layer+1 and cascade-shift its seq descendants.
 */
function resolveCollisions(
  graph: SeqGraph,
  layers: Map<string, number>,
  laneOf: Map<string, string>,
  backEdges: Set<string>,
): Map<string, number> {
  const result = new Map(layers);
  const order = graph.nodes.map((n) => n.id); // IR / flow appearance order

  // forward adjacency (no back-edges) for cascading shifts
  const fwd = new Map<string, string[]>();
  for (const n of graph.nodes) fwd.set(n.id, []);
  for (const [u, targets] of graph.adj) {
    for (const v of targets) {
      const fid = graph.flowOf.get(`${u}->${v}`);
      if (fid && backEdges.has(fid)) continue;
      fwd.get(u)!.push(v);
    }
  }

  const shiftSubtree = (root: string): void => {
    // bump root and all forward-reachable nodes by +1 layer
    const stack = [root];
    const seen = new Set<string>();
    while (stack.length) {
      const u = stack.pop()!;
      if (seen.has(u)) continue;
      seen.add(u);
      result.set(u, result.get(u)! + 1);
      for (const v of fwd.get(u) ?? []) stack.push(v);
    }
  };

  // Iterate to a fixpoint: detect (lane, layer) collisions, push later node.
  for (let pass = 0; pass < order.length + 1; pass++) {
    const occupied = new Map<string, string>(); // `${lane}#${layer}` → nodeId
    let collided = false;
    for (const id of order) {
      const lane = laneOf.get(id);
      if (lane === undefined) continue;
      const key = `${lane}#${result.get(id)}`;
      const prev = occupied.get(key);
      if (prev === undefined) {
        occupied.set(key, id);
      } else {
        // later node (current `id`) wins the bump
        shiftSubtree(id);
        collided = true;
        break;
      }
    }
    if (!collided) break;
  }
  return result;
}

/**
 * Layout options. Containers (columns/lanes) are content-sized; the STEP between
 * them is the configurable arrow pass-through zone. Base values come from config;
 * options can only INCREASE a step (clamped from below to the base).
 * - `hStep` — horizontal step (gap between columns), base `config.COL_GAP`.
 * - `vStep` — vertical step (arrow zone between rows), base `config.V_STEP`;
 *   lane height = `NODE_H + vStep`.
 */
export interface LayoutOptions {
  hStep?: number; // ≥ config.COL_GAP
  vStep?: number; // ≥ config.V_STEP
}

/** Main: IR → Geometry (LR). */
export function layout(ir: IR, opts: LayoutOptions = {}): Geometry {
  // base step stays the default; options may only increase it
  const H_GAP = Math.max(C.COL_GAP, opts.hStep ?? C.COL_GAP); // gap between columns
  const V_STEP = Math.max(C.V_STEP, opts.vStep ?? C.V_STEP);

  const graph = buildSeqGraph(ir);
  const backEdges = findBackEdges(graph);
  const baseLayers = assignLayers(graph, backEdges);

  // lane (owner) for each figure node
  const laneOf = new Map<string, string>();
  for (const n of graph.nodes) laneOf.set(n.id, n.ownerId);

  const layers = resolveCollisions(graph, baseLayers, laneOf, backEdges);

  // node sizes
  const sizeOf = new Map<string, { w: number; h: number }>();
  for (const n of graph.nodes) sizeOf.set(n.id, measureNode(n.text, n.type));

  // main pool = first non-blackbox pool (MVP: exactly one).
  const mainPool = ir.pools.find((p) => !p.blackbox);
  const laneIdsOrder = mainPool ? mainPool.laneIds : [];
  const laneIndex = new Map<string, number>();
  laneIdsOrder.forEach((id, k) => laneIndex.set(id, k));

  const gridLeft = C.MARGIN_X + C.POOL_HEADER_W + C.LANE_HEADER_W;

  // External label box of a small figure (event/gateway): text is rendered BELOW
  // the shape and WRAPPED to a few lines, so its width stays compact (it doesn't
  // fly far sideways). Empty for tasks (text is inside).
  const figLabel = (n: IrNode): { w: number; h: number } =>
    n.type === 'task' || !n.text ? { w: 0, h: 0 } : figLabelBox(n.text);
  const figLabelW = (n: IrNode): number => figLabel(n).w;

  // Lane height is CALCULATED to CONTAIN the real render: the tallest node
  // (centered) plus, below it, the tallest figure external label, plus routing
  // margin (V_STEP) and the label gap above & below. Multi-line labels (taller
  // boxes — bpmn-js wraps captions narrowly) and taller wrapped tasks both grow
  // this, so the centered node + its label always fit within the lane band.
  // Base equivalence: with single-line labels and base nodes this reduces to the
  // former NODE_H + 2*(LABEL_H + LABEL_GAP + V_STEP).
  // PER-LANE heights: each lane is sized to ITS OWN content — the tallest node
  // and tallest figure label in that lane, plus routing margin (V_STEP) on each
  // side, plus a reserve for its own stacked back-edge loops. Lanes are NOT a
  // single uniform height; they tile the pool by prefix sum (see laneTops).
  const laneNodeH = new Map<string, number>();
  const laneLabelH = new Map<string, number>();
  for (const n of graph.nodes) {
    const lane = n.ownerId;
    laneNodeH.set(lane, Math.max(laneNodeH.get(lane) ?? C.NODE_H, sizeOf.get(n.id)!.h));
    laneLabelH.set(lane, Math.max(laneLabelH.get(lane) ?? C.LABEL_H, figLabel(n).h));
  }
  // EDGE labels need vertical room too — forward labels sit above the entry line,
  // loop labels above their channel; both belong to the TARGET's lane. Fold their
  // (capped, ≤LABEL_MAX_LINES) heights into the lane reserve so the lane GROWS to
  // contain a tall edge label instead of letting it spill past the lane border.
  for (const f of ir.flows) {
    if (f.kind !== 'seq' || !f.label) continue;
    const lane = laneOf.get(f.target);
    if (lane === undefined) continue;
    laneLabelH.set(lane, Math.max(laneLabelH.get(lane) ?? C.LABEL_H, labelBox(f.label).h));
  }
  // Channel BANDS per (lane, side). Every horizontal channel that stacks in a
  // lane's TOP or BOTTOM routing band — back-edge loops, forward-convergence
  // non-primary shelves, same-lane skip detours — shares ONE band with the SAME
  // geometry (base V_STEP/2 from the node edge, step LOOP_STEP). Counting PER SIDE
  // (not max-of-aggregate) lets a lane GROW when loops+conv+skip coincide on one
  // side (B5/D2) and reserves each side when deep stacks sit on BOTH (C6).
  const bandSide = new Map<string, { top: number; bottom: number }>();
  const addBand = (lane: string, side: 'top' | 'bottom'): void => {
    const b = bandSide.get(lane) ?? { top: 0, bottom: 0 };
    b[side] += 1;
    bandSide.set(lane, b);
  };
  // loops → target lane, far side (exitUp ? top : bottom)
  for (const f of ir.flows) {
    if (f.kind !== 'seq' || !backEdges.has(f.id)) continue;
    const tgtLane = laneOf.get(f.target);
    const srcLane = laneOf.get(f.source);
    if (tgtLane === undefined || srcLane === undefined) continue;
    const si = laneIndex.get(srcLane) ?? 0;
    const ti = laneIndex.get(tgtLane) ?? 0;
    const exitUp = ti < si || (ti === si && si > 0);
    addBand(tgtLane, exitUp ? 'top' : 'bottom');
  }
  // forward-convergence non-primary shelves → target lane, source side
  {
    const isFwd = (f: IrFlow): boolean => {
      if (f.kind !== 'seq' || backEdges.has(f.id)) return false;
      const s = laneOf.get(f.source);
      const t = laneOf.get(f.target);
      const la = layers.get(f.source) ?? 0;
      const lb = layers.get(f.target) ?? 0;
      return !(s === t && lb - la > 1); // same-lane skip routes elsewhere
    };
    const byTarget = new Map<string, IrFlow[]>();
    for (const f of ir.flows) {
      if (!isFwd(f) || laneOf.get(f.target) === undefined) continue;
      const arr = byTarget.get(f.target) ?? [];
      arr.push(f);
      byTarget.set(f.target, arr);
    }
    for (const flows of byTarget.values()) {
      if (flows.length < 2) continue;
      const tgt = flows[0]!.target;
      const tLane = laneOf.get(tgt)!;
      const tLayer = layers.get(tgt) ?? 0;
      const tIdx = laneIndex.get(tLane) ?? 0;
      const items = flows.map((f) => ({
        f,
        straight: laneOf.get(f.source) === tLane,
        up: (laneIndex.get(laneOf.get(f.source) ?? '') ?? 0) < tIdx,
        dist: Math.abs((layers.get(f.source) ?? 0) - tLayer),
      }));
      const tie = (p: { f: IrFlow }, q: { f: IrFlow }): number => (p.f.id < q.f.id ? -1 : 1);
      const straight = items.filter((i) => i.straight).sort((p, q) => p.dist - q.dist || tie(p, q));
      const angled = items.filter((i) => !i.straight).sort((p, q) => q.dist - p.dist || tie(p, q));
      for (const it of [...straight, ...angled].slice(1)) addBand(tLane, it.up ? 'top' : 'bottom');
    }
  }
  // same-lane skip detours → source lane, TOP band. A skip detours only when an
  // intermediate node of the same lane sits between the endpoints' layers (else
  // it routes direct, see routing §8) — so reserve only then.
  for (const f of ir.flows) {
    if (f.kind !== 'seq' || backEdges.has(f.id)) continue;
    const lane = laneOf.get(f.source);
    if (lane === undefined || lane !== laneOf.get(f.target)) continue;
    const la = layers.get(f.source) ?? 0;
    const lb = layers.get(f.target) ?? 0;
    if (lb - la <= 1) continue;
    const blocked = graph.nodes.some(
      (n) =>
        laneOf.get(n.id) === lane &&
        (layers.get(n.id) ?? 0) > la &&
        (layers.get(n.id) ?? 0) < lb,
    );
    if (blocked) addBand(lane, 'top');
  }
  const sideCount = (laneId: string, side: 'top' | 'bottom'): number =>
    (bandSide.get(laneId) ?? { top: 0, bottom: 0 })[side];
  const laneHeightOf = (laneId: string): number => {
    const nh = laneNodeH.get(laneId) ?? C.NODE_H;
    const lh = laneLabelH.get(laneId) ?? C.LABEL_H;
    // symmetric reserve = deepest side (node stays centered; each side ≤ deepest,
    // so both are contained). Combined per-side count covers loops+conv+skip.
    const deepest = Math.max(sideCount(laneId, 'top'), sideCount(laneId, 'bottom'));
    const reserve = Math.max(0, deepest - 1) * C.LOOP_STEP;
    return nh + 2 * (lh + C.LABEL_GAP + V_STEP) + 2 * reserve;
  };
  const laneHeights = laneIdsOrder.map((id) => laneHeightOf(id));
  const mainPoolTop = C.MARGIN_Y;
  const laneTops: number[] = [];
  {
    let acc = mainPoolTop;
    for (const h of laneHeights) {
      laneTops.push(acc);
      acc += h;
    }
  }
  const mainPoolHeight = laneHeights.reduce((s, h) => s + h, 0);
  const laneMidOf = (k: number): number => laneTops[k]! + laneHeights[k]! / 2;

  // A figure has a BOTTOM-exiting arrow (down branch or loop-out) → its label is
  // shifted to the lower-LEFT to clear that vertical. Otherwise the label is
  // simply centered under the figure (no excessive leftward fly-out).
  const ownerOf = new Map(graph.nodes.map((n) => [n.id, n.ownerId]));
  const downExit = new Set<string>();
  for (const f of ir.flows) {
    if (f.kind !== 'seq') continue;
    if (backEdges.has(f.id)) {
      downExit.add(f.source);
      continue;
    }
    const si = laneIndex.get(ownerOf.get(f.source) ?? '') ?? 0;
    const ti = laneIndex.get(ownerOf.get(f.target) ?? '') ?? 0;
    if (ti > si) downExit.add(f.source); // target below → source exits bottom
  }

  // Column widths. Figure footprint: with a bottom arrow the label grows LEFT
  // (fw + label); otherwise it's centered (max(fw, label)).
  const maxLayer = graph.nodes.reduce((m, n) => Math.max(m, layers.get(n.id)!), 0);
  const colW: number[] = [];
  for (let l = 0; l <= maxLayer; l++) {
    let w = 0;
    for (const n of graph.nodes) {
      if (layers.get(n.id) !== l) continue;
      const fw = sizeOf.get(n.id)!.w;
      const lw = figLabelW(n);
      const foot =
        n.type === 'task' ? fw : downExit.has(n.id) ? fw + lw : Math.max(fw, lw);
      w = Math.max(w, foot);
    }
    colW.push((w || C.EVENT_SIZE) + 2 * C.COL_PAD);
  }

  // Inter-column gap. A labeled edge reserves room for its text in a column gap
  // (width = text + a QUARTER-gap padding on each side = textW + H_GAP/2):
  //   - FORWARD edge → gap before its TARGET column (label sits on the entry shelf);
  //   - BACK-edge  → gap before its SOURCE column (label sits over the loop channel,
  //     in that gap, above the arrow). So loop labels also create / reuse a gap.
  const gapTextW: number[] = new Array(maxLayer + 1).fill(0);
  for (const f of ir.flows) {
    if (f.kind !== 'seq' || !f.label) continue;
    const lyr = backEdges.has(f.id) ? layers.get(f.source) : layers.get(f.target);
    if (lyr === undefined || lyr === 0) continue;
    gapTextW[lyr] = Math.max(gapTextW[lyr]!, labelBox(f.label).w);
  }
  // Gap before a column = text (gapTextW) + ARROW corridor (ARROW_W).
  // Without a label — the base H_GAP, but no narrower than the corridor.
  const gapBefore = (l: number): number =>
    gapTextW[l]! > 0 ? gapTextW[l]! + C.ARROW_W : Math.max(H_GAP, C.ARROW_W);

  const colX: number[] = [];
  for (let l = 0; l <= maxLayer; l++) {
    colX.push(l === 0 ? gridLeft : colX[l - 1]! + colW[l - 1]! + gapBefore(l));
  }

  // 3. place nodes in lanes (vertically centered). Tasks LEFT-aligned. Figures:
  //   - with a bottom arrow → RIGHT-aligned (its label grows left into reserved
  //     space, clearing the vertical);
  //   - otherwise → CENTERED in the column (label centered under it).
  const nodeGeoms: NodeGeom[] = [];
  for (const n of graph.nodes) {
    const size = sizeOf.get(n.id)!;
    const layer = layers.get(n.id)!;
    const k = laneIndex.get(n.ownerId) ?? 0;
    const laneMid = laneMidOf(k);
    const cx0 = colX[layer]!;
    const cw = colW[layer]!;
    const bottomArrow = downExit.has(n.id);
    let x: number;
    if (n.type === 'task') x = cx0 + C.COL_PAD;
    else if (bottomArrow) x = cx0 + cw - C.COL_PAD - size.w; // right → label sits to its left
    else x = cx0 + (cw - size.w) / 2; // centered
    const y = laneMid - size.h / 2;
    const ng: NodeGeom = { id: n.id, bounds: { x, y, w: size.w, h: size.h } };
    const lb = figLabel(n);
    if (lb.w > 0) {
      // bottom arrow → label sits under the figure, its RIGHT edge just left of the
      // figure's center so it clears the bottom vertical yet stays close to the
      // node; otherwise centered under the figure.
      const labelX = bottomArrow ? x + size.w / 2 - 3 - lb.w : x + size.w / 2 - lb.w / 2;
      ng.labelBounds = { x: Math.max(cx0, labelX), y: y + size.h + 3, w: lb.w, h: lb.h };
    }
    nodeGeoms.push(ng);
  }

  // 5. pool & lane bounds — right edge = right of the last column container
  const maxRight = colX[maxLayer]! + colW[maxLayer]!;
  const poolContentRight = maxRight + C.MARGIN_X;
  // mainPoolTop / mainPoolHeight / laneTops / laneHeights computed above (per-lane).

  // pool x: vertical pool-header plashka starts at MARGIN_X
  const poolX = C.MARGIN_X;
  const laneX = C.MARGIN_X + C.POOL_HEADER_W;
  const laneW = poolContentRight - laneX;
  const poolW = poolContentRight - poolX;

  const laneGeoms: LaneGeom[] = laneIdsOrder.map((id, k) => ({
    id,
    bounds: { x: laneX, y: laneTops[k]!, w: laneW, h: laneHeights[k]! },
  }));

  const poolGeoms: PoolGeom[] = [];
  if (mainPool) {
    poolGeoms.push({
      id: mainPool.id,
      blackbox: false,
      bounds: { x: poolX, y: mainPoolTop, w: poolW, h: mainPoolHeight },
    });
  }

  // blackbox pools: first → above (if any msg targets it from "top"), rest → below.
  // Base rule (spec TODO): first blackbox above, rest below.
  const bbPools = ir.pools.filter((p) => p.blackbox);
  const mainTop = mainPoolTop;
  const mainBottom = mainPoolTop + mainPoolHeight; // already includes the loop band
  const bbW = poolW;
  const bbX = poolX;

  let aboveY = mainTop - C.POOL_GAP - C.BB_H;
  let belowY = mainBottom + C.POOL_GAP;
  bbPools.forEach((p, idx) => {
    let y: number;
    if (idx === 0) {
      y = aboveY;
      aboveY -= C.POOL_GAP + C.BB_H;
    } else {
      y = belowY;
      belowY += C.POOL_GAP + C.BB_H;
    }
    poolGeoms.push({ id: p.id, blackbox: true, bounds: { x: bbX, y, w: bbW, h: C.BB_H } });
  });

  // canvas = bounding box of everything (normalize so nothing is negative)
  const allBounds: Bounds[] = [...poolGeoms.map((p) => p.bounds), ...nodeGeoms.map((n) => n.bounds)];
  const minX = Math.min(0, ...allBounds.map((b) => b.x));
  const minY = Math.min(0, ...allBounds.map((b) => b.y));
  const maxX = Math.max(...allBounds.map((b) => b.x + b.w));
  const maxY = Math.max(...allBounds.map((b) => b.y + b.h));

  // If blackbox pools pushed content above y=0, shift everything down so canvas.y=0.
  const dy = minY < 0 ? -minY : 0;
  const dx = minX < 0 ? -minX : 0;
  if (dy !== 0 || dx !== 0) {
    for (const g of nodeGeoms) {
      g.bounds.x += dx;
      g.bounds.y += dy;
      if (g.labelBounds) {
        g.labelBounds.x += dx;
        g.labelBounds.y += dy;
      }
    }
    for (const g of laneGeoms) {
      g.bounds.x += dx;
      g.bounds.y += dy;
    }
    for (const g of poolGeoms) {
      g.bounds.x += dx;
      g.bounds.y += dy;
    }
  }

  const canvas: Bounds = {
    x: 0,
    y: 0,
    w: maxX + dx,
    h: maxY + dy,
  };

  const cols = colW.map((w, l) => ({ x: colX[l]! + dx, w }));

  // Pass-through zones (12-principles §6D, 13-conditions). Descriptive contracts
  // for the debug overlay and invariants; they do NOT yet alter edge geometry.
  // gaps: inter-column gap before column l = TEXT ▸ ARROW interval.
  // gaps: ARROW corridor — the right ARROW_W of the gap at the column itself
  // (merge verticals, no text). TEXT interval — to its left, width gapTextW;
  // the label is centered in it.
  const gaps: GapZone[] = [];
  for (let l = 1; l <= maxLayer; l++) {
    const arrowRight = cols[l]!.x; // = target.x (left edge of the column)
    const arrowLeft = arrowRight - C.ARROW_W;
    const textRight = arrowLeft;
    const textLeft = textRight - gapTextW[l]!;
    gaps.push({
      layer: l,
      textLeft,
      textRight,
      arrowLeft,
      arrowRight,
      center: (textLeft + textRight) / 2, // center of the text interval
      width: arrowRight - textLeft,
    });
  }
  // bands: per-lane channel bands (TOP/BOTTOM) — actual per-side counts
  // (loops ∪ convergence ∪ skip). height — reserved height of the side,
  // innerEdge — Y of the node edge from which tracks grow outward.
  const bands: Record<string, { top: LaneBand; bottom: LaneBand }> = {};
  laneGeoms.forEach((lg) => {
    const laneMid = lg.bounds.y + lg.bounds.h / 2;
    const nh = laneNodeH.get(lg.id) ?? C.NODE_H;
    const mk = (side: 'top' | 'bottom'): LaneBand => {
      const count = sideCount(lg.id, side);
      return {
        side,
        count,
        height: Math.max(0, count - 1) * C.LOOP_STEP,
        innerEdge: side === 'top' ? laneMid - nh / 2 : laneMid + nh / 2,
      };
    };
    bands[lg.id] = { top: mk('top'), bottom: mk('bottom') };
  });

  const geom: Geometry = {
    dir: ir.dir,
    pools: poolGeoms,
    lanes: laneGeoms,
    nodes: nodeGeoms,
    edges: [],
    cols,
    canvas,
    gaps,
    bands,
  };

  // 6. edges (routing)
  geom.edges = routeEdges(ir, geom, { backEdges, layers });

  return geom;
}
