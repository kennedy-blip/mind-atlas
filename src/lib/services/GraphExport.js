/**
 * MIND-ATLAS GraphExport — real export bytes for JSON, Markdown, Mermaid,
 * SVG, PNG, and project ZIP. Every download contains actual output bytes with
 * a correct extension; nothing is a placeholder or renamed format.
 */
import { zipSync, strToU8 } from 'fflate';
import { exportMarkdown, exportMermaid } from '../markdown/MarkdownCodec.js';

const EDGE_TYPES = ['parent', 'reference', 'supports', 'contradicts', 'derived_from', 'related'];

function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function esc(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportCanonicalJSON({ workspace, nodes, edges }) {
  const payload = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    generator: 'MIND-ATLAS 1.0.0-build.71',
    workspace: { ...workspace },
    nodes: [...nodes].sort(byId).map((n) => ({ ...n })),
    edges: [...edges].sort(byId).map((e) => ({ ...e }))
  };
  // stable key order via JSON replacer sorting
  const text = JSON.stringify(payload, Object.keys(payload).sort(), 2);
  return { text, bytes: new TextEncoder().encode(text) };
}

export function exportMarkdownFile({ workspace, nodes, edges }) {
  const { text, lossReport } = exportMarkdown({ workspace, nodes, edges });
  return { text, bytes: new TextEncoder().encode(text), lossReport };
}

export function exportMermaidFile({ workspace, nodes, edges }) {
  const text = exportMermaid({ workspace, nodes, edges });
  return { text, bytes: new TextEncoder().encode(text) };
}

function themeColors(theme) {
  switch (theme) {
    case 'daylight':
      return { bg: '#f4f7fb', fg: '#101725', node: '#ffffff', nodeStroke: '#24324a', accent: '#2f66d0', muted: '#5b6779', edge: '#43506a' };
    case 'ember':
      return { bg: '#12100e', fg: '#f5e6d8', node: '#1e1a16', nodeStroke: '#e08a3c', accent: '#d9642a', muted: '#b39a82', edge: '#8a6a4f' };
    case 'eco':
      return { bg: '#0d1512', fg: '#e3f2ea', node: '#14231d', nodeStroke: '#49b88a', accent: '#37c98d', muted: '#8fb3a4', edge: '#4d7a67' };
    case 'obsidian':
    default:
      return { bg: '#080b12', fg: '#e6ecf7', node: '#121a2a', nodeStroke: '#5b7cfa', accent: '#7aa2ff', muted: '#8b96ad', edge: '#3a4661' };
  }
}

/**
 * Render the graph to a standalone SVG string with title, legend, and
 * theme-aware contrast. Real vector output — no placeholders.
 */
export function exportSVG({ workspace, nodes, edges, theme = 'obsidian' }) {
  const colors = themeColors(theme);
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const ids = [...nodeById.keys()].sort();
  if (ids.length === 0) {
    return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><text x="20" y="100" fill="${colors.fg}">Empty workspace</text></svg>`, width: 400, height: 200 };
  }

  // positions: use stored positionMilli when present, else simple layered layout
  const pos = new Map();
  let hasPositions = false;
  for (const n of nodes) {
    if (n.positionMilli && Number.isFinite(n.positionMilli.x)) {
      hasPositions = true;
      break;
    }
  }
  if (hasPositions) {
    for (const n of nodes) {
      pos.set(n.id, {
        x: (n.positionMilli?.x ?? 0) / 1000,
        y: (n.positionMilli?.y ?? 0) / 1000
      });
    }
  } else {
    ids.forEach((id, i) => {
      const col = i % 4;
      const row = Math.floor(i / 4);
      pos.set(id, { x: col * 300, y: row * 130 });
    });
  }

  const NW = 210;
  const NH = 60;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pos.values()) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + NW);
    maxY = Math.max(maxY, p.y + NH);
  }
  const padX = 80;
  const padTop = 140;
  const padBottom = 110;
  const width = Math.max(640, maxX - minX + padX * 2);
  const height = Math.max(400, maxY - minY + padTop + padBottom);
  const ox = padX - minX;
  const oy = padTop - minY;

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(width)}" height="${Math.round(height)}" viewBox="0 0 ${Math.round(width)} ${Math.round(height)}" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif">`);
  parts.push(`<rect width="100%" height="100%" fill="${colors.bg}"/>`);
  parts.push(`<text x="${padX}" y="48" fill="${colors.fg}" font-size="24" font-weight="700">${esc(workspace.title || 'Untitled workspace')}</text>`);
  parts.push(`<text x="${padX}" y="74" fill="${colors.muted}" font-size="13">MIND-ATLAS export · ${ids.length} nodes · ${edges.length} edges · theme ${esc(theme)}</text>`);

  // edges
  parts.push(`<g stroke-linecap="round">`);
  const sortedEdges = [...edges].sort(byId);
  for (const e of sortedEdges) {
    const from = pos.get(e.fromId);
    const to = pos.get(e.toId);
    if (!from || !to) continue;
    const x1 = from.x + NW / 2 + ox;
    const y1 = from.y + NH / 2 + oy;
    const x2 = to.x + NW / 2 + ox;
    const y2 = to.y + NH / 2 + oy;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const isParent = e.type === 'parent';
    const dash = isParent ? '' : ' stroke-dasharray="6 5"';
    const stroke = isParent ? colors.edge : e.type === 'contradicts' ? '#e05252' : e.type === 'supports' ? '#3fae6a' : colors.accent;
    const widthAttr = isParent ? 2.5 : 1.8;
    parts.push(`<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${widthAttr}"${dash}/>`);
    if (e.label || e.type !== 'parent') {
      const label = e.label || e.type;
      parts.push(`<text x="${mx.toFixed(1)}" y="${(my - 6).toFixed(1)}" fill="${colors.muted}" font-size="11" text-anchor="middle">${esc(label)}</text>`);
    }
  }
  parts.push(`</g>`);

  // nodes
  for (const id of ids) {
    const n = nodeById.get(id);
    const p = pos.get(id);
    const x = p.x + ox;
    const y = p.y + oy;
    const isRoot = id === workspace.rootNodeId;
    parts.push(`<g>`);
    parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${NW}" height="${NH}" rx="12" fill="${colors.node}" stroke="${isRoot ? colors.accent : colors.nodeStroke}" stroke-width="${isRoot ? 3 : 1.5}"/>`);
    const title = n.title.length > 30 ? n.title.slice(0, 29) + '…' : n.title;
    parts.push(`<text x="${(x + 14).toFixed(1)}" y="${(y + 26).toFixed(1)}" fill="${colors.fg}" font-size="14" font-weight="600">${esc(title)}</text>`);
    parts.push(`<text x="${(x + 14).toFixed(1)}" y="${(y + 46).toFixed(1)}" fill="${colors.muted}" font-size="11">${esc(n.kind || 'topic')}${n.tags && n.tags.length ? ' · #' + esc(n.tags[0]) : ''}</text>`);
    parts.push(`</g>`);
  }

  // legend (severity/type readable without color alone — labels included)
  const legendY = height - 74;
  parts.push(`<g font-size="12">`);
  parts.push(`<rect x="${padX}" y="${legendY}" width="18" height="4" fill="${colors.edge}"/><text x="${padX + 26}" y="${legendY + 6}" fill="${colors.muted}">parent (solid)</text>`);
  parts.push(`<rect x="${padX + 150}" y="${legendY}" width="18" height="4" fill="#3fae6a"/><text x="${padX + 176}" y="${legendY + 6}" fill="${colors.muted}">supports (dashed)</text>`);
  parts.push(`<rect x="${padX + 310}" y="${legendY}" width="18" height="4" fill="#e05252"/><text x="${padX + 336}" y="${legendY + 6}" fill="${colors.muted}">contradicts (dashed)</text>`);
  parts.push(`<rect x="${padX}" y="${legendY + 26}" width="16" height="16" rx="4" fill="${colors.node}" stroke="${colors.accent}" stroke-width="3"/><text x="${padX + 26}" y="${legendY + 38}" fill="${colors.muted}">root node (thick border)</text>`);
  parts.push(`<text x="${padX + 240}" y="${legendY + 38}" fill="${colors.muted}">cross-links: reference / related / derived_from (dashed, labelled)</text>`);
  parts.push(`</g>`);

  parts.push(`</svg>`);
  const svg = parts.join('\n');
  return { svg, width: Math.round(width), height: Math.round(height) };
}

/**
 * Render the graph to PNG via a canvas (real pixels, theme-aware).
 * Falls back to rasterizing the exported SVG when direct drawing is skipped.
 */
export async function exportPNG({ workspace, nodes, edges, theme = 'obsidian', scale = 2 }) {
  const { svg, width, height } = exportSVG({ workspace, nodes, edges, theme });
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('SVG rasterization failed'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.fillStyle = themeColors(theme).bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const pngBlob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png');
    });
    const bytes = new Uint8Array(await pngBlob.arrayBuffer());
    return { bytes, width: canvas.width, height: canvas.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Project ZIP: workspace JSON + explicitly selected attachment Blobs + manifest.
 * @param {{workspace, nodes, edges, attachments?: Array<{name, bytes}>, includeAttachments?: boolean}} opts
 */
export function exportProjectZIP({ workspace, nodes, edges, attachments = [], includeAttachments = false }) {
  const files = {};
  const graphJson = JSON.stringify(
    {
      schemaVersion: 1,
      workspace,
      nodes: [...nodes].sort(byId),
      edges: [...edges].sort(byId)
    },
    null,
    2
  );
  files['workspace.json'] = strToU8(graphJson);

  const manifest = {
    format: 'MIND-ATLAS project archive',
    version: 1,
    generator: 'MIND-ATLAS 1.0.0-build.71',
    createdAt: new Date().toISOString(),
    workspaceId: workspace.id,
    workspaceTitle: workspace.title,
    counts: { nodes: nodes.length, edges: edges.length },
    attachments: []
  };

  if (includeAttachments) {
    for (const att of attachments) {
      const safeName = String(att.name || 'attachment').replace(/[^\w.\-]+/g, '_');
      files[`attachments/${safeName}`] = att.bytes instanceof Uint8Array ? att.bytes : new Uint8Array(att.bytes);
      manifest.attachments.push({ name: safeName, bytes: files[`attachments/${safeName}`].length, originalName: att.name });
    }
  }

  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  // Deterministic mtime pinned inside the ZIP epoch range (1980–2099).
  const zipped = zipSync(files, { level: 6, mtime: new Date('1980-01-01T00:00:00Z') });
  return { bytes: zipped, manifest };
}

/** Trigger a browser download with real bytes and the correct extension. */
export function downloadBytes(bytes, filename, mime) {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: mime || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function sha256Hex(bytes) {
  const buf = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export default { exportCanonicalJSON, exportMarkdownFile, exportMermaidFile, exportSVG, exportPNG, exportProjectZIP, downloadBytes, sha256Hex };
