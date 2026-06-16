import { describe, expect, it } from 'vitest';
import { measureNode, wrapText } from '../src/layout/sizing';
import { config } from '../src/layout/config';

describe('wrapText', () => {
  it('returns at least one line', () => {
    expect(wrapText('', 10)).toEqual(['']);
  });
  it('greedily packs words within maxChars', () => {
    expect(wrapText('one two three', 7)).toEqual(['one two', 'three']);
  });
  it('does not break a long word', () => {
    expect(wrapText('supercalifragilistic', 8)).toEqual(['supercalifragilistic']);
  });
  it('is deterministic', () => {
    expect(wrapText('a b c d e', 3)).toEqual(wrapText('a b c d e', 3));
  });
});

describe('measureNode', () => {
  it('fixed size for events', () => {
    expect(measureNode('Request', 'startEvent')).toEqual({
      w: config.EVENT_SIZE,
      h: config.EVENT_SIZE,
    });
    expect(measureNode('Done', 'endEvent')).toEqual({
      w: config.EVENT_SIZE,
      h: config.EVENT_SIZE,
    });
  });
  it('fixed size for gateways', () => {
    expect(measureNode('Approve?', 'exclusiveGateway')).toEqual({
      w: config.GATEWAY_SIZE,
      h: config.GATEWAY_SIZE,
    });
  });
  it('task: short name keeps base size; long name wraps (taller, wider)', () => {
    const small = measureNode('A', 'task');
    expect(small.w).toBe(config.TASK_MIN_W);
    expect(small.h).toBe(config.NODE_H);
    // bpmn-js wraps a long name to multiple lines → our box grows in HEIGHT
    // (one LABEL_H per extra line) and in width, never an ever-wider single line.
    const big = measureNode('a very long task name goes right here', 'task');
    expect(big.h).toBeGreaterThan(small.h); // wraps → grows taller
    expect(big.w).toBeGreaterThan(small.w); // wider than the minimum
  });
  it('is deterministic', () => {
    expect(measureNode('Do the work', 'task')).toEqual(measureNode('Do the work', 'task'));
  });
});
