// Headless pipeline orchestration — see spec/00-overview.md.
// Pure, no DOM, no bpmn-js: tokenize → parse → resolve → validate → layout → emit.
// Shared by the browser app (src/main.ts) and the MCP server (mcp/server.ts).

import { tokenize } from './bfl/lexer';
import { parse } from './bfl/parser';
import { resolve, validate } from './ir/model';
import { layout, type LayoutOptions } from './layout/layout';
import { emit } from './bpmn/emit';
import type { BflError } from './types';

export type { LayoutOptions };

/** Result of a full pipeline run. `xml` present iff there were no errors. */
export interface PipelineResult {
  xml?: string;
  errors: BflError[];
}

/** Narrow an unknown thrown value to a BflError (has numeric `line`). */
export function asBflError(e: unknown): BflError {
  if (e && typeof e === 'object' && 'line' in e && 'message' in e) {
    const { line, message } = e as { line: unknown; message: unknown };
    if (typeof line === 'number' && typeof message === 'string') {
      return { line, message };
    }
  }
  const message = e instanceof Error ? e.message : String(e);
  return { line: 0, message };
}

/**
 * Validate only: BFL text → list of errors (empty = valid). Stops at the
 * `validate` stage (no layout/emit) — the fast path for syntax checking.
 * lexer/parser throw BflError on the first error; validate collects all of them.
 */
export function validateBfl(src: string): { ok: boolean; errors: BflError[] } {
  let ir;
  try {
    const tokens = tokenize(src);
    const ast = parse(tokens);
    ir = resolve(ast);
  } catch (e) {
    return { ok: false, errors: [asBflError(e)] };
  }
  const errors = validate(ir);
  return { ok: errors.length === 0, errors };
}

/**
 * Full pipeline: BFL text → XML (+ errors). Pure, no DOM.
 * tokenize → parse → resolve → validate → layout → emit.
 * lexer/parser throw BflError; validate returns BflError[].
 * Any error → no xml, errors non-empty.
 */
export async function runPipeline(src: string, opts: LayoutOptions = {}): Promise<PipelineResult> {
  let ir;
  try {
    const tokens = tokenize(src);
    const ast = parse(tokens);
    ir = resolve(ast);
  } catch (e) {
    return { errors: [asBflError(e)] };
  }

  const errors = validate(ir);
  if (errors.length > 0) return { errors };

  try {
    const geom = layout(ir, opts);
    const xml = await emit(ir, geom);
    return { xml, errors: [] };
  } catch (e) {
    return { errors: [asBflError(e)] };
  }
}
