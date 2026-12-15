/**
 * MIND-ATLAS VaultStorage — IndexedDB offline vault.
 *
 * Database: mind_atlas_db, version 1 — EXACTLY five object stores:
 *   1. workspaces     keyPath: id
 *   2. graph_entities keyPath: entityKey (indexed by workspaceId, entityType)
 *   3. revisions      keyPath: revisionId (indexed by workspaceId)
 *   4. attachments    keyPath: attachmentId (indexed by workspaceId)
 *   5. sync_queue     keyPath: operationId (indexed by workspaceId, state)
 *
 * No additional object stores are ever created. Service-worker assets live in
 * Cache Storage, not in this database.
 */

export const DB_NAME = 'mind_atlas_db';
export const DB_VERSION = 1;
export const STORE_NAMES = Object.freeze(['workspaces', 'graph_entities', 'revisions', 'attachments', 'sync_queue']);

// Plain class (avoid class-extends-Error pitfalls across bundles).
export class VaultError extends Error {
  constructor(message, code = 'VAULT_ERROR', cause = undefined) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

let dbPromise = null;
let quotaWarnings = [];

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function upgrade(db) {
  // Idempotent creation of exactly the five allowed stores.
  if (!db.objectStoreNames.contains('workspaces')) {
    db.createObjectStore('workspaces', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('graph_entities')) {
    const st = db.createObjectStore('graph_entities', { keyPath: 'entityKey' });
    st.createIndex('workspaceId', 'workspaceId', { unique: false });
    st.createIndex('entityType', 'entityType', { unique: false });
    st.createIndex('byWorkspaceType', ['workspaceId', 'entityType'], { unique: false });
  }
  if (!db.objectStoreNames.contains('revisions')) {
    const st = db.createObjectStore('revisions', { keyPath: 'revisionId' });
    st.createIndex('workspaceId', 'workspaceId', { unique: false });
  }
  if (!db.objectStoreNames.contains('attachments')) {
    const st = db.createObjectStore('attachments', { keyPath: 'attachmentId' });
    st.createIndex('workspaceId', 'workspaceId', { unique: false });
  }
  if (!db.objectStoreNames.contains('sync_queue')) {
    const st = db.createObjectStore('sync_queue', { keyPath: 'operationId' });
    st.createIndex('workspaceId', 'workspaceId', { unique: false });
    st.createIndex('state', 'state', { unique: false });
  }
}

export function openVault() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new VaultError('IndexedDB is unavailable in this environment.', 'NO_INDEXEDDB'));
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(new VaultError('Failed to open IndexedDB.', 'OPEN_FAILED', err));
      return;
    }
    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      upgrade(db);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      // Verify exactly five stores (guards against accidental additions).
      if (db.objectStoreNames.length !== STORE_NAMES.length) {
        const names = [...db.objectStoreNames].sort();
        const expected = [...STORE_NAMES].sort();
        if (JSON.stringify(names) !== JSON.stringify(expected)) {
          db.close();
          reject(new VaultError(`Vault schema mismatch: found [${names.join(', ')}], expected [${expected.join(', ')}].`, 'SCHEMA_MISMATCH'));
          return;
        }
      }
      resolve(db);
    };
    request.onerror = () => reject(new VaultError('IndexedDB open failed.', 'OPEN_FAILED', request.error));
    request.onblocked = () => reject(new VaultError('IndexedDB open blocked by another tab.', 'OPEN_BLOCKED'));
  });
  return dbPromise;
}

async function withStore(name, mode, fn) {
  const db = await openVault();
  if (!db.objectStoreNames.contains(name)) {
    throw new VaultError(`Object store "${name}" does not exist.`, 'STORE_MISSING');
  }
  const tx = db.transaction(name, mode);
  const store = tx.objectStore(name);
  // Attach completion handlers IMMEDIATELY so a transaction that finishes
  // while fn() awaits its requests can never leave us hanging.
  const done = txDone(tx);
  let result;
  try {
    result = await fn(store, tx);
    await done;
  } catch (err) {
    // The abort below rejects `done`; mark it handled so the abort never
    // surfaces as an unhandled "IndexedDB transaction aborted" page error.
    done.catch(() => {});
    try {
      tx.abort();
    } catch {
      /* already finished */
    }
    if (err && err.name === 'QuotaExceededError') {
      quotaWarnings.push({ at: Date.now(), message: 'Storage quota exceeded — the operation was not persisted.' });
      throw new VaultError('Storage quota exceeded. Free space or delete old workspaces, then retry.', 'QUOTA_EXCEEDED', err);
    }
    if (err instanceof VaultError) throw err;
    throw new VaultError(`Vault transaction failed: ${err && err.message ? err.message : err}`, 'TX_FAILED', err);
  }
  return result;
}

/**
 * Deep-plain snapshot for writes. Callers pass live Svelte $state values
 * (Proxies); IndexedDB's structured clone rejects Proxy exotic objects with
 * a synchronous DataCloneError, which aborts the whole transaction. The vault
 * data model is JSON-safe by contract (MIND-ATLAS://v1 packs, GraphExport),
 * so a JSON round-trip yields a cloneable plain tree and strips proxies.
 */
function toStorable(value) {
  const json = JSON.stringify(value);
  if (json === undefined) {
    throw new VaultError('Value cannot be serialized for the vault.', 'NOT_SERIALIZABLE');
  }
  return JSON.parse(json);
}

function safeRecord(record, storeName) {
  if (!record || typeof record !== 'object') {
    throw new VaultError(`Corrupted record in "${storeName}": not an object.`, 'CORRUPT_RECORD');
  }
  return record;
}

/* ------------------------------------------------------------------ CRUD */

export const vault = {
  async put(storeName, record) {
    return withStore(storeName, 'readwrite', (store) => requestToPromise(store.put(toStorable(safeRecord(record, storeName)))));
  },

  async get(storeName, key) {
    return withStore(storeName, 'readonly', (store) => requestToPromise(store.get(key)));
  },

  async getAll(storeName) {
    return withStore(storeName, 'readonly', (store) => requestToPromise(store.getAll()));
  },

  async delete(storeName, key) {
    return withStore(storeName, 'readwrite', (store) => requestToPromise(store.delete(key)));
  },

  async clear(storeName) {
    return withStore(storeName, 'readwrite', (store) => requestToPromise(store.clear()));
  },

  async count(storeName) {
    return withStore(storeName, 'readonly', (store) => requestToPromise(store.count()));
  },

  /* ---- workspace-scoped helpers ---- */

  async listWorkspaces() {
    const all = await this.getAll('workspaces');
    return all.filter((w) => w && typeof w.id === 'string').sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  },

  async listEntities(workspaceId) {
    const db = await openVault();
    const tx = db.transaction('graph_entities', 'readonly');
    const done = txDone(tx);
    const idx = tx.objectStore('graph_entities').index('workspaceId');
    const rows = await requestToPromise(idx.getAll(workspaceId));
    await done;
    return rows.filter((r) => r && typeof r.entityKey === 'string');
  },

  async putEntities(workspaceId, nodes, edges) {
    const db = await openVault();
    const tx = db.transaction('graph_entities', 'readwrite');
    const done = txDone(tx);
    const store = tx.objectStore('graph_entities');
    // Delete stale entities for this workspace, then write current set.
    const idx = store.index('workspaceId');
    const existing = await requestToPromise(idx.getAllKeys(workspaceId));
    const keep = new Set();
    for (const node of nodes) {
      const key = `${workspaceId}::node::${node.id}`;
      keep.add(key);
      store.put(toStorable({ entityKey: key, workspaceId, entityType: 'node', id: node.id, data: node }));
    }
    for (const edge of edges) {
      const key = `${workspaceId}::edge::${edge.id}`;
      keep.add(key);
      store.put(toStorable({ entityKey: key, workspaceId, entityType: 'edge', id: edge.id, data: edge }));
    }
    for (const oldKey of existing) {
      if (!keep.has(oldKey)) store.delete(oldKey);
    }
    await done;
    return { nodes: nodes.length, edges: edges.length };
  },

  async listRevisions(workspaceId) {
    const db = await openVault();
    const tx = db.transaction('revisions', 'readonly');
    const done = txDone(tx);
    const idx = tx.objectStore('revisions').index('workspaceId');
    const rows = await requestToPromise(idx.getAll(workspaceId));
    await done;
    return rows.filter((r) => r && typeof r.revisionId === 'string');
  },

  async listAttachments(workspaceId) {
    const db = await openVault();
    const tx = db.transaction('attachments', 'readonly');
    const done = txDone(tx);
    const idx = tx.objectStore('attachments').index('workspaceId');
    const rows = await requestToPromise(idx.getAll(workspaceId));
    await done;
    return rows.filter((r) => r && typeof r.attachmentId === 'string');
  },

  async listSyncQueue(workspaceId = undefined) {
    const all = await this.getAll('sync_queue');
    const rows = all.filter((r) => r && typeof r.operationId === 'string');
    if (workspaceId === undefined) return rows;
    return rows.filter((r) => r.workspaceId === workspaceId);
  },

  /* ---- inventory (Admin Inspector) ---- */

  async inventory() {
    const counts = {};
    for (const name of STORE_NAMES) {
      try {
        counts[name] = await this.count(name);
      } catch {
        counts[name] = -1;
      }
    }
    const db = await openVault();
    const storeNames = [...db.objectStoreNames].sort();
    return {
      dbName: DB_NAME,
      version: DB_VERSION,
      storeCount: storeNames.length,
      storeNames,
      counts,
      exactFiveStores: storeNames.length === 5 && storeNames.every((n) => STORE_NAMES.includes(n)),
      quotaWarnings: [...quotaWarnings]
    };
  },

  async estimate() {
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      try {
        const est = await navigator.storage.estimate();
        return { usage: est.usage ?? 0, quota: est.quota ?? 0, supported: true };
      } catch (err) {
        return { usage: 0, quota: 0, supported: false, error: String(err) };
      }
    }
    return { usage: 0, quota: 0, supported: false };
  },

  async persist() {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      try {
        return await navigator.storage.persist();
      } catch {
        return false;
      }
    }
    return false;
  },

  resetErrorState() {
    quotaWarnings = [];
  }
};

export default vault;
