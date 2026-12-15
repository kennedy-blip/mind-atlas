<script>
  /**
   * AtlasCanvas — the interactive mind-map / knowledge-graph surface.
   * SVG nodes+edges with keyboard navigation, pointer/touch movement, inline
   * editing, context menu, zoom/pan/fit, minimap, collapse, relationship
   * creation, multi-select, snapping, path highlighting, and a WebGL2 GLSL
   * ambient underlay that never intercepts input (Canvas2D fallback badge
   * appears only when WebGL2 is genuinely unavailable).
   */
  import { onMount, onDestroy } from 'svelte';
  import { atlas } from '../lib/stores/atlasStore.svelte.js';
  import { computeLayout } from '../lib/graph/GraphLayout.js';
  import shaderSource from '../shaders/atlas-underlay.frag.glsl?raw';

  const s = atlas.state;
  const NODE_W = 220;
  const NODE_H = 64;
  const MIN_ZOOM = 0.15;
  const MAX_ZOOM = 3;

  let container = $state(null);
  let svgEl = $state(null);
  let underlay = $state(null);
  let width = $state(800);
  let height = $state(600);

  let view = $state({ zoom: 1, x: 40, y: 40 });
  let dragging = null; // { kind: 'pan'|'node', ... }
  let editingId = $state(null);
  let editValue = $state('');
  let contextMenu = $state(null);
  let hoverId = $state(null);
  let cursor = $state({ x: 0.5, y: 0.5 });
  let pointerInside = $state(false);
  let focusId = $state(null);
  let ro = null;
  let rafId = 0;
  let gl = null;
  let glProgram = null;
  let glUniforms = null;
  let lastFrame = 0;

  const collapsedSet = $derived(new Set(s.nodes.filter((n) => n.collapsed).map((n) => n.id)));
  const pathSet = $derived(new Set(s.pathNodes));
  const selectedSet = $derived(new Set(s.multiSelectedIds.length ? s.multiSelectedIds : s.selectedNodeId ? [s.selectedNodeId] : []));
  const nodeMap = $derived(new Map(s.nodes.map((n) => [n.id, n])));

  // visible-bbox for culling large graphs (keyboard focus forces render)
  const cull = $derived(s.nodes.length <= 300);
  const inv = $derived({
    x0: (-view.x) / view.zoom,
    y0: (-view.y) / view.zoom,
    x1: (width - view.x) / view.zoom,
    y1: (height - view.y) / view.zoom
  });

  function isVisible(node) {
    if (cull || focusId === node.id || selectedSet.has(node.id) || pathSet.has(node.id)) return true;
    const x = node.positionMilli.x / 1000;
    const y = node.positionMilli.y / 1000;
    return x + NODE_W > inv.x0 - 80 && x < inv.x1 + 80 && y + NODE_H > inv.y0 - 80 && y < inv.y1 + 80;
  }

  const visibleNodes = $derived(s.nodes.filter(isVisible));
  const visibleNodeIds = $derived(new Set(visibleNodes.map((n) => n.id)));
  const visibleEdges = $derived(
    s.edges.filter((e) => visibleNodeIds.has(e.fromId) && visibleNodeIds.has(e.toId))
  );

  /* ------------------------------------------------------------ view ops */

  function screenOf(node) {
    return {
      x: (node.positionMilli.x / 1000) * view.zoom + view.x,
      y: (node.positionMilli.y / 1000) * view.zoom + view.y
    };
  }

  function toGraph(px, py) {
    return { x: (px - view.x) / view.zoom, y: (py - view.y) / view.zoom };
  }

  function fitToView() {
    if (s.nodes.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of s.nodes) {
      const x = n.positionMilli.x / 1000;
      const y = n.positionMilli.y / 1000;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + NODE_W);
      maxY = Math.max(maxY, y + NODE_H);
    }
    const pad = 70;
    const w = maxX - minX + pad * 2;
    const h = maxY - minY + pad * 2;
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.min(width / w, height / h)));
    view = {
      zoom,
      x: (width - (maxX - minX) * zoom) / 2 - minX * zoom,
      y: (height - (maxY - minY) * zoom) / 2 - minY * zoom
    };
    persistView();
  }

  function centerOn(nodeId) {
    const n = atlas.nodeById(nodeId);
    if (!n) return;
    const x = n.positionMilli.x / 1000 + NODE_W / 2;
    const y = n.positionMilli.y / 1000 + NODE_H / 2;
    view = { ...view, x: width / 2 - x * view.zoom, y: height / 2 - y * view.zoom };
    persistView();
  }

  function persistView() {
    const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
    if (ws) {
      ws.view = { zoomMilli: Math.round(view.zoom * 1000), panXMilli: Math.round(view.x * 1000), panYMilli: Math.round(view.y * 1000) };
      atlas.schedulePersist();
    }
  }

  function zoomAt(factor, px, py) {
    const before = toGraph(px, py);
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.zoom * factor));
    view = { zoom, x: px - before.x * zoom, y: py - before.y * zoom };
    persistView();
  }

  /* ------------------------------------------------------------ WebGL */

  function initGL() {
    if (!underlay) return;
    try {
      gl = underlay.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'low-power' });
    } catch {
      gl = null;
    }
    if (!gl) {
      s.canvasFallback = true;
      drawFallback2D();
      return;
    }
    const vs = `#version 300 es
    in vec2 a_pos;
    void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }`;
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(sh) || 'shader compile failed');
      }
      return sh;
    };
    try {
      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, shaderSource));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link failed');
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'a_pos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      glProgram = prog;
      glUniforms = {
        resolution: gl.getUniformLocation(prog, 'u_resolution'),
        time: gl.getUniformLocation(prog, 'u_time'),
        cursor: gl.getUniformLocation(prog, 'u_cursor'),
        specular: gl.getUniformLocation(prog, 'u_specular'),
        reduced: gl.getUniformLocation(prog, 'u_reduced'),
        bg: gl.getUniformLocation(prog, 'u_bg'),
        glow: gl.getUniformLocation(prog, 'u_glow')
      };
    } catch (err) {
      gl = null;
      s.canvasFallback = true;
      console.warn('WebGL2 underlay unavailable:', err);
      drawFallback2D();
    }
  }

  function themeColors() {
    switch (s.theme) {
      case 'daylight':
        return { bg: [0.957, 0.969, 0.984], glow: [0.18, 0.4, 0.82] };
      case 'ember':
        return { bg: [0.07, 0.063, 0.055], glow: [0.85, 0.45, 0.16] };
      case 'eco':
        return { bg: [0.05, 0.082, 0.07], glow: [0.22, 0.79, 0.55] };
      default:
        return { bg: [0.031, 0.043, 0.071], glow: [0.48, 0.64, 1.0] };
    }
  }

  function resizeUnderlay() {
    if (!underlay) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    if (underlay.width !== w || underlay.height !== h) {
      underlay.width = w;
      underlay.height = h;
      if (gl) gl.viewport(0, 0, w, h);
      if (!gl) drawFallback2D();
    }
  }

  function drawFallback2D() {
    if (!underlay) return;
    const ctx = underlay.getContext('2d');
    if (!ctx) return;
    const { bg, glow } = themeColors();
    const toCss = (c) => `rgb(${Math.round(c[0] * 255)} ${Math.round(c[1] * 255)} ${Math.round(c[2] * 255)})`;
    const grad = ctx.createLinearGradient(0, 0, underlay.width, underlay.height);
    grad.addColorStop(0, toCss(bg));
    grad.addColorStop(1, toCss(glow.map((g, i) => g * 0.35 + bg[i] * 0.65)));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, underlay.width, underlay.height);
  }

  function renderGL(now) {
    rafId = requestAnimationFrame(renderGL);
    // decorative cap: 60 FPS (Eco-Glass spec), skip frames when tab hidden
    if (document.hidden) return;
    if (now - lastFrame < 15.5) return;
    lastFrame = now;
    if (!gl || !glProgram) return;
    resizeUnderlay();
    const { bg, glow } = themeColors();
    const reduced = s.assistMode || s.reducedMotionPref;
    const eco = s.theme === 'eco';
    gl.useProgram(glProgram);
    gl.uniform2f(glUniforms.resolution, underlay.width, underlay.height);
    gl.uniform1f(glUniforms.time, reduced ? 0 : now / 1000);
    gl.uniform2f(glUniforms.cursor, cursor.x, 1 - cursor.y);
    const canSpecular = pointerInside && !eco && !reduced && s.capabilities?.webgl2;
    gl.uniform1f(glUniforms.specular, canSpecular ? 1 : 0);
    gl.uniform1f(glUniforms.reduced, reduced ? 1 : 0);
    gl.uniform3f(glUniforms.bg, ...bg);
    gl.uniform3f(glUniforms.glow, ...glow);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /* ------------------------------------------------------------ pointer */

  function onPointerDownBackground(e) {
    if (e.button === 2) return;
    contextMenu = null;
    if (s.relationshipTool && s.connectFromId) {
      atlas.setRelationshipTool(null);
      return;
    }
    dragging = {
      kind: 'pan',
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: view.x,
      originY: view.y,
      moved: false
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey) atlas.clearSelection();
  }

  function onPointerDownNode(e, node) {
    if (e.button === 2) return;
    e.stopPropagation();
    contextMenu = null;

    // relationship tool: click source then target
    if (s.relationshipTool) {
      if (!s.connectFromId) {
        s.connectFromId = node.id;
        atlas.selectNode(node.id);
        atlas.toast(`Source: “${node.title}”. Now click the target node.`, 'info', 3500);
      } else if (s.connectFromId !== node.id) {
        const from = s.connectFromId;
        const type = s.relationshipTool;
        atlas
          .addEdge(from, node.id, type)
          .then(() => {
            atlas.setRelationshipTool(null);
            s.connectFromId = null;
          })
          .catch((err) => atlas.toast(String(err && err.message ? err.message : err), 'error'));
      }
      return;
    }

    atlas.selectNode(node.id, { additive: e.shiftKey });
    focusId = node.id;
    dragging = {
      kind: 'node',
      pointerId: e.pointerId,
      nodeId: node.id,
      startX: e.clientX,
      startY: e.clientY,
      originX: node.positionMilli.x / 1000,
      originY: node.positionMilli.y / 1000,
      moved: false
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e) {
    const rect = container?.getBoundingClientRect();
    if (rect) {
      cursor = { x: (e.clientX - rect.left) / Math.max(1, rect.width), y: (e.clientY - rect.top) / Math.max(1, rect.height) };
      pointerInside = true;
    }
    if (!dragging) return;
    const dx = e.clientX - dragging.startX;
    const dy = e.clientY - dragging.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragging.moved = true;
    if (dragging.kind === 'pan') {
      view = { ...view, x: dragging.originX + dx, y: dragging.originY + dy };
    } else if (dragging.kind === 'node' && dragging.moved) {
      const node = atlas.nodeById(dragging.nodeId);
      if (!node) return;
      let gx = dragging.originX + dx / view.zoom;
      let gy = dragging.originY + dy / view.zoom;
      if (s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.settings?.snapping) {
        const snap = 25; // 25px grid
        gx = Math.round(gx / snap) * snap;
        gy = Math.round(gy / snap) * snap;
      }
      node.positionMilli = { xMilli: Math.round(gx * 1000), yMilli: Math.round(gy * 1000) };
      s.nodes = [...s.nodes];
    }
  }

  function onPointerUp(e) {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    if (d.kind === 'pan') {
      persistView();
    } else if (d.kind === 'node' && d.moved) {
      const node = atlas.nodeById(d.nodeId);
      if (node) {
        // persist integer milli positions (undoable as a move action)
        atlas.moveNode(node.id, { x: node.positionMilli.x / 1000, y: node.positionMilli.y / 1000 }).catch(() => {});
      }
    }
  }

  function onWheel(e) {
    e.preventDefault();
    const rect = container.getBoundingClientRect();
    const factor = Math.exp(-e.deltaY * 0.0016);
    zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
  }

  function onContextMenu(e, node) {
    e.preventDefault();
    e.stopPropagation();
    if (node) atlas.selectNode(node.id);
    const rect = container.getBoundingClientRect();
    contextMenu = {
      nodeId: node?.id ?? null,
      x: Math.min(e.clientX - rect.left, rect.width - 210),
      y: Math.min(e.clientY - rect.top, rect.height - 300)
    };
  }

  function closeContext() {
    contextMenu = null;
  }

  /* ------------------------------------------------------------ editing */

  function startEdit(node) {
    editingId = node.id;
    editValue = node.title;
    focusId = node.id;
    requestAnimationFrame(() => {
      document.getElementById(`node-edit-${node.id}`)?.focus();
      document.getElementById(`node-edit-${node.id}`)?.select();
    });
  }

  async function commitEdit() {
    if (!editingId) return;
    const id = editingId;
    const value = editValue;
    editingId = null;
    try {
      await atlas.updateNode(id, { title: value });
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  /* ------------------------------------------------------------ keyboard */

  function nodeKeyDown(e, node) {
    if (editingId) return;
    const stop = () => e.preventDefault();
    switch (e.key) {
      case 'Tab': {
        stop();
        if (e.shiftKey) break;
        atlas.addNode('topic', 'New child', node.id).catch((err) => atlas.toast(String(err.message), 'error'));
        break;
      }
      case 'Enter': {
        stop();
        const parent = atlas.parentEdgeOf(node.id)?.fromId || null;
        atlas.addNode('topic', 'New sibling', parent).catch((err) => atlas.toast(String(err.message), 'error'));
        break;
      }
      case 'F2': {
        stop();
        startEdit(node);
        break;
      }
      case 'Delete':
      case 'Backspace': {
        stop();
        window.dispatchEvent(new CustomEvent('mind-atlas:delete-node', { detail: { nodeId: node.id } }));
        break;
      }
      case 'ArrowLeft': {
        stop();
        const parent = atlas.parentEdgeOf(node.id)?.fromId;
        if (parent) {
          focusId = parent;
          atlas.selectNode(parent);
          centerOn(parent);
          requestAnimationFrame(() => document.getElementById(`node-${parent}`)?.focus());
        }
        break;
      }
      case 'ArrowRight': {
        stop();
        const kids = atlas.childrenOf(node.id);
        if (kids.length) {
          const target = node.collapsed ? kids[0] : kids[0];
          focusId = target;
          atlas.selectNode(target);
          centerOn(target);
          requestAnimationFrame(() => document.getElementById(`node-${target}`)?.focus());
        }
        break;
      }
      case 'ArrowUp':
      case 'ArrowDown': {
        stop();
        const parent = atlas.parentEdgeOf(node.id)?.fromId;
        const siblings = parent ? atlas.childrenOf(parent) : s.nodes.map((n) => n.id).sort();
        const idx = siblings.indexOf(node.id);
        const next = e.key === 'ArrowUp' ? siblings[idx - 1] : siblings[idx + 1];
        if (next) {
          focusId = next;
          atlas.selectNode(next);
          centerOn(next);
          requestAnimationFrame(() => document.getElementById(`node-${next}`)?.focus());
        }
        break;
      }
      case 'f':
      case 'F':
        if (!e.ctrlKey && !e.metaKey) {
          stop();
          fitToView();
        }
        break;
      default:
        break;
    }
  }

  /* ------------------------------------------------------------ context actions */

  async function ctxAction(action) {
    const id = contextMenu?.nodeId;
    closeContext();
    if (!id) return;
    const node = atlas.nodeById(id);
    if (!node) return;
    try {
      switch (action) {
        case 'inspect':
          atlas.selectNode(id);
          atlas.toggleDrawer('inspector', true);
          break;
        case 'edit':
          startEdit(node);
          break;
        case 'child':
          await atlas.addNode('topic', 'New child', id);
          break;
        case 'sibling': {
          const parent = atlas.parentEdgeOf(id)?.fromId || null;
          await atlas.addNode('topic', 'New sibling', parent);
          break;
        }
        case 'connect':
          atlas.setRelationshipTool('related');
          s.connectFromId = id;
          break;
        case 'collapse':
          await atlas.setCollapsed(id, !node.collapsed);
          break;
        case 'delete':
          window.dispatchEvent(new CustomEvent('mind-atlas:delete-node', { detail: { nodeId: id } }));
          break;
        case 'center':
          centerOn(id);
          break;
        case 'copy':
          try {
            await navigator.clipboard.writeText(node.title);
            atlas.toast('Title copied.', 'success', 1600);
          } catch {
            atlas.toast('Clipboard unavailable — copy blocked by the browser.', 'warning');
          }
          break;
        default:
          break;
      }
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  /* ------------------------------------------------------------ edges */

  function edgePath(e) {
    const a = nodeMap.get(e.fromId);
    const b = nodeMap.get(e.toId);
    if (!a || !b) return '';
    const x1 = a.positionMilli.x / 1000 + NODE_W / 2;
    const y1 = a.positionMilli.y / 1000 + NODE_H / 2;
    const x2 = b.positionMilli.x / 1000 + NODE_W / 2;
    const y2 = b.positionMilli.y / 1000 + NODE_H / 2;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2 + (e.type === 'parent' ? 0 : 18);
    return `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`;
  }

  function edgeMid(e) {
    const a = nodeMap.get(e.fromId);
    const b = nodeMap.get(e.toId);
    if (!a || !b) return { x: 0, y: 0 };
    const x1 = a.positionMilli.x / 1000 + NODE_W / 2;
    const y1 = a.positionMilli.y / 1000 + NODE_H / 2;
    const x2 = b.positionMilli.x / 1000 + NODE_W / 2;
    const y2 = b.positionMilli.y / 1000 + NODE_H / 2;
    return { x: (x1 + 2 * ((x1 + x2) / 2) + x2) / 4, y: (y1 + 2 * ((y1 + y2) / 2 + 18) + y2) / 4 };
  }

  function edgeStyle(type) {
    switch (type) {
      case 'parent':
        return { dash: '', cls: 'e-parent', marker: true };
      case 'supports':
        return { dash: '7 5', cls: 'e-supports', marker: true };
      case 'contradicts':
        return { dash: '3 5', cls: 'e-contradicts', marker: true };
      case 'reference':
        return { dash: '10 6', cls: 'e-reference', marker: true };
      case 'derived_from':
        return { dash: '14 4 2 4', cls: 'e-derived', marker: true };
      default:
        return { dash: '', cls: 'e-related', marker: false };
    }
  }

  function edgeIcon(type) {
    return { parent: '▼', reference: '↗', supports: '✚', contradicts: '✖', derived_from: '⤷', related: '∞' }[type] || '•';
  }

  /* ------------------------------------------------------------ minimap */

  function minimapPoint(node) {
    // fit whole graph into 160×110
    if (s.nodes.length === 0) return { x: 0, y: 0 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of s.nodes) {
      const x = n.positionMilli.x / 1000;
      const y = n.positionMilli.y / 1000;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + NODE_W); maxY = Math.max(maxY, y + NODE_H);
    }
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    return {
      x: 4 + ((node.positionMilli.x / 1000 - minX) / w) * 152,
      y: 4 + ((node.positionMilli.y / 1000 - minY) / h) * 102
    };
  }

  function minimapViewport() {
    if (s.nodes.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of s.nodes) {
      const x = n.positionMilli.x / 1000;
      const y = n.positionMilli.y / 1000;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + NODE_W); maxY = Math.max(maxY, y + NODE_H);
    }
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    const vx0 = -view.x / view.zoom;
    const vy0 = -view.y / view.zoom;
    const vx1 = vx0 + width / view.zoom;
    const vy1 = vy0 + height / view.zoom;
    return {
      x: 4 + ((vx0 - minX) / w) * 152,
      y: 4 + ((vy0 - minY) / h) * 102,
      w: Math.max(6, ((vx1 - vx0) / w) * 152),
      h: Math.max(6, ((vy1 - vy0) / h) * 102)
    };
  }

  function minimapJump(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    if (s.nodes.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of s.nodes) {
      const x = n.positionMilli.x / 1000;
      const y = n.positionMilli.y / 1000;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + NODE_W); maxY = Math.max(maxY, y + NODE_H);
    }
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    const gx = minX + ((px - 4) / 152) * w;
    const gy = minY + ((py - 4) / 102) * h;
    view = { ...view, x: width / 2 - gx * view.zoom, y: height / 2 - gy * view.zoom };
    persistView();
  }

  /* ------------------------------------------------------------ lifecycle */

  onMount(() => {
    if (!container) return;
    ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        width = Math.max(200, entry.contentRect.width);
        height = Math.max(200, entry.contentRect.height);
        resizeUnderlay();
      }
    });
    ro.observe(container);
    width = container.clientWidth || 800;
    height = container.clientHeight || 600;

    const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
    if (ws?.view) {
      view = { zoom: (ws.view.zoomMilli || 1000) / 1000, x: (ws.view.panXMilli || 0) / 1000, y: (ws.view.panYMilli || 0) / 1000 };
    } else {
      requestAnimationFrame(() => fitToView());
    }

    initGL();
    resizeUnderlay();
    rafId = requestAnimationFrame(renderGL);

    const fitHandler = () => fitToView();
    const centerHandler = (e) => centerOn(e.detail);
    window.addEventListener('mind-atlas:fit-view', fitHandler);
    window.addEventListener('mind-atlas:center-node', centerHandler);
    return () => {
      window.removeEventListener('mind-atlas:fit-view', fitHandler);
      window.removeEventListener('mind-atlas:center-node', centerHandler);
    };
  });

  onDestroy(() => {
    if (ro) ro.disconnect();
    if (rafId) cancelAnimationFrame(rafId);
  });

  $effect(() => {
    // re-fit when switching workspace
    void s.activeWorkspaceId;
    if (container && s.initialized) {
      const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
      if (ws?.view && (ws.view.zoomMilli || ws.view.panXMilli)) {
        view = { zoom: (ws.view.zoomMilli || 1000) / 1000, x: (ws.view.panXMilli || 0) / 1000, y: (ws.view.panYMilli || 0) / 1000 };
      } else {
        requestAnimationFrame(() => fitToView());
      }
    }
  });
</script>

<div
  class="canvas-wrap"
  class:connect-mode={!!s.relationshipTool}
  bind:this={container}
  onpointermove={onPointerMove}
  onpointerleave={() => (pointerInside = false)}
  onpointerup={onPointerUp}
  onpointercancel={onPointerUp}
  onwheel={onWheel}
  oncontextmenu={(e) => e.preventDefault()}
  role="application"
  aria-label="Atlas canvas — graph editing surface"
>
  <!-- Ambient WebGL2 underlay: never intercepts input -->
  <canvas
    bind:this={underlay}
    class="underlay"
    class:fallback={!s.capabilities?.webgl2 || s.canvasFallback}
    aria-hidden="true"
  ></canvas>

  {#if s.canvasFallback}
    <div class="fallback-badge" role="status">SIMULATOR ACTIVE — CANVAS FALLBACK (WebGL2 unavailable)</div>
  {/if}

  <svg
    bind:this={svgEl}
    class="graph"
    role="presentation"
    width={width}
    height={height}
    viewBox="0 0 {width} {height}"
    onpointerdown={onPointerDownBackground}
    oncontextmenu={(e) => e.currentTarget === e.target && closeContext()}
  >
    <defs>
      <marker id="arrow-parent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 0 0 L 10 5 L 0 10 z" class="arrow-parent" />
      </marker>
      <marker id="arrow-cross" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 0 L 10 5 L 0 10 z" class="arrow-cross" />
      </marker>
      <marker id="arrow-contra" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 0 L 10 5 L 0 10 z" class="arrow-contra" />
      </marker>
      <marker id="arrow-supports" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 0 L 10 5 L 0 10 z" class="arrow-supports" />
      </marker>
    </defs>

    <g class="world" transform="translate({view.x} {view.y}) scale({view.zoom})">
      <!-- edges -->
      <g class="edges">
        {#each visibleEdges as e (e.id)}
          {@const st = edgeStyle(e.type)}
          {@const selected = s.selectedEdgeId === e.id}
          {@const onPath = e.type === 'parent' && pathSet.has(e.fromId) && pathSet.has(e.toId)}
          <g class="edge" class:selected class:on-path={onPath}>
            <path
              d={edgePath(e)}
              fill="none"
              class={st.cls}
              stroke-dasharray={st.dash}
              stroke-width={selected ? 4 : onPath ? 3.5 : 2}
              marker-end={st.marker ? (e.type === 'parent' ? 'url(#arrow-parent)' : e.type === 'contradicts' ? 'url(#arrow-contra)' : e.type === 'supports' ? 'url(#arrow-supports)' : 'url(#arrow-cross)') : ''}
            />
            <!-- fat invisible hit area for selection -->
            <path
              d={edgePath(e)}
              fill="none"
              stroke="transparent"
              stroke-width={14 / view.zoom}
              class="hit"
              role="button"
              aria-label="Select {e.type} edge from {nodeMap.get(e.fromId)?.title ?? e.fromId} to {nodeMap.get(e.toId)?.title ?? e.toId}"
              onpointerdown={(ev) => {
                ev.stopPropagation();
                atlas.selectEdge(e.id);
              }}
              style="cursor:pointer"
            />
            <g class="edge-label" transform="translate({edgeMid(e).x} {edgeMid(e).y})" pointer-events="none">
              <rect x="-46" y="-9" width="92" height="18" rx="9" class="edge-label-bg" />
              <text text-anchor="middle" dy="4" class="edge-label-text">
                {selected ? '▣ SELECTED · ' : ''}{edgeIcon(e.type)} {e.label || e.type}
              </text>
            </g>
          </g>
        {/each}
      </g>

      <!-- nodes -->
      <g class="nodes">
        {#each visibleNodes as node (node.id)}
          {@const sel = selectedSet.has(node.id)}
          {@const inPath = pathSet.has(node.id)}
          {@const isRoot = s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.rootNodeId === node.id}
          {@const kids = s.edges.filter((e) => e.type === 'parent' && e.fromId === node.id).length}
          <g
            id="node-{node.id}"
            class="node"
            class:selected={sel}
            class:in-path={inPath}
            class:root={isRoot}
            class:editing={editingId === node.id}
            transform="translate({node.positionMilli.x / 1000} {node.positionMilli.y / 1000})"
            role="button"
            tabindex="0"
            aria-label="{node.kind} node: {node.title}{sel ? ', selected' : ''}{inPath ? ', on highlighted path' : ''}"
            onpointerdown={(e) => onPointerDownNode(e, node)}
            ondblclick={() => startEdit(node)}
            oncontextmenu={(e) => onContextMenu(e, node)}
            onkeydown={(e) => nodeKeyDown(e, node)}
            onfocus={() => (focusId = node.id)}
            onpointerenter={() => (hoverId = node.id)}
            onpointerleave={() => (hoverId = null)}
          >
            <rect
              width={NODE_W}
              height={NODE_H}
              rx="12"
              class="node-body"
              class:sel
            />
            {#if sel}<rect width={NODE_W} height={NODE_H} rx="12" class="node-select-ring" />{/if}
            {#if inPath}<rect width={NODE_W} height={NODE_H} rx="12" class="node-path-ring" />{/if}

            {#if editingId === node.id}
              <foreignObject x="6" y="6" width={NODE_W - 12} height={NODE_H - 12}>
                <input
                  id="node-edit-{node.id}"
                  class="node-edit-input"
                  bind:value={editValue}
                  onkeydown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') commitEdit();
                    if (e.key === 'Escape') editingId = null;
                  }}
                  onblur={commitEdit}
                  aria-label="Edit node title"
                />
              </foreignObject>
            {:else}
              <text x="14" y="26" class="node-title">{node.title.length > 26 ? node.title.slice(0, 25) + '…' : node.title}</text>
              <text x="14" y="46" class="node-kind">
                {sel ? '▣ SELECTED · ' : ''}{node.kind}{node.tags?.length ? ' · #' + node.tags[0] : ''}{node.collapsed && kids ? ` · ${kids} hidden` : ''}
              </text>
            {/if}

            {#if kids > 0 && editingId !== node.id}
              <g
                class="chevron"
                class:collapsed={node.collapsed}
                transform="translate({NODE_W - 8} {NODE_H / 2})"
                role="button"
                tabindex="-1"
                aria-label={node.collapsed ? `Expand ${kids} children of ${node.title}` : `Collapse children of ${node.title}`}
                onpointerdown={(e) => e.stopPropagation()}
                onkeydown={(e) => e.key === 'Enter' && atlas.setCollapsed(node.id, !node.collapsed)}
                onclick={() => atlas.setCollapsed(node.id, !node.collapsed)}
              >
                <circle r="11" />
                <text text-anchor="middle" dy="4">{node.collapsed ? `+${kids}` : '−'}</text>
              </g>
            {/if}

            {#if isRoot}
              <text x="14" y="-8" class="root-flag">◆ ROOT</text>
            {/if}
          </g>
        {/each}
      </g>
    </g>
  </svg>

  <!-- inline floating chrome over the canvas -->
  <div class="canvas-chrome">
    <div class="chrome-row">
      <button type="button" class="chip" title="Fit graph to view (F)" aria-label="Fit graph to view" onclick={() => fitToView()}>⌖ Fit</button>
      <button
        type="button"
        class="chip"
        title="Toggle minimap"
        aria-pressed={!!s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.settings?.showMinimap}
        onclick={() => {
          const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
          if (ws) {
            ws.settings.showMinimap = !ws.settings.showMinimap;
            atlas.schedulePersist();
          }
        }}
      >🗺 Minimap</button
      >
      <button
        type="button"
        class="chip"
        title="Toggle snapping to the 25px grid while dragging"
        aria-pressed={!!s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.settings?.snapping}
        onclick={() => {
          const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
          if (ws) {
            ws.settings.snapping = !ws.settings.snapping;
            atlas.schedulePersist();
          }
        }}
      >🧲 Snap</button>
      <span class="chip stat" aria-live="polite">{s.nodes.length} nodes · {s.edges.length} edges · {Math.round(view.zoom * 100)}%</span>
      {#if s.relationshipTool}
        <span class="chip tool" role="status">Link tool: {s.relationshipTool} — click target, or <button type="button" class="chip-x" onclick={() => { atlas.setRelationshipTool(null); s.connectFromId = null; }}>cancel</button></span>
      {/if}
      {#if s.pathNodes.length > 0}
        <span class="chip path" role="status">Path: {s.pathNodes.length} node(s)
          <button type="button" class="chip-x" onclick={() => atlas.clearPath()}>Clear Path</button>
        </span>
      {/if}
    </div>
  </div>

  {#if s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.settings?.showMinimap && s.nodes.length > 0}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <svg
      class="minimap"
      width="160"
      height="110"
      viewBox="0 0 160 110"
      role="img"
      aria-label="Minimap — click to jump"
      tabindex="0"
      onpointerdown={minimapJump}
    >
      <rect width="160" height="110" rx="8" class="mm-bg" />
      {#each s.nodes as n (n.id)}
        {@const p = minimapPoint(n)}
        <circle cx={p.x} cy={p.y} r={selectedSet.has(n.id) ? 3.4 : 2} class:mm-node class:sel={selectedSet.has(n.id)} class:path={pathSet.has(n.id)} />
      {/each}
      {#if minimapViewport()}
        {@const vp = minimapViewport()}
        <rect x={vp.x} y={vp.y} width={vp.w} height={vp.h} class="mm-view" />
      {/if}
    </svg>
  {/if}

  {#if contextMenu}
    <div class="ctx" style="left:{contextMenu.x}px; top:{contextMenu.y}px" role="menu" aria-label="Node context menu">
      {#if contextMenu.nodeId}
        <button type="button" role="menuitem" onclick={() => ctxAction('inspect')}>Open inspector</button>
        <button type="button" role="menuitem" onclick={() => ctxAction('edit')}>Edit title (F2)</button>
        <button type="button" role="menuitem" onclick={() => ctxAction('child')}>Add child (Tab)</button>
        <button type="button" role="menuitem" onclick={() => ctxAction('sibling')}>Add sibling (Enter)</button>
        <button type="button" role="menuitem" onclick={() => ctxAction('connect')}>Connect from here…</button>
        <button type="button" role="menuitem" onclick={() => ctxAction('collapse')}>{atlas.nodeById(contextMenu.nodeId)?.collapsed ? 'Expand' : 'Collapse'} children</button>
        <button type="button" role="menuitem" onclick={() => ctxAction('center')}>Center on node</button>
        <button type="button" role="menuitem" onclick={() => ctxAction('copy')}>Copy title</button>
        <button type="button" role="menuitem" class="danger" onclick={() => ctxAction('delete')}>Delete…</button>
      {:else}
        <button type="button" role="menuitem" onclick={() => { closeContext(); fitToView(); }}>Fit to view (F)</button>
        <button type="button" role="menuitem" onclick={() => { closeContext(); atlas.addNode('topic', 'Free node', null).catch((err) => atlas.toast(String(err.message), 'error')); }}>Add free node here</button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .canvas-wrap {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background: transparent;
    touch-action: none;
    cursor: grab;
  }
  .canvas-wrap:active {
    cursor: grabbing;
  }
  .canvas-wrap.connect-mode {
    cursor: crosshair;
  }
  .underlay {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    z-index: 0;
  }
  .fallback-badge {
    position: absolute;
    top: 10px;
    right: 10px;
    z-index: 5;
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.06em;
    padding: 5px 10px;
    border-radius: 999px;
    border: 1px solid var(--warn);
    color: var(--warn);
    background: color-mix(in srgb, var(--panel) 85%, transparent);
  }
  .graph {
    position: absolute;
    inset: 0;
    z-index: 1;
    display: block;
  }

  /* edges */
  .edge path {
    transition: stroke-width 120ms ease;
  }
  .e-parent {
    stroke: var(--edge-parent);
  }
  .e-supports {
    stroke: var(--ok);
  }
  .e-contradicts {
    stroke: var(--danger);
  }
  .e-reference {
    stroke: var(--edge-ref);
  }
  .e-derived {
    stroke: var(--edge-derived);
  }
  .e-related {
    stroke: var(--edge-related);
  }
  .edge.selected path:not(.hit) {
    stroke: var(--accent);
    filter: drop-shadow(0 0 4px color-mix(in srgb, var(--accent) 70%, transparent));
  }
  .edge.on-path path:not(.hit) {
    stroke: var(--path);
    stroke-width: 4;
  }
  .arrow-parent {
    fill: var(--edge-parent);
  }
  .arrow-cross {
    fill: var(--edge-ref);
  }
  .arrow-contra {
    fill: var(--danger);
  }
  .arrow-supports {
    fill: var(--ok);
  }
  .edge-label-bg {
    fill: color-mix(in srgb, var(--panel) 92%, transparent);
    stroke: var(--refract);
    stroke-width: 1;
  }
  .edge-label-text {
    fill: var(--text-muted);
    font-size: 10.5px;
    font-family: inherit;
    font-weight: 600;
  }
  .edge.selected .edge-label-text {
    fill: var(--accent);
  }

  /* nodes */
  .node {
    cursor: pointer;
    outline: none;
  }
  .node-body {
    fill: var(--node-bg);
    stroke: var(--node-stroke);
    stroke-width: 1.5;
  }
  .node.root .node-body {
    stroke: var(--accent);
    stroke-width: 3;
  }
  .node.selected .node-body {
    stroke: var(--accent);
    stroke-width: 3;
    stroke-dasharray: 8 4;
  }
  .node-select-ring {
    fill: none;
    stroke: var(--accent);
    stroke-width: 1;
    opacity: 0.6;
    pointer-events: none;
  }
  .node-path-ring {
    fill: none;
    stroke: var(--path);
    stroke-width: 6;
    opacity: 0.45;
    pointer-events: none;
  }
  .node:focus-visible .node-body {
    stroke: var(--focus);
    stroke-width: 3.5;
  }
  .node-title {
    fill: var(--text);
    font-size: 14.5px;
    font-weight: 650;
    font-family: inherit;
    pointer-events: none;
  }
  .node-kind {
    fill: var(--text-muted);
    font-size: 10.5px;
    font-family: inherit;
    letter-spacing: 0.04em;
    pointer-events: none;
  }
  .root-flag {
    fill: var(--accent);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    font-family: inherit;
    pointer-events: none;
  }
  .node.editing .node-body {
    stroke: var(--focus);
    stroke-width: 3;
  }
  .node-edit-input {
    width: 100%;
    height: 100%;
    border: none;
    border-radius: 8px;
    background: var(--input-bg);
    color: var(--text);
    font-size: 14.5px;
    font-weight: 650;
    padding: 0 8px;
    outline: 2px solid var(--focus);
    font-family: inherit;
  }
  .chevron {
    cursor: pointer;
  }
  .chevron circle {
    fill: var(--panel);
    stroke: var(--accent);
    stroke-width: 1.5;
  }
  .chevron text {
    fill: var(--accent);
    font-size: 10px;
    font-weight: 700;
    font-family: inherit;
    pointer-events: none;
  }
  .chevron.collapsed circle {
    fill: color-mix(in srgb, var(--accent) 30%, var(--panel));
  }

  /* floating chrome */
  .canvas-chrome {
    position: absolute;
    top: 8px;
    left: 8px;
    z-index: 6;
    pointer-events: none;
  }
  .chrome-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    pointer-events: auto;
    max-width: calc(100vw - 40px);
  }
  .chip {
    background: color-mix(in srgb, var(--glass) 85%, transparent);
    border: 1px solid var(--refract);
    color: var(--text-muted);
    border-radius: 999px;
    font-size: 11px;
    padding: 5px 10px;
    min-height: 28px;
    cursor: pointer;
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  @supports not (backdrop-filter: blur(1px)) {
    .chip {
      background: var(--glass-fallback);
    }
  }
  .chip:hover,
  .chip[aria-pressed='true'] {
    color: var(--text);
    border-color: var(--accent);
  }
  .chip.stat {
    cursor: default;
    font-variant-numeric: tabular-nums;
  }
  .chip.tool {
    color: var(--accent);
    border-color: var(--accent);
  }
  .chip.path {
    color: var(--path);
    border-color: var(--path);
  }
  .chip-x {
    background: none;
    border: 1px solid currentColor;
    color: inherit;
    border-radius: 999px;
    font-size: 10px;
    padding: 1px 7px;
    cursor: pointer;
    min-height: auto;
  }

  /* minimap */
  .minimap {
    position: absolute;
    right: 10px;
    bottom: 74px;
    z-index: 6;
    border: 1px solid var(--refract);
    border-radius: 10px;
    background: color-mix(in srgb, var(--glass) 88%, transparent);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    cursor: pointer;
  }
  .mm-bg {
    fill: color-mix(in srgb, var(--panel) 80%, transparent);
  }
  .mm-node {
    fill: var(--text-muted);
  }
  .mm-node.sel {
    fill: var(--accent);
  }
  .mm-node.path {
    fill: var(--path);
  }
  .mm-view {
    fill: color-mix(in srgb, var(--accent) 12%, transparent);
    stroke: var(--accent);
    stroke-width: 1.2;
  }

  /* context menu */
  .ctx {
    position: absolute;
    z-index: 30;
    display: flex;
    flex-direction: column;
    min-width: 200px;
    background: var(--glass-fallback);
    border: 1px solid var(--refract);
    border-radius: 12px;
    padding: 6px;
    box-shadow: 0 18px 44px rgb(0 0 0 / 0.5);
  }
  .ctx button {
    text-align: left;
    background: transparent;
    border: none;
    color: var(--text);
    font-size: 13px;
    padding: 9px 10px;
    border-radius: 8px;
    cursor: pointer;
    min-height: 40px;
  }
  .ctx button:hover,
  .ctx button:focus-visible {
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    outline: none;
  }
  .ctx .danger {
    color: var(--danger);
  }

  .node,
  .chevron {
    transition: transform 90ms ease;
  }
  :global(html[data-reduced-motion='true']) .node,
  :global(html[data-reduced-motion='true']) .edge path {
    transition: none;
  }
</style>
