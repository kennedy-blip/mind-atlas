/**
 * MIND-ATLAS GraphEngineMirror — browser runtime mirror of backend/mind_graph.py.
 *
 * Both implementations must produce byte-identical normalized JSON for every
 * golden vector: same rule names, severities, field order, messages, and sort
 * order. Field order of a finding: rule_id, severity, subject_id, related_id,
 * message. Sort order: rule_id, subject_id, related_id, then message
 * (plain code-point order — never locale-sensitive).
 *
 * Pure ES2024 JavaScript. No TypeScript. No dependencies.
 */

export const SCHEMA_VERSION = 1;

export const SUPPORTED_EDGE_TYPES = Object.freeze([
  'parent',
  'reference',
  'supports',
  'contradicts',
  'derived_from',
  'related'
]);

const VALID_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

const SEVERITY = Object.freeze({
  MISSING_ROOT: 'ERROR',
  DANGLING_EDGE: 'ERROR',
  UNKNOWN_EDGE_TYPE: 'ERROR',
  SELF_LINK: 'ERROR',
  DUPLICATE_EDGE: 'WARNING',
  MULTIPLE_PARENTS: 'ERROR',
  PARENT_CYCLE: 'ERROR',
  ORPHAN_NODE: 'WARNING',
  UNREACHABLE_NODE: 'WARNING'
});

function isValidId(value) {
  return typeof value === 'string' && value.length > 0 && VALID_ID_PATTERN.test(value);
}

function finding(ruleId, severity, subjectId, relatedId, message) {
  return {
    rule_id: ruleId,
    severity,
    subject_id: subjectId,
    related_id: relatedId,
    message
  };
}

/** Plain code-point comparison (ASCII-safe, never locale-sensitive). */
function compareStrings(a, b) {
  if (a === b) return 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca !== cb) return ca - cb;
  }
  return a.length - b.length;
}

function sortStrings(list) {
  return [...list].sort(compareStrings);
}

function sortFindings(findings) {
  return findings.sort((x, y) => {
    let c = compareStrings(x.rule_id, y.rule_id);
    if (c !== 0) return c;
    c = compareStrings(x.subject_id, y.subject_id);
    if (c !== 0) return c;
    c = compareStrings(x.related_id, y.related_id);
    if (c !== 0) return c;
    return compareStrings(x.message, y.message);
  });
}

/**
 * Run the deterministic structural audit. Never mutates the inputs.
 * @param {{ rootNodeId?: unknown, nodes?: unknown[], edges?: unknown[] }} graph
 * @returns {Array<{rule_id:string, severity:string, subject_id:string, related_id:string, message:string}>}
 */
export function auditGraph({ rootNodeId, nodes, edges } = {}) {
  const nodeList = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];

  const nodeSet = new Set();
  for (const node of nodeList) {
    if (node && typeof node === 'object') {
      const nid = node.id;
      if (isValidId(nid)) nodeSet.add(nid);
    }
  }

  const rootId = isValidId(rootNodeId) ? rootNodeId : '';
  const findings = [];

  // --- Rule: MISSING_ROOT -------------------------------------------------
  if (rootId === '' || !nodeSet.has(rootId)) {
    findings.push(
      finding('MISSING_ROOT', SEVERITY.MISSING_ROOT, typeof rootNodeId === 'string' ? rootNodeId : '', '', 'Workspace root node is missing.')
    );
  }

  // Normalize edges (keep only object-like entries with usable id fields).
  const normEdges = [];
  for (const edge of edgeList) {
    if (!edge || typeof edge !== 'object') continue;
    const eid = edge.id;
    if (!isValidId(eid)) continue;
    normEdges.push({
      id: eid,
      fromId: typeof edge.fromId === 'string' ? edge.fromId : '',
      toId: typeof edge.toId === 'string' ? edge.toId : '',
      type: typeof edge.type === 'string' ? edge.type : ''
    });
  }

  // --- Rule: DANGLING_EDGE ------------------------------------------------
  for (const edge of normEdges) {
    for (const endpoint of [edge.fromId, edge.toId]) {
      if (!nodeSet.has(endpoint)) {
        findings.push(
          finding('DANGLING_EDGE', SEVERITY.DANGLING_EDGE, edge.id, endpoint, `Edge ${edge.id} references missing node ${endpoint}.`)
        );
      }
    }
  }

  // --- Rule: UNKNOWN_EDGE_TYPE -------------------------------------------
  for (const edge of normEdges) {
    if (!SUPPORTED_EDGE_TYPES.includes(edge.type)) {
      findings.push(
        finding('UNKNOWN_EDGE_TYPE', SEVERITY.UNKNOWN_EDGE_TYPE, edge.id, '', `Edge ${edge.id} has unsupported type '${edge.type}'.`)
      );
    }
  }

  // --- Rule: SELF_LINK ----------------------------------------------------
  for (const edge of normEdges) {
    if (edge.fromId !== '' && edge.fromId === edge.toId) {
      findings.push(
        finding('SELF_LINK', SEVERITY.SELF_LINK, edge.id, edge.fromId, `Edge ${edge.id} connects node ${edge.fromId} to itself.`)
      );
    }
  }

  // --- Rule: DUPLICATE_EDGE ----------------------------------------------
  const groups = new Map();
  for (const edge of normEdges) {
    const key = `${edge.fromId}\u0000${edge.toId}\u0000${edge.type}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(edge.id);
  }
  for (const idsUnsorted of groups.values()) {
    const ids = sortStrings(idsUnsorted);
    const first = ids[0];
    for (let i = 1; i < ids.length; i++) {
      const dup = ids[i];
      findings.push(
        finding('DUPLICATE_EDGE', SEVERITY.DUPLICATE_EDGE, dup, first, `Edge ${dup} duplicates edge ${first}.`)
      );
    }
  }

  // Valid edges: both endpoints exist, known type, not a self-link.
  const validEdges = normEdges.filter(
    (e) =>
      nodeSet.has(e.fromId) &&
      nodeSet.has(e.toId) &&
      SUPPORTED_EDGE_TYPES.includes(e.type) &&
      e.fromId !== e.toId
  );

  // --- Rule: MULTIPLE_PARENTS --------------------------------------------
  const incomingParents = new Map();
  for (const edge of validEdges) {
    if (edge.type === 'parent') {
      if (!incomingParents.has(edge.toId)) incomingParents.set(edge.toId, []);
      incomingParents.get(edge.toId).push(edge);
    }
  }
  for (const nid of sortStrings([...incomingParents.keys()])) {
    const inc = incomingParents.get(nid);
    const parentIds = new Set(inc.map((e) => e.fromId));
    if (parentIds.size > 1) {
      const edgeIds = sortStrings(inc.map((e) => e.id));
      findings.push(
        finding('MULTIPLE_PARENTS', SEVERITY.MULTIPLE_PARENTS, nid, '', `Node ${nid} has multiple incoming parent edges: ${edgeIds.join(', ')}.`)
      );
    }
  }

  // --- Rule: PARENT_CYCLE -------------------------------------------------
  const parentOut = new Map();
  for (const edge of validEdges) {
    if (edge.type === 'parent') {
      if (!parentOut.has(edge.fromId)) parentOut.set(edge.fromId, []);
      parentOut.get(edge.fromId).push(edge.toId);
    }
  }

  const reachableFrom = (start) => {
    const seen = new Set();
    const stack = [...(parentOut.get(start) || [])];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const nxt of parentOut.get(cur) || []) {
        if (!seen.has(nxt)) stack.push(nxt);
      }
    }
    return seen;
  };

  const cycleCandidates = sortStrings([...nodeSet].filter((nid) => reachableFrom(nid).has(nid)));
  const assigned = new Set();
  for (const cand of cycleCandidates) {
    if (assigned.has(cand)) continue;
    const candReach = reachableFrom(cand);
    const group = sortStrings(
      cycleCandidates.filter(
        (other) => !assigned.has(other) && candReach.has(other) && reachableFrom(other).has(cand)
      )
    );
    const members = group.length > 0 ? group : [cand];
    for (const member of members) assigned.add(member);
    findings.push(
      finding('PARENT_CYCLE', SEVERITY.PARENT_CYCLE, members[0], '', `Parent cycle detected among nodes: ${members.join(', ')}.`)
    );
  }

  // --- Rule: ORPHAN_NODE --------------------------------------------------
  const incident = new Map();
  for (const nid of nodeSet) incident.set(nid, 0);
  for (const edge of validEdges) {
    incident.set(edge.fromId, (incident.get(edge.fromId) || 0) + 1);
    incident.set(edge.toId, (incident.get(edge.toId) || 0) + 1);
  }
  for (const nid of sortStrings([...nodeSet])) {
    if (nid === rootId) continue;
    if ((incident.get(nid) || 0) === 0) {
      findings.push(
        finding('ORPHAN_NODE', SEVERITY.ORPHAN_NODE, nid, '', `Node ${nid} has no valid incident edges.`)
      );
    }
  }

  // --- Rule: UNREACHABLE_NODE --------------------------------------------
  if (rootId !== '' && nodeSet.has(rootId)) {
    const reachable = new Set([rootId]);
    const stack = [...(parentOut.get(rootId) || [])];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (reachable.has(cur)) continue;
      reachable.add(cur);
      for (const nxt of parentOut.get(cur) || []) {
        if (!reachable.has(nxt)) stack.push(nxt);
      }
    }
    for (const nid of sortStrings([...nodeSet])) {
      if (!reachable.has(nid)) {
        findings.push(
          finding('UNREACHABLE_NODE', SEVERITY.UNREACHABLE_NODE, nid, '', `Node ${nid} is not reachable from the root through parent edges.`)
        );
      }
    }
  }

  return sortFindings(findings);
}

/**
 * Deterministic breadth-first shortest path between two nodes.
 * Equal-length paths resolve by sorted neighbor ID (code-point order).
 * Traverses parent edges in both directions plus all cross-link types.
 * @returns {string[]} node id path including both endpoints, or [] if none.
 */
export function shortestPath({ nodes, edges, fromId, toId }) {
  const nodeSet = new Set();
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node && typeof node === 'object' && isValidId(node.id)) nodeSet.add(node.id);
  }
  if (!nodeSet.has(fromId) || !nodeSet.has(toId)) return [];
  if (fromId === toId) return [fromId];

  const adjacency = new Map();
  const link = (a, b) => {
    if (!adjacency.has(a)) adjacency.set(a, new Set());
    adjacency.get(a).add(b);
  };
  for (const edge of Array.isArray(edges) ? edges : []) {
    if (!edge || typeof edge !== 'object') continue;
    if (!isValidId(edge.id)) continue;
    if (!SUPPORTED_EDGE_TYPES.includes(edge.type)) continue;
    const { fromId: f, toId: t } = edge;
    if (!nodeSet.has(f) || !nodeSet.has(t) || f === t) continue;
    // parent/reference/supports/contradicts/derived_from are directed; related is
    // symmetric in meaning — render & traverse consistently regardless of stored order.
    if (edge.type === 'related') {
      link(f, t);
      link(t, f);
    } else {
      link(f, t);
      if (edge.type === 'parent') link(t, f); // hierarchy navigable both ways
      else if (edge.type === 'supports' || edge.type === 'contradicts' || edge.type === 'derived_from' || edge.type === 'reference') {
        link(t, f); // evidence links are navigable back for backlinks
      }
    }
  }

  // BFS with deterministic neighbor ordering (sorted by code-point order).
  const prev = new Map();
  const visited = new Set([fromId]);
  let frontier = [fromId];
  while (frontier.length > 0) {
    const next = [];
    for (const cur of frontier) {
      const neighbors = sortStrings([...(adjacency.get(cur) || [])]);
      for (const nb of neighbors) {
        if (visited.has(nb)) continue;
        visited.add(nb);
        prev.set(nb, cur);
        if (nb === toId) {
          const path = [toId];
          let step = toId;
          while (prev.get(step) !== undefined) {
            step = prev.get(step);
            path.unshift(step);
          }
          return path;
        }
        next.push(nb);
      }
    }
    frontier = next;
  }
  return [];
}

/** Collect all nodes reachable from a start node (both directions over valid edges). */
export function connectedComponent({ nodes, edges, startId }) {
  const nodeSet = new Set();
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node && typeof node === 'object' && isValidId(node.id)) nodeSet.add(node.id);
  }
  if (!nodeSet.has(startId)) return [];
  const adjacency = new Map();
  const link = (a, b) => {
    if (!adjacency.has(a)) adjacency.set(a, new Set());
    adjacency.get(a).add(b);
  };
  for (const edge of Array.isArray(edges) ? edges : []) {
    if (!edge || typeof edge !== 'object' || !isValidId(edge.id)) continue;
    if (!SUPPORTED_EDGE_TYPES.includes(edge.type)) continue;
    const { fromId: f, toId: t } = edge;
    if (!nodeSet.has(f) || !nodeSet.has(t) || f === t) continue;
    link(f, t);
    link(t, f);
  }
  const seen = new Set([startId]);
  const stack = [startId];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const nb of adjacency.get(cur) || []) {
      if (!seen.has(nb)) {
        seen.add(nb);
        stack.push(nb);
      }
    }
  }
  return sortStrings([...seen]);
}

export default { auditGraph, shortestPath, connectedComponent, SUPPORTED_EDGE_TYPES, SCHEMA_VERSION };
