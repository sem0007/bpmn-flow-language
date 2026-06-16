# 12 — Concepts and invariants (a digest of the principles)

This document is the **source of truth for the rules** the whole system obeys.
It does not describe a single module; it states the cross-cutting concepts, so that any
change is checked against them rather than re-derived "from a screenshot". Each
principle = **rule + why + how it catches a bug**.

Order of application when in doubt: **§0 meta → lower-level §**. If a rule
conflicts — the more general one wins (closer to §0).

---

## §0. The meta-principle

> **We drive the meaning of the flow, not the coordinates.**
> The same `.bfl` → byte-identical `.bpmn`. Geometry is a pure function of the
> semantic model (IR).

- **Determinism is absolute.** `Math.random`, time, and iteration over sets in a
  non-deterministic order are forbidden. Any sort has a **tiebreak by a stable
  id** (`fid`/IR order). → Catches "floating" snapshots and non-reproducible bugs.
- **Coordinates are derived, not input.** A user's manual edit is a **reference for
  deriving a RULE**, not a value to hardcode. From a couple of manual nudges we
  derive an invariant (§11) rather than fit a pixel.

---

## §1. Pipeline architecture

```
.bfl → lexer(Token[]) → parser(AST) → resolver(IR) → layout(Geometry) → emit(XML) → render
```

- **Each stage is a pure function with an explicit contract** (`01-contracts.md`).
  A stage's input = the previous stage's output, exactly one type. → Stages are tested
  in isolation with snapshots; a regression is localized to one stage.
- **Types are defined exactly once** (`01-contracts.md`). A duplicate definition is
  forbidden. → No "the structure in layout ≠ the structure in emit" drift.
- **Knowledge flows only forward.** Layout knows nothing about XML, the resolver knows
  nothing about pixels. If stage N needs knowledge of stage N+1 — that's a design
  error (a sign: "pass it back").

---

## §2. The space model: containers and pass-through zones

The base mental model of the layout (`06-layout.md`):

- **Columns (by layer) and lanes (lanes) are CONTAINERS** whose size is
  determined by their content.
- **The STEP between containers is the ARROW PASS-THROUGH ZONE** (`COL_GAP` horizontally,
  `V_STEP` vertically). Arrows and labels live in the zones, not in the containers.
- **A node is centered in its cell** regardless of size.
- **A layer = the longest path** from the start (Kahn, longest-path). Back-edges are
  excluded from layer computation (the graph without them is acyclic).

→ Any geometry is expressed via a "container" or a "zone". If an arrow/label
ends up "nowhere" (inside a node, on a lane boundary) — this principle is violated.

---

## §3. The main sizing principle: **a container grows to fit content**

A lane/pool **must contain everything that belongs to it**. The lane height
(`laneHeightOf`) = node height + room for labels + reserve for channels:

```
laneHeight = NODE_H + 2·(labelH + LABEL_GAP + V_STEP) + 2·reserve
reserve    = max(loopReserve, convReserve) · LOOP_STEP
```

The reserve MUST include (otherwise the content spills past the boundary — a typical bug):
1. the height of the tallest node in the lane;
2. the height of the shape's label;
3. the height of the **edge labels** whose target is in this lane (forward + loop labels);
4. the **loop-channel stack** — counted by the **TARGET lane + side**, not the source
   (the loop channel lies at the target);
5. the **converging forward-channel stack** — also by the target lane.

→ The check rule: for any lane `max(bottom of all its channels/labels) ≤ lane bottom`
and `min(top) ≥ lane top`. An audit must yield **0 "out-of-lane"**.

---

## §4. Arrows: one model and a shared entry

- **All edges are one type `Arrow`** (`forward | back | skip | msg`) with the fields
  `waypoints`, `travelDir`, optional `label{box}`. → A single displacement and label code.
- **All edges ENTER the target at its "shared entry" — the left center** (`b.x, b.center.y`).
  Several arrows may meet at one point — this is normal (convergence).
  → A node has one predictable entry; arrows don't "poke" into different faces.
- **Orthogonality.** Only horizontal/vertical segments.
- **Two passes** (`07-routing.md`): Pass A generates the polyline and a **fixed**
  label box; Pass B moves horizontal segments that cross a FOREIGN label box,
  up/down by `travelDir`. The boxes are immutable in Pass B ⇒ no cascades ⇒
  guaranteed convergence. → Verticals don't move sideways (preserving
  convergence and the gateway's shared trunk).

---

## §5. Forward-edge convergence (several entries into a node)

When ≥2 forward edges enter one node — they **must not lie on the same
horizontal channel** (otherwise they merge into one line):

- **One spine holds the center.** Primary = the direct predecessor in the same row,
  otherwise — the **farthest** source. Its shelf = the entry center.
- **The rest go to their own shelves**, shifted toward the source side (above/below),
  returning to the shared entry with a short step (`jog = target.x − COL_GAP/4`).
- **Stacked by source distance**: a closer source → a smaller shift (closer to the
  center); a farther one → a deeper shelf. Step `LOOP_STEP`.
- **The geometry of the convergence channels = the geometry of the loops** (base `V_STEP/2`
  from the node edge, step `LOOP_STEP`) — so they are reserved identically (§3).

→ The bug this catches: "the algorithm doesn't see" the overlap because all entries
went to one point at one Y.

---

## §6. Loops (back-edges) and their stack

- **Exit toward the target**: target above → exit up, below → down; same lane →
  up (if the source is not in the top lane).
- **The channel is on the far-from-source side of the TARGET**, at the fixed base `V_STEP/2`
  from the node edge (not a fraction of the lane band — otherwise on tall lanes it drifts).
- **The loop stack is grouped by (TARGET lane + side)**, NOT by the source.
  → Catches the collision: two loops from DIFFERENT lanes into one target band would
  otherwise land on the same Y.
- **Stack order — by `span = source.x − target.x`** (the loop length): a short
  loop = the near channel (`ci=0`), a long one = a deep one. Even step `LOOP_STEP`.
- **The loop label — in the gap before the SOURCE column**, above the channel (where layout
  reserves `gapTextW`).

---

## §6A. Arrow direction (choosing the side)

> **An arrow leaves FROM ITS source side and enters the shared entry of the target.**

- **Exit from the source** toward the target: target below → bottom corner; above →
  top; same row → right corner.
- **Entry into the target** — always the left center (the shared entry, §4), for all edge kinds.
- **A shifted/stacked arrow goes to the source side** relative to the target:
  source above the target's center → channel/shelf ABOVE the center; below → BELOW.
  → Arrows "from above" stay above, "from below" — below: extra crossings and
  overlaps are excluded.
- **A loop**: the exit side = where the target is (up/down); the channel — on the FAR-from-source
  side of the target.

## §6B. Sorting (order in the stack)

> **The single key — the source's distance from the target. Tiebreak always by `id`.**

- **Forward convergence**: primary = the direct predecessor in the same row, otherwise the
  FARTHEST source (it holds the center spine); the rest — by increasing distance
  (closer → closer to the center).
- **Loops**: by `span = source.x − target.x` (the loop length) ascending —
  the short loop first (the shallower channel).
- **"Farther source → farther from the target"**: horizontally the column geometry gives
  this for free (a far source = a far bend and label); vertically — deeper in
  the stack.
- Any order MUST be deterministic and **independent of the declaration order in the
  BFL** (geometry + id only).

## §6C. Stacking (vertical spread)

> **The stack is grouped by (TARGET lane + side) — not by the source.**

- The channels sharing one Y band at the target are exactly what actually
  collides; hence the rank (`ci`) is counted within the group `${targetLane}|${up|down}`.
- Even step `LOOP_STEP`; base `V_STEP/2` from the node edge; the stack grows FROM the
  node row outward (deeper = farther).
- The stack depth is **reserved in the height of the TARGET lane** (§3).
- Invariant: adjacent channels of one band are spread ≥ `LOOP_STEP − ε`.

## §6D. The gap between columns = a TEXT ▸ ARROW interval

> **Each gap before the target is split into two zones: where the text sits and where the
> arrows converge. They do not overlap.**

```
[prev column] … [  TEXT interval  ][ ARROW ][ target ]
                 (width = max label   (≈COL_GAP/4..
                  width in the gap,    COL_GAP/2,
                  center = gapCenterBefore)  adjacent to the node)
```

- **The TEXT interval** — here and ONLY here the labels sit. The label box does NOT
  enter the arrow interval (it is clamped at the right edge).
- **The ARROW interval** — a vertical COLLECTOR right by the node: the steps/bends of
  converging arrows are brought here (a jog at `target.x − COL_GAP/4`). Several
  verticals here MERGE into the shared entry — **this is fine** and reads as "they all
  go here".
- The loop/forward label sits in the text interval of ITS reference: forward — at the
  TARGET, the loop — at the SOURCE (§6). The arrow interval in both cases stays
  free of text.
- → Text does not sit where arrows bend; arrows converge in one predictable
  corridor. The gap width is reserved as `text + arrow interval`.

---

## §7. Entering the target: a short "stub" only at hubs

- **A hub = a node with ≥2 incoming seq edges.** A hub's shared entry is overloaded, so
  the entry (the turn into the target) is made short: `jog = target.x − COL_GAP/4` (≈20px).
- **At a non-hub** — a regular entry (`gapCenterBefore` for loops, `COL_GAP/2` for
  forward-fallback). → We don't add extra bends where the entry is single.

---

## §8. Don't take unnecessary detours

- **A skip-detour (a detour through a channel at the top of the lane) — only if a straight
  line actually crosses an intermediate node.** If there are no nodes between source and
  target — the edge goes **straight**, even if it jumps layers.
  → Catches the bug "the edge climbs up and back for no reason" (f61).
- The general rule: **first try a direct/simple route, a detour only on a proven
  crossing** (of a node or a foreign label box).

---

## §9. Labels (edge and shape text)

- **Text is always ABOVE the arrow** (above its horizontal segment).
- **A label drops into the reserved TEXT interval** (§6D) — the center of the gap
  before the target (`gapCenterBefore`), where layout holds room (`gapTextW`). Not
  "wherever near the turn" and NOT in the arrow interval. → Text does not run over nodes
  and does not creep into the arrow convergence corridor.
- **The farther the source — the farther the label and bend from the target.** A far primary —
  at its "source end" (the first horizontal segment of the route), a near one — at its,
  next to the target.
- **A label's guard zone**: the label box is an obstacle that foreign
  horizontal segments avoid (Pass B). One's own arrow does not move the box.
- **A hard limit `LABEL_MAX_LINES` (=4).** Beyond — truncation with "…"
  (`displayLabel`). The label box is always `≥` the actually drawn one. → A long
  label does not break the layout but is truncated; before truncation — **the lane grows** (§3).

---

## §10. Aligning with `bpmn-js` (rendering)

- **Text metrics are CONSERVATIVE; the goal is containment, not exact equality.**
  The browser font cannot be measured without a DOM; there is no `getBBox` in jsdom. So our box
  is estimated "with headroom" (`CHAR_W=8` for tasks, `LABEL_CHAR_W=6` for labels,
  wrapping by width `LABEL_WRAP_W` rather than by character count).
- **Height is fixed, width grows** (for tasks — wrapping → height growth).
- **Our label centers are the source of truth.** After import the labels are placed at
  OUR positions (otherwise bpmn-js drops them onto the line).
- **The debug overlay is transparent**, aligned by `viewbox` over the real bpmn-js —
  so we compare "our computation vs the real render", not two different renders.

---

## §11. How to make changes (a process to avoid breeding bugs)

1. **From a manual edit, derive a RULE, not a pixel.** Ask: which invariant
   was being violated? (overlap / out-of-lane / text not in the interval / extra detour).
2. **State the rule in terms of §2–§10** and append it here if it is new.
3. **Gate the change** if it is not universal (example: the short entry — only at
   hubs §7), so as not to disturb cases where the old behavior is correct.
4. **Verify with invariants, not eyes** (§12). Eyes — the final cross-check.
5. **Update snapshots deliberately**: did only the expected edges change?

---

## §12. Safety-net invariants (mandatory check on any change)

The layout is considered correct only if ALL hold (see `10-tests.md` +
audits):

1. **Determinism**: the same input → the same output (Token/AST/IR/Geometry/XML snapshots).
2. **Nodes don't overlap**; a node is inside its lane.
3. **`seg-through-node = 0`**: no horizontal segment of an edge passes
   through a foreign node.
4. **`labels-out-of-lane = 0`**: an edge label is entirely within the target lane
   (except cross-pool msg — they run between pools by construction).
5. **No collinear overlaps** of converging edges/channels at one Y (except
   the short shared entry stub).
6. **Channels of one band are spread** ≥ `LOOP_STEP − ε`.
7. **The gap zones are separate** (§6D): a label does not enter the arrow interval
   of its reference (the box's right edge ≤ `ref.x − COL_GAP/4`); converging
   verticals — within it.
8. **The layer increases** along the flow; every gateway branch has a non-empty `label`.
9. `typecheck` clean, `test` green (175), `build` succeeds.

> If a change improves one case but breaks any §12 invariant — it is **not an
> improvement but a displaced bug**. Return to §11.1.
