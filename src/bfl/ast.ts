// BFL AST + Token contracts — see spec/01-contracts.md §§ Token, AST.
// Single source of truth: shapes here must not be redefined elsewhere.

import type { Dir } from '../types';

// --- Token (lexer → parser) ---------------------------------------------

export type TokenKind =
  | 'KW_FLOW' | 'DIR' // flow LR|TD
  | 'KW_POOL' | 'KW_LANE' // pool / lane
  | 'IDENT' // org, sales, …
  | 'STRING' // "Title" (without the quotes in value)
  | 'NODE' // owner.id with a bracket shape (see NodeToken)
  | 'ARROW_SEQ' | 'ARROW_MSG' // --> / -.->
  | 'LABEL' // |text| on an edge
  | 'MOD' // :terminate / :blackbox
  | 'NEWLINE' | 'EOF';

/** Node bracket shape: event | task | gateway | blackbox-endpoint. */
export type Shape = '(' | '[' | '{' | 'bb';

export interface BaseToken {
  kind: TokenKind;
  line: number;
  col: number;
}

/** Node token: owner.id + shape + (for bracket shapes) text. */
export interface NodeToken extends BaseToken {
  kind: 'NODE';
  owner: string; // prefix before the dot (lane id or blackbox pool id)
  id: string; // part after the dot
  shape: Shape; // '(' '[' '{' or 'bb' (blackbox-pool node without a shape)
  text?: string; // text inside the brackets; absent for shape='bb'
}

/** Other tokens carry a string value (or empty for NEWLINE/EOF). */
export interface SimpleToken extends BaseToken {
  kind: Exclude<TokenKind, 'NODE'>;
  value: string;
}

export type Token = NodeToken | SimpleToken;

// --- AST (parser → resolver) --------------------------------------------

export type NodeShape = 'event' | 'task' | 'gateway' | 'blackbox';
export type EdgeKind = 'seq' | 'msg';
export type NodeMod = 'terminate';

export interface AstHeader {
  dir: Dir;
}

export interface AstLane {
  id: string;
  title: string;
}

export interface AstPool {
  id: string;
  title: string;
  blackbox: boolean;
  lanes: AstLane[]; // empty for blackbox
}

/** Node in order of first appearance. Full id = `${ownerId}.${id}`. */
export interface AstNode {
  ownerId: string; // lane id (or blackbox pool id for shape='blackbox')
  id: string; // local part
  shape: NodeShape;
  text?: string; // absent for blackbox
  modifier?: NodeMod; // ':terminate' on an event
  line: number;
}

/** from/to — full ids of the form "owner.id". */
export interface AstEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  label?: string;
  line: number;
}

export interface AST {
  header: AstHeader;
  pools: AstPool[]; // declaration order
  nodes: AstNode[]; // order of first appearance
  edges: AstEdge[]; // declaration order
}
