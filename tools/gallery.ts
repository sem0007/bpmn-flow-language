// Visual gallery: render every examples/cases/*.bfl (+ sandbox) to a debug SVG
// and assemble a single contact-sheet gallery.html. Headless, no browser. Each
// tile is labelled with the condition family it exercises (see spec/13-conditions).
//
//   bun tools/gallery.ts
//
// Output: gallery.html in the repo root (gitignored). Not part of the build.

import { tokenize } from '../src/bfl/lexer';
import { parse } from '../src/bfl/parser';
import { resolve, validate } from '../src/ir/model';
import { layout } from '../src/layout/layout';
import { renderSvg } from '../src/render/svg';
import { Glob } from 'bun';

// condition label per fixture (from spec/13-conditions §Fixture coverage)
const COND: Record<string, string> = {
  '01-linear': 'A1 same-row forward',
  '02-branch': 'A2/B1/B2 branch + converge',
  '03-branch-multi': 'A4/B1 multi-branch fan',
  '04-loop-same-lane': 'C1/C2/C4 loop',
  '05-loop-down': 'C1 loop down',
  '06-loop-up': 'C1 loop up',
  '07-skip': 'D1 same-lane skip',
  '08-nested-loops': 'C2/C5 nested loops',
  '09-message': 'E1/E2 message flow',
  '10-terminate': 'A2 terminate',
  '11-converge-both-sides': 'B4 converge up+down',
  '12-loop-and-skip-same-lane': 'B5/D2 loop+skip',
  '13-nested-loop-deep': 'C5 deep loop stack',
  '14-opposite-bands': 'C6 opposite-side loops',
  '15-msg-crosses-seq': 'E3 msg × seq',
  '16-forward-crosses-loop': 'C7/G3 forward × loop',
  '17-self-label': 'F4 self-label',
  '18-long-label-narrow-gap': 'F5 long label / narrow gap',
  '19-long-edge-multilane': 'G1 long edge multi-lane',
  '20-skip-stack': 'D2 skip stack',
  sandbox: 'ALL (stress)',
};

const files: string[] = [];
for await (const f of new Glob('examples/cases/*.bfl').scan('.')) files.push(f);
files.sort();
files.push('examples/sandbox.bfl');

const tiles: string[] = [];
for (const path of files) {
  const name = path.split('/').pop()!.replace('.bfl', '');
  try {
    const ir = resolve(parse(tokenize(await Bun.file(path).text())));
    const errs = validate(ir, parse(tokenize(await Bun.file(path).text())));
    if (errs.length) {
      tiles.push(tile(name, COND[name] ?? '', `<pre class="err">VALIDATION:\n${errs.map((e) => `  line ${e.line}: ${e.message}`).join('\n')}</pre>`));
      continue;
    }
    const geom = layout(ir);
    const svg = renderSvg(ir, geom, { debug: true });
    tiles.push(tile(name, COND[name] ?? '', svg));
  } catch (e) {
    tiles.push(tile(name, COND[name] ?? '', `<pre class="err">ERROR: ${String(e)}</pre>`));
  }
}

function tile(name: string, cond: string, body: string): string {
  return `<figure class="tile">
  <figcaption><b>${name}</b> — <span class="cond">${cond}</span></figcaption>
  <div class="frame">${body}</div>
</figure>`;
}

const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<title>BFL — condition gallery</title>
<style>
  body { font: 13px/1.4 system-ui, sans-serif; margin: 16px; background:#f6f7f9; color:#222; }
  h1 { font-size: 18px; }
  .grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(420px,1fr)); gap:16px; }
  .tile { margin:0; background:#fff; border:1px solid #dde; border-radius:8px; padding:8px; overflow:hidden; }
  figcaption { margin-bottom:6px; }
  .cond { color:#06c; }
  .frame { overflow:auto; max-height:360px; border:1px solid #eee; background:#fafbfc; }
  .frame svg { width:100%; height:auto; }
  .err { color:#b00; white-space:pre-wrap; }
</style></head>
<body>
<h1>BFL — layout condition gallery (debug overlay)</h1>
<p>Renders all <code>examples/cases/*.bfl</code> + sandbox through the shared pipeline. The tile caption is the condition family from <code>spec/13-conditions.md</code>.</p>
<div class="grid">
${tiles.join('\n')}
</div>
</body></html>`;

await Bun.write('gallery.html', html);
console.log(`wrote gallery.html — ${files.length} tiles`);
