/**
 * MIND-ATLAS force-layout worker.
 *
 * Receives { type: 'force', nodes, edges, seedPositions, iterations } and posts
 * back integer positionMilli results. Node/edge iteration order is stabilized
 * by sorting on ASCII node/edge IDs so repeated runs are deterministic.
 */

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

function runForce(nodes, edges, seedPositions, iterations) {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const sortedNodes = [...nodes].sort((a, b) => compareIds(a.id, b.id));
  const points = new Map();
  for (const n of sortedNodes) {
    const p = (seedPositions && seedPositions[n.id]) || { x: 0, y: 0 };
    // seed positions are integer milli-pixels; points are float pixels.
    points.set(n.id, { x: p.x / 1000, y: p.y / 1000, vx: 0, vy: 0 });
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

  const repulsion = 5200;
  const attraction = 0.012;
  const damping = 0.86;
  const centerPull = 0.06;

  for (let it = 0; it < iterations; it++) {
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
    for (const p of points.values()) {
      p.vx -= p.x * centerPull;
      p.vy -= p.y * centerPull;
      p.vx *= damping;
      p.vy *= damping;
      p.x += p.vx;
      p.y += p.vy;
    }
  }

  const out = {};
  for (const [id, p] of points) {
    out[id] = { x: Math.round(p.x * 1000), y: Math.round(p.y * 1000) };
  }
  return out;
}

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg || msg.type !== 'force') return;
  try {
    const positions = runForce(msg.nodes || [], msg.edges || [], msg.seedPositions || {}, msg.iterations || 140);
    self.postMessage({ type: 'force-result', requestId: msg.requestId ?? null, positions });
  } catch (err) {
    self.postMessage({ type: 'force-error', requestId: msg.requestId ?? null, message: String(err && err.message ? err.message : err) });
  }
};
