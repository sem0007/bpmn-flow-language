// Shared base contracts — see spec/01-contracts.md § General.
// Single source of truth for cross-stage primitives.

/** Flow direction. The MVP implements only 'LR'. */
export type Dir = 'LR' | 'TD';

/** Source position (1-based). col is omitted for some tokens, line is always present. */
export interface Pos {
  line: number;
  col?: number;
}

/** Unified error format. line is required for user-facing messages. */
export interface BflError {
  message: string;
  line: number;
}
