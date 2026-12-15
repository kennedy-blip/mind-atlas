/**
 * MIND-ATLAS atlasStore — Svelte 5 runes singleton store in pure JavaScript.
 * Every screen observes this single source of workspace truth.
 */
import { auditGraph, shortestPath } from '../graph/GraphEngineMirror.js';
import { computeLayout, buildChildren, forceSeedPositions, LAYOUT_MODES } from '../graph/GraphLayout.js';
import { parseMarkdownOutline, resolveWikilinks, flattenParsedTree, exportMarkdown, exportMermaid } from '../markdown/MarkdownCodec.js';
import vault, { VaultError, STORE_NAMES } from '../services/VaultStorage.js';
import { createSharePack, parseSharePack, PackError } from '../services/SharePack.js';
import {
  exportCanonicalJSON,
  exportMermaidFile,
  exportSVG,
  exportPNG,
  exportProjectZIP,
  downloadBytes,
  sha256Hex
} from '../services/GraphExport.js';
import { CrdtSyncQueue } from '../services/CrdtSyncQueue.js';

const NODE_KINDS = ['topic', 'claim', 'source', 'question', 'note', 'task'];
const EDGE_TYPES = ['parent', 'reference', 'supports', 'contradicts', 'derived_from', 'related'];
const THEMES = ['obsidian', 'daylight', 'ember', 'eco'];
const ROLES = ['standard', 'pro', 'admin'];
const VIEWS = ['map', 'outline', 'markdown', 'evidence', 'doctor', 'revisions', 'admin'];
const UNDO_LIMIT = 120;

function secureIdAvailable() {
  return (
    typeof crypto !== 'undefined' &&
    (typeof crypto.randomUUID === 'function' || typeof crypto.getRandomValues === 'function')
  );
}

function genId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(12);
    crypto.getRandomValues(buf);
    return `${prefix}_${[...buf].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  }
  throw new Error('Secure randomness unavailable — ID creation is disabled. Actions that create nodes, edges, or workspaces are unavailable in this browser context.');
}

function nowMs() {
  return Date.now();
}

function clone(value) {
  // JSON round-trip: the state graph is JSON-safe by contract, and
  // structuredClone rejects Svelte $state Proxy objects (DataCloneError).
  const json = JSON.stringify(value);
  return json === undefined ? undefined : JSON.parse(json);
}

function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function slug(text) {
  return String(text || 'workspace')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'workspace';
}

/* ------------------------------------------------------------------ demo */

/**
 * Heal positionMilli shapes written by older builds: some producers stored
 * { xMilli, yMilli } instead of the { x, y } convention the renderer reads,
 * and a few paths produced non-finite values. Returns counts of repairs.
 */
function normalizePositions(nodes) {
  let renamed = 0;
  let invalid = 0;
  for (const n of nodes) {
    const p = n.positionMilli;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) continue;
    if (p && Number.isFinite(p.xMilli) && Number.isFinite(p.yMilli)) {
      n.positionMilli = { x: p.xMilli, y: p.yMilli };
      renamed++;
    } else {
      n.positionMilli = { x: 0, y: 0 };
      invalid++;
    }
  }
  return { renamed, invalid };
}

function buildDemoWorkspace() {
  const t = nowMs();
  const wsId = genId('ws');
  const mk = (id, kind, title, extra = {}) => ({
    id,
    workspaceId: wsId,
    kind,
    title,
    body: '',
    tags: [],
    sourceNotes: [],
    positionMilli: { x: 0, y: 0 },
    order: 0,
    collapsed: false,
    createdAt: t,
    updatedAt: t,
    ...extra
  });
  const edge = (id, fromId, toId, type, label = '') => ({
    id,
    workspaceId: wsId,
    fromId,
    toId,
    type,
    label,
    createdAt: t
  });

  const root = mk('demo_root', 'topic', 'Solar Garden', {
    body: 'GENERATED DEMO workspace for MIND-ATLAS. Everything here is real editable local data — add, move, connect, and export freely, or delete this workspace entirely.',
    tags: ['demo', 'solar']
  });
  const panels = mk('demo_panels', 'topic', 'Panel Array', { body: 'Rooftop monocrystalline array, 24 modules.', tags: ['solar'] });
  const batteries = mk('demo_batteries', 'topic', 'Battery Bank', { body: 'LFP storage sized for overnight pumping.', tags: ['storage'] });
  const pumping = mk('demo_pumping', 'topic', 'Water Pumping', { body: 'Drip irrigation feed from the north tank.' });
  const budget = mk('demo_budget', 'topic', 'Budget', { body: 'Capex envelope and payback assumptions.', tags: ['finance'] });
  const nrel = mk('demo_nrel', 'source', 'NREL 2024 Report', {
    body: 'Annual technology baseline for distributed PV.',
    tags: ['evidence'],
    sourceNotes: [
      {
        title: 'NREL Annual Technology Baseline 2024',
        url: 'https://example.org/nrel-atab-2024',
        quotation: 'Residential PV LCOE continues to decline through 2030 under moderate policy scenarios.',
        date: '2024-07-01'
      }
    ]
  });
  const installer = mk('demo_installer', 'source', 'Installer Interview', {
    body: 'Field interview with a local installation crew.',
    tags: ['evidence', 'field'],
    sourceNotes: [
      {
        title: 'Interview — Nairobi Solar Coop crew',
        url: 'https://example.org/interviews/nairobi-coop',
        quotation: 'In our installs, payback has run closer to eight years once mounting and shade losses are counted.',
        date: '2025-11-12'
      }
    ]
  });
  const claimPayback = mk('demo_claim_payback', 'claim', 'Panels pay back in 6 years', {
    body: 'Based on NREL LCOE curves and local tariff structure.',
    tags: ['finance']
  });
  const claimRuntime = mk('demo_claim_runtime', 'claim', 'Batteries extend pump runtime', {
    body: 'Overnight storage covers the 05:00–07:00 pumping window.'
  });
  const question = mk('demo_question', 'question', 'Which inverter topology?', {
    body: 'Microinverters vs. string with optimizers under partial shade.'
  });
  const note = mk('demo_note', 'note', 'March shade map', {
    body: 'Shadowing from the water tank between 16:00 and 17:30 in March.'
  });
  const task = mk('demo_task', 'task', 'Order mounting rails', { body: 'Supplier quotes due Friday.' });

  const nodes = [root, panels, batteries, pumping, budget, nrel, installer, claimPayback, claimRuntime, question, note, task];
  const edges = [
    edge('demo_e01', 'demo_root', 'demo_panels', 'parent'),
    edge('demo_e02', 'demo_root', 'demo_batteries', 'parent'),
    edge('demo_e03', 'demo_root', 'demo_pumping', 'parent'),
    edge('demo_e04', 'demo_root', 'demo_budget', 'parent'),
    edge('demo_e05', 'demo_root', 'demo_note', 'parent'),
    edge('demo_e06', 'demo_panels', 'demo_nrel', 'parent'),
    edge('demo_e07', 'demo_panels', 'demo_claim_payback', 'parent'),
    edge('demo_e08', 'demo_panels', 'demo_question', 'parent'),
    edge('demo_e09', 'demo_batteries', 'demo_claim_runtime', 'parent'),
    edge('demo_e10', 'demo_batteries', 'demo_installer', 'parent'),
    edge('demo_e11', 'demo_budget', 'demo_task', 'parent'),
    edge('demo_e12', 'demo_nrel', 'demo_claim_payback', 'supports', 'AT baseline supports payback'),
    edge('demo_e13', 'demo_installer', 'demo_claim_payback', 'contradicts', 'field payback is 8 years'),
    edge('demo_e14', 'demo_nrel', 'demo_claim_payback', 'derived_from'),
    edge('demo_e15', 'demo_budget', 'demo_nrel', 'reference'),
    edge('demo_e16', 'demo_pumping', 'demo_batteries', 'related')
  ];

  // deterministic initial positions via tree layout
  const positions = computeLayout('tree', nodes, edges, 'demo_root', new Set());
  for (const n of nodes) {
    const p = positions.get(n.id) || { x: 0, y: 0 };
    n.positionMilli = p;
  }
  nodes.forEach((n, i) => (n.order = i));

  const workspace = {
    schemaVersion: 1,
    id: wsId,
    title: 'Knowledge Atlas: Solar Garden',
    rootNodeId: 'demo_root',
    createdAt: t,
    updatedAt: t,
    revision: 1,
    layoutMode: 'tree',
    view: { zoomMilli: 1000, panXMilli: 0, panYMilli: 0 },
    settings: { snapping: true, reducedMotion: false, showMinimap: true },
    demo: true,
    demoLabel: 'GENERATED DEMO'
  };
  return { workspace, nodes, edges };
}

/* --------------------------------------------------------------- store */

function createStore() {
  const s = $state({
    // lifecycle
    initialized: false,
    initError: null,
    splashVisible: true,
    splashDone: false,

    // workspaces & graph
    workspaces: [],
    activeWorkspaceId: null,
    nodes: [],
    edges: [],

    // selection
    selectedNodeId: null,
    selectedEdgeId: null,
    multiSelectedIds: [],
    connectFromId: null,

    // navigation / search
    activeView: 'map',
    layoutMode: 'tree',
    searchQuery: '',
    searchFilters: { kind: '', tag: '', edgeType: '', connectivity: '' },
    searchResults: [],
    pathNodes: [],
    pathFromId: null,
    pathToId: null,

    // tools & chrome
    relationshipTool: null,
    theme: 'obsidian',
    assistMode: false,
    reducedMotionPref: false,
    rbacRole: 'standard',
    frameMode: 'desktop',
    drawers: { workspaces: false, inspector: false, search: false, apk: false },
    contextMenu: null,
    toasts: [],

    // history
    undoStack: [],
    redoStack: [],

    // processing
    processing: false,
    exportProgress: { active: false, label: '', percent: 0 },
    storageStatus: 'unknown',
    storageInfo: null,

    // doctor / revisions / markdown
    auditFindings: [],
    auditRanAt: 0,
    revisions: [],
    revisionDiff: null,
    markdownDraft: '',
    markdownPreview: null,
    markdownImportResult: null,
    lastExport: null,

    // sync
    sync: null, // CrdtSyncQueue counters, refreshed
    syncEndpoint: '',
    syncSimResult: null,

    // capability probes
    capabilities: null,
    canvasFallback: false,
    idCreationLocked: false,

    // counters (local telemetry — never sent anywhere)
    counters: { commands: 0, undos: 0, exports: 0, imports: 0, audits: 0, revisionsSaved: 0 }
  });

  let syncQueue = null;
  let undoSnapshotTaken = false;
  let autosaveTimer = null;
  let persistChain = Promise.resolve();

  /* ---------------------------------------------------- helpers */

  function toast(message, tone = 'info', ttl = 4200) {
    const id = genIdSafe('toast');
    s.toasts = [...s.toasts, { id, message, tone, at: nowMs() }];
    if (ttl > 0) {
      setTimeout(() => {
        s.toasts = s.toasts.filter((t) => t.id !== id);
      }, ttl);
    }
    return id;
  }

  function genIdSafe(prefix) {
    try {
      return genId(prefix);
    } catch {
      return `${prefix}_${Math.floor(nowMs()).toString(36)}`;
    }
  }

  function bumpCounter(key) {
    s.counters = { ...s.counters, [key]: (s.counters[key] || 0) + 1 };
  }

  function activeWorkspace() {
    return s.workspaces.find((w) => w.id === s.activeWorkspaceId) || null;
  }

  function touchWorkspace() {
    const ws = activeWorkspace();
    if (!ws) return;
    ws.updatedAt = nowMs();
    ws.revision = (ws.revision || 0) + 1;
    scheduleAutosave();
  }

  function schedulePersist() {
    persistChain = persistChain.then(() => persistCurrent().catch((err) => {
      s.storageStatus = err instanceof VaultError && err.code === 'QUOTA_EXCEEDED' ? 'quota-exceeded' : 'error';
      // Toast only: initError swaps the whole workspace surface for the
      // full-screen banner, which would unmount a perfectly editable graph.
      toast(`Persistence failed: ${err && err.message ? err.message : err}`, 'error', 6000);
    }));
    return persistChain;
  }

  async function persistCurrent() {
    const ws = activeWorkspace();
    if (!ws) return;
    await vault.put('workspaces', ws);
    await vault.putEntities(ws.id, s.nodes, s.edges);
    if (s.storageStatus !== 'quota-exceeded') s.storageStatus = 'persisted';
  }

  function scheduleAutosave() {
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      // debounced autosave revision — never saved on animation frames
      if (s.activeWorkspaceId && s.initialized) {
        saveRevision('Autosave', { autosave: true }).catch(() => {});
      }
    }, 20000);
  }

  function snapshot() {
    return {
      workspace: clone(activeWorkspace()),
      nodes: clone(s.nodes),
      edges: clone(s.edges)
    };
  }

  function pushUndo(label = 'edit') {
    if (!s.activeWorkspaceId) return;
    s.undoStack = [...s.undoStack, { label, state: snapshot(), at: nowMs() }].slice(-UNDO_LIMIT);
    s.redoStack = [];
  }

  function applySnapshot(state) {
    if (!state || !state.workspace) return;
    const idx = s.workspaces.findIndex((w) => w.id === state.workspace.id);
    if (idx >= 0) s.workspaces = s.workspaces.map((w, i) => (i === idx ? clone(state.workspace) : w));
    s.nodes = clone(state.nodes);
    s.edges = clone(state.edges);
    s.layoutMode = state.workspace.layoutMode || 'tree';
    if (s.selectedNodeId && !s.nodes.some((n) => n.id === s.selectedNodeId)) s.selectedNodeId = null;
    if (s.selectedEdgeId && !s.edges.some((e) => e.id === s.selectedEdgeId)) s.selectedEdgeId = null;
    recomputeLayoutPositions(false);
    schedulePersist();
  }

  function recomputeLayoutPositions(rewriteStored = true) {
    if (!rewriteStored) {
      // presentation-only recompute for current view: keeps manual positions when present
      return;
    }
    const collapsed = new Set(s.nodes.filter((n) => n.collapsed).map((n) => n.id));
    const positions = computeLayout(s.layoutMode, s.nodes, s.edges, activeWorkspace()?.rootNodeId, collapsed);
    for (const n of s.nodes) {
      const p = positions.get(n.id);
      if (p) n.positionMilli = p;
    }
  }

  function validateIdCreation() {
    if (!secureIdAvailable()) {
      s.idCreationLocked = true;
      throw new Error('Secure randomness (crypto.getRandomValues) is unavailable in this browser context. Actions that create IDs are disabled; all other features keep working.');
    }
    s.idCreationLocked = false;
  }

  function requireWorkspace() {
    if (!s.activeWorkspaceId || !activeWorkspace()) {
      throw new Error('No active workspace. Create or open a workspace first.');
    }
  }

  function syncOp(entityType, entityId, kind, payload) {
    if (!syncQueue || !syncQueue.endpoint.configured) return; // LOCAL ONLY — no queue writes
    try {
      syncQueue.enqueue({ workspaceId: s.activeWorkspaceId, entityType, entityId, kind, payload });
      refreshSync();
    } catch {
      /* sync is best-effort; local editing never waits on it */
    }
  }

  function refreshSync() {
    if (!syncQueue) return;
    s.sync = syncQueue.counters();
    s.syncEndpoint = syncQueue.endpoint.url;
  }

  function afterMutation(label) {
    touchWorkspace();
    bumpCounter('commands');
    schedulePersist();
    if (label) bumpCounter(label);
  }

  /* ---------------------------------------------------- capability probes */

  async function probeCapabilities() {
    const caps = {
      webgl2: false,
      webgl2Detail: '',
      workers: typeof Worker !== 'undefined',
      offscreenCanvas: typeof OffscreenCanvas !== 'undefined',
      indexedDB: typeof indexedDB !== 'undefined',
      storageEstimate: false,
      clipboard: typeof navigator !== 'undefined' && !!navigator.clipboard,
      downloads: typeof URL !== 'undefined' && 'createObjectURL' in URL,
      filePicker: typeof window !== 'undefined' && 'showOpenFilePicker' in window,
      randomValues: typeof crypto !== 'undefined' && !!crypto.getRandomValues,
      capacitor: false,
      reducedMotion: false,
      wakeLock: typeof navigator !== 'undefined' && 'wakeLock' in navigator,
      serviceWorker: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
      workerOffscreen: false
    };

    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      caps.webgl2 = !!gl;
      caps.webgl2Detail = gl ? `WebGL2 renderer: ${(() => {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'available';
      })()}` : 'WebGL2 context unavailable';
      if (gl) {
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      }
    } catch (err) {
      caps.webgl2Detail = String(err && err.message ? err.message : err);
    }

    try {
      const est = await vault.estimate();
      caps.storageEstimate = est.supported;
      caps.storageUsage = est.usage;
      caps.storageQuota = est.quota;
    } catch {
      caps.storageEstimate = false;
    }

    try {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      caps.reducedMotion = mq.matches;
      s.reducedMotionPref = mq.matches;
    } catch {
      caps.reducedMotion = false;
    }

    try {
      caps.capacitor = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    } catch {
      caps.capacitor = false;
    }

    if (caps.workers && caps.offscreenCanvas) caps.workerOffscreen = true;
    s.capabilities = caps;
    s.canvasFallback = !caps.webgl2;
    if (!caps.randomValues) s.idCreationLocked = true;
    return caps;
  }

  /* ---------------------------------------------------- workspace commands */

  async function init() {
    if (s.initialized) return;
    try {
      await probeCapabilities();
      const stored = await vault.listWorkspaces();
      let workspaces = stored;
      if (workspaces.length === 0) {
        // First launch: generate the usable local demo workspace.
        const demo = buildDemoWorkspace();
        await vault.put('workspaces', demo.workspace);
        await vault.putEntities(demo.workspace.id, demo.nodes, demo.edges);
        workspaces = [demo.workspace];
        s.nodes = demo.nodes;
        s.edges = demo.edges;
        s.activeWorkspaceId = demo.workspace.id;
        s.layoutMode = demo.workspace.layoutMode;
        toast('First launch: generated demo workspace “Knowledge Atlas: Solar Garden” (GENERATED DEMO).', 'success', 6500);
      }
      s.workspaces = workspaces;
      if (!s.activeWorkspaceId && workspaces.length > 0) {
        const first = workspaces[0];
        s.activeWorkspaceId = first.id;
        const entities = await vault.listEntities(first.id);
        s.nodes = entities.filter((e) => e.entityType === 'node').map((e) => e.data);
        s.edges = entities.filter((e) => e.entityType === 'edge').map((e) => e.data);
        s.layoutMode = first.layoutMode || 'tree';
      } else if (s.activeWorkspaceId) {
        const entities = await vault.listEntities(s.activeWorkspaceId);
        if (entities.length > 0) {
          s.nodes = entities.filter((e) => e.entityType === 'node').map((e) => e.data);
          s.edges = entities.filter((e) => e.entityType === 'edge').map((e) => e.data);
        }
      }
      // Heal positions persisted by older builds before first render.
      const healed = normalizePositions(s.nodes);
      if (healed.invalid > 0) recomputeLayoutPositions(true);
      if (healed.renamed > 0 || healed.invalid > 0) {
        if (s.activeWorkspaceId) await vault.putEntities(s.activeWorkspaceId, s.nodes, s.edges);
        toast(
          healed.invalid > 0
            ? `Repaired ${healed.invalid} node position(s) that were invalid and re-laid out the view.`
            : `Repaired ${healed.renamed} node position(s) saved by an older build.`,
          'info',
          6000
        );
      }
      s.storageStatus = 'ok';
      s.storageInfo = await vault.inventory();
      s.revisions = await vault.listRevisions(s.activeWorkspaceId || '');

      syncQueue = new CrdtSyncQueue({ storage: vault });
      await syncQueue.loadFromStorage();
      refreshSync();

      s.initialized = true;
      s.initError = null;
    } catch (err) {
      s.initialized = true;
      s.initError = String(err && err.message ? err.message : err);
      s.storageStatus = 'error';
      toast(`Vault init failed: ${s.initError}`, 'error', 8000);
    }
  }

  function dismissSplash() {
    s.splashVisible = false;
    s.splashDone = true;
  }

  async function createWorkspace(title) {
    validateIdCreation();
    if (typeof title !== 'string' || title.trim().length === 0) throw new Error('Workspace title is required.');
    const t = nowMs();
    const wsId = genId('ws');
    const rootId = genId('node');
    const workspace = {
      schemaVersion: 1,
      id: wsId,
      title: title.trim().slice(0, 200),
      rootNodeId: rootId,
      createdAt: t,
      updatedAt: t,
      revision: 1,
      layoutMode: 'tree',
      view: { zoomMilli: 1000, panXMilli: 0, panYMilli: 0 },
      settings: { snapping: true, reducedMotion: false, showMinimap: true }
    };
    const root = {
      id: rootId,
      workspaceId: wsId,
      kind: 'topic',
      title: workspace.title,
      body: '',
      tags: [],
      sourceNotes: [],
      positionMilli: { x: 0, y: 0 },
      order: 0,
      collapsed: false,
      createdAt: t,
      updatedAt: t
    };
    s.workspaces = [...s.workspaces, workspace];
    s.activeWorkspaceId = wsId;
    s.nodes = [root];
    s.edges = [];
    s.layoutMode = 'tree';
    s.undoStack = [];
    s.redoStack = [];
    s.selectedNodeId = rootId;
    s.auditFindings = [];
    s.revisions = [];
    await vault.put('workspaces', workspace);
    await vault.putEntities(wsId, s.nodes, s.edges);
    bumpCounter('commands');
    toast(`Workspace “${workspace.title}” created.`, 'success');
    return workspace;
  }

  async function openWorkspace(id) {
    const ws = s.workspaces.find((w) => w.id === id);
    if (!ws) throw new Error(`Workspace ${id} not found.`);
    // persist current first so nothing is lost
    await persistCurrent().catch(() => {});
    s.activeWorkspaceId = id;
    const entities = await vault.listEntities(id);
    s.nodes = entities.filter((e) => e.entityType === 'node').map((e) => e.data).filter(Boolean);
    s.edges = entities.filter((e) => e.entityType === 'edge').map((e) => e.data).filter(Boolean);
    s.layoutMode = ws.layoutMode || 'tree';
    s.undoStack = [];
    s.redoStack = [];
    s.selectedNodeId = s.nodes.some((n) => n.id === ws.rootNodeId) ? ws.rootNodeId : (s.nodes[0]?.id ?? null);
    s.selectedEdgeId = null;
    s.multiSelectedIds = [];
    s.pathNodes = [];
    s.auditFindings = [];
    s.revisionDiff = null;
    s.revisions = await vault.listRevisions(id);
    s.markdownImportResult = null;
    bumpCounter('commands');
    return ws;
  }

  async function renameWorkspace(id, title) {
    if (typeof title !== 'string' || title.trim().length === 0) throw new Error('Workspace title is required.');
    const ws = s.workspaces.find((w) => w.id === id);
    if (!ws) throw new Error(`Workspace ${id} not found.`);
    pushUndo('rename');
    ws.title = title.trim().slice(0, 200);
    ws.updatedAt = nowMs();
    if (id === s.activeWorkspaceId) s.workspaces = [...s.workspaces];
    await vault.put('workspaces', ws);
    bumpCounter('commands');
    toast('Workspace renamed.', 'success');
  }

  async function duplicateWorkspace(id) {
    validateIdCreation();
    const source = s.workspaces.find((w) => w.id === id);
    if (!source) throw new Error(`Workspace ${id} not found.`);
    const entities = await vault.listEntities(id);
    const srcNodes = entities.filter((e) => e.entityType === 'node').map((e) => e.data);
    const srcEdges = entities.filter((e) => e.entityType === 'edge').map((e) => e.data);
    const t = nowMs();
    const newWsId = genId('ws');
    const idMap = new Map();
    for (const n of srcNodes) idMap.set(n.id, genId('node'));
    const nodes = srcNodes.map((n) => ({
      ...clone(n),
      id: idMap.get(n.id),
      workspaceId: newWsId,
      createdAt: t,
      updatedAt: t
    }));
    const edges = srcEdges.map((e) => ({
      ...clone(e),
      id: genId('edge'),
      workspaceId: newWsId,
      fromId: idMap.get(e.fromId) || e.fromId,
      toId: idMap.get(e.toId) || e.toId,
      createdAt: t
    }));
    const workspace = {
      ...clone(source),
      id: newWsId,
      title: `${source.title} (copy)`.slice(0, 200),
      rootNodeId: idMap.get(source.rootNodeId) || nodes[0]?.id || null,
      createdAt: t,
      updatedAt: t,
      revision: 1,
      demo: false
    };
    delete workspace.demoLabel;
    s.workspaces = [...s.workspaces, workspace];
    await vault.put('workspaces', workspace);
    await vault.putEntities(newWsId, nodes, edges);
    bumpCounter('commands');
    toast(`Duplicated to “${workspace.title}”.`, 'success');
    return workspace;
  }

  async function archiveWorkspace(id, archived = true) {
    const ws = s.workspaces.find((w) => w.id === id);
    if (!ws) throw new Error(`Workspace ${id} not found.`);
    ws.archived = archived;
    ws.updatedAt = nowMs();
    await vault.put('workspaces', ws);
    s.workspaces = [...s.workspaces];
    bumpCounter('commands');
    toast(archived ? 'Workspace archived (still openable).' : 'Workspace unarchived.', 'success');
  }

  async function deleteWorkspace(id) {
    const ws = s.workspaces.find((w) => w.id === id);
    if (!ws) throw new Error(`Workspace ${id} not found.`);
    await vault.delete('workspaces', id);
    const entities = await vault.listEntities(id);
    for (const e of entities) await vault.delete('graph_entities', e.entityKey).catch(() => {});
    const revs = await vault.listRevisions(id);
    for (const r of revs) await vault.delete('revisions', r.revisionId).catch(() => {});
    s.workspaces = s.workspaces.filter((w) => w.id !== id);
    if (s.activeWorkspaceId === id) {
      const next = s.workspaces.find((w) => !w.archived) || s.workspaces[0] || null;
      if (next) await openWorkspace(next.id);
      else {
        s.activeWorkspaceId = null;
        s.nodes = [];
        s.edges = [];
        s.selectedNodeId = null;
      }
    }
    bumpCounter('commands');
    toast(`Workspace “${ws.title}” deleted.`, 'success');
  }

  /* ---------------------------------------------------- node commands */

  function nodeById(id) {
    return s.nodes.find((n) => n.id === id) || null;
  }

  function parentEdgeOf(nodeId) {
    return s.edges.find((e) => e.type === 'parent' && e.toId === nodeId) || null;
  }

  function childrenOf(nodeId) {
    return s.edges
      .filter((e) => e.type === 'parent' && e.fromId === nodeId)
      .map((e) => e.toId)
      .sort();
  }

  function isDescendant(candidateId, ancestorId) {
    // is candidateId reachable from ancestorId following parent edges?
    const seen = new Set();
    const stack = [ancestorId];
    while (stack.length) {
      const cur = stack.pop();
      if (cur === candidateId && cur !== ancestorId) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const child of childrenOf(cur)) stack.push(child);
    }
    return false;
  }

  function wouldCreateParentCycle(fromId, toId) {
    // edge fromId -> toId (parent). Cycle if fromId is toId or a descendant of toId.
    if (fromId === toId) return true;
    // does toId reach fromId already (or would fromId be ancestor of toId's subtree)?
    const seen = new Set();
    const stack = [toId];
    while (stack.length) {
      const cur = stack.pop();
      if (cur === fromId) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const child of childrenOf(cur)) stack.push(child);
    }
    return false;
  }

  async function addNode(kind, title, parentId = null) {
    validateIdCreation();
    requireWorkspace();
    if (!NODE_KINDS.includes(kind)) throw new Error(`Unknown node kind "${kind}". Allowed: ${NODE_KINDS.join(', ')}.`);
    if (typeof title !== 'string' || title.trim().length === 0) throw new Error('Node title is required.');
    pushUndo('add-node');
    const t = nowMs();
    const id = genId('node');
    const ws = activeWorkspace();
    const parent = parentId || (s.selectedNodeId !== s.nodes.find((n) => n.id === ws.rootNodeId)?.id ? s.selectedNodeId : null);
    const siblings = parent ? childrenOf(parent) : [];
    const order = parent ? siblings.length : s.nodes.length;
    const finite = (v) => (Number.isFinite(v) ? v : 0);
    let position = { x: 0, y: 0 };
    if (parent) {
      const pp = nodeById(parent)?.positionMilli;
      position = {
        x: finite(pp?.x) + 320000,
        y: finite(pp?.y) + siblings.length * 110000
      };
    } else {
      position = { x: s.nodes.length * 60000, y: 0 };
    }
    const node = {
      id,
      workspaceId: ws.id,
      kind,
      title: title.trim().slice(0, 300),
      body: '',
      tags: [],
      sourceNotes: [],
      positionMilli: position,
      order,
      collapsed: false,
      createdAt: t,
      updatedAt: t
    };
    s.nodes = [...s.nodes, node];
    if (parent) {
      const edge = { id: genId('edge'), workspaceId: ws.id, fromId: parent, toId: id, type: 'parent', label: '', createdAt: t };
      s.edges = [...s.edges, edge];
      syncOp('edge', edge.id, 'edge.upsert', edge);
    } else if (!s.nodes.some((n) => n.id === ws.rootNodeId)) {
      ws.rootNodeId = id;
    }
    s.selectedNodeId = id;
    s.multiSelectedIds = [];
    syncOp('node', id, 'node.upsert', node);
    afterMutation();
    return node;
  }

  async function updateNode(id, patch) {
    const node = nodeById(id);
    if (!node) throw new Error(`Node ${id} not found.`);
    requireWorkspace();
    pushUndo('update-node');
    if (patch.title !== undefined) {
      if (typeof patch.title !== 'string' || patch.title.trim().length === 0) throw new Error('Node title cannot be empty.');
      node.title = patch.title.trim().slice(0, 300);
    }
    if (patch.body !== undefined) node.body = String(patch.body);
    if (patch.kind !== undefined) {
      if (!NODE_KINDS.includes(patch.kind)) throw new Error(`Unknown node kind "${patch.kind}".`);
      node.kind = patch.kind;
    }
    if (patch.tags !== undefined) {
      if (!Array.isArray(patch.tags)) throw new Error('tags must be an array.');
      node.tags = patch.tags.map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean).slice(0, 32);
    }
    if (patch.collapsed !== undefined) node.collapsed = Boolean(patch.collapsed);
    if (patch.order !== undefined) node.order = Number(patch.order) || 0;
    if (patch.sourceNotes !== undefined) {
      if (!Array.isArray(patch.sourceNotes)) throw new Error('sourceNotes must be an array.');
      node.sourceNotes = patch.sourceNotes.map((sn) => ({
        title: String(sn.title || ''),
        url: String(sn.url || ''), // stored as text only — never fetched
        quotation: String(sn.quotation || ''),
        date: String(sn.date || '')
      }));
    }
    node.updatedAt = nowMs();
    s.nodes = [...s.nodes];
    syncOp('node', id, 'node.upsert', { id, ...patch });
    afterMutation();
    return node;
  }

  async function moveNode(id, positionMilli) {
    const node = nodeById(id);
    if (!node) throw new Error(`Node ${id} not found.`);
    if (!positionMilli || !Number.isFinite(positionMilli.x) || !Number.isFinite(positionMilli.y)) {
      throw new Error('moveNode requires finite x/y coordinates.');
    }
    pushUndo('move-node');
    // integer milli positions only — never persist floats as graph truth
    node.positionMilli = { x: Math.round(positionMilli.x), y: Math.round(positionMilli.y) };
    node.updatedAt = nowMs();
    s.nodes = [...s.nodes];
    syncOp('node', id, 'node.upsert', { id, positionMilli: node.positionMilli });
    afterMutation();
    return node;
  }

  async function reparentNode(id, newParentId) {
    requireWorkspace();
    const node = nodeById(id);
    if (!node) throw new Error(`Node ${id} not found.`);
    const ws = activeWorkspace();
    if (id === ws.rootNodeId) throw new Error('The workspace root cannot be reparented.');
    if (newParentId && !nodeById(newParentId)) throw new Error(`New parent ${newParentId} not found.`);
    if (newParentId === id) throw new Error('A node cannot be its own parent.');
    if (newParentId && isDescendant(newParentId, id)) {
      throw new Error('Reparenting would create a parent cycle — the new parent is a descendant of this node.');
    }
    if (newParentId) {
      const existing = parentEdgeOf(id);
      if (existing && existing.fromId === newParentId) return node; // no-op
    }
    pushUndo('reparent');
    const t = nowMs();
    if (newParentId) {
      const old = parentEdgeOf(id);
      if (old) s.edges = s.edges.filter((e) => e.id !== old.id);
      const edge = { id: genId('edge'), workspaceId: ws.id, fromId: newParentId, toId: id, type: 'parent', label: '', createdAt: t };
      s.edges = [...s.edges, edge];
      syncOp('edge', edge.id, 'edge.upsert', edge);
    } else {
      s.edges = s.edges.filter((e) => !(e.type === 'parent' && e.toId === id));
    }
    node.updatedAt = t;
    s.nodes = [...s.nodes];
    afterMutation();
    return node;
  }

  async function addEdge(fromId, toId, type = 'related', label = '') {
    requireWorkspace();
    validateIdCreation();
    if (!EDGE_TYPES.includes(type)) throw new Error(`Unknown edge type "${type}". Allowed: ${EDGE_TYPES.join(', ')}.`);
    if (!nodeById(fromId)) throw new Error(`Source node ${fromId} not found.`);
    if (!nodeById(toId)) throw new Error(`Target node ${toId} not found.`);
    if (fromId === toId) throw new Error('An edge cannot connect a node to itself.');
    const duplicate = s.edges.find((e) => e.fromId === fromId && e.toId === toId && e.type === type);
    if (duplicate) throw new Error(`Duplicate relationship: this ${type} edge already exists (${duplicate.id}).`);
    if (type === 'parent') {
      const incoming = parentEdgeOf(toId);
      if (incoming) {
        throw new Error(`Node “${nodeById(toId).title}” already has a parent edge (${incoming.id}). Use Reparent to change it — one incoming parent edge per node is allowed.`);
      }
      if (wouldCreateParentCycle(fromId, toId)) {
        throw new Error('Parent edge rejected: it would create a parent cycle.');
      }
    }
    pushUndo('add-edge');
    const ws = activeWorkspace();
    const edge = { id: genId('edge'), workspaceId: ws.id, fromId, toId, type, label: String(label || ''), createdAt: nowMs() };
    s.edges = [...s.edges, edge];
    s.selectedEdgeId = edge.id;
    s.selectedNodeId = null;
    syncOp('edge', edge.id, 'edge.upsert', edge);
    afterMutation();
    toast(`Connected: ${type} edge created.`, 'success');
    return edge;
  }

  async function removeEdge(id) {
    const edge = s.edges.find((e) => e.id === id);
    if (!edge) throw new Error(`Edge ${id} not found.`);
    pushUndo('remove-edge');
    s.edges = s.edges.filter((e) => e.id !== id);
    if (s.selectedEdgeId === id) s.selectedEdgeId = null;
    syncOp('edge', id, 'edge.delete', { id });
    afterMutation();
    return edge;
  }

  async function deleteNode(id, strategy = 'cancel') {
    const node = nodeById(id);
    if (!node) throw new Error(`Node ${id} not found.`);
    const ws = activeWorkspace();
    if (id === ws.rootNodeId) throw new Error('The workspace root cannot be deleted. Create another root first or delete the whole workspace.');
    if (strategy === 'cancel') return { deleted: false, strategy: 'cancel' };
    if (!['reparent', 'subtree'].includes(strategy)) throw new Error(`Unknown delete strategy "${strategy}". Use reparent, subtree, or cancel.`);

    pushUndo('delete-node');
    const childIds = childrenOf(id);
    const descendantSet = new Set([id]);
    const collect = (nid) => {
      for (const c of childrenOf(nid)) {
        if (!descendantSet.has(c)) {
          descendantSet.add(c);
          collect(c);
        }
      }
    };
    collect(id);

    if (strategy === 'subtree') {
      s.nodes = s.nodes.filter((n) => !descendantSet.has(n.id));
      s.edges = s.edges.filter(
        (e) => !descendantSet.has(e.fromId) && !descendantSet.has(e.toId)
      );
      for (const did of descendantSet) syncOp('node', did, 'node.delete', { id: did });
    } else {
      // reparent children to the deleted node's parent
      const incoming = parentEdgeOf(id);
      const newParent = incoming ? incoming.fromId : null;
      const removeEdges = new Set(childIds.map((cid) => s.edges.find((e) => e.type === 'parent' && e.toId === cid)?.id).filter(Boolean));
      removeEdges.add(incoming?.id);
      s.edges = s.edges.filter((e) => !removeEdges.has(e.id) && e.toId !== id && e.fromId !== id);
      if (newParent) {
        const t = nowMs();
        for (const cid of childIds) {
          const edge = { id: genId('edge'), workspaceId: ws.id, fromId: newParent, toId: cid, type: 'parent', label: '', createdAt: t };
          s.edges = [...s.edges, edge];
        }
      }
      s.nodes = s.nodes.filter((n) => n.id !== id);
      syncOp('node', id, 'node.delete', { id });
    }

    if (s.selectedNodeId && !nodeById(s.selectedNodeId)) s.selectedNodeId = ws.rootNodeId;
    s.multiSelectedIds = s.multiSelectedIds.filter((mid) => nodeById(mid));
    s.pathNodes = s.pathNodes.filter((pid) => nodeById(pid));
    afterMutation();
    toast(strategy === 'subtree' ? 'Subtree deleted.' : 'Node deleted; children reparented.', 'success');
    return { deleted: true, strategy };
  }

  async function setCollapsed(id, collapsed) {
    const node = nodeById(id);
    if (!node) throw new Error(`Node ${id} not found.`);
    node.collapsed = Boolean(collapsed);
    node.updatedAt = nowMs();
    s.nodes = [...s.nodes];
    afterMutation();
  }

  async function bulkTagEdit(nodeIds, addTags = [], removeTags = []) {
    if (!Array.isArray(nodeIds) || nodeIds.length === 0) throw new Error('Select at least one node.');
    pushUndo('bulk-tag');
    const add = addTags.map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean);
    const remove = new Set(removeTags.map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean));
    let changed = 0;
    for (const id of nodeIds) {
      const node = nodeById(id);
      if (!node) continue;
      const tags = new Set(node.tags || []);
      for (const r of remove) tags.delete(r);
      for (const a of add) tags.add(a);
      node.tags = [...tags].slice(0, 32);
      node.updatedAt = nowMs();
      changed += 1;
    }
    s.nodes = [...s.nodes];
    if (changed > 0) {
      afterMutation();
      toast(`Tags updated on ${changed} node(s).`, 'success');
    }
    return changed;
  }

  /* ---------------------------------------------------- layout */

  async function setLayout(mode) {
    requireWorkspace();
    if (!LAYOUT_MODES.includes(mode)) throw new Error(`Unknown layout "${mode}". Allowed: ${LAYOUT_MODES.join(', ')}.`);
    pushUndo('layout');
    const ws = activeWorkspace();
    ws.layoutMode = mode;
    s.layoutMode = mode;
    recomputeLayoutPositions(true);
    s.nodes = [...s.nodes];
    afterMutation();
    toast(`Layout: ${mode}. Presentation only — hierarchy unchanged.`, 'info');
    if (mode === 'force') scheduleForceLayout();
    return mode;
  }

  let forceRequestId = 0;
  function scheduleForceLayout() {
    if (typeof Worker === 'undefined') return; // main-thread fallback used by computeLayout
    const requestId = ++forceRequestId;
    try {
      const worker = new Worker(new URL('../graph/graph.worker.js', import.meta.url), { type: 'module' });
      const seed = forceSeedPositions(s.nodes);
      const seedObj = {};
      for (const [k, v] of seed) seedObj[k] = v;
      worker.postMessage({
        type: 'force',
        requestId,
        nodes: s.nodes.map((n) => ({ id: n.id })),
        edges: s.edges.map((e) => ({ id: e.id, fromId: e.fromId, toId: e.toId, type: e.type })),
        seedPositions: seedObj,
        iterations: 140
      });
      worker.onmessage = (ev) => {
        if (ev.data && ev.data.type === 'force-result' && ev.data.requestId === forceRequestId) {
          if (s.layoutMode !== 'force') {
            worker.terminate();
            return;
          }
          for (const n of s.nodes) {
            const p = ev.data.positions[n.id];
            if (p) n.positionMilli = { x: Math.round(p.x), y: Math.round(p.y) };
          }
          s.nodes = [...s.nodes];
          schedulePersist();
          worker.terminate();
        }
      };
      worker.onerror = () => worker.terminate();
    } catch {
      /* fallback positions already applied */
    }
  }

  function applyLayoutToViewOnly() {
    recomputeLayoutPositions(true);
    s.nodes = [...s.nodes];
    schedulePersist();
  }

  /* ---------------------------------------------------- selection & search */

  function selectNode(id, { additive = false } = {}) {
    if (id && !nodeById(id)) return;
    if (additive) {
      const set = new Set(s.multiSelectedIds);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      s.multiSelectedIds = [...set];
      s.selectedNodeId = id;
    } else {
      s.selectedNodeId = id;
      s.multiSelectedIds = id ? [id] : [];
      s.selectedEdgeId = null;
    }
  }

  function selectEdge(id) {
    s.selectedEdgeId = s.edges.some((e) => e.id === id) ? id : null;
    if (s.selectedEdgeId) s.selectedNodeId = null;
  }

  function clearSelection() {
    s.selectedNodeId = null;
    s.selectedEdgeId = null;
    s.multiSelectedIds = [];
    s.connectFromId = null;
    s.relationshipTool = null;
  }

  function setRelationshipTool(type) {
    if (type === null) {
      s.relationshipTool = null;
      s.connectFromId = null;
      return;
    }
    if (!EDGE_TYPES.includes(type)) throw new Error(`Unknown relationship tool "${type}".`);
    s.relationshipTool = type;
    toast(`Relationship tool: ${type}. Click a source node, then a target node.`, 'info', 3500);
  }

  function runSearch(query, filters = s.searchFilters) {
    s.searchQuery = query;
    s.searchFilters = { ...s.searchFilters, ...filters };
    const q = String(query || '').trim().toLowerCase();
    const f = s.searchFilters;
    if (!q && !f.kind && !f.tag && !f.edgeType && !f.connectivity) {
      s.searchResults = [];
      return [];
    }
    const connectedIds = new Set();
    for (const e of s.edges) {
      connectedIds.add(e.fromId);
      connectedIds.add(e.toId);
    }
    const results = [];
    for (const node of s.nodes) {
      if (f.kind && node.kind !== f.kind) continue;
      if (f.tag && !(node.tags || []).includes(f.tag)) continue;
      if (f.connectivity === 'connected' && !connectedIds.has(node.id)) continue;
      if (f.connectivity === 'disconnected' && connectedIds.has(node.id)) continue;
      if (f.edgeType) {
        const hasType = s.edges.some(
          (e) => e.type === f.edgeType && (e.fromId === node.id || e.toId === node.id)
        );
        if (!hasType) continue;
      }
      if (q) {
        const haystack = [
          node.title,
          node.body,
          ...(node.tags || []),
          ...((node.sourceNotes || []).flatMap((sn) => [sn.title, sn.url, sn.quotation, sn.date]))
        ]
          .join('\n')
          .toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      let score = 0;
      if (q) {
        if (node.title.toLowerCase().includes(q)) score += 100;
        if ((node.tags || []).some((t) => t.toLowerCase().includes(q))) score += 40;
        if ((node.body || '').toLowerCase().includes(q)) score += 20;
      }
      results.push({ node, score });
    }
    results.sort((a, b) => b.score - a.score || byId(a.node, b.node));
    s.searchResults = results;
    return results;
  }

  function findPath(fromId, toId) {
    const path = shortestPath({ nodes: s.nodes, edges: s.edges, fromId, toId });
    s.pathNodes = path;
    s.pathFromId = fromId;
    s.pathToId = toId;
    if (path.length > 0) {
      s.selectedNodeId = toId;
      toast(`Shortest path: ${path.length} hop${path.length === 1 ? '' : 's'} (${path.join(' → ')}).`, 'success', 5000);
    } else {
      toast('No path exists between those nodes.', 'warning');
    }
    return path;
  }

  function clearPath() {
    s.pathNodes = [];
    s.pathFromId = null;
    s.pathToId = null;
  }

  /* ---------------------------------------------------- audit & doctor */

  function runStructureAudit() {
    requireWorkspace();
    const findings = auditGraph({
      rootNodeId: activeWorkspace()?.rootNodeId ?? '',
      nodes: s.nodes,
      edges: s.edges
    });
    s.auditFindings = findings;
    s.auditRanAt = nowMs();
    bumpCounter('audits');
    return findings;
  }

  /** Safe, explicit repairs — each requires an explicit user action. */
  async function repairFinding(finding, action, option = null) {
    if (!finding) throw new Error('No finding selected.');
    pushUndo('repair');
    const { rule_id: rule, subject_id: subject, related_id: related } = finding;
    switch (`${rule}:${action}`) {
      case 'DANGLING_EDGE:remove': {
        s.edges = s.edges.filter((e) => e.id !== subject);
        break;
      }
      case 'UNKNOWN_EDGE_TYPE:remove':
      case 'SELF_LINK:remove': {
        s.edges = s.edges.filter((e) => e.id !== subject);
        break;
      }
      case 'UNKNOWN_EDGE_TYPE:retype': {
        if (!EDGE_TYPES.includes(option)) throw new Error('Choose a valid replacement edge type.');
        const edge = s.edges.find((e) => e.id === subject);
        if (!edge) throw new Error('Edge not found.');
        edge.type = option;
        break;
      }
      case 'DUPLICATE_EDGE:remove': {
        s.edges = s.edges.filter((e) => e.id !== subject);
        break;
      }
      case 'MULTIPLE_PARENTS:keep': {
        // option = edge id to keep; remove other incoming parent edges of subject
        if (!option) throw new Error('Choose which parent edge to keep.');
        const keep = s.edges.find((e) => e.id === option);
        if (!keep || keep.toId !== subject || keep.type !== 'parent') throw new Error('Chosen edge is not an incoming parent edge of this node.');
        s.edges = s.edges.filter((e) => !(e.type === 'parent' && e.toId === subject && e.id !== option));
        break;
      }
      case 'PARENT_CYCLE:break': {
        // option = id of a parent edge inside the cycle to remove
        const edge = s.edges.find((e) => e.id === option);
        if (!edge || edge.type !== 'parent') throw new Error('Choose a parent edge inside the cycle to remove.');
        s.edges = s.edges.filter((e) => e.id !== option);
        break;
      }
      case 'ORPHAN_NODE:connect': {
        const ws = activeWorkspace();
        if (!ws?.rootNodeId || !nodeById(ws.rootNodeId)) throw new Error('Workspace root unavailable.');
        if (subject === ws.rootNodeId) throw new Error('The root cannot be connected to itself.');
        if (s.edges.some((e) => e.type === 'parent' && e.toId === subject)) break;
        s.edges = [...s.edges, { id: genId('edge'), workspaceId: ws.id, fromId: ws.rootNodeId, toId: subject, type: 'parent', label: '', createdAt: nowMs() }];
        break;
      }
      case 'ORPHAN_NODE:delete': {
        const result = await deleteNode(subject, 'subtree');
        if (!result.deleted) return result;
        break;
      }
      case 'UNREACHABLE_NODE:attach': {
        const ws = activeWorkspace();
        if (!ws?.rootNodeId) throw new Error('Workspace root unavailable.');
        if (s.edges.some((e) => e.type === 'parent' && e.toId === subject)) break;
        s.edges = [...s.edges, { id: genId('edge'), workspaceId: ws.id, fromId: ws.rootNodeId, toId: subject, type: 'parent', label: '', createdAt: nowMs() }];
        break;
      }
      case 'MISSING_ROOT:adopt': {
        const ws = activeWorkspace();
        const candidate = option || s.nodes.map((n) => n.id).sort()[0];
        if (!candidate || !nodeById(candidate)) throw new Error('Choose an existing node to adopt as root.');
        ws.rootNodeId = candidate;
        break;
      }
      default:
        throw new Error(`No repair action "${action}" for rule ${rule}.`);
    }
    s.nodes = [...s.nodes];
    s.edges = [...s.edges];
    afterMutation();
    runStructureAudit();
    toast(`Repair applied: ${rule} → ${action}${option ? ` (${option})` : ''}.`, 'success');
    return { ok: true };
  }

  /* ---------------------------------------------------- revisions */

  async function saveRevision(name = 'Manual save', { autosave = false } = {}) {
    requireWorkspace();
    validateIdCreation();
    const ws = activeWorkspace();
    const revisionId = genId('rev');
    const record = {
      revisionId,
      workspaceId: ws.id,
      name: String(name || 'Unnamed').slice(0, 120),
      autosave: Boolean(autosave),
      createdAt: nowMs(),
      workspace: clone(ws),
      nodes: clone(s.nodes),
      edges: clone(s.edges),
      summary: { nodes: s.nodes.length, edges: s.edges.length }
    };
    await vault.put('revisions', record);
    s.revisions = [record, ...s.revisions].slice(0, 100);
    bumpCounter('revisionsSaved');
    if (!autosave) toast(`Revision “${record.name}” saved (${record.summary.nodes} nodes, ${record.summary.edges} edges).`, 'success');
    return record;
  }

  async function deleteRevision(revisionId) {
    await vault.delete('revisions', revisionId);
    s.revisions = s.revisions.filter((r) => r.revisionId !== revisionId);
    if (s.revisionDiff && (s.revisionDiff.a === revisionId || s.revisionDiff.b === revisionId)) {
      s.revisionDiff = null;
    }
  }

  function diffRevisions(revA, revB) {
    if (!revA || !revB) throw new Error('Pick two revisions to compare.');
    const a = { nodes: new Map(revA.nodes.map((n) => [n.id, n])), edges: new Map(revA.edges.map((e) => [e.id, e])) };
    const b = { nodes: new Map(revB.nodes.map((n) => [n.id, n])), edges: new Map(revB.edges.map((e) => [e.id, e])) };

    const nodeDiff = [];
    for (const [id, node] of b.nodes) {
      if (!a.nodes.has(id)) nodeDiff.push({ id, change: 'added', after: node });
      else if (JSON.stringify(a.nodes.get(id)) !== JSON.stringify(node)) {
        const before = a.nodes.get(id);
        const fields = [];
        for (const key of new Set([...Object.keys(before), ...Object.keys(node)])) {
          if (JSON.stringify(before[key]) !== JSON.stringify(node[key])) fields.push(key);
        }
        nodeDiff.push({ id, change: 'modified', fields, before, after: node });
      }
    }
    for (const [id, node] of a.nodes) {
      if (!b.nodes.has(id)) nodeDiff.push({ id, change: 'removed', before: node });
    }
    const edgeDiff = [];
    for (const [id, edge] of b.edges) {
      if (!a.edges.has(id)) edgeDiff.push({ id, change: 'added', after: edge });
      else if (JSON.stringify(a.edges.get(id)) !== JSON.stringify(edge)) edgeDiff.push({ id, change: 'modified', before: a.edges.get(id), after: edge });
    }
    for (const [id, edge] of a.edges) {
      if (!b.edges.has(id)) edgeDiff.push({ id, change: 'removed', before: edge });
    }
    nodeDiff.sort((x, y) => (x.id < y.id ? -1 : 1));
    edgeDiff.sort((x, y) => (x.id < y.id ? -1 : 1));
    return { a: revA.revisionId, b: revB.revisionId, nodes: nodeDiff, edges: edgeDiff };
  }

  function compareRevisions(revisionIdA, revisionIdB) {
    const revA = s.revisions.find((r) => r.revisionId === revisionIdA);
    const revB = s.revisions.find((r) => r.revisionId === revisionIdB);
    s.revisionDiff = diffRevisions(revA, revB);
    return s.revisionDiff;
  }

  async function restoreRevision(revisionId) {
    const rev = s.revisions.find((r) => r.revisionId === revisionId);
    if (!rev) throw new Error(`Revision ${revisionId} not found.`);
    // preserve the current state before restoring
    const pre = await saveRevision('Pre-restore snapshot');
    pushUndo('restore-revision');
    const ws = { ...clone(rev.workspace), updatedAt: nowMs(), revision: (rev.workspace.revision || 0) + 1 };
    s.workspaces = s.workspaces.map((w) => (w.id === ws.id ? ws : w));
    s.nodes = clone(rev.nodes);
    s.edges = clone(rev.edges);
    s.layoutMode = ws.layoutMode || 'tree';
    const healed = normalizePositions(s.nodes);
    if (healed.invalid > 0) recomputeLayoutPositions(true);
    if (s.selectedNodeId && !nodeById(s.selectedNodeId)) s.selectedNodeId = ws.rootNodeId;
    await persistCurrent();
    runStructureAudit();
    toast(`Restored revision “${rev.name}”. Previous state preserved as “${pre.name}”.`, 'success', 6000);
    return rev;
  }

  /* ---------------------------------------------------- markdown */

  function setMarkdownDraft(text) {
    s.markdownDraft = String(text);
    try {
      const parsed = parseMarkdownOutline(s.markdownDraft);
      const flat = flattenParsedTree(parsed.roots);
      const resolutions = resolveWikilinks(parsed.wikilinks, flat);
      s.markdownPreview = {
        roots: parsed.roots,
        flatCount: flat.length,
        warnings: parsed.warnings,
        resolutions,
        edgeLines: parsed.edgeLines
      };
    } catch (err) {
      s.markdownPreview = { roots: [], flatCount: 0, warnings: [{ level: 'error', message: String(err && err.message ? err.message : err) }], resolutions: [], edgeLines: [] };
    }
  }

  function exportMarkdownText() {
    requireWorkspace();
    bumpCounter('exports');
    return exportMarkdown({ workspace: activeWorkspace(), nodes: s.nodes, edges: s.edges });
  }

  async function importMarkdown(text, mode = 'new') {
    requireWorkspace();
    validateIdCreation();
    if (typeof text !== 'string' || text.trim().length === 0) throw new Error('Nothing to import — the Markdown text is empty.');
    const parsed = parseMarkdownOutline(text);
    const fatal = parsed.warnings.find((w) => w.level === 'error');
    if (fatal && parsed.roots.length === 0) throw new Error(fatal.message);
    if (mode !== 'new' && mode !== 'merge') throw new Error('Import mode must be "new" or "merge".');

    const flat = flattenParsedTree(parsed.roots);
    if (flat.length === 0) throw new Error('No nodes could be parsed from the Markdown.');

    if (mode === 'new') {
      const t = nowMs();
      const wsId = genId('ws');
      const title = flat[0].title.slice(0, 200);
      const workspace = {
        schemaVersion: 1,
        id: wsId,
        title,
        rootNodeId: null,
        createdAt: t,
        updatedAt: t,
        revision: 1,
        layoutMode: 'tree',
        view: { zoomMilli: 1000, panXMilli: 0, panYMilli: 0 },
        settings: { snapping: true, reducedMotion: false, showMinimap: true }
      };
      const idMap = new Map(flat.map((n) => [n.id, genId('node')]));
      const nodes = flat.map((n, i) => ({
        id: idMap.get(n.id),
        workspaceId: wsId,
        kind: n.kind,
        title: n.title,
        body: n.body,
        tags: [...n.tags],
        sourceNotes: [],
        positionMilli: { x: 0, y: 0 },
        order: i,
        collapsed: false,
        createdAt: t,
        updatedAt: t
      }));
      const edges = [];
      for (const n of flat) {
        if (n.parentId) {
          edges.push({
            id: genId('edge'),
            workspaceId: wsId,
            fromId: idMap.get(n.parentId),
            toId: idMap.get(n.id),
            type: 'parent',
            label: '',
            createdAt: t
          });
        }
      }
      workspace.rootNodeId = idMap.get(flat[0].id);
      // wikilink resolution on the fresh id space
      const flatWithIds = flat.map((n) => ({ ...n, id: idMap.get(n.id), title: n.title }));
      const resolutions = resolveWikilinks(
        parsed.wikilinks.map((l) => ({ ...l, fromNode: { ...l.fromNode, id: idMap.get(l.fromNode.id) || l.fromNode.id } })),
        flatWithIds
      );
      for (const res of resolutions) {
        if (res.status === 'resolved' && res.matchIds[0]) {
          const fromId = parsed.wikilinks.find((l) => l.fromNode.title === res.fromTitle)?.fromNode.id;
          const realFrom = fromId ? idMap.get(fromId) : null;
          if (realFrom && realFrom !== res.matchIds[0]) {
            const dup = edges.some((e) => e.fromId === realFrom && e.toId === res.matchIds[0] && e.type === 'reference');
            if (!dup) edges.push({ id: genId('edge'), workspaceId: wsId, fromId: realFrom, toId: res.matchIds[0], type: 'reference', label: 'wikilink', createdAt: t });
          }
        }
      }
      // relationship appendix edges
      const titleToId = new Map(flatWithIds.map((n) => [n.title, n.id]));
      const appendix = [];
      const appendixAmbiguous = [];
      for (const line of parsed.edgeLines) {
        const fromId = titleToId.get(line.from);
        const toId = titleToId.get(line.to);
        if (fromId && toId && fromId !== toId) {
          edges.push({ id: genId('edge'), workspaceId: wsId, fromId, toId, type: line.type, label: 'imported', createdAt: t });
          appendix.push(line);
        } else {
          appendixAmbiguous.push(line);
        }
      }
      const positions = computeLayout('tree', nodes, edges, workspace.rootNodeId, new Set());
      for (const n of nodes) n.positionMilli = positions.get(n.id) || { x: 0, y: 0 };

      s.workspaces = [...s.workspaces, workspace];
      s.activeWorkspaceId = wsId;
      s.nodes = nodes;
      s.edges = edges;
      s.layoutMode = 'tree';
      s.undoStack = [];
      s.redoStack = [];
      s.selectedNodeId = workspace.rootNodeId;
      await vault.put('workspaces', workspace);
      await vault.putEntities(wsId, nodes, edges);
      bumpCounter('imports');
      s.markdownImportResult = {
        mode,
        created: nodes.length,
        edges: edges.length,
        warnings: parsed.warnings,
        resolutions,
        appendix,
        appendixAmbiguous
      };
      toast(`Imported ${nodes.length} nodes into new workspace “${workspace.title}”.`, 'success');
      return s.markdownImportResult;
    }

    // merge mode — caller must have confirmed
    requireWorkspace();
    pushUndo('import-merge');
    const ws = activeWorkspace();
    const t = nowMs();
    const idMap = new Map(flat.map((n) => [n.id, genId('node')]));
    const existingTitles = new Set(s.nodes.map((n) => n.title));
    const nodes = [];
    for (const n of flat) {
      let finalId = idMap.get(n.id);
      if (existingTitles.has(n.title)) {
        // merge into the existing uniquely-titled node instead of duplicating
        const existing = s.nodes.find((x) => x.title === n.title);
        finalId = existing.id;
        idMap.set(n.id, finalId);
        continue;
      }
      nodes.push({
        id: finalId,
        workspaceId: ws.id,
        kind: n.kind,
        title: n.title,
        body: n.body,
        tags: [...n.tags],
        sourceNotes: [],
        positionMilli: { x: 0, y: 0 },
        order: s.nodes.length + nodes.length,
        collapsed: false,
        createdAt: t,
        updatedAt: t
      });
    }
    const edges = [];
    for (const n of flat) {
      if (n.parentId) {
        const fromId = idMap.get(n.parentId);
        const toId = idMap.get(n.id);
        if (fromId && toId && fromId !== toId && !s.edges.some((e) => e.type === 'parent' && e.toId === toId)) {
          edges.push({ id: genId('edge'), workspaceId: ws.id, fromId, toId, type: 'parent', label: '', createdAt: t });
        }
      }
    }
    const mergedNodes = [...s.nodes, ...nodes];
    const positions = computeLayout(ws.layoutMode || 'tree', mergedNodes, [...s.edges, ...edges], ws.rootNodeId, new Set());
    for (const n of nodes) n.positionMilli = positions.get(n.id) || { x: 0, y: 0 };
    s.nodes = mergedNodes;
    s.edges = [...s.edges, ...edges];
    await vault.putEntities(ws.id, s.nodes, s.edges);
    bumpCounter('imports');
    const resolutions = resolveWikilinks(parsed.wikilinks, flat);
    s.markdownImportResult = {
      mode,
      created: nodes.length,
      edges: edges.length,
      warnings: parsed.warnings,
      resolutions,
      appendix: [],
      appendixAmbiguous: []
    };
    afterMutation();
    toast(`Merged ${nodes.length} new node(s) into “${ws.title}”.`, 'success');
    return s.markdownImportResult;
  }

  /* ---------------------------------------------------- exports */

  function beginExport(label) {
    s.exportProgress = { active: true, label, percent: 5 };
    s.processing = true;
  }

  function setExportProgress(percent) {
    s.exportProgress = { ...s.exportProgress, percent: Math.max(0, Math.min(100, Math.round(percent))) };
  }

  function endExport(label, bytes, sha) {
    s.exportProgress = { active: false, label: '', percent: 100 };
    s.processing = false;
    s.lastExport = { label, at: nowMs(), bytes, sha256: sha || '' };
    bumpCounter('exports');
  }

  async function exportJSON() {
    requireWorkspace();
    beginExport('JSON');
    const { text, bytes } = exportCanonicalJSON({ workspace: activeWorkspace(), nodes: s.nodes, edges: s.edges });
    const sha = await sha256Hex(bytes);
    downloadBytes(bytes, `${slug(activeWorkspace().title)}.json`, 'application/json');
    endExport('JSON', bytes.length, sha);
    toast(`Exported canonical JSON (${bytes.length} bytes, sha256 ${sha.slice(0, 16)}…).`, 'success');
    return { bytes, sha };
  }

  async function exportMarkdownDownload() {
    requireWorkspace();
    beginExport('Markdown');
    const { text, bytes, lossReport } = exportMarkdownText();
    const sha = await sha256Hex(bytes);
    downloadBytes(bytes, `${slug(activeWorkspace().title)}.md`, 'text/markdown');
    endExport('Markdown', bytes.length, sha);
    toast(`Exported Markdown (${bytes.length} bytes) with ${lossReport.length} loss-report item(s).`, 'success');
    return { bytes, sha, lossReport, text };
  }

  async function exportMermaidDownload() {
    requireWorkspace();
    beginExport('Mermaid');
    const { bytes } = exportMermaidFile({ workspace: activeWorkspace(), nodes: s.nodes, edges: s.edges });
    const sha = await sha256Hex(bytes);
    downloadBytes(bytes, `${slug(activeWorkspace().title)}.mmd`, 'text/plain');
    endExport('Mermaid', bytes.length, sha);
    return { bytes, sha };
  }

  async function exportSVGDownload() {
    requireWorkspace();
    beginExport('SVG');
    const { svg, width, height } = exportSVG({ workspace: activeWorkspace(), nodes: s.nodes, edges: s.edges, theme: s.theme });
    const bytes = new TextEncoder().encode(svg);
    const sha = await sha256Hex(bytes);
    downloadBytes(bytes, `${slug(activeWorkspace().title)}.svg`, 'image/svg+xml');
    endExport('SVG', bytes.length, sha);
    toast(`Exported SVG (${width}×${height}, ${bytes.length} bytes).`, 'success');
    return { bytes, sha, width, height };
  }

  async function exportPNGDownload() {
    requireWorkspace();
    beginExport('PNG');
    setExportProgress(30);
    const { bytes, width, height } = await exportPNG({ workspace: activeWorkspace(), nodes: s.nodes, edges: s.edges, theme: s.theme });
    setExportProgress(90);
    const sha = await sha256Hex(bytes);
    downloadBytes(bytes, `${slug(activeWorkspace().title)}.png`, 'image/png');
    endExport('PNG', bytes.length, sha);
    toast(`Exported PNG (${width}×${height}, ${bytes.length} bytes).`, 'success');
    return { bytes, sha, width, height };
  }

  async function exportZIP({ includeAttachments = false, attachments = [] } = {}) {
    requireWorkspace();
    beginExport('Project ZIP');
    let atts = attachments;
    if (includeAttachments && atts.length === 0) {
      const stored = await vault.listAttachments(s.activeWorkspaceId);
      atts = stored
        .filter((a) => a.blob instanceof Blob)
        .map((a) => ({ name: a.name, bytes: undefined, blob: a.blob }));
      // convert blobs to bytes
      const resolved = [];
      for (const a of atts) {
        try {
          resolved.push({ name: a.name, bytes: new Uint8Array(await a.blob.arrayBuffer()) });
        } catch {
          /* missing attachment blob — reported in manifest as skipped */
        }
      }
      atts = resolved;
    }
    const { bytes, manifest } = exportProjectZIP({
      workspace: activeWorkspace(),
      nodes: s.nodes,
      edges: s.edges,
      attachments: atts,
      includeAttachments
    });
    const sha = await sha256Hex(bytes);
    downloadBytes(bytes, `${slug(activeWorkspace().title)}.zip`, 'application/zip');
    endExport('Project ZIP', bytes.length, sha);
    toast(`Exported project ZIP (${bytes.length} bytes, ${manifest.attachments.length} attachment(s)).`, 'success');
    return { bytes, sha, manifest };
  }

  /* ---------------------------------------------------- share pack */

  async function exportPack() {
    requireWorkspace();
    beginExport('Share pack');
    const { pack, decodedBytes, packedBytes } = createSharePack({
      workspace: activeWorkspace(),
      nodes: s.nodes,
      edges: s.edges
    });
    const bytes = new TextEncoder().encode(pack);
    const sha = await sha256Hex(bytes);
    downloadBytes(bytes, `${slug(activeWorkspace().title)}.mindpack.txt`, 'text/plain');
    endExport('Share pack', bytes.length, sha);
    toast(`Share pack encoded: ${packedBytes} bytes packed / ${decodedBytes} bytes decoded.`, 'success', 5500);
    return { pack, decodedBytes, packedBytes, sha };
  }

  async function importPack(text) {
    // Fully parse + validate BEFORE touching the active workspace.
    const payload = parseSharePack(text);
    validateIdCreation();
    pushUndo('import-pack');
    const t = nowMs();
    const wsId = genId('ws');
    const idMap = new Map();
    const existingIds = new Set(payload.nodes.map((n) => n.id));
    for (const n of payload.nodes) idMap.set(n.id, existingIds.has(n.id) ? n.id : n.id);
    const workspace = {
      ...payload.workspace,
      id: wsId,
      createdAt: payload.workspace.createdAt || t,
      updatedAt: t,
      revision: 1
    };
    const nodes = payload.nodes.map((n) => ({ ...n, workspaceId: wsId }));
    const edges = payload.edges.map((e) => ({ ...e, workspaceId: wsId }));
    if (!nodes.some((n) => n.id === workspace.rootNodeId)) {
      workspace.rootNodeId = nodes[0]?.id || null;
    }
    s.workspaces = [...s.workspaces, workspace];
    s.activeWorkspaceId = wsId;
    s.nodes = nodes;
    s.edges = edges;
    s.layoutMode = workspace.layoutMode || 'tree';
    s.undoStack = [];
    s.redoStack = [];
    s.selectedNodeId = workspace.rootNodeId;
    s.revisions = [];
    await vault.put('workspaces', workspace);
    await vault.putEntities(wsId, nodes, edges);
    bumpCounter('imports');
    toast(`Share pack imported: “${workspace.title}” (${nodes.length} nodes, ${edges.length} edges).`, 'success');
    return { workspace, nodes: nodes.length, edges: edges.length };
  }

  /* ---------------------------------------------------- undo / redo */

  async function undo() {
    if (s.undoStack.length === 0) return false;
    const entry = s.undoStack[s.undoStack.length - 1];
    s.undoStack = s.undoStack.slice(0, -1);
    s.redoStack = [...s.redoStack, { label: entry.label, state: snapshot(), at: nowMs() }].slice(-UNDO_LIMIT);
    applySnapshot(entry.state);
    bumpCounter('undos');
    toast(`Undo: ${entry.label}.`, 'info', 2200);
    return true;
  }

  async function redo() {
    if (s.redoStack.length === 0) return false;
    const entry = s.redoStack[s.redoStack.length - 1];
    s.redoStack = s.redoStack.slice(0, -1);
    s.undoStack = [...s.undoStack, { label: entry.label, state: snapshot(), at: nowMs() }].slice(-UNDO_LIMIT);
    applySnapshot(entry.state);
    toast(`Redo: ${entry.label}.`, 'info', 2200);
    return true;
  }

  /* ---------------------------------------------------- view / theme / role */

  function setView(view) {
    if (!VIEWS.includes(view)) throw new Error(`Unknown view "${view}".`);
    if (view === 'evidence' && !can('evidence')) {
      toast('Evidence Matrix requires the Pro role (local presentation preference — editing is never paywalled).', 'warning', 5500);
      return;
    }
    if (view === 'admin' && !can('admin')) {
      toast('Admin Inspector requires the Admin role (local presentation preference).', 'warning', 5500);
      return;
    }
    s.activeView = view;
    closeDrawers();
  }

  function setTheme(theme) {
    if (!THEMES.includes(theme)) throw new Error(`Unknown theme "${theme}".`);
    s.theme = theme;
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('mind-atlas-theme', theme);
    } catch {
      /* non-fatal */
    }
  }

  function setAssistMode(on) {
    s.assistMode = Boolean(on);
    document.documentElement.dataset.reducedMotion = on ? 'true' : 'false';
  }

  function setRole(role) {
    if (!ROLES.includes(role)) throw new Error(`Unknown role "${role}".`);
    s.rbacRole = role;
    if (role === 'standard' && (s.activeView === 'evidence' || s.activeView === 'admin')) {
      s.activeView = 'map';
    }
    if (role === 'pro' && s.activeView === 'admin') s.activeView = 'map';
    toast(`Role: ${role.toUpperCase()} — a local interface preference, not an account.`, 'info');
  }

  function can(feature) {
    const role = s.rbacRole;
    switch (feature) {
      case 'canvas':
      case 'outline':
      case 'markdown':
      case 'search':
      case 'export':
        return true;
      case 'advancedFilters':
      case 'pathNavigation':
      case 'evidence':
      case 'revisionDiff':
        return role === 'pro' || role === 'admin';
      case 'admin':
      case 'parity':
      case 'vault':
      case 'syncQueue':
      case 'diagnostics':
        return role === 'admin';
      default:
        return true;
    }
  }

  function setFrameMode(mode) {
    if (!['desktop', 'apk'].includes(mode)) throw new Error('Frame mode must be desktop or apk.');
    s.frameMode = mode;
  }

  function toggleDrawer(name, force) {
    if (!(name in s.drawers)) throw new Error(`Unknown drawer "${name}".`);
    const next = force === undefined ? !s.drawers[name] : Boolean(force);
    s.drawers = { ...s.drawers, [name]: next };
    if (next) {
      for (const key of Object.keys(s.drawers)) {
        if (key !== name) s.drawers[key] = false;
      }
    }
  }

  function closeDrawers() {
    s.drawers = { workspaces: false, inspector: false, search: false, apk: false };
  }

  function anyDrawerOpen() {
    return Object.values(s.drawers).some(Boolean);
  }

  /* ---------------------------------------------------- sync controls */

  function setSyncEndpoint(url) {
    if (!syncQueue) return;
    syncQueue.setEndpoint(url);
    refreshSync();
  }

  async function testSyncConnection() {
    if (!syncQueue) return null;
    const result = await syncQueue.testConnection();
    refreshSync();
    return result;
  }

  async function runSyncSimulation() {
    if (!syncQueue) return null;
    const result = await syncQueue.runSimulation();
    s.syncSimResult = result;
    refreshSync();
    return result;
  }

  function stopSyncSimulation() {
    if (!syncQueue) return;
    syncQueue.resetSimulator();
    s.syncSimResult = null;
    refreshSync();
  }

  async function flushSync() {
    if (!syncQueue) return null;
    const result = await syncQueue.flush();
    refreshSync();
    return result;
  }

  /* ---------------------------------------------------- demo */

  async function runGraphDemo() {
    validateIdGeneration();
    const existing = s.workspaces.find((w) => w.demo && w.title === 'Knowledge Atlas: Solar Garden');
    if (existing) {
      await openWorkspace(existing.id);
      toast('Opened the generated demo workspace.', 'success');
      return existing;
    }
    const demo = buildDemoWorkspace();
    s.workspaces = [...s.workspaces, demo.workspace];
    s.activeWorkspaceId = demo.workspace.id;
    s.nodes = demo.nodes;
    s.edges = demo.edges;
    s.layoutMode = 'tree';
    s.undoStack = [];
    s.redoStack = [];
    s.selectedNodeId = demo.workspace.rootNodeId;
    await vault.put('workspaces', demo.workspace);
    await vault.putEntities(demo.workspace.id, demo.nodes, demo.edges);
    toast('Generated demo workspace ready (GENERATED DEMO).', 'success');
    return demo.workspace;
  }

  function validateIdGeneration() {
    if (!secureIdAvailable()) {
      s.idCreationLocked = true;
      throw new Error('Secure randomness (crypto.getRandomValues) is unavailable — actions that create IDs are disabled. Probing capabilities…');
    }
  }

  /* ---------------------------------------------------- public API */

  return {
    state: s,
    get undoAvailable() {
      return s.undoStack.length > 0;
    },
    get redoAvailable() {
      return s.redoStack.length > 0;
    },
    // lifecycle
    init,
    dismissSplash,
    probeCapabilities,
    // workspaces
    createWorkspace,
    openWorkspace,
    renameWorkspace,
    duplicateWorkspace,
    archiveWorkspace,
    deleteWorkspace,
    // nodes / edges
    addNode,
    updateNode,
    moveNode,
    reparentNode,
    addEdge,
    removeEdge,
    deleteNode,
    setCollapsed,
    bulkTagEdit,
    // layout
    setLayout,
    applyLayoutToViewOnly,
    scheduleForceLayout,
    // selection / search / path
    selectNode,
    selectEdge,
    clearSelection,
    setRelationshipTool,
    runSearch,
    findPath,
    clearPath,
    // audit
    runStructureAudit,
    repairFinding,
    // revisions
    saveRevision,
    deleteRevision,
    compareRevisions,
    restoreRevision,
    // markdown
    setMarkdownDraft,
    exportMarkdownText,
    importMarkdown,
    // exports
    exportJSON,
    exportMarkdownDownload,
    exportMermaidDownload,
    exportSVGDownload,
    exportPNGDownload,
    exportZIP,
    exportPack,
    importPack,
    // history
    undo,
    redo,
    // chrome
    setView,
    setTheme,
    setAssistMode,
    setRole,
    setFrameMode,
    toggleDrawer,
    closeDrawers,
    anyDrawerOpen,
    can,
    toast,
    // sync
    setSyncEndpoint,
    testSyncConnection,
    runSyncSimulation,
    stopSyncSimulation,
    flushSync,
    refreshSync,
    // demo
    runGraphDemo,
    // misc
    nodeById,
    childrenOf,
    parentEdgeOf,
    recomputeLayoutPositions,
    schedulePersist,
    STORE_NAMES,
    NODE_KINDS,
    EDGE_TYPES,
    THEMES,
    ROLES,
    VIEWS
  };
}

export const atlas = createStore();
export default atlas;
