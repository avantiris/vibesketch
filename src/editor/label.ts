import { signal } from '@preact/signals';
import type { BoxLabel, Color, Node } from '../core/model.ts';
import { hasLabel, labelMinHeight } from '../core/label.ts';
import type { LabelledNode } from '../core/label.ts';
import { setNode } from '../core/ops.ts';
import { defaultFamily, ensureFont } from './fonts.ts';
import { commit, doc, pathEdit, select, update } from './store.ts';

// Text inside boxes: the diagram box tool makes a rounded rectangle with a label, and any
// rectangle, ellipse, polygon or star can be given one. Double-click to type.

/** the box whose label is being typed */
export const labelEdit = signal<string | null>(null);

/** new labels look like the last one the user styled */
export const labelStyle = { family: '', weight: 500, italic: false, size: 14, color: { r: 0.11, g: 0.11, b: 0.11, a: 1 } as Color, align: 'center' as BoxLabel['align'], valign: 'middle' as BoxLabel['valign'] };

export function newLabel(): BoxLabel {
  const s = labelStyle;
  return { text: '', font: { family: s.family || defaultFamily(), weight: s.weight, italic: s.italic }, size: s.size, color: { ...s.color }, align: s.align, valign: s.valign, pad: 12 };
}

export const canLabel = (n: Node | undefined): boolean => !!n && (n.type === 'rect' || n.type === 'ellipse' || n.type === 'polygon' || n.type === 'star') && !(n.type === 'rect' && n.slice);

/** start typing in a box (gives it a label first when it has none) */
export function startLabelEdit(id: string): boolean {
  const n = doc.value.nodes[id];
  if (!canLabel(n) || n!.locked) return false;
  if (!hasLabel(n)) update(d => setNode<LabelledNode>(d, id, cur => ({ ...cur, label: newLabel() })), { transient: true });
  const l = (doc.value.nodes[id] as LabelledNode).label;
  void ensureFont(l.font);
  pathEdit.value = null;
  select([id]);
  labelEdit.value = id;
  return true;
}

/** typing: the box grows downwards when the text no longer fits */
export function typeLabel(id: string, text: string) {
  update(d => setNode<LabelledNode>(d, id, n => {
    const next = { ...n, label: { ...n.label, text } } as LabelledNode;
    const need = labelMinHeight(next);
    return need > next.h ? { ...next, h: Math.ceil(need) } : next;
  }), { transient: true });
}

export function endLabelEdit() {
  const id = labelEdit.value;
  if (!id) return;
  labelEdit.value = null;
  const n = doc.value.nodes[id];
  if (hasLabel(n)) {
    const first = n.label.text.trim().split('\n')[0].slice(0, 40);
    // a box that still has its stock name is called after what it says
    if (first && /^(Box|Rectangle|Ellipse|Polygon|Star)$/.test(n.name)) update(d => setNode(d, id, { name: first }), { transient: true });
  }
  commit();
}
