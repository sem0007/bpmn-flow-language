// Node sizing — see spec/05-sizing.md. Deterministic, no canvas/DOM.

import type { NodeType } from '../ir/model';
import { config } from './config';

/**
 * Greedy line wrapping: pack words into a line while the length ≤ maxChars; a
 * long word may overflow (we don't break words in the MVP).
 * Returns an array of lines (≥1).
 */
export function wrapText(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (cur === '') {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur = `${cur} ${w}`;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  lines.push(cur);
  return lines;
}

/**
 * Wrapping BY WIDTH (px) rather than by character count: pack words into a line
 * while the estimated width (`len * charW`) ≤ `maxW`; a long single word may
 * overflow (we don't break words). Used for LABELS (edges + external shape
 * labels), which bpmn-js wraps at ~90px in a smaller font, so that short labels
 * stay on a single line. Pure and deterministic.
 */
export function wrapTextWidth(text: string, maxW: number, charW: number): string[] {
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (cur === '') {
      cur = w;
    } else if ((cur.length + 1 + w.length) * charW <= maxW) {
      cur = `${cur} ${w}`;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  lines.push(cur);
  return lines;
}

/** Node size from its text and type. Pure and deterministic. */
export function measureNode(
  text: string | undefined,
  type: NodeType,
): { w: number; h: number } {
  switch (type) {
    case 'startEvent':
    case 'intermediateThrowEvent':
    case 'endEvent':
    case 'terminateEndEvent':
      return { w: config.EVENT_SIZE, h: config.EVENT_SIZE };
    case 'exclusiveGateway':
      return { w: config.GATEWAY_SIZE, h: config.GATEWAY_SIZE };
    case 'blackbox':
      // No figure; should not be called, but return zero defensively.
      return { w: 0, h: 0 };
    case 'task': {
      // Match bpmn-js: a long task name is WRAPPED to a sane width (multi-line),
      // growing the HEIGHT for extra lines rather than an ever-wider single line.
      // Width = longest wrapped line + padding (clamped to TASK_MIN_W); height =
      // base NODE_H, plus one LABEL_H per extra line. Conservative (box >= render).
      const lines = wrapText(text ?? '', config.TASK_WRAP_CHARS);
      const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
      const w = Math.max(config.TASK_MIN_W, longest * config.CHAR_W + 2 * config.PAD_X);
      const h = config.NODE_H + Math.max(0, lines.length - 1) * config.LABEL_H;
      return { w, h };
    }
  }
}
