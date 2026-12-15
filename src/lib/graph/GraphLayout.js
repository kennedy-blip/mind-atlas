/**
 * MIND-ATLAS graph layouts — tree, radial, force (deterministic seeds), grid.
 *
 * Layouts are presentation operations: they compute integer positionMilli
 * coordinates and never rewrite semantic parent relationships. Manual moves are
 * persisted by the store as layout positions separate from edge semantics.
 *
 * All ordering is deterministic: sibling order uses `order` then ASCII node ID.
 * IDs are restricted to [A-Za-z0-9_-], so plain code-point sort is stable.
 */

const NODE_W = 220; // logical px used for spacing math (scaled at render time)
const NODE_H = 64;
const H_GAP = 70;
const V_GAP = 44;
const RING_GAP = 260;
const GRID_CELL_W = 300;
const GRID_CELL_H = 130;

function compareIds(a, b) {
  if (a === b) return 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca !== cb) return ca - cb;
  }
  return a.length - b.length;
}

/** Build children map from parent edges, deterministic sibling order. */
export function buildChildren(nodes, edges, rootNodeId) {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const children = new Map(); // parentId -> childId[]
  const parentOf = new Map(); // childId -> primary parentId
  const incomingParentCount = new Map();
  const parentEdgeIds = new Map(); // childId -> sorted edge ids

  for (const edge of edges) {
    if (edge.type !== 'parent') continue;
    if (!nodeIds.has(edge.fromId) || !nodeIds.has(edge.toId)) continue;
    if (edge.fromId === edge.toId) continue;
    if (!children.has(edge.fromId)) children.set(edge.fromId, []);
    children.get(edge.fromId).push(edge.toId);
    if (!incomingParentCount.has(edge.toId)) {
      incomingParentCount.set(edge.toId, 0);
      parentEdgeIds.set(edge.toId, []);
    }
    incomingParentCount.set(edge.toId, incomingParentCount.get(edge.toId) + 1);
    parentEdgeIds.get(edge.toId).push(edge.id);
  }

  // Primary parent = first parent edge by sorted edge id (deterministic).
  for (const edge of edges) {
    if (edge.type !== 'parent') continue;
    if (!nodeIds.has(edge.fromId) || !nodeIds.has(edge.toId)) continue;
    if (edge.fromId === edge.toId) continue;
    const ids = (parentEdgeIds.get(edge.toId) || []).slice().sort(compareIds);
    if (ids[0] === edge.id && !parentOf.has(edge.toId)) {
      parentOf.set(edge.toId, edge.fromId);
    }
  }

  const orderIndex = new Map(nodes.map((n) => [n.id, n.order ?? 0]));
  for (const [, list] of children) {
    list.sort((a, b) => {
      const oa = orderIndex.get(a) ?? 0;
      const ob = orderIndex.get(b) ?? 0;
      if (oa !== ob) return oa - ob;
      return compareIds(a, b);
    });
    // de-dup while keeping deterministic order
    const seen = new Set();
    const out = [];
    for (const id of list) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    list.length = 0;
    list.push(...out);
  }

  return { children, parentOf, rootNodeId };
}

function ensureTreeRoot(nodes, edges, rootNodeId) {
  const nodeIds = new Set(nodes.map((n) => n.id));
  if (rootNodeId && nodeIds.has(rootNodeId)) return rootNodeId;
  // Fall back to the first node with no incoming parent edge (sorted id order).
  const hasParent = new Set();
  for (const edge of edges) {
    if (edge.type === 'parent' && nodeIds.has(edge.toId)) hasParent.add(edge.toId);
  }
  const roots = nodes.map((n) => n.id).filter((id) => !hasParent.has(id)).sort(compareIds);
  return roots[0] ?? (nodes[0] ? nodes[0].id : null);
}

/**
 * Tree layout: stable breadth-first levels; sibling order uses order then ID.
 * Returns Map<nodeId, {xMilli, yMilli}> (integer milli-pixels).
 */
export function layoutTree(nodes, edges, rootNodeId, collapsedSet = new Set()) {
  const positions = new Map();
  const root = ensureTreeRoot(nodes, edges, rootNodeId);
  if (!root) return positions;
  const { children } = buildChildren(nodes, edges, root);
  const nodeIds = new Set(nodes.map((n) => n.id));

  // Compute subtree widths (ignoring collapsed children — they are not laid out).
  const widthCache = new Map();
  const subtreeWidth = (id) => {
    if (widthCache.has(id)) return widthCache.get(id);
    const kids = collapsedSet.has(id) ? [] : (children.get(id) || []).filter((c) => nodeIds.has(c));
    let w;
    if (kids.length === 0) {
      w = NODE_W;
    } else {
      let sum = 0;
      for (const k of kids) sum += subtreeWidth(k);
      sum += H_GAP * (kids.length - 1);
      w = Math.max(NODE_W, sum);
    }
    widthCache.set(id, w);
    return w;
  };

  const depthGap = NODE_H + V_GAP;
  const place = (id, left, depth) => {
    const width = subtreeWidth(id);
    const centerX = left + width / 2;
    positions.set(id, { xMilli: Math.round(centerX * 1000), yMilli: Math.round(depth * depthGap * 1000) });
    if (collapsedSet.has(id)) return;
    const kids = (children.get(id) || []).filter((c) => nodeIds.has(c));
    let cursor = left;
    for (const k of kids) {
      const kw = subtreeWidth(k);
      place(k, cursor, depth + 1);
      cursor += kw + H_GAP;
    }
  };
  place(root, 0, 0);

  // Nodes not reachable in the parent tree get placed in a deterministic column.
  let orphanY = 0;
  const sortedIds = nodes.map((n) => n.id).sort(compareIds);
  for (const id of sortedIds) {
    if (!positions.has(id)) {
      positions.set(id, { xMilli: Math.round((subtreeWidth(root) + 260) * 1000), yMilli: Math.round(orphanY * 1000) });
      orphanY += depthGap;
    }
  }
  return positions;
}

/**
 * Radial layout: hierarchy arranged around the workspace root.
 */
export function layoutRadial(nodes, edges, rootNodeId, collapsedSet = new Set()) {
  const positions = new Map();
  const root = ensureTreeRoot(nodes, edges, rootNodeId);
  if (!root) return positions;
  const { children } = buildChildren(nodes, edges, root);
  const nodeIds = new Set(nodes.map((n) => n.id));

  positions.set(root, { xMilli: 0, yMilli: 0 });

  // BFS assigning angular sectors per subtree.
  const subtreeLeafCount = new Map();
  const leaves = (id) => {
    if (subtreeLeafCount.has(id)) return subtreeLeafCount.get(id);
    const kids = collapsedSet.has(id) ? [] : (children.get(id) || []).filter((c) => nodeIds.has(c));
    const count = kids.length === 0 ? 1 : kids.reduce((sum, k) => sum + leaves(k), 0);
    subtreeLeafCount.set(id, count);
    return count;
  };
  leaves(root);

  const TAU = Math.PI * 2;
  const walk = (id, angleStart, angleEnd, depth) => {
    if (depth > 0) {
      const angle = (angleStart + angleEnd) / 2;
      const radius = depth * RING_GAP;
      positions.set(id, {
        xMilli: Math.round(Math.cos(angle) * radius * 1000),
        yMilli: Math.round(Math.sin(angle) * radius * 1000)
      });
    }
    if (collapsedSet.has(id)) return;
    const kids = (children.get(id) || []).filter((c) => nodeIds.has(c));
    if (kids.length === 0) return;
    const total = kids.reduce((sum, k) => sum + subtreeLeafCount.get(k), 0) || 1;
    let cursor = angleStart;
    for (const k of kids) {
      const span = ((angleEnd - angleStart) * subtreeLeafCount.get(k)) / total;
      walk(k, cursor, cursor + span, depth + 1);
      cursor += span;
    }
  };
  walk(root, -Math.PI / 2, -Math.PI / 2 + TAU, 0);

  let orphanAngle = 0;
  const sortedIds = nodes.map((n) => n.id).sort(compareIds);
  for (const id of sortedIds) {
    if (!positions.has(id)) {
      const radius = 2 * RING_GAP + 160;
      positions.set(id, {
        xMilli: Math.round(Math.cos(orphanAngle) * radius * 1000),
        yMilli: Math.round(Math.sin(orphanAngle) * radius * 1000)
      });
      orphanAngle += 0.6;
    }
  }
  return positions;
}

/**
 * Grid layout: stable alphabetical placement by node ID.
 */
export function layoutGrid(nodes) {
  const positions = new Map();
  const sorted = [...nodes].sort((a, b) => compareIds(a.id, b.id));
  const cols = Math.max(1, Math.ceil(Math.sqrt(sorted.length || 1)));
  sorted.forEach((node, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    positions.set(node.id, {
      xMilli: Math.round(col * GRID_CELL_W * 1000),
      yMilli: Math.round(row * GRID_CELL_H * 1000)
    });
  });
  return positions;
}

/** Deterministic initial positions for force layout (FNV-1a hash seeding). */
export function forceSeedPositions(nodes) {
  const positions = new Map();
  const sorted = [...nodes].sort((a, b) => compareIds(a.id, b.id));
  sorted.forEach((node, i) => {
    let hash = 0x811c9dc5;
    const id = node.id;
    for (let c = 0; c < id.length; c++) {
      hash ^= id.charCodeAt(c);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    const angle = (hash % 3600) / 3600 * Math.PI * 2;
    const radius = 180 + ((hash >>> 8) % 520);
    // deterministic ring placement by index as well for spread
    const idxAngle = (i / Math.max(1, sorted.length)) * Math.PI * 2;
    const x = Math.cos(angle) * radius + Math.cos(idxAngle) * 80;
    const y = Math.sin(angle) * radius + Math.sin(idxAngle) * 80;
    positions.set(node.id, { xMilli: Math.round(x * 1000), yMilli: Math.round(y * 1000) });
  });
  return positions;
}

/** Run a deterministic number of force iterations on the main thread (fallback). */
export function forceIterate(nodes, edges, positions, iterations = 120) {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const points = new Map();
  const sortedNodes = [...nodes].sort((a, b) => compareIds(a.id, b.id));
  for (const n of sortedNodes) {
    const p = positions.get(n.id) || { xMilli: 0, yMilli: 0 };
    points.set(n.id, { x: p.xMilli / 1000, y: p.yMilli / 1000, vx: 0, vy: 0 });
  }
  const links = [];
  const seen = new Set();
  const sortedEdges = [...edges].sort((a, b) => compareIds(a.id, b.id));
  for (const e of sortedEdges) {
    if (!nodeIds.has(e.fromId) || !nodeIds.has(e.toId) || e.fromId === e.toId) continue;
    const key = `${e.fromId}\u0000${e.toId}\u0000${e.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ s: e.fromId, t: e.toId, w: e.type === 'parent' ? 2.4 : 1 });
  }

  const n = points.size;
  const repulsion = 5200;
  const attraction = 0.012;
  const damping = 0.86;
  const centerPull = 0.006;

  for (let it = 0; it < iterations; it++) {
    // repulsion (stable order)
    for (let i = 0; i < sortedNodes.length; i++) {
      const a = points.get(sortedNodes[i].id);
      for (let j = i + 1; j < sortedNodes.length; j++) {
        const b = points.get(sortedNodes[j].id);
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = ((i + 1) * 7919) % 13 - 6 || 1;
          dy = ((j + 1) * 104729) % 13 - 6 || 1;
          d2 = dx * dx + dy * dy;
        }
        const force = repulsion / d2;
        const d = Math.sqrt(d2);
        const fx = (dx / d) * force;
        const fy = (dy / d) * force;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }
    }
    // attraction along links
    for (const link of links) {
      const a = points.get(link.s);
      const b = points.get(link.t);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const force = attraction * d * link.w;
      const fx = (dx / d) * force;
      const fy = (dy / d) * force;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }
    // gravity to origin + integrate
    for (const p of points.values()) {
      p.vx -= p.x * centerPull * 10;
      p.vy -= p.y * centerPull * 10;
      p.vx *= damping;
      p.vy *= damping;
      p.x += p.vx;
      p.y += p.vy;
    }
  }

  const out = new Map();
  for (const [id, p] of points) {
    out.set(id, { xMilli: Math.round(p.x * 1000), yMilli: Math.round(p.y * 1000) });
  }
  return out;
}

/**
 * Compute positions for a layout mode. `forcePositions` (from the worker)
 * overrides when provided for mode === 'force'.
 */
export function computeLayout(mode, nodes, edges, rootNodeId, collapsedSet, forcePositions = null) {
  switch (mode) {
    case 'radial':
      return layoutRadial(nodes, edges, rootNodeId, collapsedSet);
    case 'force':
      return forcePositions || forceIterate(nodes, edges, forceSeedPositions(nodes), 120);
    case 'grid':
      return layoutGrid(nodes);
    case 'tree':
    default:
      return layoutTree(nodes, edges, rootNodeId, collapsedSet);
  }
}

export const LAYOUT_MODES = Object.freeze(['tree', 'radial', 'force', 'grid']);

export default { computeLayout, layoutTree, layoutRadial, layoutGrid, forceSeedPositions, forceIterate, buildChildren, LAYOUT_MODES };
