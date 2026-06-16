// BFL lexer — see spec/02-lexer.md.
// src:string → Token[] (last is EOF). Throws BflError{message,line}.

import type { BflError } from '../types';
import type { NodeToken, Shape, SimpleToken, Token } from './ast';

function err(message: string, line: number): BflError {
  return { message, line };
}

const CLOSING: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const SHAPE_OF: Record<string, Shape> = { '(': '(', '[': '[', '{': '{' };

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}
function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

/** Main: full source → tokens. */
export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let col = 1;

  const peek = (o = 0): string => src[i + o] ?? '';
  const advance = (): string => {
    const ch = src[i++] ?? '';
    if (ch === '\n') {
      line++;
      col = 1;
    } else {
      col++;
    }
    return ch;
  };

  const simple = (kind: SimpleToken['kind'], value: string, c: number): void => {
    tokens.push({ kind, value, line, col: c });
  };

  /** Identifier [A-Za-z_][A-Za-z0-9_]*. */
  const scanIdent = (): string => {
    let s = '';
    while (i < src.length && isIdentPart(peek())) s += advance();
    return s;
  };

  /** String literal in "…". */
  const scanString = (startLine: number): string => {
    advance(); // opening "
    let s = '';
    while (i < src.length && peek() !== '"' && peek() !== '\n') s += advance();
    if (peek() !== '"') throw err('unclosed string quote', startLine);
    advance(); // closing "
    return s;
  };

  /** Text inside brackets up to the closing one. */
  const scanBracketText = (open: string, startLine: number): string => {
    const close = CLOSING[open];
    advance(); // opening bracket
    let s = '';
    while (i < src.length && peek() !== close && peek() !== '\n') s += advance();
    if (peek() !== close) throw err(`unclosed bracket '${open}'`, startLine);
    advance(); // closing bracket
    return s;
  };

  /** Node: owner '.' id [shape]. */
  const scanNode = (): NodeToken => {
    const startLine = line;
    const startCol = col;
    const owner = scanIdent();
    if (peek() !== '.') throw err(`expected '.' after '${owner}'`, startLine);
    advance(); // .
    if (!isIdentStart(peek())) throw err(`expected a node id after '${owner}.'`, startLine);
    const id = scanIdent();
    const open = peek();
    if (open === '(' || open === '[' || open === '{') {
      const text = scanBracketText(open, startLine);
      return { kind: 'NODE', owner, id, shape: SHAPE_OF[open], text, line: startLine, col: startCol };
    }
    return { kind: 'NODE', owner, id, shape: 'bb', line: startLine, col: startCol };
  };

  /** Arrow: "-->" → ARROW_SEQ, "-.->" → ARROW_MSG. */
  const scanArrow = (): SimpleToken => {
    const startCol = col;
    const startLine = line;
    if (peek(1) === '.' && peek(2) === '-' && peek(3) === '>') {
      advance(); advance(); advance(); advance();
      return { kind: 'ARROW_MSG', value: '-.->', line: startLine, col: startCol };
    }
    if (peek(1) === '-' && peek(2) === '>') {
      advance(); advance(); advance();
      return { kind: 'ARROW_SEQ', value: '-->', line: startLine, col: startCol };
    }
    throw err("unknown arrow form (expected '-->' or '-.->')", startLine);
  };

  /** Label |…| between an arrow and its target. */
  const scanLabel = (): string => {
    const startLine = line;
    advance(); // opening |
    let s = '';
    while (i < src.length && peek() !== '|' && peek() !== '\n') s += advance();
    if (peek() !== '|') throw err("unclosed label '|'", startLine);
    advance(); // closing |
    return s.trim();
  };

  /** Modifier ":terminate" | ":blackbox". */
  const scanMod = (): SimpleToken => {
    const startLine = line;
    const startCol = col;
    advance(); // :
    const word = scanIdent();
    if (word !== 'terminate' && word !== 'blackbox') {
      throw err(`unknown modifier ':${word}'`, startLine);
    }
    return { kind: 'MOD', value: word, line: startLine, col: startCol };
  };

  while (i < src.length) {
    const ch = peek();

    if (ch === '\n') {
      const c = col;
      advance();
      simple('NEWLINE', '', c);
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      advance();
      continue;
    }
    if (ch === '#' || (ch === '/' && peek(1) === '/')) {
      while (i < src.length && peek() !== '\n') advance();
      continue;
    }
    if (ch === '"') {
      const c = col;
      const value = scanString(line);
      simple('STRING', value, c);
      continue;
    }
    if (ch === '|') {
      const c = col;
      const value = scanLabel();
      simple('LABEL', value, c);
      continue;
    }
    if (ch === ':') {
      tokens.push(scanMod());
      continue;
    }
    if (ch === '-') {
      tokens.push(scanArrow());
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i;
      while (j < src.length && isIdentPart(src[j] ?? '')) j++;
      if ((src[j] ?? '') === '.') {
        tokens.push(scanNode());
        continue;
      }
      const c = col;
      const word = scanIdent();
      if (word === 'flow') {
        simple('KW_FLOW', word, c);
      } else if (word === 'pool') {
        simple('KW_POOL', word, c);
      } else if (word === 'lane') {
        simple('KW_LANE', word, c);
      } else if (word === 'LR' || word === 'TD') {
        const prev = tokens[tokens.length - 1];
        if (prev && prev.kind === 'KW_FLOW') {
          simple('DIR', word, c);
        } else {
          simple('IDENT', word, c);
        }
      } else {
        simple('IDENT', word, c);
      }
      continue;
    }

    throw err(`unexpected character '${ch}'`, line);
  }

  tokens.push({ kind: 'EOF', value: '', line, col });
  return tokens;
}
