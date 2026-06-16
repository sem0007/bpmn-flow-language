# 13 — Condition matrix (sortings and line crossings)

A full catalog of the geometric situations in edge layout: each condition is a deterministic rule (a pure function of IR+Geometry, tiebreak by `id`, without `Math.random`/time). The naming vocabulary is taken from ELK/Sugiyama/libavoid (`NodeNode`, `EdgeNode`, `EdgeEdge`, `Label`, `Path`, `Cycle`). Tied to the digest of principles [`12-principles.md`](12-principles.md) (§4 shared entry, §5 convergence, §6 loops, §6A–§6D direction/sorting/stack/zones).

**Statuses:** HANDLED 18 · PARTIAL 5 · GAP 7. GAP/PARTIAL are the drivers of the `13`-refactor plan (the zone model + a single track allocator).

## Pass-through zones (shared vocabulary)

- **TEXT interval** — `[colX[l-1]+colW … colX[l] − arrowW]`, center = `gapCenterBefore`. Labels only.
- **ARROW interval** — `[target.x − arrowW … target.x]`, `arrowW ≈ COL_GAP/2`. The vertical convergence collector; text forbidden. HUB-jog = `target.x − COL_GAP/4`.
- **LOOP band** — in the TARGET lane, the far side, base `V_STEP/2` from the node edge, step `LOOP_STEP=70`.
- **CONVERGE shelf band** — the same geometry, base `b.h/2 + V_STEP/2`, in the TARGET lane.
- **Inter-lane band** — the `V_STEP` zone above/below the lane.
- **Source-gap vertical** — `gapCenterBefore(source)`, the long run of a back-edge.
- **Shared entry stub** — `[jogX … target.x]`, where siblings legitimately overlap (§4, accepted collinearity).

---

## Family A — Forward

| ID | Name | Trigger | Zone | Rule | Invariant | Status |
|----|------|---------|------|------|-----------|--------|
| A1 | `EdgeNode:Trunk-Through-Node` | the A→B trunk crosses a 3rd node | ARROW (fallback) | dir by `sign(bc.y−ac.y)`; reroute to `chX = b.x − (hub?COL_GAP/4:COL_GAP/2)`; label `labelInGap` | 0 seg-through-node | HANDLED `routing.ts:83` |
| A2 | `EdgeNode:Direct-Skip-Suppress` | a layer jump, no nodes in between | ARROW | direct `routeForward`; detour only if `crossesAny` | no needless detour (§8) | HANDLED `routing.ts:576` |
| A3 | `EdgeEdge:Same-Row-Parallel` | ≥2 same-row forwards to different targets | ARROW | each into its own `(B.x,B.cy)`; different targets ⇒ different entries | different entry points | HANDLED (by construction) |
| A4 | `EdgeEdge:Gateway-Fan-Out` | 1 source, branches up+down+straight | ARROW | corner exit by branch dir; shared trunk to the corner | branches from different corners, convergence at the target | HANDLED `routing.ts:78` |
| A5 | `Path:Bend-Excess-Forward` | >2 bends, but the trunk is clear | ARROW | 2/3-point trunk before fallback | min bends without an obstacle | HANDLED `routing.ts:82` |

## Family B — Convergence

| ID | Name | Trigger | Zone | Rule | Invariant | Status |
|----|------|---------|------|------|-----------|--------|
| B1 | `EdgeEdge:Collinear-Convergence` | ≥2 forwards from different sources into B | CONVERGE | primary=direct predecessor else farthest; sort `dist` asc (tie `id`); offset `base+k·LOOP_STEP` toward the source side; `labelAtShelf` | no 2 non-stub horizontals at one Y | HANDLED `routing.ts:408` |
| B2 | `Label:Shelf-Label-Placement` | a converging edge's label | TEXT | primary→left end of the 1st horizontal; non-primary→`gapCenterBefore` clamp | box ⊆ shelf ∩ TEXT | HANDLED `routing.ts:276` |
| B3 | `Path:Channel-Overflow-Converge` | convergence depth > the reserve | CONVERGE | reserve `(convStack−1)·LOOP_STEP` in the target lane | shelf bottom ≤ lane bottom | HANDLED `layout.ts:269` |
| B4 | `EdgeEdge:Two-Sided-Convergence` | ≥4 sources, stacks above AND below B | CONVERGE both sides | reserve `max(up,down)` instead of `up+down` | adjacent channels ≥ LOOP_STEP−ε per side | **PARTIAL** `layout.ts:301` |
| B5 | `EdgeEdge:Converge-Vs-Loop` | a convergence shelf and a loop channel in one target band | CONVERGE∩LOOP | both `base V_STEP/2`+`LOOP_STEP` independently; `laneHeightOf` takes `max` not the sum → Ys may coincide | shelfY ∉ loopY±LOOP_STEP/2 | **GAP** `layout.ts:311` |

## Family C — Loop / Back-edge

| ID | Name | Trigger | Zone | Rule | Invariant | Status |
|----|------|---------|------|------|-----------|--------|
| C1 | `Cycle:Back-Edge-Direction` | a seq marked as a back-edge | LOOP | exitUp if `ti<si` or (same lane & `si>0`) else down; entry left center | exit side = target side | HANDLED `routing.ts:519` |
| C2 | `Cycle:Loop-Stack-Order` | ≥2 loops into one (lane+side) | LOOP | sort `span=a.x−b.x` asc (tie `fid`); `ci·LOOP_STEP` | adjacent channels ≥ LOOP_STEP−ε | HANDLED `routing.ts:372` |
| C3 | `EdgeNode:Loop-Cross-Lane-Run` | a long loop vertical through nodes | source-gap | step outside the source `±V_STEP/2`, the long vertical in `gapCenterBefore(a)` | 0 seg-through-node | HANDLED `routing.ts:162` |
| C4 | `Label:Loop-Label-Gap` | a loop's label | TEXT (source) | `labelBackEdge`: `gapCenterBefore(a)`, above the channel | box ⊆ source TEXT | HANDLED `routing.ts:317` |
| C5 | `Path:Loop-Reserve-Lane` | nested loops in the target lane | LOOP | reserve `(loops−1)·LOOP_STEP` | the deep channel ≤ lane bottom | HANDLED `layout.ts:244` |
| C6 | `EdgeEdge:Opposite-Side-Loop-Sum` | loops above AND below one target lane | LOOP both | `loopsPerLane` stores `max(up,down)`, doesn't sum → a centered node + tall stacks leave the lane | the bottom of the up-stack and the top of the down-stack inside the lane | **GAP** `layout.ts:258` |
| C7 | `EdgeEdge:Loop-Vs-Forward-Trunk` | a hub's forward trunk crosses a loop channel at a point | ARROW∩LOOP | no predicate; the channel Y and trunk X may coincide | the forward vertical doesn't cross the loop horizontal | **GAP** (none) |

## Family D — Skip (skipping layers in a lane)

| ID | Name | Trigger | Zone | Rule | Invariant | Status |
|----|------|---------|------|------|-----------|--------|
| D1 | `EdgeNode:Skip-Detour` | same lane, `lb−la>1`, a straight line hits a node | inter-lane (top) | channel `laneTop + skipLabelH + 8`, across, down into the target top center | 0 seg-through-node | HANDLED `routing.ts:124,582` |
| D2 | `EdgeEdge:Multi-Skip-Stack` | ≥2 skips in one lane share the top channel | inter-lane | `detourCount·10` spreads by 10px (not LOOP_STEP), no height reserve → collision/spill over the top | adjacent skip channels ≥ step−ε AND ⊆ lane | **PARTIAL** `routing.ts:585` |
| D3 | `Label:Skip-Label-Reserve` | a skip label above the channel | inter-lane | `channelY` already + `skipLabelH+8` | box ⊆ lane | HANDLED `routing.ts:590` |

## Family E — Message flow

| ID | Name | Trigger | Zone | Rule | Invariant | Status |
|----|------|---------|------|------|-----------|--------|
| E1 | `EdgeNode:Msg-Dock-Blackbox` | msg shape↔blackbox pool | vertical (figure cx) | exit up if the bb is above else down; dock at the pool boundary | vertical figure cx → pool boundary | HANDLED `routing.ts:192` |
| E2 | `Label:Msg-Label-Side` | a msg label (no horizontal) | beside the vertical | `placeLabel` beside, at the middle | the label not on a node | HANDLED `routing.ts:342` |
| E3 | `EdgeEdge:Msg-Vs-Seq-Crossing` | a msg vertical crosses a seq horizontal in an inter-lane/pool band | vertical∩inter-lane | Pass B skips msg → the crossing is not resolved | the msg vertical doesn't cross a seq horizontal except at the shared dock X | **GAP** `routing.ts:642` |

## Family F — Label

| ID | Name | Trigger | Zone | Rule | Invariant | Status |
|----|------|---------|------|------|-----------|--------|
| F1 | `Label:Foreign-Box-Displace` | a foreign box crosses a horizontal | per-edge | Pass B: 1st conflict, shift by travelDir, step V_STEP/4, fixed boxes | no horizontal through a foreign box | HANDLED `routing.ts:636` |
| F2 | `Label:Out-Of-Lane-Reserve` | a tall edge label | lane height | add the capped h into `laneLabelH` | labels-out-of-lane=0 | HANDLED `layout.ts:234` |
| F3 | `Label:Max-Lines-Truncate` | a label >4 lines | box | `labelBoxSized` cuts to LABEL_MAX_LINES + "…" | box ≥ the drawn one | HANDLED `routing.ts:217` |
| F4 | `Label:Self-Line-Crossing` | a label box over its OWN other horizontal | per-edge | Pass B excludes one's own box entirely | one's own box doesn't overlap a non-adjacent own horizontal | **GAP** `routing.ts:647` |
| F5 | `Label:Very-Long-Vs-Gap` | a label wider than `gapTextW` after wrapping | TEXT | `labelAtShelf` clamp may squeeze below box.w → spill into ARROW | right edge ≤ `ref.x − COL_GAP/4` | **PARTIAL** `routing.ts:306` |

## Family G — Cross-lane / long-edge

| ID | Name | Trigger | Zone | Rule | Invariant | Status |
|----|------|---------|------|------|-----------|--------|
| G1 | `Path:Long-Edge-Dummy` | forward through ≥1 intermediate lane | ARROW/inter-lane | no dummy nodes; the trunk runs through node rows, the test only by boxes not channels | a long edge doesn't cross an intermediate node | **PARTIAL** `routing.ts:82` |
| G2 | `EdgeNode:Cross-Lane-Trunk` | a trunk across lanes hits a middle-lane node | ARROW | fallback to `chX` before the target | 0 seg-through-node | HANDLED `routing.ts:83` |
| G3 | `EdgeEdge:Forward-Crosses-Back-Channel` | a forward trunk × the loop-channel band of a middle lane | ARROW∩LOOP | like C7 across lanes; no predicate | the forward vertical doesn't cross the channel horizontal | **GAP** (none) |

## Family H — Pool / lane

| ID | Name | Trigger | Zone | Rule | Invariant | Status |
|----|------|---------|------|------|-----------|--------|
| H1 | `NodeNode:Same-Cell-Collision` | 2 nodes in (lane,layer) | — | shift the later one (IR order) +1 layer, cascade to a fixpoint | no 2 nodes in (lane,layer) | HANDLED `layout.ts:108` |
| H2 | `EdgeNode:Pool-Band-Clamp` | Pass B pushes a segment past the band | inter-lane | `clampToBand` to the node y-range ±V_STEP; accept the residual | segment ⊆ pool±V_STEP | HANDLED `routing.ts:716` |
| H3 | `EdgeNode:Blackbox-Placement` | a blackbox pool | above/below the main | the first → above, the rest → below | blackbox outside the main band | HANDLED `layout.ts:439` |
| H4 | `Label:Figure-External-Label` | an event/gateway with a bottom exit | column footprint | label bottom-left, the column reserves `fw+lw` | the label doesn't cross the bottom vertical | HANDLED `layout.ts:331` |

---

## GAP/PARTIAL — rules to implement (plan 13)

| ID | Rule (deterministic, reusing what exists) |
|----|-------------------------------------------|
| B4 | in `convStackPerLane`: when `up>0 && down>0` reserve `(up−1)+(down−1)`; `max` only if one side is empty |
| B5 | `laneHeightOf`: `max(loopRes,convRes)` → sum per side OR loops to the far side, convergence to the near; assert `convShelfY ∉ loopY±LOOP_STEP/2` |
| C6 | `loopsPerLane`: sum `up+down` (a centered node clears both stacks) |
| C7/G3 | predicate `forwardTrunkCrossesLoopChannel` (`segmentCrossesBox` over the band `[gapX..target.x]×[channelY±ε]`); shift `chX` by `COL_GAP/8` toward the target, tie `fid` |
| D2 | `detourCount·10` → `detourCount·LOOP_STEP` + a `skipBand` reserve in `laneHeightOf` (mirroring `loopsPerLane`) |
| E3 | predicate `getElementLineIntersection`; shift the msg vertical by `±COL_GAP/8` toward the figure center, tie `fid`; a one-off anti-cross pass for msg |
| F4 | Pass B: account for ONE'S OWN box against NON-adjacent own horizontals; shift by travelDir |
| F5 | after the clamp: if `box.right > ref.x − COL_GAP/4`, re-wrap to `LABEL_WRAP_W' = gapTextW − COL_GAP/4` |
| G1 | test the trunk across ≥2 lanes against the channel bands of the intermediate lanes; on a collision — through the top/bottom channel of the near lane (a generalized `routeSkipSameLane` geometry), tie `fid` |

## New geometric predicates (pure, reusing diagram-js)

`node_modules/diagram-js/lib/layout/LayoutUtil` exports `getOrientation`, `getElementLineIntersection`, `asTRBL`, `getMid`. `getOrientation(rect, ref, pad)` — a deterministic classification of the side (a replacement for the ad-hoc `ac.y<bc.y`). `getElementLineIntersection` — crossing tests for E3/C7/G3. The input is fed sorted by `fid`.

## Fixture coverage (owner fixtures)

Existing: `01-linear`(A1), `02-branch`(A2,B1,B2), `03-branch-multi`(A4,B1), `04-loop-same-lane`(C1,C2,C4), `05-loop-down`(C1), `06-loop-up`(C1), `07-skip`(D1), `08-nested-loops`(C2,C5), `09-message`(E1,E2), `10-terminate`(A2). `sandbox`(almost all). New (plan P5): `11-converge-both-sides`(B4), `12-loop+skip-same-lane`(B5,D2), `13-nested-loop-deep`(C5,C6), `14-opposite-bands`(C6), `15-msg-crosses-seq`(E3), `16-forward-crosses-loop`(C7,G3), `17-self-label`(F4), `18-long-label-narrow-gap`(F5), `19-long-edge-multilane`(G1), `20-skip-stack`(D2).
