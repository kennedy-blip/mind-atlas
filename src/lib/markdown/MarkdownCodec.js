/**
 * MIND-ATLAS MarkdownCodec — documented Markdown subset for round-trip import
 * and export of mind-map hierarchies.
 *
 * Supported on import:
 *   - ATX headings # through ###### create hierarchical topic nodes
 *   - nested unordered (-, *, +) and ordered (1.) list items create child nodes
 *   - paragraphs beneath a heading or list item become that node's body
 *   - fenced code blocks (``` or ~~~) are retained as literal body text
 *   - [[wikilinks]] (optionally [[target|alias]]) resolve to unique titles
 *   - Tags: #tag1 #tag2 metadata lines become node tags
 *   - a "Relationships" appendix (marker <!-- mind:edges -->) restores typed edges
 *   - <!-- mind:kind=... --> markers restore node kinds
 *
 * Not CommonMark: embedded HTML/scripts are never executed; HTML is inert text.
 */

const KINDS = ['topic', 'claim', 'source', 'question', 'note', 'task'];
const EDGE_TYPES = ['parent', 'reference', 'supports', 'contradicts', 'derived_from', 'related'];

const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const UL_RE = /^(\s*)([-*+])\s+(.*)$/;
const OL_RE = /^(\s*)(\d+)[.)]\s+(.*)$/;
const FENCE_RE = /^(```|~~~)(.*)$/;
const TAGS_LINE_RE = /^Tags:\s*(.*)$/i;
const HASHTAG_RE = /(?:^|\s)#([A-Za-z][\w/-]*)/g;
const WIKILINK_RE = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
const KIND_MARKER_RE = /<!--\s*mind:kind=([a-z]+)\s*-->/;
const EDGE_LINE_RE = /^-\s*(.+?)\s+--([a-z_]+)-->\s*(.+?)\s*(?:\(([^)]*)\))?$/;
const EDGE_MARKER = '<!-- mind:edges -->';

function stripKindMarker(title) {
  const m = title.match(KIND_MARKER_RE);
  if (!m) return { title: title.trim(), kind: null };
  return { title: title.replace(KIND_MARKER_RE, '').trim(), kind: KINDS.includes(m[1]) ? m[1] : null };
}

function extractTags(text) {
  const tags = [];
  let m;
  HASHTAG_RE.lastIndex = 0;
  while ((m = HASHTAG_RE.exec(text)) !== null) {
    const tag = m[1];
    if (!tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

function extractWikilinks(text) {
  const links = [];
  let m;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(text)) !== null) {
    links.push({ target: m[1].trim(), alias: (m[2] || m[1]).trim() });
  }
  return links;
}

/**
 * Parse a Markdown outline into a node tree.
 * @returns {{roots: Array, edges: Array, warnings: Array, wikilinks: Array, edgeLines: Array}}
 * Each root item: { title, kind, body, tags, children: [], depth, sourceLine }
 */
export function parseMarkdownOutline(text) {
  const warnings = [];
  const roots = [];
  const edgeLines = [];
  const wikilinks = [];

  if (typeof text !== 'string' || text.length === 0) {
    warnings.push({ level: 'error', message: 'Document is empty.' });
    return { roots, edges: [], warnings, wikilinks, edgeLines };
  }
  if (text.length > 2_000_000) {
    warnings.push({ level: 'error', message: 'Document exceeds the 2 MB import limit.' });
    return { roots, edges: [], warnings, wikilinks, edgeLines };
  }

  let lines = text.split(/\r\n|\r|\n/);

  // --- pre-scan the relationship appendix ---------------------------------
  // The appendix runs from the heading (or marker) preceding <!-- mind:edges -->
  // to the next heading at the same-or-higher level, or EOF. Its typed lines
  // are collected here so the "Relationships" heading never becomes a node.
  const markerIdx = lines.findIndex((l) => l.trim() === EDGE_MARKER);
  if (markerIdx >= 0) {
    let start = markerIdx;
    let sectionLevel = 7;
    for (let i = markerIdx - 1; i >= 0; i--) {
      const h = lines[i].match(HEADING_RE);
      if (h && !/^\s/.test(lines[i])) {
        start = i;
        sectionLevel = h[1].length;
        break;
      }
    }
    let end = lines.length;
    if (start !== markerIdx) {
      for (let i = markerIdx + 1; i < lines.length; i++) {
        const h = lines[i].match(HEADING_RE);
        if (h && !/^\s/.test(lines[i]) && h[1].length <= sectionLevel) {
          end = i;
          break;
        }
      }
    }
    for (let i = markerIdx + 1; i < end; i++) {
      const trimmed = lines[i].trim();
      const em = trimmed.match(EDGE_LINE_RE);
      if (em && EDGE_TYPES.includes(em[2])) {
        edgeLines.push({
          from: em[1].replace(WIKILINK_RE, (_, t) => t).trim(),
          type: em[2],
          to: em[3].replace(WIKILINK_RE, (_, t) => t).trim(),
          label: em[4] || '',
          line: i + 1
        });
      } else if (trimmed !== '') {
        warnings.push({ level: 'warning', message: `Line ${i + 1}: unrecognized relationship line skipped: "${trimmed}"` });
      }
    }
    lines = [...lines.slice(0, start), ...lines.slice(end)];
  }

  // headingStack: { level, node }; listStack: { indent, node } (scoped under current heading)
  const headingStack = [];
  const listStack = [];
  let currentNode = null; // where paragraphs attach
  let inCode = false;
  let codeFence = '';
  let codeLines = [];

  const topLevel = { title: '', kind: 'topic', body: '', tags: [], children: [], depth: 0 };
  // Synthetic root only used when the document has no top-level heading.
  let hasTopHeading = false;

  const currentParent = () => {
    if (listStack.length > 0) return listStack[listStack.length - 1].node;
    if (headingStack.length > 0) return headingStack[headingStack.length - 1].node;
    return null;
  };

  const attach = (node) => {
    const parent = currentParent();
    if (parent) parent.children.push(node);
    else roots.push(node);
    currentNode = node;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];

    // --- fenced code ------------------------------------------------------
    const fenceMatch = raw.match(FENCE_RE);
    if (inCode) {
      codeLines.push(raw);
      if (fenceMatch && fenceMatch[1] === codeFence) {
        inCode = false;
        if (currentNode) {
          currentNode.body = currentNode.body ? currentNode.body + '\n' + codeLines.join('\n') : codeLines.join('\n');
        } else {
          warnings.push({ level: 'warning', message: `Line ${i + 1}: fenced code block outside any node was dropped.` });
        }
        codeLines = [];
      }
      continue;
    }
    if (fenceMatch) {
      inCode = true;
      codeFence = fenceMatch[1];
      codeLines = [raw];
      continue;
    }

    const trimmed = raw.trim();

    // --- headings ---------------------------------------------------------
    const heading = raw.match(HEADING_RE);
    if (heading && !/^\s/.test(raw)) {
      const level = heading[1].length;
      const { title, kind } = stripKindMarker(heading[2]);
      if (title === '') {
        warnings.push({ level: 'warning', message: `Line ${i + 1}: empty heading skipped.` });
        continue;
      }
      const node = {
        title,
        kind: kind || 'topic',
        body: '',
        tags: [],
        children: [],
        depth: level,
        sourceLine: i + 1
      };
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      listStack.length = 0;
      if (headingStack.length === 0) {
        roots.push(node);
        if (level === 1) hasTopHeading = true;
      } else {
        headingStack[headingStack.length - 1].node.children.push(node);
      }
      headingStack.push({ level, node });
      currentNode = node;
      for (const link of extractWikilinks(title)) {
        wikilinks.push({ ...link, fromNode: node });
      }
      continue;
    }

    // --- list items -------------------------------------------------------
    const ul = raw.match(UL_RE);
    const ol = raw.match(OL_RE);
    const listMatch = ul || ol;
    if (listMatch && trimmed !== '') {
      const indent = listMatch[1].length;
      const { title, kind } = stripKindMarker(listMatch[3]);
      const node = {
        title,
        kind: kind || 'topic',
        body: '',
        tags: [],
        children: [],
        depth: 0,
        sourceLine: i + 1,
        listIndent: indent
      };
      while (listStack.length > 0 && listStack[listStack.length - 1].indent >= indent) {
        listStack.pop();
      }
      if (listStack.length > 0) {
        listStack[listStack.length - 1].node.children.push(node);
      } else {
        const parent = headingStack.length > 0 ? headingStack[headingStack.length - 1].node : null;
        if (parent) parent.children.push(node);
        else roots.push(node);
      }
      listStack.push({ indent, node });
      currentNode = node;
      for (const link of extractWikilinks(title)) {
        wikilinks.push({ ...link, fromNode: node });
      }
      continue;
    }

    // --- blank line -------------------------------------------------------
    if (trimmed === '') {
      continue; // paragraphs keep accumulating into currentNode
    }

    // --- paragraph --------------------------------------------------------
    if (currentNode) {
      // Tags line
      const tagsLine = trimmed.match(TAGS_LINE_RE);
      if (tagsLine) {
        const tags = extractTags(' ' + tagsLine[1]);
        for (const t of tags) if (!currentNode.tags.includes(t)) currentNode.tags.push(t);
        continue;
      }
      const isHeadingLike = HEADING_RE.test(raw) && /^\s/.test(raw);
      if (isHeadingLike) {
        warnings.push({ level: 'warning', message: `Line ${i + 1}: indented heading treated as paragraph text.` });
      }
      currentNode.body = currentNode.body ? currentNode.body + '\n\n' + trimmed : trimmed;
      for (const link of extractWikilinks(trimmed)) {
        wikilinks.push({ ...link, fromNode: currentNode });
      }
      const tags = extractTags(trimmed);
      for (const t of tags) if (!currentNode.tags.includes(t)) currentNode.tags.push(t);
    } else {
      warnings.push({ level: 'warning', message: `Line ${i + 1}: text before any heading or list item was dropped.` });
    }
  }

  if (inCode) {
    warnings.push({ level: 'warning', message: 'Unterminated fenced code block at end of document.' });
    if (currentNode) currentNode.body = currentNode.body ? currentNode.body + '\n' + codeLines.join('\n') : codeLines.join('\n');
  }

  if (roots.length === 0) {
    warnings.push({ level: 'error', message: 'No headings or list items found — nothing to import.' });
  } else if (!hasTopHeading && roots.length > 1) {
    warnings.push({
      level: 'warning',
      message: `Document has ${roots.length} top-level list items and no H1; they become siblings under a generated root.`
    });
  }

  return { roots, warnings, wikilinks, edgeLines };
}

/**
 * Resolve parsed wikilinks against the flat node list (post-parse titles).
 * Case-sensitive exact match first; unique case-insensitive match as fallback.
 */
export function resolveWikilinks(wikilinks, flatNodes) {
  const byTitle = new Map();
  const byLower = new Map();
  for (const node of flatNodes) {
    if (!byTitle.has(node.title)) byTitle.set(node.title, []);
    byTitle.get(node.title).push(node);
    const lower = node.title.toLowerCase();
    if (!byLower.has(lower)) byLower.set(lower, []);
    byLower.get(lower).push(node);
  }
  const resolutions = [];
  const seen = new Set();
  for (const link of wikilinks) {
    const key = `${link.fromNode.id ?? link.fromNode.title}\u0000${link.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let status = 'unresolved';
    let matches = [];
    if (byTitle.has(link.target)) {
      matches = byTitle.get(link.target);
      status = matches.length === 1 ? 'resolved' : 'ambiguous';
    } else {
      const lower = link.target.toLowerCase();
      if (byLower.has(lower)) {
        matches = byLower.get(lower);
        status = matches.length === 1 ? 'resolved' : 'ambiguous';
      }
    }
    resolutions.push({
      fromTitle: link.fromNode.title,
      target: link.target,
      status,
      matchTitles: matches.map((m) => m.title),
      matchIds: matches.map((m) => m.id)
    });
  }
  return resolutions;
}

/** Flatten a parsed tree to a list with parent linkage (deterministic DFS order). */
export function flattenParsedTree(roots) {
  const flat = [];
  const walk = (node, parentId, index) => {
    const id = `md_${String(index).padStart(4, '0')}`;
    flat.push({
      id,
      title: node.title,
      kind: node.kind || 'topic',
      body: node.body || '',
      tags: [...(node.tags || [])],
      parentId,
      order: node.order ?? 0,
      sourceLine: node.sourceLine ?? 0
    });
    let i = index + 1;
    node.children.forEach((child, idx) => {
      child.order = idx;
      i = walk(child, id, i);
    });
    return i;
  };
  let counter = 0;
  roots.forEach((root, idx) => {
    root.order = idx;
    counter = walk(root, null, counter);
  });
  return flat;
}

/** Escape text for safe Markdown emission without corrupting user text. */
export function escapeMarkdownText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/\\/g, '\\\\')
    .replace(/([*_`~])/g, '\\$1')
    .replace(/^([#>+-]|\d+[.)])\s/gm, '\\$1 ');
}

function escapeMermaidLabel(text) {
  // Single pass: every character outside [A-Za-z0-9 space . , ' - / @] becomes
  // a numeric HTML entity, so inserted entities can never be re-encoded.
  return String(text)
    .replace(/[^\w\s.,'\-/@]/g, (ch) => `#${ch.charCodeAt(0)};`)
    .replace(/\n/g, ' ');
}

/**
 * Export workspace hierarchy to the Markdown subset.
 * @returns {{ text: string, lossReport: string[], edgeCount: number }}
 */
export function exportMarkdown({ workspace, nodes, edges }) {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const nodeIds = new Set(nodeById.keys());
  const lossReport = [];

  // children map (parent edges only), primary parent by sorted edge id
  const incoming = new Map();
  for (const edge of edges) {
    if (edge.type !== 'parent') continue;
    if (!nodeIds.has(edge.fromId) || !nodeIds.has(edge.toId) || edge.fromId === edge.toId) continue;
    if (!incoming.has(edge.toId)) incoming.set(edge.toId, []);
    incoming.get(edge.toId).push(edge);
  }
  const primaryParent = new Map();
  for (const [childId, list] of incoming) {
    const sorted = [...list].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    primaryParent.set(childId, sorted[0].fromId);
    if (sorted.length > 1) {
      lossReport.push(
        `Node "${nodeById.get(childId)?.title ?? childId}" has ${sorted.length} parent edges; Markdown keeps one hierarchy and lists the rest in the Relationships appendix.`
      );
    }
  }

  const children = new Map();
  for (const [childId, parentId] of primaryParent) {
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(childId);
  }
  const orderIndex = new Map(nodes.map((n) => [n.id, n.order ?? 0]));
  for (const [, list] of children) {
    list.sort((a, b) => {
      const oa = orderIndex.get(a) ?? 0;
      const ob = orderIndex.get(b) ?? 0;
      if (oa !== ob) return oa - ob;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }

  const rootId = workspace.rootNodeId && nodeById.has(workspace.rootNodeId)
    ? workspace.rootNodeId
    : [...nodeById.keys()].sort()[0];
  if (!rootId) {
    return { text: '', lossReport: ['Workspace has no nodes to export.'], edgeCount: 0 };
  }

  const lines = [];
  lines.push(`# ${escapeMarkdownText(nodeById.get(rootId).title)}${nodeById.get(rootId).kind !== 'topic' ? ` <!-- mind:kind=${nodeById.get(rootId).kind} -->` : ''}`);
  const emitBody = (node) => {
    if (node.tags && node.tags.length > 0) {
      lines.push('');
      lines.push(`Tags: ${node.tags.map((t) => `#${t}`).join(' ')}`);
    }
    if (node.body) {
      lines.push('');
      for (const para of String(node.body).split('\n\n')) {
        lines.push(para.split('\n').join('\n'));
        lines.push('');
      }
      if (lines[lines.length - 1] === '') lines.pop();
    }
    if (node.sourceNotes && node.sourceNotes.length > 0) {
      lines.push('');
      for (const note of node.sourceNotes) {
        const bits = [];
        if (note.title) bits.push(`title: ${note.title}`);
        if (note.url) bits.push(`url: ${note.url}`);
        if (note.quotation) bits.push(`quote: ${note.quotation}`);
        if (note.date) bits.push(`date: ${note.date}`);
        lines.push(`> Source note — ${bits.join(' · ')}`);
      }
    }
  };
  emitBody(nodeById.get(rootId));

  const walk = (parentId, depth) => {
    const kids = children.get(parentId) || [];
    for (const childId of kids) {
      const node = nodeById.get(childId);
      if (!node) continue;
      const headingLevel = depth + 1;
      if (headingLevel <= 6) {
        lines.push('');
        lines.push(`${'#'.repeat(headingLevel)} ${escapeMarkdownText(node.title)}${node.kind !== 'topic' ? ` <!-- mind:kind=${node.kind} -->` : ''}`);
        emitBody(node);
        walk(childId, headingLevel);
      } else {
        // deeper than H6: nested list under the deepest heading
        lines.push(`${'  '.repeat(headingLevel - 7)}- ${escapeMarkdownText(node.title)}${node.kind !== 'topic' ? ` <!-- mind:kind=${node.kind} -->` : ''}`);
        if (node.body) {
          lines.push(`${'  '.repeat(headingLevel - 6)}  ${escapeMarkdownText(node.body).replace(/\n/g, ' ')}`);
        }
        walk(childId, headingLevel);
      }
    }
  };
  walk(rootId, 1);

  // --- relationship appendix --------------------------------------------
  const crossEdges = edges
    .filter(
      (e) =>
        e.type !== 'parent' &&
        nodeIds.has(e.fromId) &&
        nodeIds.has(e.toId) &&
        e.fromId !== e.toId &&
        EDGE_TYPES.includes(e.type)
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  if (crossEdges.length > 0) {
    lines.push('');
    lines.push('## Relationships');
    lines.push(EDGE_MARKER);
    for (const e of crossEdges) {
      const fromTitle = nodeById.get(e.fromId).title;
      const toTitle = nodeById.get(e.toId).title;
      const label = e.label ? ` (${e.label})` : '';
      lines.push(`- [[${fromTitle}]] --${e.type}--> [[${toTitle}]]${label}`);
    }
    lossReport.push(
      `Relationship appendix exports ${crossEdges.length} typed edge(s); import restores them only when both titles resolve uniquely.`
    );
  }

  // structural losses
  const positionsExported = nodes.some((n) => n.positionMilli && (n.positionMilli.x !== 0 || n.positionMilli.y !== 0));
  if (positionsExported) {
    lossReport.push('Node positions (positionMilli) and layout mode are not represented in Markdown; import recomputes layout.');
  }
  const collapsed = nodes.filter((n) => n.collapsed);
  if (collapsed.length > 0) {
    lossReport.push(`${collapsed.length} collapsed node state(s) are not represented in Markdown.`);
  }
  const kindsPresent = new Set(nodes.map((n) => n.kind).filter((k) => k && k !== 'topic'));
  if (kindsPresent.size > 0) {
    lossReport.push(`Node kinds (${[...kindsPresent].sort().join(', ')}) round-trip only via <!-- mind:kind=... --> markers, which plain Markdown viewers show as hidden HTML.`);
  }

  return { text: lines.join('\n') + '\n', lossReport, edgeCount: crossEdges.length };
}

/** Build a Mermaid flowchart from the graph (escaped labels, valid syntax). */
export function exportMermaid({ workspace, nodes, edges }) {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const nodeIds = new Set(nodeById.keys());
  const idOf = (id) => `n_${id.replace(/[^A-Za-z0-9_]/g, '_')}`;
  const lines = ['flowchart TD'];
  const sortedNodes = [...nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const node of sortedNodes) {
    lines.push(`  ${idOf(node.id)}["${escapeMermaidLabel(node.title)}"]`);
  }
  const sortedEdges = [...edges]
    .filter((e) => nodeIds.has(e.fromId) && nodeIds.has(e.toId) && e.fromId !== e.toId)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const e of sortedEdges) {
    const arrow = e.type === 'parent' ? '-->' : e.type === 'related' ? '---' : '-.->';
    let label = '';
    if (e.type !== 'parent') {
      label = `|${escapeMermaidLabel(e.label ? `${e.type}: ${e.label}` : e.type)}|`;
    }
    lines.push(`  ${idOf(e.fromId)} ${arrow} ${label} ${idOf(e.toId)}`.replace(/\s+\|\|/, ' |'));
  }
  return lines.join('\n') + '\n';
}

export default { parseMarkdownOutline, resolveWikilinks, flattenParsedTree, exportMarkdown, exportMermaid, escapeMarkdownText };
