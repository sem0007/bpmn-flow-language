import { describe, expect, it } from 'vitest';
import { tokenize } from '../src/bfl/lexer';

describe('lexer', () => {
  it('tokenizes the header', () => {
    const t = tokenize('flow LR\n');
    expect(t.map((x) => x.kind)).toEqual(['KW_FLOW', 'DIR', 'NEWLINE', 'EOF']);
    expect((t[1] as { value: string }).value).toBe('LR');
  });

  it('tokenizes a pool with blackbox modifier', () => {
    const t = tokenize('pool sk "Audit" :blackbox\n');
    expect(t.map((x) => x.kind)).toEqual(['KW_POOL', 'IDENT', 'STRING', 'MOD', 'NEWLINE', 'EOF']);
    expect((t[3] as { value: string }).value).toBe('blackbox');
  });

  it('parses each node shape', () => {
    const task = tokenize('a.t[Text]\n')[0] as {
      kind: string;
      owner: string;
      id: string;
      shape: string;
      text: string;
    };
    expect(task).toMatchObject({ kind: 'NODE', owner: 'a', id: 't', shape: '[', text: 'Text' });
    const ev = tokenize('a.e(Done)\n')[0] as { shape: string; text: string };
    expect(ev).toMatchObject({ shape: '(', text: 'Done' });
    const gw = tokenize('a.g{Question?}\n')[0] as { shape: string; text: string };
    expect(gw).toMatchObject({ shape: '{', text: 'Question?' });
    const bb = tokenize('sk.osv\n')[0] as { shape: string; text?: string };
    expect(bb.shape).toBe('bb');
    expect(bb.text).toBeUndefined();
  });

  it('distinguishes -.-> before -->', () => {
    expect(tokenize('a.x --> b.y')[1]!.kind).toBe('ARROW_SEQ');
    expect(tokenize('a.x -.-> b.y')[1]!.kind).toBe('ARROW_MSG');
  });

  it('reads labels between arrow and target', () => {
    const t = tokenize('a.x -->|yes| b.y');
    expect(t.map((x) => x.kind)).toContain('LABEL');
    const lab = t.find((x) => x.kind === 'LABEL') as { value: string };
    expect(lab.value).toBe('yes');
  });

  it('ignores comments', () => {
    const t = tokenize('# comment\n// also\nflow LR');
    expect(t.map((x) => x.kind)).toEqual(['NEWLINE', 'NEWLINE', 'KW_FLOW', 'DIR', 'EOF']);
  });

  it('ends with exactly one EOF', () => {
    const t = tokenize('flow LR\n');
    expect(t.filter((x) => x.kind === 'EOF')).toHaveLength(1);
    expect(t[t.length - 1]!.kind).toBe('EOF');
  });

  it('every token carries a line', () => {
    for (const tok of tokenize('flow LR\npool o "X"\no.a[T] --> o.b(E)')) {
      expect(typeof tok.line).toBe('number');
    }
  });

  it('is deterministic', () => {
    const src = 'flow LR\npool o "X"\n  lane l "L"\nl.a(S) --> l.b[T] --> l.c(E)';
    expect(JSON.stringify(tokenize(src))).toBe(JSON.stringify(tokenize(src)));
  });

  describe('errors with line numbers', () => {
    const lineOfThrow = (fn: () => unknown): number | undefined => {
      try {
        fn();
      } catch (e) {
        return (e as { line?: number }).line;
      }
      return undefined;
    };
    it('unclosed string', () => {
      expect(lineOfThrow(() => tokenize('pool o "X'))).toBe(1);
    });
    it('unclosed bracket', () => {
      expect(lineOfThrow(() => tokenize('a.t[Text'))).toBe(1);
    });
    it('unclosed bracket reports its line', () => {
      expect(lineOfThrow(() => tokenize('flow LR\npool o "X"\na.t[Text'))).toBe(3);
    });
    it('unclosed label', () => {
      expect(lineOfThrow(() => tokenize('a.x -->|yes b.y'))).toBe(1);
    });
    it('unknown arrow form', () => {
      expect(() => tokenize('a.x -. b.y')).toThrow();
    });
    it('unknown modifier', () => {
      expect(lineOfThrow(() => tokenize('a.x(E):bogus'))).toBe(1);
    });
    it('unexpected character', () => {
      expect(lineOfThrow(() => tokenize('@'))).toBe(1);
    });
  });
});
