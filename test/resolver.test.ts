import { describe, expect, it } from 'vitest';
import { tokenize } from '../src/bfl/lexer';
import { parse } from '../src/bfl/parser';
import { resolve, validate } from '../src/ir/model';
import type { NodeType } from '../src/ir/model';

const ir = (src: string) => resolve(parse(tokenize(src)));
const typeOf = (src: string, id: string): NodeType | undefined =>
  ir(src).nodes.find((n) => n.id === id)?.type;

const base = 'flow LR\npool o "O"\n  lane l "L"\n';

describe('resolver — event type inference', () => {
  it('no incoming seq → startEvent', () => {
    expect(typeOf(`${base}l.s(S) --> l.t[T]`, 'l.s')).toBe('startEvent');
  });
  it('no outgoing seq → endEvent', () => {
    expect(typeOf(`${base}l.s(S) --> l.e(E)`, 'l.e')).toBe('endEvent');
  });
  it('both in and out → intermediateThrowEvent', () => {
    expect(typeOf(`${base}l.s(S) --> l.m(M) --> l.e(E)`, 'l.m')).toBe('intermediateThrowEvent');
  });
  it('terminate modifier → terminateEndEvent', () => {
    expect(typeOf(`${base}l.s(S) --> l.x(X):terminate`, 'l.x')).toBe('terminateEndEvent');
  });
  it('task and gateway map directly', () => {
    expect(typeOf(`${base}l.s(S) --> l.t[T] --> l.g{G} --> l.e(E)`, 'l.t')).toBe('task');
    expect(typeOf(`${base}l.s(S) --> l.t[T] --> l.g{G} --> l.e(E)`, 'l.g')).toBe('exclusiveGateway');
  });
});

describe('resolver — IR shape', () => {
  it('assigns stable flow ids f1..fn in order', () => {
    const r = ir(`${base}l.s(S) --> l.t[T] --> l.e(E)`);
    expect(r.flows.map((f) => f.id)).toEqual(['f1', 'f2']);
  });
  it('node ids are owner.id', () => {
    const r = ir(`${base}l.s(S) --> l.e(E)`);
    expect(r.nodes.map((n) => n.id)).toEqual(['l.s', 'l.e']);
  });
  it('flattens lanes with poolId', () => {
    const r = ir('flow LR\npool o "O"\n  lane a "A"\n  lane b "B"\na.s(S) --> b.e(E)');
    expect(r.lanes).toEqual([
      { id: 'a', title: 'A', poolId: 'o' },
      { id: 'b', title: 'B', poolId: 'o' },
    ]);
  });
});

describe('validate', () => {
  const A = (src: string) => {
    const a = parse(tokenize(src));
    return validate(resolve(a), a);
  };

  it('passes a valid process', () => {
    expect(A(`${base}l.s(S) --> l.t[T] --> l.e(E)`)).toEqual([]);
  });

  it('1. unknown owner', () => {
    const errs = A(`${base}l.s(S) --> nope.t[T]`);
    expect(errs.some((e) => /unknown/.test(e.message))).toBe(true);
  });

  it('2. shaped node referencing a blackbox pool', () => {
    const errs = A('flow LR\npool o "O"\n  lane l "L"\npool x "X" :blackbox\nl.s(S) -.-> x.t[T]');
    expect(errs.some((e) => /blackbox/.test(e.message))).toBe(true);
  });

  it('4. dangling reference is impossible (parser registers all); seq into blackbox flagged', () => {
    const errs = A('flow LR\npool o "O"\n  lane l "L"\npool x "X" :blackbox\nl.s(S) --> x.n');
    expect(errs.some((e) => /blackbox/.test(e.message))).toBe(true);
  });

  it('6. sequence flow touching blackbox node', () => {
    const errs = A('flow LR\npool o "O"\n  lane l "L"\npool x "X" :blackbox\nl.a(S) --> x.n');
    expect(errs.some((e) => /sequence/.test(e.message))).toBe(true);
  });

  it('8. gateway branch without label (warning) is reported', () => {
    const errs = A(`${base}l.s(S) --> l.g{G}\nl.g --> l.a[A]\nl.g --> l.b[B]`);
    expect(errs.some((e) => /gateway branch/.test(e.message))).toBe(true);
  });

  it('gateway branches with labels produce no branch warning', () => {
    const errs = A(`${base}l.s(S) --> l.g{G}\nl.g -->|x| l.a[A]\nl.g -->|y| l.b[B]`);
    expect(errs.some((e) => /gateway branch/.test(e.message))).toBe(false);
  });

  it('errors carry a line number', () => {
    const errs = A(`${base}l.s(S) --> nope.t[T]`);
    for (const e of errs) expect(typeof e.line).toBe('number');
  });
});
