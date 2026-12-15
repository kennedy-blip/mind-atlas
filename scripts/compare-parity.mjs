#!/usr/bin/env node
/**
 * Python ↔ JavaScript graph-audit parity harness.
 *
 * Runs backend/mind_graph.py and src/lib/graph/GraphEngineMirror.js against
 * backend/golden_vectors.json and fails on ANY difference between:
 *   1. Python output vs JavaScript output
 *   2. Each implementation vs the static `expected` findings in the vectors
 *
 * The golden vectors are never rewritten at runtime.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VECTORS_PATH = join(ROOT, 'backend', 'golden_vectors.json');

const vectors = JSON.parse(readFileSync(VECTORS_PATH, 'utf8'));

// --- Python side ----------------------------------------------------------
let pyRaw;
try {
  pyRaw = execFileSync('python3', [join(ROOT, 'backend', 'mind_graph.py'), '--vectors', VECTORS_PATH], {
    encoding: 'utf8',
    cwd: ROOT
  });
} catch (err) {
  console.error('Python reference failed to run:');
  console.error(err.stderr ? String(err.stderr) : String(err.message));
  process.exit(1);
}
let pyResults;
try {
  pyResults = JSON.parse(pyRaw);
} catch {
  console.error('Python reference emitted invalid JSON:');
  console.error(pyRaw.slice(0, 2000));
  process.exit(1);
}

// --- JavaScript side ------------------------------------------------------
const { auditGraph } = await import('../src/lib/graph/GraphEngineMirror.js');
const jsResults = vectors.vectors.map((vector) => ({
  name: vector.name,
  findings: auditGraph({
    rootNodeId: vector.input.rootNodeId,
    nodes: vector.input.nodes,
    edges: vector.input.edges
  })
}));

// --- Compare --------------------------------------------------------------
const errors = [];
const pyByName = new Map(pyResults.map((r) => [r.name, r.findings]));
const jsByName = new Map(jsResults.map((r) => [r.name, r.findings]));
const expectedByName = new Map(vectors.vectors.map((v) => [v.name, v.expected]));

const allNames = new Set([...pyByName.keys(), ...jsByName.keys(), ...expectedByName.keys()]);

function normalize(value) {
  return JSON.stringify(value, null, 2);
}

for (const name of [...allNames].sort()) {
  const py = pyByName.get(name);
  const js = jsByName.get(name);
  const expected = expectedByName.get(name);
  if (py === undefined) errors.push(`[${name}] missing Python result`);
  if (js === undefined) errors.push(`[${name}] missing JavaScript result`);
  if (expected === undefined) errors.push(`[${name}] missing static expectation`);
  if (py && js && normalize(py) !== normalize(js)) {
    errors.push(`[${name}] Python vs JavaScript mismatch:\n--- python ---\n${normalize(py)}\n--- javascript ---\n${normalize(js)}`);
  }
  if (py && expected && normalize(py) !== normalize(expected)) {
    errors.push(`[${name}] Python vs static expectation mismatch:\n--- python ---\n${normalize(py)}\n--- expected ---\n${normalize(expected)}`);
  }
}

if (errors.length > 0) {
  console.error('PARITY TEST FAILED');
  for (const e of errors) {
    console.error(e);
    console.error('');
  }
  process.exit(1);
}

console.log(`Parity test passed: ${allNames.size} golden vectors match across Python and JavaScript.`);
for (const name of [...allNames].sort()) {
  const count = (expectedByName.get(name) || []).length;
  console.log(`  ✓ ${name} (${count} finding${count === 1 ? '' : 's'})`);
}
