// IR model + resolver + validate — see spec/01-contracts.md §IR, spec/04-resolver.md.

import type { BflError, Dir } from '../types';
import type { AST, AstNode, EdgeKind } from '../bfl/ast';

// --- IR contracts -------------------------------------------------------

export type NodeType =
  | 'startEvent'
  | 'intermediateThrowEvent'
  | 'endEvent'
  | 'terminateEndEvent'
  | 'task'
  | 'exclusiveGateway'
  | 'blackbox'; // endpoint node inside a blackbox pool (no shape)

export interface IrPool {
  id: string;
  title: string;
  blackbox: boolean;
  laneIds: string[]; // [] for blackbox; order = top to bottom
}

export interface IrLane {
  id: string;
  title: string;
  poolId: string;
}

export interface IrNode {
  id: string; // stable, = "owner.id"
  ownerId: string; // lane id (or blackbox pool id)
  type: NodeType;
  text?: string; // absent for type='blackbox'
}

export interface IrFlow {
  id: string; // "f1","f2",… in order of appearance
  source: string; // IrNode.id
  target: string; // IrNode.id
  kind: EdgeKind; // 'seq' | 'msg'
  label?: string;
}

export interface IR {
  dir: Dir;
  pools: IrPool[];
  lanes: IrLane[];
  nodes: IrNode[];
  flows: IrFlow[];
}

// --- internals ----------------------------------------------------------

/** Sets of node ids that have incoming/outgoing SEQUENCE flows. */
function seqDegree(ast: AST): { seqIn: Set<string>; seqOut: Set<string> } {
  const seqIn = new Set<string>();
  const seqOut = new Set<string>();
  for (const e of ast.edges) {
    if (e.kind !== 'seq') continue;
    seqOut.add(e.from);
    seqIn.add(e.to);
  }
  return { seqIn, seqOut };
}

/** Node type from shape + seq-flow topology. */
function nodeType(node: AstNode, seqIn: Set<string>, seqOut: Set<string>): NodeType {
  const fullId = `${node.ownerId}.${node.id}`;
  switch (node.shape) {
    case 'task':
      return 'task';
    case 'gateway':
      return 'exclusiveGateway';
    case 'blackbox':
      return 'blackbox';
    case 'event': {
      if (node.modifier === 'terminate') return 'terminateEndEvent';
      const hasIn = seqIn.has(fullId);
      const hasOut = seqOut.has(fullId);
      if (!hasIn) return 'startEvent';
      if (!hasOut) return 'endEvent';
      return 'intermediateThrowEvent';
    }
  }
}

// --- resolve ------------------------------------------------------------

/** AST → IR: pools/lanes/nodes/flows + event-type inference. */
export function resolve(ast: AST): IR {
  const { seqIn, seqOut } = seqDegree(ast);

  const pools: IrPool[] = ast.pools.map((p) => ({
    id: p.id,
    title: p.title,
    blackbox: p.blackbox,
    laneIds: p.lanes.map((l) => l.id),
  }));

  const lanes: IrLane[] = [];
  for (const p of ast.pools) {
    for (const l of p.lanes) {
      lanes.push({ id: l.id, title: l.title, poolId: p.id });
    }
  }

  const nodes: IrNode[] = ast.nodes.map((n) => {
    const ir: IrNode = {
      id: `${n.ownerId}.${n.id}`,
      ownerId: n.ownerId,
      type: nodeType(n, seqIn, seqOut),
    };
    if (n.shape !== 'blackbox' && n.text !== undefined) ir.text = n.text;
    return ir;
  });

  const flows: IrFlow[] = ast.edges.map((e, idx) => {
    const f: IrFlow = {
      id: `f${idx + 1}`,
      source: e.from,
      target: e.to,
      kind: e.kind,
    };
    if (e.label !== undefined) f.label = e.label;
    return f;
  });

  return { dir: ast.header.dir, pools, lanes, nodes, flows };
}

// --- validate -----------------------------------------------------------

/**
 * Semantic checks on top of the IR (with the source AST for line numbers).
 * Empty array = valid. Does not throw — collects all errors.
 *
 * Accepts an optional AST for precise line numbers; without it line=0.
 */
export function validate(ir: IR, ast?: AST): BflError[] {
  const errors: BflError[] = [];

  // line lookups from AST (if provided)
  const nodeLine = new Map<string, number>();
  const edgeLine = new Map<string, number>(); // "from->to#idx" via flow id
  if (ast) {
    for (const n of ast.nodes) nodeLine.set(`${n.ownerId}.${n.id}`, n.line);
    ast.edges.forEach((e, idx) => edgeLine.set(`f${idx + 1}`, e.line));
  }
  const lineOfNode = (id: string): number => nodeLine.get(id) ?? 0;
  const lineOfFlow = (id: string): number => edgeLine.get(id) ?? 0;

  const laneIds = new Set(ir.lanes.map((l) => l.id));
  const blackboxPoolIds = new Set(ir.pools.filter((p) => p.blackbox).map((p) => p.id));
  const nonBlackboxPoolIds = new Set(ir.pools.filter((p) => !p.blackbox).map((p) => p.id));
  const nodeById = new Map(ir.nodes.map((n) => [n.id, n]));

  // 3. Duplicate pool/lane ids.
  const seenPool = new Set<string>();
  for (const p of ir.pools) {
    if (seenPool.has(p.id)) errors.push({ message: `duplicate pool id '${p.id}'`, line: 0 });
    seenPool.add(p.id);
  }
  const seenLane = new Set<string>();
  for (const l of ir.lanes) {
    if (seenLane.has(l.id)) errors.push({ message: `duplicate lane id '${l.id}'`, line: 0 });
    seenLane.add(l.id);
  }

  // node ownership + blackbox-shape checks
  for (const n of ir.nodes) {
    if (n.type === 'blackbox') {
      // 1'. owner must be a blackbox pool
      if (!blackboxPoolIds.has(n.ownerId)) {
        if (laneIds.has(n.ownerId) || nonBlackboxPoolIds.has(n.ownerId)) {
          errors.push({
            message: `shapeless node '${n.id}' outside a blackbox pool (owner '${n.ownerId}')`,
            line: lineOfNode(n.id),
          });
        } else {
          errors.push({
            message: `unknown owner '${n.ownerId}' for node '${n.id}'`,
            line: lineOfNode(n.id),
          });
        }
      }
    } else {
      // 1. owner must be a declared lane
      if (!laneIds.has(n.ownerId)) {
        // 2. node references blackbox pool but has a shape
        if (blackboxPoolIds.has(n.ownerId)) {
          errors.push({
            message: `shaped node '${n.id}' references blackbox pool '${n.ownerId}'`,
            line: lineOfNode(n.id),
          });
        } else {
          errors.push({
            message: `unknown owner '${n.ownerId}' for node '${n.id}'`,
            line: lineOfNode(n.id),
          });
        }
      }
    }
  }

  // 5. lane outside a non-blackbox pool — guaranteed by parser (lane only in non-blackbox).
  // Re-check defensively: every lane's pool must exist and be non-blackbox.
  const poolById = new Map(ir.pools.map((p) => [p.id, p]));
  for (const l of ir.lanes) {
    const p = poolById.get(l.poolId);
    if (!p) {
      errors.push({ message: `lane '${l.id}' without a pool`, line: 0 });
    } else if (p.blackbox) {
      errors.push({ message: `lane '${l.id}' in blackbox pool '${p.id}'`, line: 0 });
    }
  }

  for (const f of ir.flows) {
    const src = nodeById.get(f.source);
    const tgt = nodeById.get(f.target);
    // 4. dangling references
    if (!src) {
      errors.push({ message: `reference to non-existent node '${f.source}'`, line: lineOfFlow(f.id) });
    }
    if (!tgt) {
      errors.push({ message: `reference to non-existent node '${f.target}'`, line: lineOfFlow(f.id) });
    }
    if (!src || !tgt) continue;

    // 6. sequence flow into/out of a blackbox node
    if (f.kind === 'seq' && (src.type === 'blackbox' || tgt.type === 'blackbox')) {
      errors.push({
        message: `sequence flow '${f.id}' touches a blackbox node (only msg is allowed)`,
        line: lineOfFlow(f.id),
      });
    }

    // 7. message flow within the same pool (warning-level, but reported)
    if (f.kind === 'msg') {
      const srcPool = poolOfNode(ir, src);
      const tgtPool = poolOfNode(ir, tgt);
      if (srcPool && tgtPool && srcPool === tgtPool) {
        errors.push({
          message: `message flow '${f.id}' within the same pool '${srcPool}'`,
          line: lineOfFlow(f.id),
        });
      }
    }
  }

  // 8. gateway branch without label (warning).
  // For each exclusiveGateway with >=2 outgoing seq flows, each must have a non-empty label.
  const outSeq = new Map<string, IrFlow[]>();
  for (const f of ir.flows) {
    if (f.kind !== 'seq') continue;
    const arr = outSeq.get(f.source) ?? [];
    arr.push(f);
    outSeq.set(f.source, arr);
  }
  for (const n of ir.nodes) {
    if (n.type !== 'exclusiveGateway') continue;
    const outs = outSeq.get(n.id) ?? [];
    if (outs.length >= 2) {
      for (const f of outs) {
        if (!f.label || f.label.trim() === '') {
          errors.push({
            message: `gateway branch '${n.id}' (flow '${f.id}') without a label`,
            line: lineOfFlow(f.id),
          });
        }
      }
    }
  }

  return errors;
}

/** The pool a node belongs to (via lane → poolId, or the blackbox pool itself). */
function poolOfNode(ir: IR, node: IrNode): string | undefined {
  if (node.type === 'blackbox') return node.ownerId;
  const lane = ir.lanes.find((l) => l.id === node.ownerId);
  return lane?.poolId;
}
