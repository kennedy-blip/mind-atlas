/**
 * MIND-ATLAS SharePack — deterministic offline project packs.
 *
 * Format: MIND-ATLAS://v1:<base64url(deflate(utf8(canonicalJson)))>
 *   - workspace, node, and edge records are validated
 *   - object keys are canonicalized (sorted) and nodes/edges stable-sorted by ID
 *   - serialized as UTF-8 JSON, compressed with fflate, encoded base64url
 *     without padding, prefixed with MIND-ATLAS://v1:
 *
 * Import enforces size and nesting limits, validates references and IDs, and
 * parses the ENTIRE package before anything is applied to the active workspace.
 */
import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';

export const PACK_PREFIX = 'MIND-ATLAS://v1:';
export const MAX_PACK_BYTES = 8 * 1024 * 1024; // 8 MiB decoded cap
export const MAX_JSON_BYTES = 32 * 1024 * 1024; // 32 MiB inflated cap
export const MAX_NESTING = 64;

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const EDGE_TYPES = ['parent', 'reference', 'supports', 'contradicts', 'derived_from', 'related'];
const NODE_KINDS = ['topic', 'claim', 'source', 'question', 'note', 'task'];
const LAYOUT_MODES = ['tree', 'radial', 'force', 'grid'];

export class PackError extends Error {
  constructor(message, code = 'PACK_INVALID') {
    super(message);
    this.name = 'PackError';
    this.code = code;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Recursively sort object keys for canonical JSON. Arrays keep their order. */
export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

function bytesToBase64Url(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  const b64 = btoa(bin);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(text) {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function assertValidId(id, what) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new PackError(`Invalid ${what} id: ${JSON.stringify(id)}.`, 'INVALID_ID');
  }
}

function validateWorkspaceRecord(ws) {
  if (!isPlainObject(ws)) throw new PackError('Workspace record must be an object.', 'INVALID_WORKSPACE');
  assertValidId(ws.id, 'workspace');
  if (typeof ws.title !== 'string' || ws.title.length === 0) throw new PackError('Workspace title must be a non-empty string.', 'INVALID_WORKSPACE');
  if (ws.rootNodeId !== null && ws.rootNodeId !== undefined) assertValidId(ws.rootNodeId, 'root node');
  if (ws.layoutMode !== undefined && !LAYOUT_MODES.includes(ws.layoutMode)) {
    throw new PackError(`Unknown layoutMode "${ws.layoutMode}".`, 'INVALID_WORKSPACE');
  }
}

function validateNode(node) {
  if (!isPlainObject(node)) throw new PackError('Node record must be an object.', 'INVALID_NODE');
  assertValidId(node.id, 'node');
  if (typeof node.title !== 'string') throw new PackError(`Node ${node.id}: title must be a string.`, 'INVALID_NODE');
  if (node.kind !== undefined && !NODE_KINDS.includes(node.kind)) {
    throw new PackError(`Node ${node.id}: unknown kind "${node.kind}".`, 'INVALID_NODE');
  }
  if (node.tags !== undefined && !Array.isArray(node.tags)) throw new PackError(`Node ${node.id}: tags must be an array.`, 'INVALID_NODE');
  if (node.positionMilli !== undefined) {
    if (!isPlainObject(node.positionMilli)) throw new PackError(`Node ${node.id}: positionMilli must be an object.`, 'INVALID_NODE');
    if (!Number.isFinite(node.positionMilli.x) || !Number.isFinite(node.positionMilli.y)) {
      throw new PackError(`Node ${node.id}: positionMilli must contain finite numbers.`, 'INVALID_NODE');
    }
  }
}

function validateEdge(edge, nodeIds) {
  if (!isPlainObject(edge)) throw new PackError('Edge record must be an object.', 'INVALID_EDGE');
  assertValidId(edge.id, 'edge');
  if (!EDGE_TYPES.includes(edge.type)) throw new PackError(`Edge ${edge.id}: unknown type "${edge.type}".`, 'INVALID_EDGE');
  assertValidId(edge.fromId, 'edge fromId');
  assertValidId(edge.toId, 'edge toId');
  if (!nodeIds.has(edge.fromId)) throw new PackError(`Edge ${edge.id}: fromId "${edge.fromId}" does not exist.`, 'EDGE_REFERENCE');
  if (!nodeIds.has(edge.toId)) throw new PackError(`Edge ${edge.id}: toId "${edge.toId}" does not exist.`, 'EDGE_REFERENCE');
}

function maxDepth(value, depth = 0) {
  if (depth > MAX_NESTING) return depth;
  if (Array.isArray(value)) {
    let max = depth;
    for (const item of value) max = Math.max(max, maxDepth(item, depth + 1));
    return max;
  }
  if (isPlainObject(value)) {
    let max = depth;
    for (const key of Object.keys(value)) max = Math.max(max, maxDepth(value[key], depth + 1));
    return max;
  }
  return depth;
}

/**
 * Validate a parsed pack payload fully before any workspace mutation.
 * Returns a normalized { workspace, nodes, edges } object with stable-sorted
 * nodes and edges by ID and canonicalized keys.
 */
export function validatePackPayload(payload) {
  if (!isPlainObject(payload)) throw new PackError('Pack payload must be an object.', 'INVALID_PAYLOAD');
  if (payload.schemaVersion !== 1) throw new PackError(`Unsupported schemaVersion "${payload.schemaVersion}".`, 'SCHEMA');
  const depth = maxDepth(payload);
  if (depth > MAX_NESTING) throw new PackError(`Pack nesting depth ${depth} exceeds limit ${MAX_NESTING}.`, 'NESTING');

  validateWorkspaceRecord(payload.workspace);
  if (!Array.isArray(payload.nodes)) throw new PackError('Pack nodes must be an array.', 'INVALID_NODES');
  if (!Array.isArray(payload.edges)) throw new PackError('Pack edges must be an array.', 'INVALID_EDGES');

  const ws = payload.workspace;
  const nodeIds = new Set();
  const nodes = [];
  for (const raw of payload.nodes) {
    validateNode(raw);
    if (nodeIds.has(raw.id)) throw new PackError(`Duplicate node id "${raw.id}".`, 'DUPLICATE_ID');
    nodeIds.add(raw.id);
    nodes.push(raw);
  }
  if (ws.rootNodeId && !nodeIds.has(ws.rootNodeId)) {
    throw new PackError(`Workspace root "${ws.rootNodeId}" does not exist in pack nodes.`, 'ROOT_REFERENCE');
  }

  const edgeIds = new Set();
  const edges = [];
  for (const raw of payload.edges) {
    validateEdge(raw, nodeIds);
    if (edgeIds.has(raw.id)) throw new PackError(`Duplicate edge id "${raw.id}".`, 'DUPLICATE_ID');
    edgeIds.add(raw.id);
    edges.push(raw);
  }

  nodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  edges.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const workspace = canonicalize(ws);
  return {
    workspace,
    nodes: nodes.map(canonicalize),
    edges: edges.map(canonicalize)
  };
}

/**
 * Build a share pack from workspace records.
 * @returns {{ pack: string, decodedBytes: number, packedBytes: number }}
 */
export function createSharePack({ workspace, nodes, edges }) {
  const validated = validatePackPayload({ schemaVersion: 1, workspace, nodes, edges });
  const canonical = JSON.stringify(canonicalize({ schemaVersion: 1, ...validated }));
  const utf8 = strToU8(canonical);
  const compressed = deflateSync(utf8, { level: 6 });
  const encoded = bytesToBase64Url(compressed);
  const pack = PACK_PREFIX + encoded;
  return {
    pack,
    decodedBytes: utf8.length,
    packedBytes: new TextEncoder().encode(pack).length
  };
}

/**
 * Parse and fully validate a share pack. Throws PackError on any problem.
 * Nothing is applied to the workspace by this function — the caller applies
 * only after the entire package parses successfully.
 */
export function parseSharePack(text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new PackError('Pack is empty.', 'EMPTY');
  }
  const trimmed = text.trim();
  if (!trimmed.startsWith(PACK_PREFIX)) {
    throw new PackError(`Pack must start with ${PACK_PREFIX}.`, 'PREFIX');
  }
  const encoded = trimmed.slice(PACK_PREFIX.length);
  if (encoded.length === 0) throw new PackError('Pack payload is empty.', 'EMPTY');
  if (encoded.length > MAX_PACK_BYTES) {
    throw new PackError(`Pack is ${encoded.length} encoded bytes; limit is ${MAX_PACK_BYTES}.`, 'SIZE');
  }
  let bytes;
  try {
    bytes = base64UrlToBytes(encoded);
  } catch (err) {
    throw new PackError('Pack payload is not valid base64url.', 'ENCODING', err);
  }
  if (bytes.length > MAX_JSON_BYTES) {
    throw new PackError(`Pack inflates to ${bytes.length} bytes; limit is ${MAX_JSON_BYTES}.`, 'SIZE');
  }
  let json;
  try {
    const inflated = inflateSync(bytes);
    if (inflated.length > MAX_JSON_BYTES) {
      throw new PackError(`Pack inflates to ${inflated.length} bytes; limit is ${MAX_JSON_BYTES}.`, 'SIZE');
    }
    json = strFromU8(inflated);
  } catch (err) {
    if (err instanceof PackError) throw err;
    throw new PackError('Pack could not be decompressed — the data is corrupt or truncated.', 'DEFLATE', err);
  }
  let payload;
  try {
    payload = JSON.parse(json);
  } catch (err) {
    throw new PackError('Pack does not contain valid JSON.', 'JSON', err);
  }
  // Full validation happens before the caller mutates anything.
  return validatePackPayload(payload);
}

export default { createSharePack, parseSharePack, validatePackPayload, canonicalize, PACK_PREFIX };
