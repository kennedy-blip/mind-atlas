import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { auditGraph, shortestPath, connectedComponent, SUPPORTED_EDGE_TYPES } from '../lib/graph/GraphEngineMirror.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const vectors = JSON.parse(readFileSync(join(ROOT, 'backend', 'golden_vectors.json'), 'utf8'));

test('all golden vectors match static expectations (JS side)', () => {
  assert.ok(vectors.vectors.length >= 7);
  for (const vector of vectors.vectors) {
    const got = auditGraph({
      rootNodeId: vector.input.rootNodeId,
      nodes: vector.input.nodes,
      edges: vector.input.edges
    });
    assert.deepEqual(got, vector.expected, `vector: ${vector.name}`);
  }
});

test('findings are deterministically sorted regardless of input order', () => {
  const nodes = ['root', 'a', 'b', 'm', 'z', 'q'].map((id) => ({ id }));
  const edges = [
    { id: 'e1', fromId: 'root', toId: 'a', type: 'parent' },
    { id: 'e2', fromId: 'a', toId: 'b', type: 'parent' },
    { id: 'e3', fromId: 'b', toId: 'a', type: 'parent' },
    { id: 'e4', fromId: 'm', toId: 'zz', type: 'nope' },
    { id: 'e5', fromId: 'z', toId: 'q', type: 'parent' }
  ];
  const f1 = auditGraph({ rootNodeId: 'root', nodes, edges });
  const f2 = auditGraph({ rootNodeId: 'root', nodes: [...nodes].reverse(), edges: [...edges].reverse() });
  assert.deepEqual(f1, f2);
  const keys = f1.map((f) => [f.rule_id, f.subject_id, f.related_id, f.message]);
  const sorted = [...keys].sort((x, y) => {
    for (let i = 0; i < 4; i++) {
      if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    }
    return 0;
  });
  assert.deepEqual(keys, sorted);
});

test('field order of every finding is rule_id, severity, subject_id, related_id, message', () => {
  const got = auditGraph({
    rootNodeId: 'root',
    nodes: [{ id: 'root' }, { id: 'a' }],
    edges: [{ id: 'e1', fromId: 'a', toId: 'ghost', type: 'parent' }]
  });
  for (const f of got) {
    assert.deepEqual(Object.keys(f), ['rule_id', 'severity', 'subject_id', 'related_id', 'message']);
  }
});

test('audit does not mutate its inputs', () => {
  const nodes = [{ id: 'root' }, { id: 'a' }];
  const edges = [{ id: 'e1', fromId: 'root', toId: 'a', type: 'parent' }];
  const nodesBefore = JSON.stringify(nodes);
  const edgesBefore = JSON.stringify(edges);
  auditGraph({ rootNodeId: 'root', nodes, edges });
  assert.equal(JSON.stringify(nodes), nodesBefore);
  assert.equal(JSON.stringify(edges), edgesBefore);
});

test('deep chain with far cycle terminates', () => {
  const nodes = [{ id: 'root' }];
  const edges = [];
  let prev = 'root';
  for (let i = 0; i < 3000; i++) {
    const nid = `n${i}`;
    nodes.push({ id: nid });
    edges.push({ id: `e${i}`, fromId: prev, toId: nid, type: 'parent' });
    prev = nid;
  }
  edges.push({ id: 'ecycle', fromId: prev, toId: 'n0', type: 'parent' });
  const findings = auditGraph({ rootNodeId: 'root', nodes, edges });
  const rules = new Set(findings.map((f) => f.rule_id));
  assert.ok(rules.has('PARENT_CYCLE'));
  assert.ok(rules.has('MULTIPLE_PARENTS'));
});

test('supported edge types list matches the spec', () => {
  assert.deepEqual([...SUPPORTED_EDGE_TYPES], [
    'parent',
    'reference',
    'supports',
    'contradicts',
    'derived_from',
    'related'
  ]);
});

test('shortest path is deterministic and resolves ties by sorted neighbor id', () => {
  const nodes = ['root', 'a', 'b', 'c', 'd'].map((id) => ({ id }));
  // Two equal-length routes root -> a -> d and root -> b -> d (a < b, so a wins)
  const edges = [
    { id: 'e1', fromId: 'root', toId: 'a', type: 'parent' },
    { id: 'e2', fromId: 'root', toId: 'b', type: 'parent' },
    { id: 'e3', fromId: 'a', toId: 'd', type: 'related' },
    { id: 'e4', fromId: 'b', toId: 'd', type: 'related' },
    { id: 'e5', fromId: 'a', toId: 'c', type: 'parent' }
  ];
  const path = shortestPath({ nodes, edges, fromId: 'root', toId: 'd' });
  assert.deepEqual(path, ['root', 'a', 'd']);
  const same = shortestPath({ nodes, edges, fromId: 'root', toId: 'd' });
  assert.deepEqual(path, same);
});

test('shortest path returns [] when disconnected', () => {
  const nodes = [{ id: 'root' }, { id: 'a' }, { id: 'island' }];
  const edges = [{ id: 'e1', fromId: 'root', toId: 'a', type: 'parent' }];
  assert.deepEqual(shortestPath({ nodes, edges, fromId: 'root', toId: 'island' }), []);
});

test('shortest path from node to itself is the node', () => {
  const nodes = [{ id: 'root' }];
  assert.deepEqual(shortestPath({ nodes, edges: [], fromId: 'root', toId: 'root' }), ['root']);
});

test('connected component crosses cross-links but not gaps', () => {
  const nodes = ['root', 'a', 'b', 'x', 'y'].map((id) => ({ id }));
  const edges = [
    { id: 'e1', fromId: 'root', toId: 'a', type: 'parent' },
    { id: 'e2', fromId: 'b', toId: 'a', type: 'reference' },
    { id: 'e3', fromId: 'x', toId: 'y', type: 'related' }
  ];
  const comp = connectedComponent({ nodes, edges, startId: 'root' });
  assert.deepEqual(comp, ['a', 'b', 'root']);
});
