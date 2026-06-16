// Syntax advice for the MCP server: map validation errors to actionable hints,
// plus a compact BFL cheat-sheet. Hints are matched by keyword so they stay
// correct even if the exact error wording changes. Source of truth for the error
// strings: src/bfl/lexer.ts, src/bfl/parser.ts, src/ir/model.ts.

import type { BflError } from '../src/types';

interface Rule {
  test: (msg: string) => boolean;
  hint: string;
}

const has =
  (...needles: string[]) =>
  (msg: string): boolean => {
    const m = msg.toLowerCase();
    return needles.every((n) => m.includes(n));
  };

const RULES: Rule[] = [
  { test: has('unclosed', 'bracket'), hint: 'Close the node bracket: events `(text)`, tasks `[text]`, gateways `{text?}`.' },
  { test: has('unclosed', 'string'), hint: 'Close the title quote: `pool id "Title"`.' },
  { test: has('unclosed', 'label'), hint: 'Close the edge label: `A -->|label| B`.' },
  { test: has('unknown', 'arrow'), hint: 'Arrows are `-->` (sequence flow) or `-.->` (message flow) only.' },
  { test: has('direction'), hint: 'After `flow` use a direction: `flow LR` (or `flow TD`).' },
  { test: has('modifier'), hint: 'Valid modifiers: `:terminate` (on an event), `:blackbox` (on a pool).' },
  { test: has('standalone node'), hint: 'A node line needs at least one arrow, e.g. `a.x[Task] --> a.y(End)`.' },
  { test: has('arrow without a target'), hint: 'Every arrow must be followed by a target node.' },
  { test: has('lane', 'blackbox'), hint: 'Blackbox pools (`:blackbox`) hold bare endpoint ids — no lanes, no shaped nodes.' },
  { test: has('lane outside'), hint: 'Declare `lane id "Title"` inside a `pool` block.' },
  { test: has('lane', 'without a pool'), hint: 'Declare `lane id "Title"` inside a `pool` block.' },
  { test: has('shapeless', 'blackbox'), hint: 'Give the node a shape on first mention: `(event)`, `[task]`, or `{gateway?}`. Bare ids are only valid as blackbox endpoints.' },
  { test: has('shaped node', 'blackbox'), hint: 'Nodes inside a `:blackbox` pool are bare ids with no shape: `client.c`.' },
  { test: has('unknown owner'), hint: '`owner.id`: the owner must be a declared lane id (or a blackbox pool id).' },
  { test: has('non-existent node'), hint: 'Referenced node is not declared — check the `owner.id` spelling and that it appears with a shape somewhere.' },
  { test: has('sequence flow', 'blackbox'), hint: 'Use a message flow `-.->` to/from blackbox nodes, not `-->`.' },
  { test: has('message flow', 'same pool'), hint: 'Message flows `-.->` connect different pools; use `-->` within one pool.' },
  { test: has('gateway branch'), hint: 'Each outgoing branch of a gateway needs a `|label|` describing its condition.' },
  { test: has('duplicate'), hint: 'Pool and lane ids must be unique.' },
  { test: has('shape conflict'), hint: 'A node id keeps the shape from its first mention — do not redeclare it with a different shape.' },
];

/** Distinct, ordered hints for a set of errors (most specific first, deduped). */
export function adviseFor(errors: BflError[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of errors) {
    for (const r of RULES) {
      if (r.test(e.message) && !seen.has(r.hint)) {
        seen.add(r.hint);
        out.push(r.hint);
      }
    }
  }
  if (errors.length > 0 && out.length === 0) {
    out.push('Check the syntax against `syntax_help` — node shapes, arrows, and labels.');
  }
  return out;
}

/** Compact BFL grammar reference (returned by the `syntax_help` tool). */
export const CHEATSHEET = `BFL — BPMN Flow Language, syntax cheat-sheet

Header (optional, default LR):
  flow LR                         # or: flow TD

Containers:
  pool id "Title"                 # a participant (with lanes)
    lane id "Title"               # a lane, only inside a non-blackbox pool
  pool id "Title" :blackbox       # external participant (bare endpoints only)

Nodes  (declared at first mention with a shape; later referenced by owner.id):
  owner.id(text)                  # event: start / intermediate / end (by connectivity)
  owner.id(text):terminate        # terminating end event
  owner.id[text]                  # task
  owner.id{text?}                 # exclusive gateway
  owner.id                        # blackbox endpoint (owner is a :blackbox pool)
    (owner = a lane id, or a blackbox pool id for endpoints)

Flows:
  A --> B                         # sequence flow (within a pool)
  A -.-> B                        # message flow (between pools)
  A -->|label| B                  # flow with a label / condition
  A --> B --> C                   # chain → edges A→B, B→C

Patterns:
  loop  : an edge back to an earlier node in the same lane
  skip  : an edge forward past intermediate nodes in the same lane
  hub   : several edges into one node (convergence)

Comments:  # ...   or   // ...

Rules: every gateway branch needs a |label|; sequence flows stay within a pool;
message flows cross pools; ids are unique; a node keeps its first-mention shape.`;
