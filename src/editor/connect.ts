import type { ArrowCap, Box, Connector, ConnectorEnd, ConnectorRoute, PathNode, Side, Vec } from '../core/model.ts';
import { CONNECTOR_GAP, childrenOf, isSlice, newId, shapeDefaults, solid } from '../core/model.ts';
import { apply, boxContains, dist, expandBox, invert, pointInBox } from '../core/geom.ts';
import { worldBounds, worldMatrix } from '../core/bounds.ts';
import type { End } from '../core/connector.ts';
import { connectorEndsOf, elbowPoints, isConnector, manualPoints, routeOf, simplifyPolyline, storedRoute } from '../core/connector.ts';
import { insertNodes, setNode } from '../core/ops.ts';
import type { DragOp } from './pathtool.ts';
import { eventScreen, eventWorld, ov, redraw, toScreen } from './stage.ts';
import { commit, doc, inkColor, pathEdit, prefs, revert, scopeId, select, selection, textEdit, tool, update, view } from './store.ts';

// Diagramming: the connector tool and the end handles of a selected connector. The routing
// itself lives in core/connector.ts and runs on every document change.

/** new connectors look like the one the user styled last */
export const connectorStyle = {
  kind: 'elbow' as Connector['kind'], radius: 12, startCap: 'none' as ArrowCap, endCap: 'arrow' as ArrowCap, weight: 2, gap: CONNECTOR_GAP,
};

type Ev = { clientX: number; clientY: number; ctrlKey: boolean; metaKey: boolean };

/** What an end dropped at the pointer attaches to: the topmost layer whose box is under it
 *  (a few pixels of slack), on the side whose dot is close, else whichever side fits. Ctrl
 *  keeps the end free. */
function pickEnd(e: Ev, exclude: Set<string>): { end: ConnectorEnd | null; box: Box | null; p: Vec } {
  const w = eventWorld(e), s = eventScreen(e);
  const free = { end: null, box: null, p: prefs.snapPixel.value ? { x: Math.round(w.x), y: Math.round(w.y) } : w };
  if (e.ctrlKey || e.metaKey) return free;
  const d = doc.value, slack = 8 / view.value.zoom;
  const kids = childrenOf(d, scopeId.value);
  let hit: { id: string; box: Box; text: boolean } | null = null;
  for (let i = kids.length - 1; i >= 0; i--) {
    const n = d.nodes[kids[i]];
    if (!n || !n.visible || exclude.has(n.id) || isConnector(n) || isSlice(n)) continue;
    const box = worldBounds(d, n.id);
    if (!pointInBox(w, expandBox(box, slack))) continue;
    if (!hit) { hit = { id: n.id, box, text: n.type === 'text' }; if (!hit.text) break; continue; }
    // a label lying on a box: the arrow belongs to the box
    if (boxContains(expandBox(box, 0.5), hit.box)) { hit = { id: n.id, box, text: false }; break; }
  }
  if (!hit) return free;
  // Near the border the end is pinned to that side, at that spot; further in it just belongs to
  // the layer and takes whichever side faces the other end.
  const b = hit.box, z = view.value.zoom;
  const near: [Side, number, number][] = [
    ['left', Math.abs(w.x - b.x), (w.y - b.y) / (b.h || 1)], ['right', Math.abs(b.x + b.w - w.x), (w.y - b.y) / (b.h || 1)],
    ['top', Math.abs(w.y - b.y), (w.x - b.x) / (b.w || 1)], ['bottom', Math.abs(b.y + b.h - w.y), (w.x - b.x) / (b.w || 1)],
  ];
  near.sort((p, q) => p[1] - q[1]);
  const [side, away, along] = near[0];
  const band = Math.min(14, (Math.min(b.w, b.h) * z) / 3);
  if (away * z > band) return { end: { node: hit.id, side: 'auto' }, box: b, p: w };
  const len = (side === 'left' || side === 'right' ? b.h : b.w) * z;
  let at = Math.min(0.95, Math.max(0.05, along));
  if (Math.abs(at - 0.5) * len <= 9) at = 0.5; // the middle catches
  else if (prefs.snapPixel.value && len > 0) at = Math.min(0.95, Math.max(0.05, Math.round(at * (len / z)) / (len / z)));
  return { end: at === 0.5 ? { node: hit.id, side } : { node: hit.id, side, at }, box: b, p: w };
}

const show = (pick: { end: ConnectorEnd | null; box: Box | null }) => {
  ov.connect = pick.end && pick.box ? { box: pick.box, side: pick.end.side, at: pick.end.at } : null;
};

/** connector tool, pointer just moving: show where a connector would attach */
export function connectorHover(e: PointerEvent) {
  const before = ov.connect;
  show(pickEnd(e, new Set()));
  if (before?.box !== ov.connect?.box || before?.side !== ov.connect?.side || before?.at !== ov.connect?.at) redraw();
}

export function connectorDown(e: PointerEvent): DragOp {
  const base = doc.value, container = scopeId.value, id = newId();
  const start = pickEnd(e, new Set());
  const s0 = eventScreen(e);
  const P = invert(worldMatrix(base, container));
  const pt = (p: Vec) => ({ x: p.x, y: p.y, in: null, out: null, mode: 'corner' as const });
  let started = false;
  return {
    move(ev) {
      if (!started && dist(eventScreen(ev), s0) < 4) return;
      started = true;
      const end = pickEnd(ev, new Set(start.end ? [start.end.node] : []));
      show(end);
      const st = connectorStyle;
      const n: PathNode = {
        ...shapeDefaults(), id, name: 'Connector', parent: container, type: 'path', fillRule: 'nonzero', transform: P,
        strokes: [solid(inkColor())], strokeWeight: st.weight, strokeCap: 'round', strokeJoin: 'round',
        startCap: st.startCap, endCap: st.endCap,
        connector: { kind: st.kind, radius: st.radius, from: start.end, to: end.end, gap: st.gap },
        // free ends sit where these two points are; the router fills in everything between
        subpaths: [{ closed: false, pts: [pt(start.p), pt(end.p)] }],
      };
      update(() => insertNodes(base, [n], [id], container), { transient: true });
      redraw();
    },
    up() {
      ov.connect = null;
      if (started && doc.value.nodes[id]) { commit(); select([id]); tool.value = 'move'; }
      else revert();
      redraw();
    },
    cancel() { ov.connect = null; revert(); },
  };
}

// ---------------------------------------------------------------- end handles of a selected connector

/** the connector that is the whole selection, if any */
export function soleConnector(): (PathNode & { connector: Connector }) | null {
  const sel = selection.value;
  if (sel.length !== 1 || pathEdit.value || textEdit.value) return null;
  const n = doc.value.nodes[sel[0]];
  return isConnector(n) ? n : null;
}

/** screen positions of the two ends of the selected connector */
export function connectorEnds(): { from: Vec; to: Vec; node: PathNode & { connector: Connector } } | null {
  const n = soleConnector(), pts = n?.subpaths[0]?.pts;
  if (!n || !pts || pts.length < 2) return null;
  const M = worldMatrix(doc.value, n.id);
  return { from: toScreen(apply(M, pts[0])), to: toScreen(apply(M, pts[pts.length - 1])), node: n };
}

export function connectorEndAt(s: Vec): 'from' | 'to' | null {
  const ends = connectorEnds();
  if (!ends || ends.node.locked) return null;
  return dist(ends.to, s) <= 8 ? 'to' : dist(ends.from, s) <= 8 ? 'from' : null;
}

/** drag an end of the selected connector onto another layer, or off into free space */
export function connectorEndDown(e: PointerEvent): DragOp | null {
  const which = connectorEndAt(eventScreen(e)), n = soleConnector();
  if (!which || !n) return null;
  const base = doc.value, inv = invert(worldMatrix(base, n.id));
  const other = n.connector[which === 'from' ? 'to' : 'from'];
  const exclude = new Set([n.id, ...(other ? [other.node] : [])]);
  return {
    move(ev) {
      const pick = pickEnd(ev, exclude);
      show(pick);
      const l = apply(inv, pick.p);
      update(() => setNode<PathNode>(base, n.id, cur => {
        const pts = cur.subpaths[0].pts.slice(), i = which === 'from' ? 0 : pts.length - 1;
        pts[i] = { x: l.x, y: l.y, in: null, out: null, mode: 'corner' };
        // re-plugging an end starts the route afresh
        const { route: _route, ...rest } = cur.connector!;
        return { ...cur, connector: { ...rest, [which]: pick.end }, subpaths: [{ closed: false, pts }] };
      }), { transient: true });
      redraw();
    },
    up() { ov.connect = null; commit(); redraw(); },
    cancel() { ov.connect = null; revert(); },
  };
}

// ---------------------------------------------------------------- shifting the runs of an elbow connector

export interface Run { i: number; a: Vec; b: Vec; o: 'h' | 'v' }
const elbowNode = (n: PathNode | null | undefined): n is PathNode & { connector: Connector } => !!n && isConnector(n) && n.connector.kind === 'elbow' && !n.locked;

/** the straight runs of an elbow connector, on screen (runs of no length left out) */
export function connectorRuns(n: PathNode | null = soleConnector()): Run[] {
  if (!elbowNode(n)) return [];
  const e = elbowPoints(doc.value, n);
  if (!e) return [];
  const out: Run[] = [];
  for (let i = 0; i + 1 < e.pts.length; i++) {
    const p = e.pts[i], q = e.pts[i + 1];
    if (Math.hypot(q.x - p.x, q.y - p.y) < 0.5) continue;
    out.push({ i, a: toScreen(p), b: toScreen(q), o: Math.abs(q.y - p.y) <= Math.abs(q.x - p.x) ? 'h' : 'v' });
  }
  return out;
}

/** the run of the connector under a screen point */
export function connectorRunAt(s: Vec, n: PathNode | null = soleConnector(), slack = 6): Run | null {
  let best: Run | null = null, d = slack;
  for (const r of connectorRuns(n)) {
    const lo = { x: Math.min(r.a.x, r.b.x), y: Math.min(r.a.y, r.b.y) }, hi = { x: Math.max(r.a.x, r.b.x), y: Math.max(r.a.y, r.b.y) };
    const k = Math.hypot(Math.max(lo.x - s.x, 0, s.x - hi.x), Math.max(lo.y - s.y, 0, s.y - hi.y));
    if (k < d) { d = k; best = r; }
  }
  return best;
}

/** an end that takes whatever side suits is fixed to the side it uses now */
const pinned = (e: ConnectorEnd | null, end: End): ConnectorEnd | null => (e && e.side === 'auto' && end.side ? { node: e.node, side: end.side } : e);

/** Press on a run of an elbow connector: dragging shifts that run sideways (up / down for a
 *  horizontal one), which is how a line is led around things. A plain click only selects. */
export function connectorRunDown(e: PointerEvent, id?: string): DragOp | null {
  const n = id ? doc.value.nodes[id] as PathNode : soleConnector();
  if (!elbowNode(n)) return null;
  const run = connectorRunAt(eventScreen(e), n, id ? 9 : 6);
  if (!run) return null;
  // a line that hangs on nothing is moved as a whole by its body; only its handles shift a run
  if (!n.connector.from && !n.connector.to && (id || dist({ x: (run.a.x + run.b.x) / 2, y: (run.a.y + run.b.y) / 2 }, eventScreen(e)) > 9)) return null;
  if (id && (selection.value.length !== 1 || selection.value[0] !== id)) select([id]);
  const base = doc.value, ends = connectorEndsOf(base, n), cur = elbowPoints(base, n);
  if (!ends || !cur) return null;
  const { A, B } = ends, pts = cur.pts, last = pts.length - 2;
  // the route as coordinates of its runs, with the grabbed run among them
  let route: ConnectorRoute, vi: number;
  const stub = (p: Vec, q: Vec) => { const l = Math.hypot(q.x - p.x, q.y - p.y), k = Math.min(16, l / 2) / (l || 1); return run.o === 'h' ? p.x + (q.x - p.x) * k : p.y + (q.y - p.y) * k; };
  if (pts.length === 2) { route = { first: run.o, c: [stub(pts[0], pts[1]), 0, stub(pts[1], pts[0])] }; vi = 1; }
  else {
    const r = cur.route ?? routeOf(pts);
    if (!r) return null;
    if (run.i === 0) { route = { first: r.first, c: [stub(pts[0], pts[1]), 0, ...r.c] }; vi = 1; }
    else if (run.i === last) { route = { first: r.first, c: [...r.c, 0, stub(pts[last + 1], pts[last])] }; vi = r.c.length; }
    else { route = { first: r.first, c: r.c.slice() }; vi = run.i - 1; }
  }
  // parallel runs two steps away: lining up with them straightens the line
  const catchAt = [vi - 2, vi + 2].map(k => (k === -1 ? (run.o === 'h' ? A.p.y : A.p.x) : k === route.c.length ? (run.o === 'h' ? B.p.y : B.p.x) : route.c[k])).filter(v => v !== undefined);
  const s0 = eventScreen(e);
  let moved = false;
  const put = (r: ConnectorRoute | undefined) => update(() => setNode<PathNode>(base, n.id, c => {
    const { route: _old, ...rest } = c.connector!;
    return { ...c, connector: { ...rest, from: pinned(rest.from, A), to: pinned(rest.to, B), ...(r ? { route: r } : {}) } };
  }), { transient: true });
  return {
    move(ev) {
      if (!moved && dist(eventScreen(ev), s0) < 3) return;
      moved = true;
      const w = eventWorld(ev);
      let v = run.o === 'h' ? w.y : w.x;
      if (!(ev.ctrlKey || ev.metaKey)) for (const k of catchAt) if (Math.abs(v - k) * view.value.zoom <= 6) v = k;
      if (prefs.snapPixel.value && !catchAt.includes(v)) v = Math.round(v);
      const c = route.c.slice();
      c[vi] = v;
      put(storedRoute(base, n, { first: route.first, c }));
      redraw();
    },
    up() {
      if (!moved) { redraw(); return; }
      // runs that ended up in line with their neighbours merge; a line that is straight again routes itself
      const now = doc.value.nodes[n.id] as PathNode, at = elbowPoints(doc.value, now);
      if (at?.route) {
        const tidy = simplifyPolyline(at.pts), r = tidy.length === at.pts.length ? null : routeOf(tidy);
        const fits = (q: ConnectorRoute) => manualPoints(A.p, B.p, q).length === tidy.length && (!A.dir || (Math.abs(A.dir.x) > 0 ? 'h' : 'v') === q.first);
        if (tidy.length === 2) put(undefined);
        else if (r && fits(r)) put(storedRoute(doc.value, now, r));
      }
      commit();
      redraw();
    },
    cancel() { revert(); redraw(); },
  };
}

/** forget the hand-placed route of the selected connectors */
export function resetRoutes(ids: string[]) {
  update(d => {
    let out = d;
    for (const id of ids) {
      const c = d.nodes[id];
      if (!isConnector(c) || !c.connector.route) continue;
      const { route: _route, ...rest } = c.connector;
      out = setNode<PathNode>(out, id, { connector: rest });
    }
    return out;
  });
}
