// Shared geometry-invariant predicates + fixture loader for layout.test.ts.
// Mirrors the analysis in tools/audit.ts but typed for the test suite. Pure
// segment math (local copies — engine code is never modified here). Loaded
// fixtures: test/fixtures/*.bfl (linear..lifecycle), examples/cases/*.bfl
// (01..20), and examples/sandbox.bfl — all via Vite's eager raw glob.

import { tokenize } from '../src/bfl/lexer';
import { parse } from '../src/bfl/parser';
import { resolve } from '../src/ir/model';
import { layout } from '../src/layout/layout';
import { labelBox } from '../src/layout/routing';
import { config as C } from '../src/layout/config';
import type { Geometry, Point, EdgeGeom } from '../src/layout/types';
import type { IR } from '../src/ir/model';

const EPS = 1;
const COL_GAP = C.COL_GAP; // 80

// --- fixture corpus ---------------------------------------------------------

const rawFixtures = import.meta.glob('../test/fixtures/*.bfl', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const rawCases = import.meta.glob('../examples/cases/*.bfl', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const rawSandbox = import.meta.glob('../examples/sandbox.bfl', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function baseName(path: string): string {
  return path.split('/').slice(-1)[0]!.replace(/\.bfl$/, '');
}

/** All fixture sources keyed by a stable display name. Deterministic order. */
export const ALL_FIXTURES: { name: string; src: string }[] = (() => {
  const out: { name: string; src: string }[] = [];
  const add = (rec: Record<string, string>): void => {
    for (const k of Object.keys(rec).sort()) out.push({ name: baseName(k), src: rec[k]! });
  };
  add(rawFixtures);
  add(rawCases);
  add(rawSandbox);
  return out;
})();

export interface Loaded {
  name: string;
  ir: IR;
  geom: Geometry;
}
export function loadAll(): Loaded[] {
  return ALL_FIXTURES.map(({ name, src }) => {
    const ir = resolve(parse(tokenize(src)));
    return { name, ir, geom: layout(ir) };
  });
}

// --- segment helpers --------------------------------------------------------

export interface Seg {
  edgeId: string;
  p1: Point;
  p2: Point;
}
export function segsOf(e: EdgeGeom): Seg[] {
  const out: Seg[] = [];
  for (let i = 0; i + 1 < e.waypoints.length; i++) {
    out.push({ edgeId: e.id, p1: e.waypoints[i]!, p2: e.waypoints[i + 1]! });
  }
  return out;
}
export function isHoriz(s: Seg): boolean {
  return Math.abs(s.p1.y - s.p2.y) <= EPS;
}
export function isVert(s: Seg): boolean {
  return Math.abs(s.p1.x - s.p2.x) <= EPS;
}
function spanX(s: Seg): [number, number] {
  return [Math.min(s.p1.x, s.p2.x), Math.max(s.p1.x, s.p2.x)];
}
function overlapLen(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0);
}

export interface Violation {
  edges: string;
  detail: string;
}

// --- 1. edge-edge collinear -------------------------------------------------
// Two horizontal segments of DIFFERENT edges, same Y (|Δy|≤1), X-overlap >5px,
// EXCLUDING the accepted common-entry stub (both right ends within COL_GAP of a
// shared target node's left x).
export function collinearViolations(geom: Geometry, ir: IR): Violation[] {
  const flowById = new Map(ir.flows.map((f) => [f.id, f]));
  const nodeById = new Map(geom.nodes.map((n) => [n.id, n]));
  const targetLeftX = (edgeId: string): number | undefined =>
    nodeById.get(flowById.get(edgeId)?.target ?? '')?.bounds.x;

  const horiz: Seg[] = [];
  for (const e of geom.edges) for (const s of segsOf(e)) if (isHoriz(s)) horiz.push(s);

  const out: Violation[] = [];
  for (let i = 0; i < horiz.length; i++) {
    for (let j = i + 1; j < horiz.length; j++) {
      const a = horiz[i]!;
      const b = horiz[j]!;
      if (a.edgeId === b.edgeId) continue;
      if (Math.abs(a.p1.y - b.p1.y) > EPS) continue;
      const [ax0, ax1] = spanX(a);
      const [bx0, bx1] = spanX(b);
      if (overlapLen(ax0, ax1, bx0, bx1) <= 5) continue;
      const ta = targetLeftX(a.edgeId);
      const tb = targetLeftX(b.edgeId);
      if (
        ta !== undefined &&
        tb !== undefined &&
        Math.abs(ta - tb) <= EPS &&
        ax1 >= ta - COL_GAP &&
        bx1 >= tb - COL_GAP
      ) {
        continue; // accepted common-entry stub (§4)
      }
      out.push({
        edges: `${a.edgeId}∥${b.edgeId}`,
        detail: `y=${a.p1.y.toFixed(0)} xOv=${overlapLen(ax0, ax1, bx0, bx1).toFixed(0)}`,
      });
    }
  }
  return out;
}

// --- 2. band-out ------------------------------------------------------------
// Every horizontal channel segment (loop/shelf/skip) Y must lie within its
// target- or source-lane bounds [lane.y, lane.y+lane.h].
export function bandOutViolations(geom: Geometry, ir: IR): Violation[] {
  const flowById = new Map(ir.flows.map((f) => [f.id, f]));
  const ownerOf = new Map(ir.nodes.map((n) => [n.id, n.ownerId]));
  const laneById = new Map(geom.lanes.map((l) => [l.id, l]));

  const out: Violation[] = [];
  for (const e of geom.edges) {
    const f = flowById.get(e.id);
    if (!f || f.kind === 'msg') continue;
    const cand = [ownerOf.get(f.target), ownerOf.get(f.source)].filter(
      (x): x is string => !!x,
    );
    if (!cand.length) continue;
    for (const s of segsOf(e)) {
      if (!isHoriz(s)) continue;
      const y = s.p1.y;
      const inside = cand.some((lid) => {
        const lg = laneById.get(lid);
        return lg && y >= lg.bounds.y - EPS && y <= lg.bounds.y + lg.bounds.h + EPS;
      });
      if (!inside) {
        const lg = laneById.get(cand[0]!);
        out.push({
          edges: e.id,
          detail: `channel y=${y.toFixed(0)} ∉ lane '${cand[0]}'[${lg ? lg.bounds.y.toFixed(0) : '?'}..${lg ? (lg.bounds.y + lg.bounds.h).toFixed(0) : '?'}]`,
        });
      }
    }
  }
  return out;
}

// --- 3. reserve-contained ---------------------------------------------------
// For each lane with per-side band users: top stack fits above the node edge
// (lane.y ≤ top.innerEdge − top.height) and bottom stack fits below
// (bottom.innerEdge + bottom.height ≤ lane.y + lane.h).
export function reserveViolations(geom: Geometry): Violation[] {
  const bands = geom.bands ?? {};
  const out: Violation[] = [];
  for (const lg of geom.lanes) {
    const band = bands[lg.id];
    if (!band) continue;
    const { top, bottom } = band;
    if (top.count > 0 && lg.bounds.y > top.innerEdge - top.height + EPS) {
      out.push({
        edges: lg.id,
        detail: `top(c=${top.count},h=${top.height}) topEdge=${(top.innerEdge - top.height).toFixed(0)} < laneY=${lg.bounds.y.toFixed(0)}`,
      });
    }
    if (
      bottom.count > 0 &&
      bottom.innerEdge + bottom.height > lg.bounds.y + lg.bounds.h + EPS
    ) {
      out.push({
        edges: lg.id,
        detail: `bottom(c=${bottom.count},h=${bottom.height}) botEdge=${(bottom.innerEdge + bottom.height).toFixed(0)} > laneBottom=${(lg.bounds.y + lg.bounds.h).toFixed(0)}`,
      });
    }
  }
  return out;
}

// --- 4. label ⊆ TEXT-interval ----------------------------------------------
// For each labelled seq edge (NOT msg), match to the gap with the nearest
// center X to the label-box center, then require the box within
// [textLeft-1, textRight+1]. Returns one entry per offending label, keyed by
// `${fixtureName} ${flowId}` so the caller can diff against an allow-list.
export interface LabelOverflow {
  key: string; // `${fixtureName} ${flowId}`
  detail: string;
}
export function labelOverflows(name: string, geom: Geometry, ir: IR): LabelOverflow[] {
  const flowById = new Map(ir.flows.map((f) => [f.id, f]));
  const gaps = geom.gaps ?? [];
  if (!gaps.length) return [];

  const out: LabelOverflow[] = [];
  for (const e of geom.edges) {
    if (!e.labelPos) continue;
    const f = flowById.get(e.id);
    if (!f || f.kind === 'msg' || !f.label) continue;
    const box = labelBox(f.label);
    const cx = e.labelPos.x + box.w / 2;
    // nearest gap by |labelCenterX − gap.center|
    let g = gaps[0]!;
    let bestD = Infinity;
    for (const gg of gaps) {
      const d = Math.abs(cx - gg.center);
      if (d < bestD) {
        bestD = d;
        g = gg;
      }
    }
    const left = e.labelPos.x;
    const right = e.labelPos.x + box.w;
    if (right > g.textRight + 1 || left < g.textLeft - 1) {
      const where =
        right > g.arrowLeft ? 'in ARROW' : left < g.textLeft - 1 ? 'left of TEXT' : 'past TEXT';
      const over =
        where === 'left of TEXT'
          ? Math.max(0, g.textLeft - left)
          : Math.max(0, right - g.textRight);
      out.push({
        key: `${name} ${e.id}`,
        detail: `label[${left.toFixed(0)}..${right.toFixed(0)}] ∉ TEXT[${g.textLeft.toFixed(0)}..${g.textRight.toFixed(0)}] (${where}, over=${over.toFixed(0)}px)`,
      });
    }
  }
  return out;
}

// --- 5. edge-edge crossing (budget) ----------------------------------------
// Proper orthogonal crossings: a horizontal of one edge crossing a vertical of
// another at an interior point, excluding incident (endpoint-sharing) edges.
export function crossingCount(geom: Geometry, ir: IR): number {
  const flowById = new Map(ir.flows.map((f) => [f.id, f]));
  const horiz: Seg[] = [];
  const vert: Seg[] = [];
  for (const e of geom.edges)
    for (const s of segsOf(e)) {
      if (isHoriz(s)) horiz.push(s);
      else if (isVert(s)) vert.push(s);
    }
  const incident = (e1: string, e2: string): boolean => {
    const a = flowById.get(e1);
    const b = flowById.get(e2);
    if (!a || !b) return false;
    return (
      a.source === b.source ||
      a.source === b.target ||
      a.target === b.source ||
      a.target === b.target
    );
  };
  let n = 0;
  for (const h of horiz)
    for (const v of vert) {
      if (h.edgeId === v.edgeId) continue;
      if (incident(h.edgeId, v.edgeId)) continue;
      const vy0 = Math.min(v.p1.y, v.p2.y);
      const vy1 = Math.max(v.p1.y, v.p2.y);
      const hx0 = Math.min(h.p1.x, h.p2.x);
      const hx1 = Math.max(h.p1.x, h.p2.x);
      if (v.p1.x > hx0 + EPS && v.p1.x < hx1 - EPS && h.p1.y > vy0 + EPS && h.p1.y < vy1 - EPS)
        n++;
    }
  return n;
}
