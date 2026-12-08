import type { Box, BoxLabel, Node, TextNode } from './model.ts';
import { shapeDefaults, solid } from './model.ts';
import { layoutText, textLayoutVersion } from './text.ts';

// Text (and a small icon) inside a box: what makes a rectangle a "diagram box". The label is a
// property of the shape, so the box stays one layer that resizes, takes connectors and is
// styled like any other; the text is laid out inside it here.

export type LabelledNode = Extract<Node, { type: 'rect' | 'ellipse' | 'polygon' | 'star' }> & { label: BoxLabel };
export const hasLabel = (n: Node | undefined | null): n is LabelledNode =>
  !!n && (n.type === 'rect' || n.type === 'ellipse' || n.type === 'polygon' || n.type === 'star') && !!n.label;

export interface LabelLayout {
  /** the label as a text layer in the box's own coordinates (its transform is only the offset) */
  text: TextNode;
  /** where that text sits inside the box */
  x: number; y: number;
  /** height of the laid-out text */
  h: number;
  icon: (Box & { asset: string }) | null;
}

const ICON_INSET = 8;
let cache = new WeakMap<object, LabelLayout>(), cacheV = -1;

export function labelLayout(n: LabelledNode): LabelLayout {
  if (cacheV !== textLayoutVersion()) { cache = new WeakMap(); cacheV = textLayoutVersion(); }
  const hit = cache.get(n);
  if (hit) return hit;
  const l = n.label, pad = Math.max(0, l.pad);
  const text: TextNode = {
    ...shapeDefaults(), id: `${n.id}:label`, name: 'Label', parent: n.parent, type: 'text',
    text: l.text, font: l.font, size: l.size, lineHeight: null, letterSpacing: 0, align: l.align,
    w: Math.max(1, n.w - pad * 2), fills: [solid(l.color)],
  };
  const h = layoutText(text).h;
  const y = l.valign === 'top' ? pad : l.valign === 'bottom' ? n.h - pad - h : (n.h - h) / 2;
  let icon: LabelLayout['icon'] = null;
  if (l.icon) {
    const s = Math.max(1, Math.min(l.icon.size, n.w, n.h)), inset = Math.min(ICON_INSET, Math.max(0, (Math.min(n.w, n.h) - s) / 2));
    const right = l.icon.corner === 'tr' || l.icon.corner === 'br', bottom = l.icon.corner === 'bl' || l.icon.corner === 'br';
    icon = { asset: l.icon.asset, x: right ? n.w - inset - s : inset, y: bottom ? n.h - inset - s : inset, w: s, h: s };
  }
  const out: LabelLayout = { text, x: pad, y, h, icon };
  cache.set(n, out);
  return out;
}

/** the height a box needs to hold its text */
export const labelMinHeight = (n: LabelledNode): number => labelLayout(n).h + Math.max(0, n.label.pad) * 2;
