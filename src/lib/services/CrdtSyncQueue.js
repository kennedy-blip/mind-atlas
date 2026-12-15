/**
 * MIND-ATLAS CrdtSyncQueue — offline CRDT operation queue.
 *
 * - Local edits never wait for networking.
 * - Without a user-configured endpoint: LOCAL ONLY, zero network requests.
 * - With an endpoint: the UI must disclose what graph data leaves the device
 *   and test the connection before sync is enabled.
 * - Operations carry operationId, workspaceId, actorId, Lamport counter,
 *   entity type/ID, operation kind, payload, and timestamp.
 * - Field conflicts resolve deterministically by (Lamport counter, actorId).
 * - Deletion tombstones are preserved until acknowledged.
 * - Retry uses exponential backoff with jitter and a 5-minute maximum delay.
 * - The SIMULATOR runs on isolated deterministic fixtures and never touches
 *   the network (labelled: SIMULATOR ACTIVE — NO NETWORK REQUESTS).
 */

export const MAX_BACKOFF_MS = 5 * 60 * 1000; // five-minute maximum delay
export const BASE_BACKOFF_MS = 1000;

export class SyncEndpoint {
  constructor(url) {
    this.url = typeof url === 'string' ? url.trim() : '';
  }
  get configured() {
    return this.url.length > 0;
  }
}

/** Deterministic PRNG for jitter (mulberry32) — seeded, reproducible in tests. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Exponential backoff with full jitter, capped at MAX_BACKOFF_MS. */
export function computeBackoff(attempt, random = Math.random) {
  const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attempt)));
  const jitter = exp * 0.5 * random();
  return Math.min(MAX_BACKOFF_MS, Math.round(exp - exp * 0.25 + jitter));
}

let operationCounter = 0;

export function newOperationId(actorId) {
  // IDs must come from secure randomness; never Math.random().
  if (typeof crypto === 'undefined' || typeof crypto.randomUUID !== 'function') {
    if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
      throw new Error('Secure randomness unavailable — operation IDs cannot be created.');
    }
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    buf[6] = (buf[6] & 0x0f) | 0x40;
    buf[8] = (buf[8] & 0x3f) | 0x80;
    const hex = [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return crypto.randomUUID();
}

export function createActorId() {
  return newOperationId('actor');
}

/**
 * Deterministic field-level conflict resolution:
 * the operation with the higher (Lamport counter, actorId) tuple wins.
 * Returns 'a' or 'b'.
 */
export function resolveConflict(opA, opB) {
  if (opA.lamport !== opB.lamport) return opA.lamport > opB.lamport ? 'a' : 'b';
  if (opA.actorId === opB.actorId) return 'a';
  return opA.actorId > opB.actorId ? 'a' : 'b';
}

/**
 * Merge a node draft against a pending operation draft deterministically.
 * Returns the winning field values for each contested field.
 */
export function mergeNodeFields(local, incoming) {
  const fields = new Set([...Object.keys(local.fields || {}), ...Object.keys(incoming.fields || {})]);
  const out = {};
  for (const field of fields) {
    const a = { lamport: local.lamport, actorId: local.actorId, value: (local.fields || {})[field] };
    const b = { lamport: incoming.lamport, actorId: incoming.actorId, value: (incoming.fields || {})[field] };
    if (a.value === undefined) out[field] = b.value;
    else if (b.value === undefined) out[field] = a.value;
    else out[field] = (resolveConflict(a, b) === 'a' ? a : b).value;
  }
  return out;
}

/** Isolated deterministic fixtures for the local sync simulator. */
export const SIM_FIXTURES = Object.freeze({
  name: 'simulator-fixture-v1',
  operations: [
    { kind: 'node.upsert', entityType: 'node', entityId: 'sim_a', fields: { title: 'Simulated claim', body: 'Fixture body A' }, lamport: 1, actorId: 'actor_sim_1' },
    { kind: 'node.upsert', entityType: 'node', entityId: 'sim_b', fields: { title: 'Simulated source', body: 'Fixture body B' }, lamport: 2, actorId: 'actor_sim_2' },
    { kind: 'edge.upsert', entityType: 'edge', entityId: 'sim_e1', fields: { fromId: 'sim_a', toId: 'sim_b', type: 'supports' }, lamport: 3, actorId: 'actor_sim_1' },
    { kind: 'node.delete', entityType: 'node', entityId: 'sim_c', fields: { tombstone: true }, lamport: 4, actorId: 'actor_sim_2' }
  ],
  expectedConflicts: [
    {
      entityId: 'sim_a',
      local: { lamport: 4, actorId: 'actor_sim_1', fields: { title: 'Local title wins (higher lamport)' } },
      incoming: { lamport: 2, actorId: 'actor_sim_9', fields: { title: 'Incoming title' } },
      resolved: { title: 'Local title wins (higher lamport)' }
    },
    {
      entityId: 'sim_b',
      local: { lamport: 5, actorId: 'actor_sim_2', fields: { body: 'local body' } },
      incoming: { lamport: 5, actorId: 'actor_sim_3', fields: { body: 'incoming body' } },
      resolved: { body: 'incoming body' } // same lamport → higher actorId wins
    }
  ]
});

export class CrdtSyncQueue {
  /**
   * @param {{ actorId?: string, endpoint?: string|null, storage?: {put, delete, getAll, listSyncQueue}, now?: () => number, random?: () => number, fetchImpl?: typeof fetch }} opts
   */
  constructor(opts = {}) {
    this.actorId = opts.actorId || createActorId();
    this.lamport = 0;
    this.endpoint = new SyncEndpoint(opts.endpoint || '');
    this.storage = opts.storage || null;
    this.now = opts.now || (() => Date.now());
    this.random = opts.random || Math.random;
    this.fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.operations = [];
    this.tombstones = new Map(); // entityId -> operation (kept until acked)
    this.state = 'local'; // local | connecting | syncing | error | simulator
    this.lastError = null;
    this.lastTestResult = null;
    this.eventLog = [];
    this.timer = null;
    this.retryAttempts = new Map(); // operationId -> attempts
  }

  get mode() {
    if (this.state === 'simulator') return 'SIMULATOR';
    return this.endpoint.configured ? 'REMOTE' : 'LOCAL_ONLY';
  }

  get statusLabel() {
    if (this.state === 'simulator') return 'SIMULATOR ACTIVE — NO NETWORK REQUESTS';
    if (!this.endpoint.configured) return 'LOCAL ONLY';
    if (this.state === 'error') return `SYNC ERROR — ${this.lastError || 'unknown'}`;
    if (this.state === 'syncing') return 'SYNCING';
    if (this.state === 'connecting') return 'CONNECTING';
    return 'ENDPOINT CONFIGURED — IDLE';
  }

  log(message) {
    this.eventLog.push({ at: this.now(), message });
    if (this.eventLog.length > 200) this.eventLog.shift();
  }

  setEndpoint(url) {
    this.endpoint = new SyncEndpoint(url);
    if (!this.endpoint.configured) {
      this.state = 'local';
      this.log('Endpoint cleared — back to LOCAL ONLY.');
    } else {
      this.state = 'local';
      this.log('Endpoint set — connection test required before sync enables.');
      this.lastTestResult = null;
    }
  }

  /**
   * Enqueue an operation. Never blocks on the network.
   * @returns {{operationId: string, lamport: number, persisted: boolean}}
   */
  enqueue({ workspaceId, entityType, entityId, kind, payload }) {
    if (!workspaceId || !entityType || !entityId || !kind) {
      throw new Error('sync.enqueue requires workspaceId, entityType, entityId, and kind.');
    }
    if (typeof crypto === 'undefined' || typeof crypto.getRandomValues === 'undefined') {
      throw new Error('Secure randomness unavailable — sync operations cannot be created. Editing remains fully local.');
    }
    this.lamport += 1;
    const operation = {
      operationId: newOperationId(this.actorId),
      workspaceId,
      actorId: this.actorId,
      lamport: this.lamport,
      entityType,
      entityId,
      kind,
      payload: payload === undefined ? null : payload,
      timestamp: this.now(),
      state: 'pending',
      attempts: 0,
      nextAttemptAt: 0,
      acked: false
    };
    if (kind === 'delete' || kind === 'node.delete' || kind === 'edge.delete') {
      this.tombstones.set(`${entityType}:${entityId}`, operation);
      operation.tombstone = true;
    }
    this.operations.push(operation);
    this.retryAttempts.set(operation.operationId, 0);
    this.log(`enqueued ${kind} ${entityType}/${entityId} (lamport ${operation.lamport})`);
    this.persist(operation);
    return { operationId: operation.operationId, lamport: operation.lamport, persisted: true };
  }

  async persist(operation) {
    if (!this.storage) return false;
    try {
      await this.storage.put('sync_queue', operation);
      return true;
    } catch (err) {
      this.log(`persist failed for ${operation.operationId}: ${err && err.message ? err.message : err}`);
      return false;
    }
  }

  async loadFromStorage() {
    if (!this.storage) return 0;
    try {
      const rows = await this.storage.listSyncQueue();
      this.operations = rows;
      for (const row of rows) {
        this.lamport = Math.max(this.lamport, row.lamport || 0);
        if (row.tombstone) this.tombstones.set(`${row.entityType}:${row.entityId}`, row);
        this.retryAttempts.set(row.operationId, row.attempts || 0);
      }
      return rows.length;
    } catch (err) {
      this.log(`load failed: ${err && err.message ? err.message : err}`);
      return 0;
    }
  }

  /**
   * Test the configured endpoint before sync is enabled. Discloses exactly
   * which graph data categories would leave the device.
   */
  async testConnection() {
    if (!this.endpoint.configured) {
      this.lastTestResult = { ok: false, message: 'No endpoint configured — the app is LOCAL ONLY and makes no network requests.' };
      return this.lastTestResult;
    }
    if (!this.fetchImpl) {
      this.lastTestResult = { ok: false, message: 'Fetch API unavailable — cannot test the endpoint.' };
      return this.lastTestResult;
    }
    try {
      const res = await this.fetchImpl(this.endpoint.url, { method: 'OPTIONS', mode: 'cors' });
      this.lastTestResult = {
        ok: res.ok || res.status === 204 || res.status === 405,
        message: res.ok || res.status === 204 || res.status === 405
          ? 'Endpoint reachable. Enabling sync will send: node titles/bodies/tags/source notes, edges, workspace metadata, and deletion tombstones.'
          : `Endpoint responded ${res.status} — sync stays disabled.`,
        status: res.status
      };
    } catch (err) {
      this.lastTestResult = { ok: false, message: `Endpoint unreachable: ${err && err.message ? err.message : err}` };
    }
    this.log(`connection test: ${this.lastTestResult.ok ? 'ok' : 'failed'} — ${this.lastTestResult.message}`);
    return this.lastTestResult;
  }

  /** Flush pending operations — only when a tested endpoint is configured. */
  async flush() {
    if (this.state === 'simulator') return { flushed: 0, reason: 'simulator' };
    if (!this.endpoint.configured) return { flushed: 0, reason: 'local-only' };
    if (!this.lastTestResult || !this.lastTestResult.ok) return { flushed: 0, reason: 'endpoint-not-tested' };
    if (!this.fetchImpl) return { flushed: 0, reason: 'no-fetch' };

    const pending = this.operations
      .filter((op) => !op.acked)
      .sort((a, b) => a.lamport - b.lamport || (a.operationId < b.operationId ? -1 : 1));
    let flushed = 0;
    this.state = 'syncing';
    for (const op of pending) {
      if (op.nextAttemptAt > this.now()) continue;
      try {
        const res = await this.fetchImpl(this.endpoint.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(op)
        });
        if (res.ok) {
          op.acked = true;
          op.state = 'acked';
          if (op.tombstone) this.tombstones.delete(`${op.entityType}:${op.entityId}`);
          flushed += 1;
          this.retryAttempts.set(op.operationId, 0);
          await this.persist(op);
        } else {
          this.scheduleRetry(op, `HTTP ${res.status}`);
        }
      } catch (err) {
        this.scheduleRetry(op, String(err && err.message ? err.message : err));
      }
    }
    this.state = pending.some((op) => !op.acked) && this.lastError ? 'error' : 'connecting';
    this.log(`flushed ${flushed} operation(s)`);
    return { flushed, pending: pending.filter((op) => !op.acked).length };
  }

  scheduleRetry(op, reason) {
    const attempts = (this.retryAttempts.get(op.operationId) || 0) + 1;
    this.retryAttempts.set(op.operationId, attempts);
    op.attempts = attempts;
    op.state = 'retry';
    op.lastError = reason;
    op.nextAttemptAt = this.now() + computeBackoff(attempts, this.random);
    this.lastError = reason;
    this.state = 'error';
    this.log(`retry #${attempts} for ${op.operationId} in ${computeBackoff(attempts, () => 0)}ms — ${reason}`);
    this.persist(op);
  }

  startRetries(intervalMs = 15000) {
    this.stopRetries();
    this.timer = setInterval(() => {
      this.flush().catch(() => {});
    }, intervalMs);
  }

  stopRetries() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Run the isolated local sync simulation. Deterministic fixtures, no
   * network requests ever. Returns the conflict resolutions for display.
   */
  async runSimulation() {
    this.state = 'simulator';
    this.log('SIMULATOR STARTED — NO NETWORK REQUESTS');
    const results = [];
    for (const fixture of SIM_FIXTURES.expectedConflicts) {
      const merged = mergeNodeFields(fixture.local, fixture.incoming);
      results.push({ entityId: fixture.entityId, merged, expected: fixture.resolved, pass: JSON.stringify(merged) === JSON.stringify(fixture.resolved) });
    }
    const ops = [];
    for (const fx of SIM_FIXTURES.operations) {
      const rec = {
        operationId: `sim_${fx.entityId}_${fx.lamport}`,
        workspaceId: 'sim_workspace',
        actorId: fx.actorId,
        lamport: fx.lamport,
        entityType: fx.entityType,
        entityId: fx.entityId,
        kind: fx.kind,
        payload: fx.fields,
        timestamp: 1700000000000 + fx.lamport * 1000,
        state: 'simulated',
        attempts: 0,
        acked: true,
        simulated: true
      };
      ops.push(rec);
      if (this.storage) {
        try {
          await this.storage.put('sync_queue', { ...rec, operationId: `${rec.operationId}` });
        } catch {
          /* simulator persists best-effort */
        }
      }
    }
    const allPass = results.every((r) => r.pass);
    this.log(`SIMULATOR FINISHED — ${results.length} conflict case(s), ${allPass ? 'all resolved deterministically' : 'MISMATCH'}`);
    return { mode: 'SIMULATOR ACTIVE — NO NETWORK REQUESTS', conflicts: results, operations: ops, allPass };
  }

  resetSimulator() {
    if (this.state === 'simulator') {
      this.state = this.endpoint.configured ? 'local' : 'local';
      this.log('Simulator stopped — back to LOCAL ONLY.');
    }
  }

  counters() {
    const pending = this.operations.filter((op) => !op.acked).length;
    const acked = this.operations.filter((op) => op.acked).length;
    return {
      pending,
      acked,
      tombstones: this.tombstones.size,
      lamport: this.lamport,
      actorId: this.actorId,
      mode: this.mode,
      statusLabel: this.statusLabel,
      endpointConfigured: this.endpoint.configured,
      lastTestResult: this.lastTestResult,
      events: [...this.eventLog]
    };
  }
}

export default { CrdtSyncQueue, computeBackoff, resolveConflict, mergeNodeFields, SIM_FIXTURES, MAX_BACKOFF_MS };
