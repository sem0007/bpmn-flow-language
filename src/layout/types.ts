// Geometry contracts (layout → emit) — see spec/01-contracts.md §Geometry.

import type { Dir } from '../types';

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NodeGeom {
  id: string;
  bounds: Bounds;
  // External label box (below a small shape — event/gateway). Tasks have their
  // text inside the shape, so the field is absent. The column expands for this box.
  labelBounds?: Bounds;
} // only shaped nodes (not blackbox)

export interface LaneGeom {
  id: string;
  bounds: Bounds;
}

export interface PoolGeom {
  id: string;
  bounds: Bounds;
  blackbox: boolean;
}

export interface EdgeGeom {
  id: string; // = IrFlow.id
  waypoints: Point[]; // ≥2 points, orthogonal polyline
  labelPos?: Point; // top-left corner of the label, if the edge has one
}

/** Column container (layer): left X and width. For the debug overlay and analysis. */
export interface ColGeom {
  x: number;
  w: number;
}

/**
 * Inter-column gap before a target column = TEXT ▸ ARROW interval
 * (see 12-principles §6D, 13-conditions "pass-through zones"). Labels live only in
 * `[textLeft, textRight]`; the vertical merge collector — in `[arrowLeft, arrowRight]`.
 */
export interface GapZone {
  layer: number; // index of the target column/layer this gap precedes
  textLeft: number; // left edge of the text interval (right edge of the previous column)
  textRight: number; // right edge of the text interval (= arrowLeft)
  arrowLeft: number;
  arrowRight: number; // = X of the target column (target.x)
  center: number; // center of the text interval (= gapCenterBefore)
  width: number; // textW + arrowW
}

/**
 * Pass-through channel band on one side of a lane (TOP/BOTTOM): loop channels,
 * merge shelves and skip runs all flow here (a single track allocator, §6C).
 */
export interface LaneBand {
  side: 'top' | 'bottom';
  count: number; // number of band users (loops ∪ convergence ∪ skips)
  height: number; // reserved height = max(0, count−1)·LOOP_STEP
  innerEdge: number; // Y of the inner edge (at the node) from which tracks grow outward
}

export interface Geometry {
  dir: Dir;
  pools: PoolGeom[]; // main pool(s) + blackbox
  lanes: LaneGeom[];
  nodes: NodeGeom[]; // without blackbox nodes
  edges: EdgeGeom[];
  cols: ColGeom[]; // column containers per layer (x, w); gap between them = hStep
  canvas: Bounds; // overall bounding box of the diagram
  // Pass-through zones (optional, filled by the zone model; see GapZone/LaneBand).
  gaps?: GapZone[]; // one per column/layer (the gap before it)
  bands?: Record<string, { top: LaneBand; bottom: LaneBand }>; // key = laneId
}
