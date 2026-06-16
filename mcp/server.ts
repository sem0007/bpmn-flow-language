#!/usr/bin/env bun
// MCP server for BFL — see README "MCP server".
// Wraps the headless pipeline (src/pipeline.ts) over stdio. Tools:
//   validate     — check BFL, return errors + syntax advice
//   syntax_help  — return the BFL cheat-sheet
//   emit         — BFL → BPMN 2.0 XML
//   view         — render BFL in the real bpmn-js app and open it in the browser
// No business logic here: it only wires existing pure functions to MCP.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateBfl, runPipeline } from '../src/pipeline';
import { adviseFor, CHEATSHEET } from './advice';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VIEW_PORT = 5174;
const VIEW_INPUT = join(REPO_ROOT, 'mcp', 'view-input.bfl');

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });

// ---- validate -----------------------------------------------------------

function validateReport(bfl: string): string {
  const { ok, errors } = validateBfl(bfl);
  if (ok) {
    return 'OK — valid BFL. No syntax or semantic errors.';
  }
  const lines = ['INVALID — errors:'];
  for (const e of errors) {
    lines.push(`  ${e.line > 0 ? `line ${e.line}: ` : ''}${e.message}`);
  }
  const advice = adviseFor(errors);
  if (advice.length > 0) {
    lines.push('', 'Advice:');
    for (const a of advice) lines.push(`  • ${a}`);
  }
  return lines.join('\n');
}

// ---- view: manage a single dev server, open the browser ------------------

let viteProc: ChildProcess | undefined;

/** True once the dev server answers on VIEW_PORT. */
async function serverUp(): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${VIEW_PORT}/`, { signal: AbortSignal.timeout(800) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Lazily start Vite (strict port) and wait until it serves. Reuses a live one. */
async function ensureServer(): Promise<void> {
  if (await serverUp()) return;
  if (!viteProc || viteProc.exitCode !== null) {
    viteProc = spawn('bun', ['x', 'vite', '--port', String(VIEW_PORT), '--strictPort'], {
      cwd: REPO_ROOT,
      stdio: 'ignore',
      detached: false,
    });
    viteProc.on('exit', () => {
      viteProc = undefined;
    });
  }
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await serverUp()) return;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('Vite dev server did not become ready within 30s');
}

/** Open a URL in the default browser (macOS / Linux / Windows). */
function openBrowser(url: string): void {
  const cmd =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  const child = spawn(cmd, [url], { stdio: 'ignore', detached: true, shell: process.platform === 'win32' });
  child.unref();
}

async function view(bfl: string): Promise<string> {
  // Validate first so we never open a blank/broken diagram silently.
  const report = validateReport(bfl);
  await mkdir(dirname(VIEW_INPUT), { recursive: true });
  await writeFile(VIEW_INPUT, bfl, 'utf8');
  await ensureServer();
  const url = `http://localhost:${VIEW_PORT}/?mcp=view`;
  openBrowser(url);
  return `${report}\n\nOpened ${url} in the browser (interactive bpmn-js).`;
}

// ---- server -------------------------------------------------------------

const server = new McpServer({ name: 'bpmn-bfl', version: '0.1.0' });

server.registerTool(
  'validate',
  {
    title: 'Validate BFL',
    description:
      'Validate BFL text (BPMN Flow Language). Returns errors with line numbers and concrete syntax advice. Use before view/emit.',
    inputSchema: { bfl: z.string().describe('BFL source text') },
  },
  async ({ bfl }) => text(validateReport(bfl)),
);

server.registerTool(
  'syntax_help',
  {
    title: 'BFL syntax help',
    description: 'Return the BFL grammar cheat-sheet: node shapes, flows, labels, loops/skips.',
    inputSchema: {},
  },
  async () => text(CHEATSHEET),
);

server.registerTool(
  'emit',
  {
    title: 'Emit BPMN 2.0 XML',
    description: 'Compile BFL to BPMN 2.0 XML. On errors, returns the error list instead.',
    inputSchema: { bfl: z.string().describe('BFL source text') },
  },
  async ({ bfl }) => {
    const result = await runPipeline(bfl);
    if (result.xml) return text(result.xml);
    return text(validateReport(bfl));
  },
);

server.registerTool(
  'view',
  {
    title: 'View BFL diagram',
    description:
      'Render the BFL as an interactive BPMN diagram (bpmn-js) and open it in the browser. Starts the dev server on first use.',
    inputSchema: { bfl: z.string().describe('BFL source text') },
  },
  async ({ bfl }) => text(await view(bfl)),
);

function shutdown(): void {
  if (viteProc && viteProc.exitCode === null) viteProc.kill();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await server.connect(new StdioServerTransport());
