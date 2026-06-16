// Geometry → SVG renderer, shared by the dev preview tool and the in-app debug
// overlay. Pure string building (browser-safe). With { debug: true } it also
// draws all computed regions — column containers, gaps, node bounding boxes,
// label boxes, edge waypoints — so layout issues are easy to see.

import type { IR, NodeType } from '../ir/model';
import type { Geometry, Bounds } from '../layout/types';
import { labelBounds, figLabelBox } from '../layout/routing';

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Shape only — the external label of figures is drawn from labelBounds. */
function nodeSvg(type: NodeType, b: Bounds, text: string): string {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  switch (type) {
    case 'task':
      return (
        `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="10" ry="10" fill="#fff" stroke="#333" stroke-width="2"/>` +
        `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" font-size="14" fill="#222">${esc(text)}</text>`
      );
    case 'exclusiveGateway':
      return (
        `<polygon points="${b.x},${cy} ${cx},${b.y} ${b.x + b.w},${cy} ${cx},${b.y + b.h}" fill="#fff" stroke="#333" stroke-width="2"/>` +
        `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" font-size="16" fill="#333">&#215;</text>`
      );
    case 'startEvent':
      return `<circle cx="${cx}" cy="${cy}" r="${b.w / 2}" fill="#fff" stroke="#333" stroke-width="1.5"/>`;
    case 'endEvent':
      return `<circle cx="${cx}" cy="${cy}" r="${b.w / 2}" fill="#fff" stroke="#333" stroke-width="3.5"/>`;
    case 'terminateEndEvent':
      return (
        `<circle cx="${cx}" cy="${cy}" r="${b.w / 2}" fill="#fff" stroke="#333" stroke-width="3.5"/>` +
        `<circle cx="${cx}" cy="${cy}" r="${b.w / 4}" fill="#333"/>`
      );
    case 'intermediateThrowEvent':
      return (
        `<circle cx="${cx}" cy="${cy}" r="${b.w / 2}" fill="#fff" stroke="#333" stroke-width="1.5"/>` +
        `<circle cx="${cx}" cy="${cy}" r="${b.w / 2 - 4}" fill="none" stroke="#333" stroke-width="1.5"/>`
      );
    default:
      return '';
  }
}

/** One live bpmn-js bound (diagram coords) — see viewer.getRenderedBounds. */
export interface RealBound {
  id: string;
  kind: 'shape' | 'label';
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Real bpmn-js bounds (solid, distinct colors): shapes magenta, labels teal. */
function realBounds(real: RealBound[]): string {
  const out: string[] = [];
  for (const r of real) {
    const color = r.kind === 'shape' ? '#d946ef' : '#0ea5e9';
    out.push(
      `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="none" stroke="${color}" stroke-width="1"/>`,
    );
    out.push(
      `<text x="${r.x}" y="${r.y + r.h + 9}" font-size="8" fill="${color}">${esc(r.id)}</text>`,
    );
  }
  return out.join('\n');
}

/** Debug REGIONS in diagram coordinates (no legend, no wrapping <g>). */
function debugRegions(ir: IR, geom: Geometry): string {
  const out: string[] = [];
  const main = geom.pools.find((p) => !p.blackbox)?.bounds;
  const top = main ? main.y : 0;
  const bot = main ? main.y + main.h : geom.canvas.h;

  // column containers (alternating tint) + gaps between them
  geom.cols.forEach((c, i) => {
    const fill = i % 2 === 0 ? '#3b82f6' : '#10b981';
    out.push(
      `<rect x="${c.x}" y="${top}" width="${c.w}" height="${bot - top}" fill="${fill}" fill-opacity="0.08" stroke="${fill}" stroke-opacity="0.5" stroke-dasharray="4 3"/>`,
    );
    out.push(
      `<text x="${c.x + 3}" y="${top + 12}" font-size="11" fill="${fill}">c${i} w=${Math.round(c.w)}</text>`,
    );
  });

  // inter-column gaps from geom.gaps: TEXT interval (amber) ▸ ARROW corridor
  // (violet) — where the merge verticals gather and where text is not allowed.
  for (const g of geom.gaps ?? []) {
    const tw = g.textRight - g.textLeft;
    if (tw > 0) {
      out.push(
        `<rect x="${g.textLeft}" y="${top}" width="${tw}" height="${bot - top}" fill="#f59e0b" fill-opacity="0.12"/>`,
      );
      out.push(
        `<text x="${g.center}" y="${bot - 6}" text-anchor="middle" font-size="9" fill="#b45309">text ${Math.round(tw)}</text>`,
      );
    }
    const aw = g.arrowRight - g.arrowLeft;
    out.push(
      `<rect x="${g.arrowLeft}" y="${top}" width="${aw}" height="${bot - top}" fill="#8b5cf6" fill-opacity="0.16" stroke="#7c3aed" stroke-opacity="0.4" stroke-dasharray="3 2"/>`,
    );
    out.push(
      `<text x="${g.arrowLeft + aw / 2}" y="${top + 24}" text-anchor="middle" font-size="9" fill="#6d28d9">→${Math.round(aw)}</text>`,
    );
  }

  // node id → text (for edge labels and for the text INSIDE a node)
  const nodeText = new Map(ir.nodes.map((n) => [n.id, n.text ?? '']));
  const short = (id: string): string => {
    const t = nodeText.get(id) || id;
    return t.length > 24 ? `${t.slice(0, 23)}…` : t;
  };

  // node bounding boxes + size + TEXT inside; figure external-label boxes
  for (const n of geom.nodes) {
    const b = n.bounds;
    out.push(
      `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="none" stroke="#dc2626" stroke-width="1" stroke-dasharray="3 2"/>`,
    );
    out.push(
      `<text x="${b.x}" y="${b.y - 2}" font-size="10" fill="#dc2626">${esc(n.id)} ${Math.round(b.w)}&#215;${Math.round(b.h)}</text>`,
    );
    // node text INSIDE its box (centered, truncated) — to identify the node
    const txt = nodeText.get(n.id);
    if (txt) {
      out.push(
        `<text x="${b.x + b.w / 2}" y="${b.y + b.h / 2 + 3}" text-anchor="middle" font-size="9" fill="#111">${esc(short(n.id))}</text>`,
      );
    }
    if (n.labelBounds) {
      const l = n.labelBounds;
      out.push(
        `<rect x="${l.x}" y="${l.y}" width="${l.w}" height="${l.h}" fill="none" stroke="#ea580c" stroke-width="1" stroke-dasharray="2 2"/>`,
      );
      out.push(
        `<text x="${l.x + l.w + 2}" y="${l.y + 9}" font-size="8" fill="#ea580c">${esc(n.id)}.lbl</text>`,
      );
    }
  }

  // label boxes + edge waypoints. Direction is shown by colour: SOURCE exit
  // (first wp) green, TARGET entry (last wp) red, bends violet. A text at the
  // start spells out id + source→target so each line is traceable.
  const flowOf = new Map(ir.flows.map((f) => [f.id, f]));
  for (const e of geom.edges) {
    const f = flowOf.get(e.id);
    e.waypoints.forEach((p, i) => {
      const isStart = i === 0;
      const isEnd = i === e.waypoints.length - 1;
      const col = isStart ? '#16a34a' : isEnd ? '#dc2626' : '#7c3aed';
      out.push(`<circle cx="${p.x}" cy="${p.y}" r="${isStart || isEnd ? 3.5 : 2}" fill="${col}"/>`);
    });
    if (f) {
      const s = e.waypoints[0]!;
      const kind = f.kind === 'msg' ? ' ✉' : '';
      out.push(
        `<text x="${s.x + 5}" y="${s.y - 4}" font-size="8" fill="#15803d">${esc(e.id)}: ${esc(short(f.source))} → ${esc(short(f.target))}${kind}</text>`,
      );
    }
    const lbl = f?.label;
    if (lbl && e.labelPos) {
      const lb = labelBounds(lbl, e.labelPos);
      out.push(
        `<rect x="${lb.x}" y="${lb.y}" width="${lb.w}" height="${lb.h}" fill="none" stroke="#ea580c" stroke-width="1" stroke-dasharray="2 2"/>`,
      );
      out.push(
        `<text x="${lb.x + lb.w + 2}" y="${lb.y + 9}" font-size="8" fill="#ea580c">${esc(e.id)}.lbl</text>`,
      );
    }
  }

  return out.join('\n');
}

/** Debug legend (drawn in SCREEN coordinates — fixed top-left corner). */
function debugLegend(): string {
  const out: string[] = ['<g font-family="monospace">'];
  const items: [string, string][] = [
    ['#3b82f6', 'columns'],
    ['#f59e0b', 'text interval'],
    ['#8b5cf6', 'arrow corridor'],
    ['#16a34a', 'edge start (source)'],
    ['#dc2626', 'edge end (target) / bbox'],
    ['#ea580c', 'label boxes'],
    ['#7c3aed', 'waypoints'],
    ['#d946ef', 'bpmn-js node'],
    ['#0ea5e9', 'bpmn-js label'],
  ];
  items.forEach(([c, t], i) => {
    const y = 14 + i * 16;
    out.push(`<rect x="6" y="${y - 9}" width="12" height="10" fill="${c}" fill-opacity="0.5" stroke="${c}"/>`);
    out.push(`<text x="22" y="${y}" font-size="11" fill="#333">${esc(t)}</text>`);
  });
  out.push('</g>');
  return out.join('\n');
}

/** Debug layer (diagram coords) — regions + legend, for the standalone preview. */
function debugLayer(ir: IR, geom: Geometry): string {
  return `<g font-family="monospace">\n${debugRegions(ir, geom)}\n</g>\n${debugLegend()}`;
}

export interface SvgOptions {
  debug?: boolean;
  /**
   * Transparent ANNOTATION overlay aligned over an external renderer (bpmn-js).
   * Regions are transformed by the host viewbox so they sit exactly on the real
   * diagram; the SVG fills `pxW`×`pxH` (the canvas in CSS pixels) and is
   * transparent + click-through. Diagram→screen: s = scale, (tx,ty) = −viewbox·s.
   */
  overlay?: {
    tx: number;
    ty: number;
    scale: number;
    pxW: number;
    pxH: number;
    /** bpmn-js's live ACTUAL bounds, drawn solid for comparison with our frames. */
    real?: RealBound[];
  };
}

/** Render Geometry to an SVG string. */
export function renderSvg(ir: IR, geom: Geometry, opts: SvgOptions = {}): string {
  // Transparent annotation overlay aligned over bpmn-js: only the debug regions,
  // transformed into screen space; legend stays fixed in the corner.
  if (opts.overlay) {
    const { tx, ty, scale, pxW, pxH, real } = opts.overlay;
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${pxW}" height="${pxH}" viewBox="0 0 ${pxW} ${pxH}" font-family="Arial, sans-serif" style="pointer-events:none">`,
      `<g transform="translate(${tx} ${ty}) scale(${scale})" font-family="monospace">`,
      debugRegions(ir, geom),
      real && real.length > 0 ? realBounds(real) : '',
      '</g>',
      debugLegend(),
      '</svg>',
    ].join('\n');
  }

  const W = geom.canvas.w + 40;
  const H = geom.canvas.h + 40;
  const typeOf = new Map(ir.nodes.map((n) => [n.id, n.type]));
  const textOf = new Map(ir.nodes.map((n) => [n.id, n.text ?? '']));
  const titleOf = new Map<string, string>();
  for (const p of ir.pools) titleOf.set(p.id, p.title);
  for (const l of ir.lanes) titleOf.set(l.id, l.title);

  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, sans-serif">`,
  );
  out.push(`<rect width="${W}" height="${H}" fill="#fafafa"/>`);
  out.push(
    `<defs><marker id="arr" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto"><path d="M0,0 L8,3 L0,6 Z" fill="#333"/></marker>` +
      `<marker id="arro" markerWidth="12" markerHeight="12" refX="9" refY="4" orient="auto"><path d="M0,0 L9,4 L0,8" fill="none" stroke="#333"/></marker></defs>`,
  );

  for (const p of geom.pools) {
    const b = p.bounds;
    out.push(
      `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="${p.blackbox ? '#f3f3f3' : 'none'}" stroke="#333" stroke-width="${p.blackbox ? 1.5 : 2}"/>`,
    );
    const ty = b.y + b.h / 2;
    out.push(
      `<text x="${b.x + 15}" y="${ty}" text-anchor="middle" font-size="13" fill="#333" transform="rotate(-90 ${b.x + 15} ${ty})">${esc(titleOf.get(p.id) ?? p.id)}</text>`,
    );
  }
  for (const l of geom.lanes) {
    const b = l.bounds;
    out.push(
      `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="none" stroke="#bbb" stroke-width="1"/>`,
    );
    const ty = b.y + b.h / 2;
    out.push(
      `<text x="${b.x + 15}" y="${ty}" text-anchor="middle" font-size="12" fill="#666" transform="rotate(-90 ${b.x + 15} ${ty})">${esc(titleOf.get(l.id) ?? l.id)}</text>`,
    );
  }

  const flowById = new Map(ir.flows.map((f) => [f.id, f]));
  for (const e of geom.edges) {
    const fl = flowById.get(e.id)!;
    const pts = e.waypoints.map((p) => `${p.x},${p.y}`).join(' ');
    const dash = fl.kind === 'msg' ? ' stroke-dasharray="6 4"' : '';
    const marker = fl.kind === 'msg' ? 'url(#arro)' : 'url(#arr)';
    out.push(
      `<polyline points="${pts}" fill="none" stroke="#333" stroke-width="1.5"${dash} marker-end="${marker}"/>`,
    );
    if (fl.label && e.labelPos) {
      out.push(
        `<text x="${e.labelPos.x}" y="${e.labelPos.y + 12}" font-size="12" fill="#444">${esc(fl.label)}</text>`,
      );
    }
  }

  for (const n of geom.nodes) {
    const t = typeOf.get(n.id);
    if (!t) continue;
    out.push(nodeSvg(t, n.bounds, textOf.get(n.id) ?? ''));
    // external label of a figure (event/gateway): wrapped lines, centered in its box
    if (n.labelBounds) {
      const lb = n.labelBounds;
      const lines = figLabelBox(textOf.get(n.id) ?? '').lines;
      lines.forEach((ln, i) => {
        out.push(
          `<text x="${lb.x + lb.w / 2}" y="${lb.y + 12 + i * 16}" text-anchor="middle" font-size="13" fill="#222">${esc(ln)}</text>`,
        );
      });
    }
  }

  if (opts.debug) out.push(debugLayer(ir, geom));

  out.push('</svg>');
  return out.join('\n');
}
