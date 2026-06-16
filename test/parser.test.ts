import { describe, expect, it } from 'vitest';
import { tokenize } from '../src/bfl/lexer';
import { parse } from '../src/bfl/parser';

const ast = (src: string) => parse(tokenize(src));

const lineOfThrow = (fn: () => unknown): number | undefined => {
  try {
    fn();
  } catch (e) {
    return (e as { line?: number }).line;
  }
  return undefined;
};

describe('parser', () => {
  it('defaults dir to LR without a header', () => {
    expect(ast('pool o "X"').header.dir).toBe('LR');
  });

  it('reads header direction', () => {
    expect(ast('flow LR\n').header.dir).toBe('LR');
  });

  it('builds pools with lanes in order', () => {
    const a = ast('pool o "Org"\n  lane a "A"\n  lane b "B"\npool x "X" :blackbox');
    expect(a.pools).toHaveLength(2);
    expect(a.pools[0]!.lanes.map((l) => l.id)).toEqual(['a', 'b']);
    expect(a.pools[1]!.blackbox).toBe(true);
    expect(a.pools[1]!.lanes).toEqual([]);
  });

  it('expands a chain A-->B-->C into edges', () => {
    const a = ast('l.a(S) --> l.b[T] --> l.c(E)');
    expect(a.edges.map((e) => `${e.from}->${e.to}`)).toEqual(['l.a->l.b', 'l.b->l.c']);
  });

  it('registers nodes by first appearance only', () => {
    const a = ast('l.a(S) --> l.b{G}\nl.b -->|yes| l.c[T]');
    // l.b appears twice but registered once
    expect(a.nodes.filter((n) => n.id === 'b')).toHaveLength(1);
    expect(a.nodes.map((n) => `${n.ownerId}.${n.id}`)).toEqual(['l.a', 'l.b', 'l.c']);
  });

  it('captures labels and terminate modifier', () => {
    const a = ast('l.g{G} -->|no| l.r(R):terminate');
    expect(a.edges[0]!.label).toBe('no');
    expect(a.nodes.find((n) => n.id === 'r')!.modifier).toBe('terminate');
  });

  it('classifies arrow kinds', () => {
    const a = ast('l.a[T] -.->|msg| ext.n');
    expect(a.edges[0]!.kind).toBe('msg');
  });

  it('treats a bare back-reference as reference, not a shape conflict', () => {
    const a = ast('l.a(S) --> l.g{G}\nl.g -->|yes| l.b[T]');
    expect(a.nodes.find((n) => n.id === 'g')!.shape).toBe('gateway');
  });

  it('is deterministic', () => {
    const src = 'flow LR\npool o "X"\n  lane l "L"\nl.a(S) --> l.b[T] --> l.c(E)';
    expect(JSON.stringify(ast(src))).toBe(JSON.stringify(ast(src)));
  });

  describe('errors with line numbers', () => {
    it('arrow without target', () => {
      expect(lineOfThrow(() => ast('l.a(S) -->\n'))).toBe(1);
    });
    it('lane outside a pool', () => {
      expect(lineOfThrow(() => ast('  lane a "A"'))).toBe(1);
    });
    it('lane inside a blackbox pool', () => {
      expect(lineOfThrow(() => ast('pool x "X" :blackbox\n  lane a "A"'))).toBe(2);
    });
    it('shape conflict between two shaped mentions', () => {
      expect(lineOfThrow(() => ast('l.a[T] --> l.b(E)\nl.a(E) --> l.c(E)'))).toBe(2);
    });
  });
});
