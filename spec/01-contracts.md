# 01 — Data contracts (the connecting mechanisms)

**Single source of truth for the types.** All other spec files refer here; no contract type is redefined elsewhere. The input of one stage must match the output of the previous one (see the table in [`00-overview.md`](00-overview.md)).

Notation — TypeScript. Intended placement in the code: `src/bfl/ast.ts` (Token, AST), `src/ir/model.ts` (IR), `src/layout/types.ts` (Geometry), shared `src/types.ts` (Dir, BflError).

---

## Common

```ts
/** Flow direction. The MVP implements only 'LR'. */
type Dir = 'LR' | 'TD';

/** Position in the source (1-based). col is omitted on some tokens, line is always present. */
interface Pos { line: number; col?: number }

/** Unified error format. line is required for user-facing messages. */
interface BflError { message: string; line: number }
```

---

## 1. Token (lexer → parser)

```ts
type TokenKind =
  | 'KW_FLOW' | 'DIR'            // flow LR|TD
  | 'KW_POOL' | 'KW_LANE'       // pool / lane
  | 'IDENT'                     // org, sales, …
  | 'STRING'                    // "Title" (without quotes in value)
  | 'NODE'                      // owner.id with bracket shape (see NodeToken)
  | 'ARROW_SEQ' | 'ARROW_MSG'   // --> / -.->
  | 'LABEL'                     // |text| on an edge
  | 'MOD'                       // :terminate / :blackbox
  | 'NEWLINE' | 'EOF';

type Shape = '(' | '[' | '{' | 'bb';   // event | task | gateway | blackbox-endpoint

interface BaseToken { kind: TokenKind; line: number; col: number }

/** Node token: owner.id + shape + (for bracket shapes) text. */
interface NodeToken extends BaseToken {
  kind: 'NODE';
  owner: string;          // prefix before the dot (lane id or blackbox-pool id)
  id: string;             // part after the dot
  shape: Shape;           // '(' '[' '{' or 'bb' (blackbox-pool node without a shape)
  text?: string;          // text inside the brackets; absent for shape='bb'
}

/** Other tokens carry a string value (or empty for NEWLINE/EOF). */
interface SimpleToken extends BaseToken {
  kind: Exclude<TokenKind, 'NODE'>;
  value: string;
}

type Token = NodeToken | SimpleToken;
```

Notes:
- `NODE` is a "fat" token: the lexer has already recognized `owner.id(text)` as a whole, so the parser need not reassemble the shape from sub-tokens.
- `MOD` value — `'terminate'` or `'blackbox'`.
- `DIR` value — `'LR'` or `'TD'`.

---

## 2. AST (parser → resolver)

The syntax is still "raw": the event type is not inferred, references are not checked. Nodes are stored by `shape` category.

```ts
type NodeShape = 'event' | 'task' | 'gateway' | 'blackbox';
type EdgeKind  = 'seq' | 'msg';
type NodeMod   = 'terminate';

interface AstHeader { dir: Dir }

interface AstLane { id: string; title: string }

interface AstPool {
  id: string;
  title: string;
  blackbox: boolean;
  lanes: AstLane[];        // empty for blackbox
}

/** A node in order of first appearance. Full id = `${ownerId}.${id}`. */
interface AstNode {
  ownerId: string;         // lane id (or blackbox-pool id for shape='blackbox')
  id: string;              // local part
  shape: NodeShape;
  text?: string;           // absent for blackbox
  modifier?: NodeMod;      // ':terminate' on an event
  line: number;
}

/** from/to — full ids of the form "owner.id". */
interface AstEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  label?: string;
  line: number;
}

interface AST {
  header: AstHeader;
  pools: AstPool[];        // declaration order
  nodes: AstNode[];        // order of first appearance
  edges: AstEdge[];        // declaration order
}
```

---

## 3. IR (resolver → layout, resolver → emit)

The semantic model. Event types are inferred, references validated, ids stable.

```ts
type NodeType =
  | 'startEvent'
  | 'intermediateThrowEvent'
  | 'endEvent'
  | 'terminateEndEvent'
  | 'task'
  | 'exclusiveGateway'
  | 'blackbox';            // endpoint node inside a blackbox pool (no shape)

interface IrPool {
  id: string;
  title: string;
  blackbox: boolean;
  laneIds: string[];       // [] for blackbox; order = top to bottom
}

interface IrLane {
  id: string;
  title: string;
  poolId: string;
}

interface IrNode {
  id: string;              // stable, = "owner.id"
  ownerId: string;         // lane id (or blackbox-pool id)
  type: NodeType;
  text?: string;           // absent for type='blackbox'
}

interface IrFlow {
  id: string;              // "f1","f2",… in order of appearance
  source: string;          // IrNode.id
  target: string;          // IrNode.id
  kind: EdgeKind;          // 'seq' | 'msg'
  label?: string;
}

interface IR {
  dir: Dir;
  pools: IrPool[];
  lanes: IrLane[];
  nodes: IrNode[];
  flows: IrFlow[];
}
```

IR guarantees (ensured by the resolver):
- Every `IrFlow.source/target` refers to an existing `IrNode.id`.
- `IrNode.id` are unique.
- An event's `type` is consistent with the seq-flow topology (see [`04-resolver.md`](04-resolver.md)).
- Array order is deterministic (source order).

---

## 4. Geometry (layout → emit)

Pure geometry, no BPMN semantics. Coordinates are in diagram pixels; Y axis points down.

```ts
interface Point  { x: number; y: number }
interface Bounds { x: number; y: number; w: number; h: number }

interface NodeGeom {
  id: string;
  bounds: Bounds;                 // the shape (not blackbox)
  labelBounds?: Bounds;           // external label of a small shape (event/gateway); tasks have text inside
}

interface LaneGeom { id: string; bounds: Bounds }

interface PoolGeom {
  id: string;
  bounds: Bounds;
  blackbox: boolean;
}

interface EdgeGeom {
  id: string;              // = IrFlow.id
  waypoints: Point[];      // ≥2 points, an orthogonal polyline
  labelPos?: Point;        // top-left corner of the label, if the edge has a label
}

interface ColGeom { x: number; w: number }   // column container (layer); gap between = hStep

interface Geometry {
  dir: Dir;
  pools: PoolGeom[];       // main(s) + blackbox
  lanes: LaneGeom[];
  nodes: NodeGeom[];       // without blackbox nodes
  edges: EdgeGeom[];
  cols: ColGeom[];         // column containers by layer (for the debug overlay/analysis)
  canvas: Bounds;          // overall bounding box of the diagram (for viewport/tests)
}
```

Geometry guarantees (ensured by layout+routing, checked by invariant tests [`10-tests.md`](10-tests.md)):
- node bounds do not overlap pairwise;
- each node is inside the bounds of its lane;
- no `EdgeGeom.waypoints` segment passes through a foreign `NodeGeom.bounds`;
- uniform column step: the distance between the centers of adjacent layers is the same.

---

## 5. XML (emit → render/export)

`string` — serialized BPMN 2.0 (`bpmn:definitions` with `collaboration`, `process`, `BPMNDiagram`). Structure details — [`08-emit.md`](08-emit.md).
