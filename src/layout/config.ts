// Layout parameters — see spec/06-layout.md §config.ts (intro §7.6).
// Model: columns/rows are CONTAINERS sized to content; the STEP between them is
// the routing zone where edges run. Steps are configurable (see LayoutOptions);
// base values live here. Node height is fixed (base) — text growth widens, not
// heightens, the block, which widens its column and shifts later columns.

export const config = {
  // canvas margins / headers
  MARGIN_X: 40,
  MARGIN_Y: 20,
  POOL_HEADER_W: 30, // vertical pool-title strip on the left
  LANE_HEADER_W: 30, // lane-title strip on the left
  BB_H: 60, // height of a blackbox-pool band
  POOL_GAP: 40, // gap between the main pool and blackbox bands

  // containers and steps
  COL_PAD: 12, // content inset from column edges (narrow columns of small shapes)
  COL_GAP: 80, // base HORIZONTAL step (gap). Labeled gap = text + gap/2 (gap/4 on each side)
  NODE_H: 60, // fixed row/block height (only width grows, not height)
  V_STEP: 40, // vertical gap (arrow zone) above and below the lane content
  // lane height is computed as: NODE_H + 2*(LABEL_H + LABEL_GAP + V_STEP)

  // node sizes (see 05-sizing); height is fixed
  EVENT_SIZE: 36,
  GATEWAY_SIZE: 50,
  TASK_MIN_W: 100, // minimum task width

  // Text metrics — CALIBRATED FOR bpmn-js (containment, not exact equality).
  // bpmn-js draws task names ~12px, external labels ~11px, line-height ~1.2
  // (~14px per line). Wide glyphs occur, plus bpmn-js adds selection padding.
  // The browser font cannot be measured without a DOM, so we use a
  // CONSERVATIVE character-width estimate so our box is >= the real one.
  CHAR_W: 8, // conservative character width (was 7; covers wide glyphs)
  PAD_X: 12, // horizontal text padding inside the block

  // edge labels and external shape labels
  // LABEL_H ~ height of a label-box line. CALIBRATED against bpmn-js ground truth:
  // short single-line labels = ~14px ("Request type?" → 86×14). This is the LABEL
  // LINE HEIGHT (edge/shape), separate from a task's growth height.
  LABEL_H: 14, // label line height (was 19 — bpmn-js draws labels ~11px)
  LABEL_GAP: 6, // gap between a label and its line
  LABEL_CLEAR: 6, // = LABEL_GAP. Clearance when routing around another label box (Pass B)
  LABEL_MAX_CHARS: 18, // (legacy char limit — wrapping is now by width, LABEL_WRAP_W)
  LABEL_WRAP_CHARS: 13, // (legacy char limit for shapes — see LABEL_WRAP_W)

  // LABEL metrics (edges + external shape labels) — SEPARATE from CHAR_W.
  // bpmn-js draws labels smaller (~11px, ~6px/char) and wraps by width
  // ~90px, NOT by character count. So short labels ("Request type?")
  // stay on a SINGLE line. CHAR_W=8 only fits the INTERNAL text of tasks.
  LABEL_CHAR_W: 6, // conservative label character width (smaller than CHAR_W=8)
  LABEL_WRAP_W: 90, // max label line width (px) before wrapping a word
  LABEL_MAX_LINES: 4, // max lines in a label; beyond that text is hidden behind "…"

  // Wrapping long task names: bpmn-js does NOT stretch a task into one wide
  // line — it wraps onto several lines and grows the HEIGHT. Our measureNode for
  // tasks does the same: wrap at this limit, grow height by line count.
  TASK_WRAP_CHARS: 18, // char limit per task-name line (wrap → height growth)

  // Stack of back-edge channels (nested loops) in one lane: an EVEN step between
  // consecutive channels, sized so each loop's label (1–2 lines) + a gap fits
  // beneath it. Ground truth test-8: channels every 70px. The lane grows to fit
  // the tallest loop stack.
  LOOP_STEP: 70, // vertical step between a stack of back-edge channels

  // ARROW corridor: width of the zone at the target column's left edge where the
  // verticals of converging arrows (jogs) merge and where labels are NOT allowed.
  // Gap before a column = text (gapTextW) + ARROW_W. Labels are centered in the
  // text part to the LEFT of the corridor. See 12-principles §6D, 13-conditions.
  ARROW_W: 48, // width of the arrow corridor (was implicitly ~COL_GAP/4=20)
} as const;

export type Config = typeof config;

/**
 * ELK dictionary (`org.eclipse.elk.layered` spacing) → our constants. These are
 * ALIASES for readability of the spec/zone-model code (13-conditions); values are the same.
 * Mapping:
 *   edgeEdge        → LOOP_STEP   — step between parallel channels in a band (track separation).
 *   edgeNode        → arrowW      — width of the ARROW interval at a node (COL_GAP/2).
 *   edgeLabel       → gapTextW    — width of the TEXT interval (computed in layout from labels).
 *   betweenLayers   → COL_GAP     — base inter-column gap.
 */
export const elkSpacing = {
  edgeEdge: config.LOOP_STEP,
  edgeNode: config.ARROW_W, // arrowW — width of the arrow corridor
  betweenLayers: config.COL_GAP,
  // edgeLabel (= gapTextW) — dynamic, computed in layout.ts from label widths.
} as const;
