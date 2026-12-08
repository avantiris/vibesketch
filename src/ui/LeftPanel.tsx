import { useEffect, useRef, useState } from 'preact/hooks';
import type { Doc, Mat, Node, SubPath } from '../core/model.ts';
import { mul } from '../core/geom.ts';
import { nodeSubpaths, subpathsBounds, subpathsToD, transformSubpaths } from '../core/path.ts';
import { childrenOf } from '../core/model.ts';
import { isAncestor, reparent, setNode, setPage, sortByOrder, topMost } from '../core/ops.ts';
import { addPage, deletePage, switchPage } from '../editor/actions.ts';
import { renameRequest } from '../editor/extras.ts';
import { exitPathEdit } from '../editor/pathtool.ts';
import { doc, hover, page, pageId, pathEdit, project, remotes, saveError, saveState, scope, select, selection, storage, update } from '../editor/store.ts';
import { IconButton, icons } from './controls.tsx';

// Project header, pages and the layer tree.

// A small silhouette of the layer itself, so a list of twenty "Vector" and "Rectangle" rows can
// be told apart at a glance. Text, images, masks and slices keep their symbol.

interface Shape { d: string; box: string; filled: boolean }
const leafShapes = new WeakMap<Node, Shape | null>();
let groupShapes = new WeakMap<Doc, Map<string, Shape | null>>();
const MAX_LEAVES = 60;

function shapeOf(sps: SubPath[], filled: boolean): Shape | null {
  const b = subpathsBounds(sps);
  if (!b || !(b.w > 0 || b.h > 0)) return null;
  // square view box around the shape, with room for the outline
  const s = Math.max(b.w, b.h, 1e-6), pad = s * 0.08;
  const x = b.x - (s - b.w) / 2 - pad, y = b.y - (s - b.h) / 2 - pad, k = s + pad * 2;
  const digits = Math.max(0, Math.min(4, 2 - Math.floor(Math.log10(s))));
  return { d: subpathsToD(sps, digits), box: `${x} ${y} ${k} ${k}`, filled };
}

function leafShape(n: Node): Shape | null {
  if (n.type === 'group' || n.type === 'text') return null;
  let s = leafShapes.get(n);
  if (s === undefined) {
    const sps = nodeSubpaths(n);
    s = shapeOf(sps, n.fills.some(p => p.visible) && sps.some(sp => sp.closed));
    leafShapes.set(n, s);
  }
  return s;
}

/** everything inside a group, in the group's own coordinates */
function groupShape(d: Doc, g: Node): Shape | null {
  let byDoc = groupShapes.get(d);
  if (!byDoc) groupShapes.set(d, byDoc = new Map());
  if (byDoc.has(g.id)) return byDoc.get(g.id)!;
  const all: SubPath[] = [];
  let left = MAX_LEAVES, filled = false;
  const walk = (id: string, M: Mat | null) => {
    const n = d.nodes[id];
    if (!n || !n.visible || left <= 0) return;
    const T = M ? mul(M, n.transform) : n.transform;
    if (n.type === 'group') { for (const c of n.children) walk(c, T); return; }
    if (n.type === 'text' || (n.type === 'rect' && n.slice)) return;
    left--;
    const sps = nodeSubpaths(n);
    filled ||= n.fills.some(p => p.visible) && sps.some(sp => sp.closed);
    all.push(...transformSubpaths(sps, T));
  };
  if (g.type === 'group') for (const c of g.children) walk(c, null);
  const s = all.length ? shapeOf(all, filled) : null;
  byDoc.set(g.id, s);
  return s;
}

function thumb(d: Doc, n: Node) {
  if (n.mask || n.type === 'text' || (n.type === 'rect' && (n.slice || n.fills.some(f => f.type === 'image')))) return null;
  const s = n.type === 'group' ? groupShape(d, n) : leafShape(n);
  if (!s) return null;
  return (
    <svg class="layer-thumb" viewBox={s.box} aria-hidden="true">
      <path d={s.d} fill={s.filled ? 'currentColor' : 'none'} fill-opacity="0.38" fill-rule="evenodd" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
    </svg>
  );
}

function typeIcon(n: Node) {
  if (n.mask) return icons.mask;
  switch (n.type) {
    case 'group': return icons.group;
    case 'rect': return n.slice ? icons.slice : n.label ? icons.box : n.fills.some(f => f.type === 'image') ? icons.image : icons.rect;
    case 'ellipse': return icons.ellipse;
    case 'polygon': return icons.polygon;
    case 'star': return icons.star;
    case 'text': return icons.text;
    default: return icons.vector;
  }
}

function InlineEdit({ value, onDone }: { value: string; onDone: (v: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <input ref={ref} class="inline-edit" type="text" defaultValue={value} spellcheck={false}
      onBlur={e => onDone(e.currentTarget.value.trim() || null)}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { e.currentTarget.value = ''; onDone(null); } e.stopPropagation(); }}
      onPointerDown={e => e.stopPropagation()} onDblClick={e => e.stopPropagation()} />
  );
}

type DropPos = { id: string; where: 'above' | 'below' | 'into' } | null;

function Layers() {
  const d = doc.value, pg = page.value;
  const sel = new Set(selection.value);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropPos>(null);
  const anchor = useRef<string | null>(null);
  // Ctrl+R on the canvas
  const wanted = renameRequest.value;
  useEffect(() => { if (wanted) { setRenaming(wanted); renameRequest.value = null; } }, [wanted]);
  const listRef = useRef<HTMLDivElement>(null);

  // reveal the selection: open its ancestors and scroll to it
  const first = selection.value[0];
  useEffect(() => {
    if (!first) return;
    const need: string[] = [];
    for (let p = d.nodes[first]?.parent; p && d.nodes[p]; p = d.nodes[p].parent) if (!open.has(p)) need.push(p);
    if (need.length) setOpen(new Set([...open, ...need]));
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-layer="${first}"]`)?.scrollIntoView({ block: 'nearest' }));
  }, [first]);

  // rows in display order: top-most layer first
  const rows: { n: Node; depth: number }[] = [];
  const walk = (cid: string, depth: number) => {
    const kids = childrenOf(d, cid);
    for (let i = kids.length - 1; i >= 0; i--) {
      const n = d.nodes[kids[i]];
      if (!n) continue;
      rows.push({ n, depth });
      if (n.type === 'group' && open.has(n.id)) walk(n.id, depth + 1);
    }
  };
  walk(pg.id, 0);

  const pick = (n: Node, e: MouseEvent) => {
    if (pathEdit.value) exitPathEdit();
    let next: string[];
    if (e.shiftKey && anchor.current) {
      const a = rows.findIndex(r => r.n.id === anchor.current), b = rows.findIndex(r => r.n.id === n.id);
      next = a < 0 ? [n.id] : rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(r => r.n.id);
    } else if (e.ctrlKey || e.metaKey) {
      next = sel.has(n.id) ? selection.value.filter(x => x !== n.id) : [...selection.value, n.id];
      anchor.current = n.id;
    } else { next = [n.id]; anchor.current = n.id; }
    scope.value = d.nodes[n.parent] ? n.parent : null;
    select(topMost(d, next));
  };

  const onDrop = (target: DropPos, dragged: string) => {
    setDrop(null);
    if (!target) return;
    const ids = sortByOrder(d, pg.id, sel.has(dragged) ? topMost(d, selection.value) : [dragged]);
    const t = d.nodes[target.id];
    if (!t || ids.includes(target.id) || ids.some(id => isAncestor(d, id, target.id))) return;
    if (target.where === 'into' && t.type === 'group') {
      update(cur => reparent(cur, ids, t.id));
      setOpen(new Set([...open, t.id]));
    } else {
      const sibs = childrenOf(d, t.parent), at = sibs.indexOf(t.id);
      update(cur => reparent(cur, ids, t.parent, target.where === 'above' ? at + 1 : at));
    }
    select(ids);
  };

  return (
    <div class="layers" ref={listRef} onPointerLeave={() => { if (hover.value) hover.value = null; }}>
      {rows.map(({ n, depth }) => (
        <div key={n.id} data-layer={n.id} draggable={renaming !== n.id}
          class={`layer ${sel.has(n.id) ? 'selected' : ''} ${n.visible ? '' : 'hidden'} ${drop?.id === n.id ? `drop-${drop.where}` : ''}`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          onClick={e => pick(n, e)}
          onDblClick={() => setRenaming(n.id)}
          onPointerEnter={() => { hover.value = n.id; }}
          onDragStart={e => { e.dataTransfer?.setData('application/x-vibesketch-layer', n.id); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; }}
          onDragOver={e => {
            if (!e.dataTransfer?.types.includes('application/x-vibesketch-layer')) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect(), f = (e.clientY - r.top) / r.height;
            const where = n.type === 'group' && f > 0.3 && f < 0.7 ? 'into' : f < 0.5 ? 'above' : 'below';
            if (drop?.id !== n.id || drop.where !== where) setDrop({ id: n.id, where });
          }}
          onDragLeave={() => setDrop(null)}
          onDrop={e => { e.preventDefault(); const id = e.dataTransfer?.getData('application/x-vibesketch-layer'); if (id) onDrop(drop, id); }}>
          {n.type === 'group'
            ? <button type="button" class={`twisty ${open.has(n.id) ? 'open' : ''}`} aria-label="Expand" onClick={e => { e.stopPropagation(); const s = new Set(open); if (s.has(n.id)) s.delete(n.id); else s.add(n.id); setOpen(s); }}>{icons.chevron}</button>
            : <span class="twisty" />}
          <span class="layer-icon">{thumb(doc.value, n) ?? typeIcon(n)}</span>
          {renaming === n.id
            ? <InlineEdit value={n.name} onDone={v => { setRenaming(null); if (v && v !== n.name) update(cur => setNode(cur, n.id, { name: v })); }} />
            : <span class="layer-name">{n.name}</span>}
          <span class="layer-actions">
            <IconButton class={n.locked ? 'on' : ''} icon={n.locked ? icons.lock : icons.unlock} title={n.locked ? 'Unlock' : 'Lock'} onClick={e => { e.stopPropagation(); update(cur => setNode(cur, n.id, { locked: !n.locked })); }} />
            <IconButton class={n.visible ? '' : 'on'} icon={n.visible ? icons.eye : icons.eyeOff} title={n.visible ? 'Hide' : 'Show'} onClick={e => { e.stopPropagation(); update(cur => setNode(cur, n.id, { visible: !n.visible })); }} />
          </span>
        </div>
      ))}
      {!rows.length && <div class="empty">Nothing here yet. Draw something, or drop SVG, PDF, images or a .fig file onto the canvas.</div>}
    </div>
  );
}

function Pages() {
  const d = doc.value;
  const [renaming, setRenaming] = useState<string | null>(null);
  return (
    <div class="pages">
      <header class="section-head"><span>Pages</span><IconButton icon={icons.plus} title="Add page" onClick={addPage} /></header>
      {d.pages.map(p => (
        <div class={`page-row ${p.id === pageId.value ? 'selected' : ''}`} onClick={() => switchPage(p.id)} onDblClick={() => setRenaming(p.id)}>
          <span class="layer-icon">{icons.page}</span>
          {renaming === p.id
            ? <InlineEdit value={p.name} onDone={v => { setRenaming(null); if (v) update(cur => setPage(cur, p.id, { name: v })); }} />
            : <span class="layer-name">{p.name}</span>}
          {d.pages.length > 1 && <span class="layer-actions"><IconButton icon={icons.trash} title="Delete page" onClick={e => { e.stopPropagation(); if (p.children.length === 0 || confirm(`Delete page "${p.name}" and everything on it?`)) deletePage(p.id); }} /></span>}
        </div>
      ))}
    </div>
  );
}

function SaveBadge({ onSync }: { onSync: () => void }) {
  const s = saveState.value;
  const rs = remotes.value.filter(r => r.enabled);
  const syncing = rs.some(r => r.state === 'syncing' || r.pending > 0);
  const syncErr = rs.find(r => r.state === 'error' || r.state === 'unauthorized');
  const where = storage.value.kind === 'folder' ? `Saved to ${storage.value.name}` : 'Saved in browser';
  const text = s === 'saved' ? where : s === 'saving' || s === 'dirty' ? 'Saving…' : s === 'conflict' ? 'Conflict' : 'Save failed';
  const cls = s === 'error' || s === 'conflict' ? 'bad' : s === 'saved' ? 'ok' : 'busy';
  return (
    <div class="save-row">
      <span class={`save-badge ${cls}`} title={saveError.value ?? (storage.value.kind === 'folder' ? `Every change is written to the folder "${storage.value.name}" on this computer` : 'Every change is saved in this browser\'s private storage for this site. Open Projects to move to a folder, download a copy, or set up sync.')}><i />{text}</span>
      <button type="button" class={`sync-badge ${syncErr ? 'bad' : syncing ? 'busy' : rs.length ? 'ok' : ''}`} onClick={onSync}
        title={syncErr ? `${syncErr.name}: ${syncErr.error ?? syncErr.state}` : rs.length ? `Syncing with ${rs.map(r => r.name).join(', ')}` : 'Set up cloud sync (S3, Google Drive)'}>
        {icons.cloud}<span>{syncErr ? 'Sync error' : syncing ? 'Syncing…' : rs.length ? 'Synced' : 'Sync off'}</span>
      </button>
    </div>
  );
}

export function LeftPanel(p: { onProjects: () => void; onSync: () => void; onImport: () => void }) {
  return (
    <aside class="panel left">
      <header class="project-head">
        <button type="button" class="project-name" title="Projects" onClick={p.onProjects}>
          <span>{project.value ?? '…'}</span>{icons.chevronDown}
        </button>
        <IconButton icon={icons.plus} title="Import file (SVG, PDF, image, font, .fig)" onClick={p.onImport} />
      </header>
      <SaveBadge onSync={p.onSync} />
      <Pages />
      <header class="section-head"><span>Layers</span></header>
      <Layers />
    </aside>
  );
}
