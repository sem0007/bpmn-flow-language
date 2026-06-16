# 10 — Tests and invariants

The test runner is **Vitest**. Each stage is tested in isolation; contract boundaries are serializable → snapshots. Additionally — programmatic checks of layout invariants (not snapshots, but assertions on the geometry).

## Test kinds

### 1. Determinism snapshots (per fixture)
Run a fixture through a stage and compare against a snapshot:
- `tokenize(src)` → `Token[]`
- `parse(tokens)` → `AST`
- `resolve(ast)` → `IR`
- `layout(ir)` → `Geometry`
- `emit(ir, geom)` → `xml`

The main acceptance criterion (intro §11): the same `.bfl` → **byte-identical** `.bpmn`. Implemented as `toMatchSnapshot()` on the XML + a separate test "run twice → strings equal".

### 2. Layout invariants (programmatic, `test/layout.test.ts`)
On the `Geometry` of each fixture (intro §11):
- node bboxes **do not overlap** pairwise;
- **no edge** passes through the bbox of a foreign node (segment×rectangle check);
- all nodes of a lane lie **inside the lane's band**;
- verticals of different edges in the same inter-layer channel **have different X**;
- **uniform column step**: `cx(l+1) − cx(l)` is the same for all adjacent layers;
- on a straight chain `layer` **strictly increases** (no backward jumps, except a back-edge);
- every outgoing gateway branch has a **non-empty `label`**.

### 3. Logic unit tests
- **lexer**: each lexeme, errors (unterminated bracket/quote/`|`), `-.->` vs `-->`.
- **parser**: chains `A-->B-->C`, labels, declaration by first mention, errors with line numbers.
- **resolver**: event-type inference (all 4 rules + terminate), each `validate` rule.
- **sizing**: `wrapText`, task growth to fit text, fixed event/gateway sizes.
- **emit (smoke)**: the output re-parses with `bpmn-moddle.fromXML` without errors.

### 4. Render integration
- `lifecycle.bfl` → `renderTo` returns an **empty** warnings array (or the test checks `warnings.length === 0`).

## Fixtures (intro §12) — `test/fixtures/*.bfl`

1. `linear.bfl` — start → task → task → end (one lane).
2. `branch.bfl` — a gateway with two outgoing branches and a merge.
3. `loop.bfl` — a back-edge (loop backward).
4. `message.bfl` — a main-pool node ↔ a blackbox pool via `-.->`.
5. `lifecycle.bfl` — the full process (intro §5.5, extended) — also `examples/lifecycle.bfl`.

## Test helpers

```ts
function boxesOverlap(a: Bounds, b: Bounds): boolean
function segmentCrossesBox(p1: Point, p2: Point, box: Bounds): boolean
function colStep(geom: Geometry): number[]   // array of steps between adjacent layers
```

## Open questions

- `TODO`: where to store the expected Geometry snapshots — inline or `__snapshots__`. By default — Vitest `__snapshots__`.
- `TODO`: a golden `.bpmn` file for `lifecycle` in the repo as a determinism reference.
