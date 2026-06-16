// Geometry invariant audit for BFL layout fixtures.
// Loads every examples/cases/*.bfl + examples/sandbox.bfl, runs the full
// pipeline layout(resolve(parse(tokenize(src)))), and REPORTS (never throws)
// violations across 5 invariant classes. Read-only: imports labelBox from
// routing.ts, copies small segment predicates locally; does not modify engine.
//
// Run: bun tools/audit.ts

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tokenize } from '../src/bfl/lexer';
import { parse } from '../src/bfl/parser';
import { resolve, validate } from '../src/ir/model';
import { layout } from '../src/layout/layout';
import { labelBox } from '../src/layout/routing';
import { config as C } from '../src/layout/config';
import type { Geometry, Point, Bounds, EdgeGeom } from '../src/layout/types';
import type { IR, IrFlow } from '../src/ir/model';

// ---------------------------------------------------------------------------
// segment helpers (local copies — do NOT modify routing.ts/layout.ts)
// ---------------------------------------------------------------------------

const EPS = 1;
const COL_GAP = C.COL_GAP;

interface Seg {
  edgeId: string;
  p1: Point;
  p2: Point;
}

function isHoriz(s: Seg): boolean {
  return Math.abs(s.p1.y - s.p2.y) <= EPS;
}
function isVert(s: Seg): boolean {
  return Math.abs(s.p1.x - s.p2.x) <= EPS;
}
function segsOf(e: EdgeGeom): Seg[] {
  const out: Seg[] = [];
  for (let i = 0; i + 1 < e.waypoints.length; i++) {
    out.push({ edgeId: e.id, p1: e.waypoints[i]!, p2: e.waypoints[i + 1]! });
  }
  return out;
}
function spanX(s: Seg): [number, number] {
  return [Math.min(s.p1.x, s.p2.x), Math.max(s.p1.x, s.p2.x)];
}
function spanY(s: Seg): [number, number] {
  return [Math.min(s.p1.y, s.p2.y), Math.max(s.p1.y, s.p2.y)];
}
// overlap length of two intervals (<0 if disjoint)
function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0);
}

// proper crossing: horizontal seg h vs vertical seg v at an interior point
function horizCrossesVert(h: Seg, v: Seg): boolean {
  const vy0 = Math.min(v.p1.y, v.p2.y);
  const vy1 = Math.max(v.p1.y, v.p2.y);
  const hx0 = Math.min(h.p1.x, h.p2.x);
  const hx1 = Math.max(h.p1.x, h.p2.x);
  const hy = h.p1.y;
  const vx = v.p1.x;
  // interior crossing (strict, with small inset so shared endpoints don't count)
  return vx > hx0 + EPS && vx < hx1 - EPS && hy > vy0 + EPS && hy < vy1 - EPS;
}

// ---------------------------------------------------------------------------
// report types
// ---------------------------------------------------------------------------

interface ClassReport {
  count: number;
  offenders: string[]; // human-readable, first few kept
}
function pushOff(r: ClassReport, s: string, max = 4): void {
  r.count++;
  if (r.offenders.length < max) r.offenders.push(s);
}

interface FixtureReport {
  name: string;
  c1: ClassReport; // edge-edge collinear
  c2: ClassReport; // label ⊆ TEXT interval
  c3: ClassReport; // band-containment
  c4: ClassReport; // edge-edge crossing (budget)
  c5: ClassReport; // opposite-side reserve
  error?: string;
}
function emptyClass(): ClassReport {
  return { count: 0, offenders: [] };
}

// ---------------------------------------------------------------------------
// per-fixture audit
// ---------------------------------------------------------------------------

function auditFixture(name: string, geom: Geometry, ir: IR): FixtureReport {
  const rep: FixtureReport = {
    name,
    c1: emptyClass(),
    c2: emptyClass(),
    c3: emptyClass(),
    c4: emptyClass(),
    c5: emptyClass(),
  };

  const flowById = new Map<string, IrFlow>(ir.flows.map((f) => [f.id, f]));
  const nodeGeomById = new Map(geom.nodes.map((n) => [n.id, n]));
  const ownerOf = new Map(ir.nodes.map((n) => [n.id, n.ownerId]));
  const laneById = new Map(geom.lanes.map((l) => [l.id, l]));
  const gaps = geom.gaps ?? [];
  const bands = geom.bands ?? {};

  // pre-collect all segments
  const horiz: Seg[] = [];
  const vert: Seg[] = [];
  const allSegsByEdge = new Map<string, Seg[]>();
  for (const e of geom.edges) {
    const ss = segsOf(e);
    allSegsByEdge.set(e.id, ss);
    for (const s of ss) {
      if (isHoriz(s)) horiz.push(s);
      else if (isVert(s)) vert.push(s);
    }
  }

  // shared target left-x lookup for an edge (for common-entry stub exclusion)
  const targetLeftX = (edgeId: string): number | undefined => {
    const f = flowById.get(edgeId);
    if (!f) return undefined;
    const tn = nodeGeomById.get(f.target);
    return tn?.bounds.x;
  };

  // --- Class 1: edge-edge collinear ----------------------------------------
  // two horizontal segs of DIFFERENT edges, same Y (|Δy|≤1), X-overlap > 5,
  // EXCLUDING the shared common-entry stub: skip when both right ends are within
  // COL_GAP of a shared target node's left x.
  for (let i = 0; i < horiz.length; i++) {
    for (let j = i + 1; j < horiz.length; j++) {
      const a = horiz[i]!;
      const b = horiz[j]!;
      if (a.edgeId === b.edgeId) continue;
      if (Math.abs(a.p1.y - b.p1.y) > EPS) continue;
      const [ax0, ax1] = spanX(a);
      const [bx0, bx1] = spanX(b);
      if (overlap(ax0, ax1, bx0, bx1) <= 5) continue;
      // common-entry stub exclusion: shared target, both right ends near target.x
      const ta = targetLeftX(a.edgeId);
      const tb = targetLeftX(b.edgeId);
      if (
        ta !== undefined &&
        tb !== undefined &&
        Math.abs(ta - tb) <= EPS &&
        ax1 >= ta - COL_GAP &&
        bx1 >= tb - COL_GAP
      ) {
        continue; // accepted common entry overlap (§4)
      }
      pushOff(
        rep.c1,
        `${a.edgeId}∥${b.edgeId} @y=${a.p1.y.toFixed(0)} xOv=${overlap(ax0, ax1, bx0, bx1).toFixed(0)}`,
      );
    }
  }

  // --- Class 2: label ⊆ TEXT interval --------------------------------------
  // for each labelled seq edge (exclude msg): find gap by nearest gap.layer to
  // the edge target column; assert label box within [textLeft-1, textRight+1].
  // Match by nearest gap.layer to where the label actually sits: minimise the
  // distance from the label-box centre X to the gap's TEXT interval (0 inside).
  // This correctly attributes a multi-layer forward / back-edge label to the
  // gap whose text interval it targets, instead of blindly to the target column.
  const nearestGapToX = (cx: number): (typeof gaps)[number] | undefined => {
    if (!gaps.length) return undefined;
    let best = gaps[0]!;
    let bestD = Infinity;
    for (const g of gaps) {
      const d = cx < g.textLeft ? g.textLeft - cx : cx > g.textRight ? cx - g.textRight : 0;
      if (d < bestD) {
        bestD = d;
        best = g;
      }
    }
    return best;
  };
  for (const e of geom.edges) {
    if (!e.labelPos) continue;
    const f = flowById.get(e.id);
    if (!f || f.kind === 'msg') continue; // msg labels sit beside verticals
    if (!f.label) continue;
    const box = labelBox(f.label);
    const cx = e.labelPos.x + box.w / 2;
    const g = nearestGapToX(cx);
    if (!g) continue;
    const left = e.labelPos.x;
    const right = e.labelPos.x + box.w;
    if (right > g.textRight + 1 || left < g.textLeft - 1) {
      const rightOver = Math.max(0, right - g.textRight); // px past TEXT into/through ARROW
      const leftOver = Math.max(0, g.textLeft - left); // px left of TEXT
      const where =
        right > g.arrowLeft ? 'in ARROW' : left < g.textLeft - 1 ? 'left of TEXT' : 'past TEXT';
      const over = where === 'left of TEXT' ? `over=${leftOver.toFixed(0)}px` : `over=${rightOver.toFixed(0)}px`;
      pushOff(
        rep.c2,
        `${e.id} label[${left.toFixed(0)}..${right.toFixed(0)}] ∉ TEXT[${g.textLeft.toFixed(0)}..${g.textRight.toFixed(0)}] (${where}, ${over})`,
      );
    }
  }

  // --- Class 3: band-containment -------------------------------------------
  // every horizontal channel segment of a back-edge/skip/convergence shelf must
  // lie within its target lane bounds [lane.y, lane.y+lane.h]. We approximate
  // "channel" horizontals as horizontal segments that are NOT at a node's
  // vertical center row (i.e. offset shelves/channels). For robustness we test
  // EVERY horizontal segment against the lane that contains its owning edge's
  // target node; report any horizontal whose Y is outside that lane.
  for (const e of geom.edges) {
    const f = flowById.get(e.id);
    if (!f || f.kind === 'msg') continue;
    const tgtLane = ownerOf.get(f.target);
    const srcLane = ownerOf.get(f.source);
    const ss = allSegsByEdge.get(e.id) ?? [];
    for (const s of ss) {
      if (!isHoriz(s)) continue;
      const y = s.p1.y;
      // candidate lanes this channel could legitimately belong to
      const cand = [tgtLane, srcLane].filter((x): x is string => !!x);
      let inside = false;
      for (const lid of cand) {
        const lg = laneById.get(lid);
        if (lg && y >= lg.bounds.y - EPS && y <= lg.bounds.y + lg.bounds.h + EPS) {
          inside = true;
          break;
        }
      }
      if (!inside && cand.length) {
        const lg = laneById.get(tgtLane!);
        pushOff(
          rep.c3,
          `${e.id} channel y=${y.toFixed(0)} ∉ lane '${tgtLane}'[${lg ? lg.bounds.y.toFixed(0) : '?'}..${lg ? (lg.bounds.y + lg.bounds.h).toFixed(0) : '?'}]`,
        );
      }
    }
  }

  // --- Class 4: edge-edge crossing (budget metric) -------------------------
  // proper crossings between non-incident edges: a horizontal of one crossing a
  // vertical of another at an interior point. Skip incident edges (shared node)
  // to avoid counting legitimate shared-entry joins.
  const endpointsOf = (edgeId: string): [string, string] | undefined => {
    const f = flowById.get(edgeId);
    return f ? [f.source, f.target] : undefined;
  };
  const incident = (e1: string, e2: string): boolean => {
    const a = endpointsOf(e1);
    const b = endpointsOf(e2);
    if (!a || !b) return false;
    return a[0] === b[0] || a[0] === b[1] || a[1] === b[0] || a[1] === b[1];
  };
  for (const h of horiz) {
    for (const v of vert) {
      if (h.edgeId === v.edgeId) continue;
      if (incident(h.edgeId, v.edgeId)) continue;
      if (horizCrossesVert(h, v)) {
        pushOff(
          rep.c4,
          `${h.edgeId}×${v.edgeId} @(${v.p1.x.toFixed(0)},${h.p1.y.toFixed(0)})`,
          6,
        );
      }
    }
  }

  // --- Class 5: opposite-side reserve --------------------------------------
  // for each lane with both top.count>0 and bottom.count>0, assert the lane
  // actually contains BOTH stacks within its bounds.
  for (const lg of geom.lanes) {
    const band = bands[lg.id];
    if (!band) continue;
    const { top, bottom } = band;
    if (top.count > 0 && bottom.count > 0) {
      const topOk = lg.bounds.y <= top.innerEdge - top.height + EPS;
      const botOk = bottom.innerEdge + bottom.height <= lg.bounds.y + lg.bounds.h + EPS;
      if (!topOk || !botOk) {
        pushOff(
          rep.c5,
          `lane '${lg.id}' top(c=${top.count},h=${top.height}) bottom(c=${bottom.count},h=${bottom.height}) ` +
            `laneY[${lg.bounds.y.toFixed(0)}..${(lg.bounds.y + lg.bounds.h).toFixed(0)}] ` +
            `topEdge=${(top.innerEdge - top.height).toFixed(0)} botEdge=${(bottom.innerEdge + bottom.height).toFixed(0)}` +
            ` (${!topOk ? 'top spills' : ''}${!topOk && !botOk ? '+' : ''}${!botOk ? 'bottom spills' : ''})`,
        );
      }
    }
  }

  return rep;
}

// ---------------------------------------------------------------------------
// driver
// ---------------------------------------------------------------------------

function collectFixtures(): string[] {
  const root = join(import.meta.dir, '..');
  const casesDir = join(root, 'examples', 'cases');
  const files = readdirSync(casesDir)
    .filter((f) => f.endsWith('.bfl'))
    .sort()
    .map((f) => join(casesDir, f));
  files.push(join(root, 'examples', 'sandbox.bfl'));
  return files;
}

function runAll(): FixtureReport[] {
  const reports: FixtureReport[] = [];
  for (const path of collectFixtures()) {
    const name = path.split('/').slice(-1)[0]!.replace(/\.bfl$/, '');
    try {
      const src = readFileSync(path, 'utf8');
      const ir = resolve(parse(tokenize(src)));
      const verrs = validate(ir);
      if (verrs.length) {
        reports.push({
          name,
          c1: emptyClass(),
          c2: emptyClass(),
          c3: emptyClass(),
          c4: emptyClass(),
          c5: emptyClass(),
          error: `validate: ${verrs.map((e) => `L${e.line} ${e.message}`).join('; ')}`,
        });
        continue;
      }
      const geom = layout(ir);
      reports.push(auditFixture(name, geom, ir));
    } catch (err) {
      reports.push({
        name,
        c1: emptyClass(),
        c2: emptyClass(),
        c3: emptyClass(),
        c4: emptyClass(),
        c5: emptyClass(),
        error: String(err instanceof Error ? err.stack ?? err.message : err),
      });
    }
  }
  return reports;
}

function printReports(reports: FixtureReport[]): void {
  const CLASSES = [
    ['c1', 'collinear'],
    ['c2', 'label∉TEXT'],
    ['c3', 'band-out'],
    ['c4', 'crossings'],
    ['c5', 'reserve'],
  ] as const;

  // header
  const namePad = Math.max(...reports.map((r) => r.name.length), 8);
  const head =
    'fixture'.padEnd(namePad) +
    '  ' +
    CLASSES.map(([, label]) => label.padStart(11)).join('  ');
  console.log(head);
  console.log('-'.repeat(head.length));

  for (const r of reports) {
    if (r.error) {
      console.log(r.name.padEnd(namePad) + '  ERROR: ' + r.error.split('\n')[0]);
      continue;
    }
    const cells = CLASSES.map(([k]) => String((r as any)[k].count).padStart(11)).join('  ');
    console.log(r.name.padEnd(namePad) + '  ' + cells);
  }

  // offender detail
  console.log('\n=== offenders (first few per class) ===');
  for (const r of reports) {
    if (r.error) continue;
    const any =
      r.c1.count + r.c2.count + r.c3.count + r.c4.count + r.c5.count > 0;
    if (!any) continue;
    console.log(`\n[${r.name}]`);
    const dump = (label: string, c: ClassReport): void => {
      if (!c.count) return;
      console.log(`  ${label} (${c.count}):`);
      for (const o of c.offenders) console.log(`    - ${o}`);
      if (c.count > c.offenders.length)
        console.log(`    … +${c.count - c.offenders.length} more`);
    };
    dump('C1 edge-edge collinear', r.c1);
    dump('C2 label∉TEXT', r.c2);
    dump('C3 band-containment', r.c3);
    dump('C4 edge-edge crossing', r.c4);
    dump('C5 opposite-side reserve', r.c5);
  }

  // totals
  const tot = (k: 'c1' | 'c2' | 'c3' | 'c4' | 'c5'): number =>
    reports.reduce((s, r) => s + (r.error ? 0 : r[k].count), 0);
  console.log('\n=== totals ===');
  console.log(
    `collinear=${tot('c1')}  label∉TEXT=${tot('c2')}  band-out=${tot('c3')}  crossings=${tot('c4')}  reserve=${tot('c5')}`,
  );
}

printReports(runAll());
