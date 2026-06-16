# 02 — Lexer (`src/bfl/lexer.ts`)

## Purpose

Split the source `.bfl` text into a flat list of tokens with positions. The lexer does not build structure (that's the parser) — but it recognizes node constructs `owner.id(text)` whole, into a single `NODE` token (see [`01-contracts.md`](01-contracts.md) § Token).

- **Input:** `src: string`
- **Output:** `Token[]` (the last is `EOF`)
- **Errors:** `BflError` (thrown) with a line number.

## Lexeme grammar (intro §5)

Line-by-line processing. Within a line:

| Construct              | Example             | Token(s)                                        |
|------------------------|---------------------|-------------------------------------------------|
| Header                 | `flow LR`           | `KW_FLOW`, `DIR`                                |
| Comment                | `# text` or `// `   | skipped to end of line                          |
| Pool                   | `pool org "Org"`    | `KW_POOL`, `IDENT`, `STRING`                    |
| Blackbox pool          | `pool sk ".." :blackbox` | … , `MOD(blackbox)`                         |
| Lane                   | `  lane pto "Eng"`  | `KW_LANE`, `IDENT`, `STRING`                    |
| Task node              | `pto.rd[Text]`      | `NODE{owner:'pto',id:'rd',shape:'[',text}`      |
| Event node             | `t.start(Text)`     | `NODE{shape:'('}`                               |
| Terminate event node   | `t.x(Text):terminate` | `NODE{shape:'('}`, `MOD(terminate)`          |
| Gateway node           | `t.g{Text?}`        | `NODE{shape:'{'}`                               |
| Blackbox node          | `sk.osv`            | `NODE{shape:'bb', text:undefined}`              |
| Sequence flow          | `-->`               | `ARROW_SEQ`                                     |
| Message flow           | `-.->`              | `ARROW_MSG`                                     |
| Edge label             | `\|public tender\|` | `LABEL{value:'public tender'}`                  |
| End of line            | `\n`                | `NEWLINE`                                       |
| End of file            | —                   | `EOF`                                           |

Notes:
- Lane indentation (`  lane`) is cosmetic; the lexer ignores it (nesting is determined by the parser from order).
- `STRING` — in double quotes; `value` without quotes.
- Text inside `()[]{}` is taken verbatim up to the closing bracket (may contain spaces, non-ASCII, `?`). Quotes inside are not required.

## Functions

```ts
/** Main: the whole source → tokens. */
function tokenize(src: string): Token[]
```

Internal helpers (single pass, a character cursor `i` + current `line`/`col`):

```ts
/** Identifier [A-Za-z_][A-Za-z0-9_]* — keywords and ids of pools/lanes. */
function scanIdent(): string

/** String literal in "…". BflError on an unterminated quote. */
function scanString(): string

/**
 * Node: owner '.' id [shape]. The shape is one of ( ) [ ] { } with text inside,
 * or absent (shape='bb'). Error on an unterminated bracket.
 * Returns a ready NodeToken.
 */
function scanNode(): NodeToken

/** Arrow: "-->" → ARROW_SEQ, "-.->" → ARROW_MSG. Error on an unknown shape "-.." */
function scanArrow(): SimpleToken

/** Label |…| between the arrow and the target. Error on an unterminated '|'. */
function scanLabel(): string

/** Modifier ":terminate" | ":blackbox". Error on an unknown modifier. */
function scanMod(): SimpleToken
```

## Edge cases and errors

- Unterminated quote / bracket / `|` → `BflError` with the current line.
- An unknown character outside the known constructs → `BflError` ("unexpected character 'X'").
- `-.->` must be recognized **before** `-->` (the longer/more specific form). Precisely: on `-` look ahead — `-.->` or `-->`.
- An empty line / comment-only line → `NEWLINE` (or skip), with no content tokens.
- `owner.id` without a shape and not in a blackbox context — lexically valid as `shape='bb'`; the semantic check (is it really a blackbox pool?) is done by the resolver.

## Invariants

- Every token carries `line` (and `col`, except `EOF`).
- The token stream ends with exactly one `EOF`.
- Determinism: one `src` → an identical `Token[]`.

## Open questions

- `TODO`: whether to allow a quoted label `|"many words"|` or only an unquoted one up to `|`. By default — up to the closing `|`, quotes not required.
