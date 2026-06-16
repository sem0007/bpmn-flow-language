// BFL parser — see spec/03-parser.md.
// Token[] → AST. Throws BflError{message,line}. Duplicate-id checks → resolver.

import type { BflError, Dir } from '../types';
import type {
  AST,
  AstEdge,
  AstHeader,
  AstLane,
  AstNode,
  AstPool,
  NodeMod,
  NodeShape,
  NodeToken,
  Token,
  TokenKind,
} from './ast';

function err(message: string, line: number): BflError {
  return { message, line };
}

const SHAPE_MAP: Record<NodeToken['shape'], NodeShape> = {
  '(': 'event',
  '[': 'task',
  '{': 'gateway',
  bb: 'blackbox',
};

/** Main: tokens → AST. */
export function parse(tokens: Token[]): AST {
  let pos = 0;

  const peek = (): Token => tokens[pos] as Token;
  const next = (): Token => tokens[pos++] as Token;
  const expect = (kind: TokenKind): Token => {
    const t = peek();
    if (t.kind !== kind) {
      throw err(`expected ${kind}, got ${t.kind}`, t.line);
    }
    return next();
  };
  const skipNewlines = (): void => {
    while (peek().kind === 'NEWLINE') next();
  };

  const pools: AstPool[] = [];
  const nodes: AstNode[] = [];
  const edges: AstEdge[] = [];
  const nodeIndex = new Map<string, AstNode>(); // full id → node

  /** flow LR|TD. If absent, header.dir = 'LR'. */
  const parseHeader = (): AstHeader => {
    skipNewlines();
    if (peek().kind === 'KW_FLOW') {
      next();
      const dirTok = peek();
      if (dirTok.kind === 'DIR') {
        next();
        return { dir: (dirTok as { value: string }).value as Dir };
      }
      throw err("expected a direction (LR|TD) after 'flow'", dirTok.line);
    }
    return { dir: 'LR' };
  };

  /** lane <id> "title" → AstLane. */
  const parseLane = (): AstLane => {
    expect('KW_LANE');
    const id = expect('IDENT') as { value: string };
    const title = expect('STRING') as { value: string };
    return { id: id.value, title: title.value };
  };

  /** pool <id> "title" [:blackbox] + the following lane lines. */
  const parsePoolBlock = (): AstPool => {
    expect('KW_POOL');
    const idTok = expect('IDENT') as { value: string; line: number };
    const titleTok = expect('STRING') as { value: string };
    let blackbox = false;
    if (peek().kind === 'MOD') {
      const mod = next() as { value: string; line: number };
      if (mod.value !== 'blackbox') {
        throw err(`only ':blackbox' is allowed on a pool, got ':${mod.value}'`, mod.line);
      }
      blackbox = true;
    }
    // pool line ends with a newline, unless it's the last line of the file
    if (peek().kind === 'NEWLINE') next();
    else if (peek().kind !== 'EOF') {
      throw err(`unexpected token ${peek().kind} after the pool declaration`, peek().line);
    }
    const lanes: AstLane[] = [];
    for (;;) {
      skipNewlines();
      if (peek().kind !== 'KW_LANE') break;
      if (blackbox) {
        throw err('a lane is not allowed inside a blackbox pool', peek().line);
      }
      lanes.push(parseLane());
      if (peek().kind === 'NEWLINE') next();
    }
    return { id: idTok.value, title: titleTok.value, blackbox, lanes };
  };

  /** NodeToken → AstNode, registered on first appearance. Returns the full id. */
  const registerNode = (tok: NodeToken, mod?: NodeMod): string => {
    const fullId = `${tok.owner}.${tok.id}`;
    const shape = SHAPE_MAP[tok.shape];
    const existing = nodeIndex.get(fullId);
    if (existing) {
      // A bare `owner.id` (shape 'bb') is a back-reference to an already-declared
      // node — it carries no shape, so it never conflicts. A real shape mismatch
      // between two *shaped* mentions is an error.
      if (shape !== 'blackbox' && existing.shape !== 'blackbox' && existing.shape !== shape) {
        throw err(
          `node shape conflict '${fullId}': was '${existing.shape}', now '${shape}'`,
          tok.line,
        );
      }
      // If a later mention provides a concrete shape for a node first seen bare,
      // upgrade it (e.g. first appeared as reference, later defined with a form).
      if (existing.shape === 'blackbox' && shape !== 'blackbox') {
        existing.shape = shape;
        if (tok.text !== undefined) existing.text = tok.text;
      }
      if (mod && !existing.modifier) existing.modifier = mod;
      return fullId;
    }
    const node: AstNode = {
      ownerId: tok.owner,
      id: tok.id,
      shape,
      line: tok.line,
    };
    if (tok.text !== undefined) node.text = tok.text;
    if (mod) node.modifier = mod;
    nodes.push(node);
    nodeIndex.set(fullId, node);
    return fullId;
  };

  /** Edge line: NODE (ARROW [LABEL] NODE)+, with an optional :terminate on a node. */
  const parseEdgeChain = (): AstEdge[] => {
    const lineEdges: AstEdge[] = [];

    const consumeNode = (): { fullId: string; line: number } => {
      const t = peek();
      if (t.kind !== 'NODE') {
        throw err(`expected a node, got ${t.kind}`, t.line);
      }
      next();
      let mod: NodeMod | undefined;
      if (peek().kind === 'MOD') {
        const m = next() as { value: string; line: number };
        if (m.value !== 'terminate') {
          throw err(`only ':terminate' is allowed on a node, got ':${m.value}'`, m.line);
        }
        mod = 'terminate';
      }
      const fullId = registerNode(t as NodeToken, mod);
      return { fullId, line: t.line };
    };

    let left = consumeNode();
    if (peek().kind !== 'ARROW_SEQ' && peek().kind !== 'ARROW_MSG') {
      throw err('standalone node with no connection in a flow line', left.line);
    }
    while (peek().kind === 'ARROW_SEQ' || peek().kind === 'ARROW_MSG') {
      const arrow = next() as { kind: TokenKind; line: number };
      const kind = arrow.kind === 'ARROW_MSG' ? 'msg' : 'seq';
      let label: string | undefined;
      if (peek().kind === 'LABEL') {
        label = (next() as { value: string }).value;
      }
      if (peek().kind !== 'NODE') {
        throw err('arrow without a target node', arrow.line);
      }
      const right = consumeNode();
      const edge: AstEdge = { from: left.fullId, to: right.fullId, kind, line: arrow.line };
      if (label !== undefined) edge.label = label;
      lineEdges.push(edge);
      left = right;
    }
    return lineEdges;
  };

  // --- main loop ---
  const header = parseHeader();
  skipNewlines();

  for (;;) {
    skipNewlines();
    const t = peek();
    if (t.kind === 'EOF') break;
    if (t.kind === 'KW_POOL') {
      pools.push(parsePoolBlock());
      continue;
    }
    if (t.kind === 'KW_LANE') {
      throw err('lane outside a pool', t.line);
    }
    if (t.kind === 'NODE') {
      const chain = parseEdgeChain();
      for (const e of chain) edges.push(e);
      if (peek().kind === 'NEWLINE') next();
      else if (peek().kind !== 'EOF') {
        throw err(`unexpected token ${peek().kind} at end of line`, peek().line);
      }
      continue;
    }
    throw err(`unexpected token ${t.kind}`, t.line);
  }

  return { header, pools, nodes, edges };
}
