// Dev preview: render a .bfl through the pipeline to an SVG + PNG so the layout
// can be inspected WITHOUT a browser. Uses the shared renderer (src/render/svg).
//
//   bun tools/preview.ts [file.bfl] [hStep] [vStep] [maxPx] [--debug]
//
// Default file: examples/sandbox.bfl. Pass --debug to overlay computed regions
// (columns, gaps, node bboxes, label boxes, waypoints). Outputs preview.svg +
// preview.png in the repo root (gitignored). Not part of the build.

import { tokenize } from '../src/bfl/lexer';
import { parse } from '../src/bfl/parser';
import { resolve, validate } from '../src/ir/model';
import { layout, type LayoutOptions } from '../src/layout/layout';
import { renderSvg } from '../src/render/svg';

const args = process.argv.slice(2);
const debug = args.includes('--debug');
const pos = args.filter((a) => !a.startsWith('--'));
const path = pos[0] ?? 'examples/sandbox.bfl';

const src = await Bun.file(path).text();
const ast = parse(tokenize(src));
const ir = resolve(ast);
const errs = validate(ir, ast);
if (errs.length) {
  console.error('VALIDATION ERRORS:');
  for (const e of errs) console.error(`  line ${e.line}: ${e.message}`);
  process.exit(1);
}

const opts: LayoutOptions = {};
const h = Number(pos[1]);
const v = Number(pos[2]);
if (Number.isFinite(h) && h > 0) opts.hStep = h;
if (Number.isFinite(v) && v > 0) opts.vStep = v;

const geom = layout(ir, opts);
const svg = renderSvg(ir, geom, { debug });
await Bun.write('preview.svg', svg);

// Rasterize via qlmanage (WebKit) — full SVG fidelity (polylines, markers, fonts).
// qlmanage pads to a square; crop back to the real content from the known scale.
const W = geom.canvas.w + 40;
const H = geom.canvas.h + 40;
const argPx = Number(pos[3]);
const S =
  Number.isFinite(argPx) && argPx > 0
    ? argPx
    : Math.min(3600, Math.max(1400, Math.round(Math.max(W, H) * 1.7)));
Bun.spawnSync(['rm', '-f', 'preview.png', 'preview.svg.png']);
const proc = Bun.spawnSync(['qlmanage', '-t', '-s', String(S), '-o', '.', 'preview.svg']);
if (proc.exitCode === 0) {
  const scale = S / Math.max(W, H);
  const cw = Math.round(W * scale);
  const ch = Math.round(H * scale);
  Bun.spawnSync(['magick', 'preview.svg.png', '-crop', `${cw}x${ch}+0+0`, '+repage', 'preview.png']);
  Bun.spawnSync(['rm', '-f', 'preview.svg.png']);
  console.log(`wrote preview.svg + preview.png (${cw}x${ch}${debug ? ', debug' : ''})`);
} else {
  console.log(`wrote preview.svg only (qlmanage failed): ${proc.stderr.toString()}`);
}
