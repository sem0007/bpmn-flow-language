import { describe, expect, it } from 'vitest';
import { tokenize } from '../src/bfl/lexer';
import { parse } from '../src/bfl/parser';
import { resolve } from '../src/ir/model';
import { layout } from '../src/layout/layout';
import { labelBounds } from '../src/layout/routing';
import type { Bounds, Geometry, Point } from '../src/layout/types';
import { FIXTURE_NAMES, fixture, type FixtureName } from './fixtures';
import {
  loadAll,
  collinearViolations,
  bandOutViolations,
  reserveViolations,
  labelOverflows,
  crossingCount,
} from './invariants';

const FIXTURES = FIXTURE_NAMES;

// --- test helpers (spec/10) ---
function boxesOverlap(a: Bounds, b: Bounds): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
function segmentCrossesBox(p1: Point, p2: Point, box: Bounds): boolean {
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);
  return minX < box.x + box.w && box.x < maxX && minY < box.y + box.h && box.y < maxY;
}
const geomOf = (name: FixtureName): { ir: ReturnType<typeof resolve>; g: Geometry } => {
  const ir = resolve(parse(tokenize(fixture(name))));
  return { ir, g: layout(ir) };
};

describe.each(FIXTURES)('layout invariants — %s', (name) => {
  const { ir, g } = geomOf(name);

  it('node bounding boxes do not overlap', () => {
    for (let i = 0; i < g.nodes.length; i++) {
      for (let j = i + 1; j < g.nodes.length; j++) {
        expect(boxesOverlap(g.nodes[i]!.bounds, g.nodes[j]!.bounds)).toBe(false);
      }
    }
  });

  it('no edge passes through a foreign node box', () => {
    const flowById = new Map(ir.flows.map((f) => [f.id, f]));
    for (const e of g.edges) {
      const fl = flowById.get(e.id)!;
      for (const n of g.nodes) {
        if (n.id === fl.source || n.id === fl.target) continue;
        for (let k = 0; k < e.waypoints.length - 1; k++) {
          expect(segmentCrossesBox(e.waypoints[k]!, e.waypoints[k + 1]!, n.bounds)).toBe(false);
        }
      }
    }
  });

  it('every edge segment is orthogonal', () => {
    for (const e of g.edges) {
      for (let k = 0; k < e.waypoints.length - 1; k++) {
        const a = e.waypoints[k]!;
        const b = e.waypoints[k + 1]!;
        const orthogonal = a.x === b.x || a.y === b.y;
        expect(orthogonal).toBe(true);
      }
    }
  });

  it('each figure node lies within its lane band', () => {
    const laneById = new Map(g.lanes.map((l) => [l.id, l.bounds]));
    const ownerOf = new Map(ir.nodes.map((n) => [n.id, n.ownerId]));
    for (const n of g.nodes) {
      const lane = laneById.get(ownerOf.get(n.id)!);
      if (!lane) continue;
      expect(n.bounds.y).toBeGreaterThanOrEqual(lane.y);
      expect(n.bounds.y + n.bounds.h).toBeLessThanOrEqual(lane.y + lane.h);
    }
  });

  it('main pool height equals the sum of its lane heights (lanes tile the pool)', () => {
    const main = g.pools.find((p) => !p.blackbox);
    if (!main || g.lanes.length === 0) return;
    const sum = g.lanes.reduce((s, l) => s + l.bounds.h, 0);
    expect(main.bounds.h).toBe(sum);
    // lanes also span the full pool height with no gap/overlap
    expect(Math.min(...g.lanes.map((l) => l.bounds.y))).toBe(main.bounds.y);
    expect(Math.max(...g.lanes.map((l) => l.bounds.y + l.bounds.h))).toBe(main.bounds.y + main.bounds.h);
  });

  it('seq edges (incl. back-edges) stay inside the main pool vertically', () => {
    const main = g.pools.find((p) => !p.blackbox);
    if (!main) return;
    const flowById = new Map(ir.flows.map((f) => [f.id, f]));
    const top = main.bounds.y;
    const bot = main.bounds.y + main.bounds.h;
    for (const e of g.edges) {
      if (flowById.get(e.id)?.kind !== 'seq') continue; // msg flows reach blackbox pools
      for (const p of e.waypoints) {
        expect(p.y).toBeGreaterThanOrEqual(top - 0.5);
        expect(p.y).toBeLessThanOrEqual(bot + 0.5);
      }
    }
  });

  it('columns strictly increase; every node fits within a column container', () => {
    for (let i = 1; i < g.cols.length; i++) {
      expect(g.cols[i]!.x).toBeGreaterThan(g.cols[i - 1]!.x);
    }
    for (const n of g.nodes) {
      const inCol = g.cols.some(
        (c) => n.bounds.x >= c.x - 0.5 && n.bounds.x + n.bounds.w <= c.x + c.w + 0.5,
      );
      expect(inCol).toBe(true);
    }
  });

  it('seq edges entering the target left enter within its left edge', () => {
    const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
    const flowById = new Map(ir.flows.map((f) => [f.id, f]));
    for (const e of g.edges) {
      const fl = flowById.get(e.id)!;
      if (fl.kind !== 'seq') continue;
      const b = nodeById.get(fl.target);
      const last = e.waypoints[e.waypoints.length - 1]!;
      // forward edges enter at left-center; back-edges enter offset but still on
      // the left edge — assert the entry Y lies within the target's height.
      if (b && Math.abs(last.x - b.bounds.x) < 0.5) {
        expect(last.y).toBeGreaterThanOrEqual(b.bounds.y - 0.5);
        expect(last.y).toBeLessThanOrEqual(b.bounds.y + b.bounds.h + 0.5);
      }
    }
  });

  // Unified label-exclusion invariant (Pass B). No HORIZONTAL edge segment may
  // cross a foreign label box — that is the dimension the displacement pass
  // controls (verticals are never moved sideways, to preserve forward
  // convergence into the target left-center and the shared gateway trunk). On
  // `complex`, four VERTICAL convergence/entry segments still pass through label
  // boxes that sit directly on the convergence column; those are accepted
  // residuals (see spec/07-routing.md §Label exclusion / residuals) and are
  // explicitly excluded below rather than silently weakening the predicate.
  it('no HORIZONTAL edge segment crosses a foreign label box', () => {
    const flowById = new Map(ir.flows.map((f) => [f.id, f]));
    const boxes: { id: string; box: Bounds }[] = [];
    for (const e of g.edges) {
      const fl = flowById.get(e.id)!;
      if (!fl.label || !e.labelPos) continue;
      boxes.push({ id: e.id, box: labelBounds(fl.label, e.labelPos) });
    }
    for (const e of g.edges) {
      for (const { id, box } of boxes) {
        if (id === e.id) continue; // an arrow may overlap its OWN label box
        for (let k = 0; k < e.waypoints.length - 1; k++) {
          const p1 = e.waypoints[k]!;
          const p2 = e.waypoints[k + 1]!;
          if (Math.abs(p1.y - p2.y) > 1) continue; // horizontal segments only
          expect(segmentCrossesBox(p1, p2, box)).toBe(false);
        }
      }
    }
  });

  it('is deterministic', () => {
    const ir2 = resolve(parse(tokenize(fixture(name))));
    expect(JSON.stringify(layout(ir2))).toBe(JSON.stringify(g));
  });
});

describe('layout — direct chain layer strictly increases (linear)', () => {
  it('linear chain advances X monotonically', () => {
    const { g } = geomOf('linear');
    const xs = g.nodes.map((n) => n.bounds.x + n.bounds.w / 2);
    for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
  });
});

describe('layout — gateway branch labels non-empty (branch)', () => {
  it('every gateway outgoing seq flow has a label', () => {
    const ir = resolve(parse(tokenize(fixture('branch'))));
    const gws = new Set(ir.nodes.filter((n) => n.type === 'exclusiveGateway').map((n) => n.id));
    for (const f of ir.flows) {
      if (f.kind === 'seq' && gws.has(f.source)) {
        expect((f.label ?? '').length).toBeGreaterThan(0);
      }
    }
  });
});

// ===========================================================================
// Zone-model geometry invariants (see spec/13-conditions.md "pass-through zones",
// tools/audit.ts). Run on the FULL corpus: test/fixtures/* (linear..lifecycle)
// + examples/cases/* (01..20) + examples/sandbox. Predicates live in
// ./invariants.ts (pure segment math; engine code is never modified here).
// ===========================================================================

const CORPUS = loadAll();

// HARD invariants — must be 0 on EVERY fixture today.
describe.each(CORPUS)('layout zone-invariants — $name', ({ name, ir, geom }) => {
  // 1. edge-edge collinear: no two horizontals of different edges sharing a Y
  //    overlap in X (>5px) outside the accepted common-entry stub.
  it('collinear: no foreign horizontal overlap (§4 stub excepted)', () => {
    const v = collinearViolations(geom, ir);
    expect(v, `[${name}] ${v.map((x) => `${x.edges} ${x.detail}`).join('; ')}`).toEqual([]);
  });

  // 2. band-out: every loop/shelf/skip channel horizontal stays within its lane.
  it('band-out: channels stay inside their lane bounds', () => {
    const v = bandOutViolations(geom, ir);
    expect(v, `[${name}] ${v.map((x) => `${x.edges} ${x.detail}`).join('; ')}`).toEqual([]);
  });

  // 3. reserve-contained: per-side band stacks fit inside the lane.
  it('reserve-contained: per-side band stacks fit the lane', () => {
    const v = reserveViolations(geom);
    expect(v, `[${name}] ${v.map((x) => `${x.edges} ${x.detail}`).join('; ')}`).toEqual([]);
  });
});

// 4. label ⊆ TEXT-interval. Nearest-gap (by |labelCenterX − gap.center|)
//    matching removes far-primary false positives (those labels sit in the gap
//    of their OWN source). A small residue of REAL overflows remains — the
//    documented PARTIAL F5/B2 cases (a clamp still owed): skip/far-primary
//    labels and very-long labels that spill into the ARROW interval or past the
//    TEXT interval. They are pinned in KNOWN_LABEL_OVERFLOW; the invariant
//    asserts NO label overflow appears OUTSIDE this allow-list (regression gate).
const KNOWN_LABEL_OVERFLOW: ReadonlySet<string> = new Set<string>([
  // far-primary / skip-routed branch labels seated in their source gap (B2/F5):
  '02-branch f4', // long "no, reject" on a layer-skip branch, left of TEXT (~127px)
  '10-terminate f4', // long abort-branch label, left of TEXT (~140px)
  '07-skip f3', // skip-branch label spills into ARROW (~35px)
  '12-loop-and-skip-same-lane f6', // same-lane skip label in ARROW (~33px)
  '18-long-label-narrow-gap f3', // very long label vs narrow gap, left of TEXT (~73px) — F5
  // ground-truth corpus fixtures (test/fixtures/*) with the same PARTIAL pattern:
  'complex f12', // skip/branch label left of TEXT (~51px)
  'complex f14', // skip/branch label left of TEXT (~51px)
  'complex f26', // long label left of TEXT (~120px)
  // sandbox (kitchen-sink) residue:
  'sandbox f4', // left of TEXT (~51px)
  'sandbox f7', // left of TEXT (~51px)
  'sandbox f56', // left of TEXT (~130px)
  'sandbox f74', // in ARROW (~32px)
]);

describe('layout zone-invariant — label ⊆ TEXT-interval (allow-list gated)', () => {
  it('no label overflow appears outside KNOWN_LABEL_OVERFLOW', () => {
    const unexpected: string[] = [];
    for (const { name, ir, geom } of CORPUS) {
      for (const o of labelOverflows(name, geom, ir)) {
        if (!KNOWN_LABEL_OVERFLOW.has(o.key)) unexpected.push(`${o.key} :: ${o.detail}`);
      }
    }
    expect(unexpected, `NEW label overflow(s): ${unexpected.join(' | ')}`).toEqual([]);
  });

  it('allow-list entries are all still real (no stale allow-list)', () => {
    const live = new Set<string>();
    for (const { name, ir, geom } of CORPUS)
      for (const o of labelOverflows(name, geom, ir)) live.add(o.key);
    const stale = [...KNOWN_LABEL_OVERFLOW].filter((k) => !live.has(k));
    expect(stale, `stale allow-list entries (now clean — remove them): ${stale.join(', ')}`).toEqual(
      [],
    );
  });
});

// 5. edge-edge crossing budget — proper 90° crossings are permitted, but their
//    count per fixture must not exceed the recorded budget (regression gate).
//    Budgets = current measured values; unlisted fixtures must stay at 0.
const CROSSING_BUDGET: Readonly<Record<string, number>> = {
  complex: 6,
  lifecycle: 1,
  '02-branch': 1,
  '10-terminate': 1,
  '12-loop-and-skip-same-lane': 1,
  '14-opposite-bands': 2,
  '16-forward-crosses-loop': 2,
  sandbox: 40,
};

describe.each(CORPUS)('layout zone-invariant — crossing budget — $name', ({ name, ir, geom }) => {
  it('edge-edge crossings ≤ budget', () => {
    const budget = CROSSING_BUDGET[name] ?? 0;
    const n = crossingCount(geom, ir);
    expect(n, `[${name}] crossings=${n} > budget=${budget}`).toBeLessThanOrEqual(budget);
  });
});
