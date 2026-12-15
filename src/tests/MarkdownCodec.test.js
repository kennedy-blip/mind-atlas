import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMarkdownOutline,
  resolveWikilinks,
  flattenParsedTree,
  exportMarkdown,
  exportMermaid,
  escapeMarkdownText
} from '../lib/markdown/MarkdownCodec.js';

const DOC = `# Solar Garden

Body paragraph with a [[Panel Array]] link and #solar tags.

Tags: #solar #garden

## Panel Array

Monocrystalline roof array.

- Module count
- Tilt angle
- Inverter choice

## Batteries

\`\`\`json
{ "capacity_kwh": 10.5 }
\`\`\`

### Claims

- Panels pay back in 6 years
- Batteries extend pump runtime

## Relationships
<!-- mind:edges -->
- [[Panel Array]] --supports--> [[Claims]]
- [[Batteries]] --contradicts--> [[Claims]]
`;

test('parses headings into hierarchy', () => {
  const { roots, warnings } = parseMarkdownOutline(DOC);
  assert.equal(roots.length, 1);
  assert.equal(roots[0].title, 'Solar Garden');
  const titles = roots[0].children.map((c) => c.title);
  assert.deepEqual(titles, ['Panel Array', 'Batteries']);
  assert.ok(!warnings.some((w) => w.level === 'error'));
});

test('paragraphs become node body and tags are extracted', () => {
  const { roots } = parseMarkdownOutline(DOC);
  assert.match(roots[0].body, /Body paragraph/);
  assert.ok(roots[0].tags.includes('solar'));
  assert.ok(roots[0].tags.includes('garden'));
});

test('nested list items create child nodes', () => {
  const { roots } = parseMarkdownOutline(DOC);
  const panels = roots[0].children.find((c) => c.title === 'Panel Array');
  const listTitles = panels.children.map((c) => c.title);
  assert.deepEqual(listTitles, ['Module count', 'Tilt angle', 'Inverter choice']);
});

test('fenced code blocks are retained as literal body text', () => {
  const { roots } = parseMarkdownOutline(DOC);
  const batteries = roots[0].children.find((c) => c.title === 'Batteries');
  assert.match(batteries.body, /```json/);
  assert.match(batteries.body, /capacity_kwh/);
});

test('wikilinks are collected and resolve uniquely', () => {
  const { roots, wikilinks } = parseMarkdownOutline(DOC);
  const flat = flattenParsedTree(roots);
  const resolutions = resolveWikilinks(wikilinks, flat);
  assert.ok(resolutions.length >= 1);
  const panel = resolutions.find((r) => r.target === 'Panel Array');
  assert.equal(panel.status, 'resolved');
});

test('ambiguous wikilinks are reported', () => {
  const doc = '# Root\n\n## Alpha\n\nSee [[Alpha]] here.\n\n## Alpha\n';
  const { roots, wikilinks } = parseMarkdownOutline(doc);
  const flat = flattenParsedTree(roots);
  const resolutions = resolveWikilinks(wikilinks, flat);
  assert.ok(resolutions.some((r) => r.status === 'ambiguous'));
});

test('relationship appendix lines are parsed', () => {
  const { edgeLines } = parseMarkdownOutline(DOC);
  assert.equal(edgeLines.length, 2);
  assert.equal(edgeLines[0].type, 'supports');
  assert.equal(edgeLines[0].from, 'Panel Array');
  assert.equal(edgeLines[1].type, 'contradicts');
});

test('export produces headings, tags, and relationship appendix', () => {
  const workspace = { id: 'ws1', title: 'WS', rootNodeId: 'n1' };
  const nodes = [
    { id: 'n1', kind: 'topic', title: 'Root', body: 'Hello', tags: ['t1'], order: 0, positionMilli: { x: 0, y: 0 }, collapsed: false },
    { id: 'n2', kind: 'claim', title: 'Claim A', body: '', tags: [], order: 0, positionMilli: { x: 1000, y: 0 }, collapsed: false },
    { id: 'n3', kind: 'source', title: 'Source B', body: '', tags: [], order: 1, positionMilli: { x: 2000, y: 0 }, collapsed: false }
  ];
  const edges = [
    { id: 'e1', fromId: 'n1', toId: 'n2', type: 'parent', label: '' },
    { id: 'e2', fromId: 'n3', toId: 'n2', type: 'supports', label: 'evidence' }
  ];
  const { text, lossReport } = exportMarkdown({ workspace, nodes, edges });
  assert.match(text, /^# Root/m);
  assert.match(text, /^## Claim A/m);
  assert.match(text, /<!-- mind:kind=claim -->/);
  assert.match(text, /Tags: #t1/);
  assert.match(text, /## Relationships/);
  assert.match(text, /\[\[Source B\]\] --supports--> \[\[Claim A\]\]/);
  assert.ok(Array.isArray(lossReport));
  assert.ok(lossReport.some((l) => l.includes('positionMilli')));
});

test('export handles multiple parents with a loss-report entry', () => {
  const workspace = { id: 'ws1', title: 'WS', rootNodeId: 'n1' };
  const nodes = [
    { id: 'n1', kind: 'topic', title: 'Root', body: '', tags: [], order: 0, positionMilli: { x: 0, y: 0 }, collapsed: false },
    { id: 'n2', kind: 'topic', title: 'A', body: '', tags: [], order: 0, positionMilli: { x: 0, y: 0 }, collapsed: false },
    { id: 'n3', kind: 'topic', title: 'B', body: '', tags: [], order: 1, positionMilli: { x: 0, y: 0 }, collapsed: false },
    { id: 'n4', kind: 'topic', title: 'Child', body: '', tags: [], order: 0, positionMilli: { x: 0, y: 0 }, collapsed: false }
  ];
  const edges = [
    { id: 'e1', fromId: 'n1', toId: 'n2', type: 'parent', label: '' },
    { id: 'e2', fromId: 'n1', toId: 'n3', type: 'parent', label: '' },
    { id: 'e3', fromId: 'n2', toId: 'n4', type: 'parent', label: '' },
    { id: 'e4', fromId: 'n3', toId: 'n4', type: 'parent', label: '' }
  ];
  const { text, lossReport } = exportMarkdown({ workspace, nodes, edges });
  assert.ok(lossReport.some((l) => l.includes('parent edges')));
  // exported exactly once under the primary (sorted-first edge id) parent
  const occurrences = text.match(/^#{1,6} Child$/gm) || [];
  assert.equal(occurrences.length, 1);
});

test('round trip: export → parse preserves hierarchy and titles', () => {
  const workspace = { id: 'ws1', title: 'WS', rootNodeId: 'n1' };
  const nodes = [
    { id: 'n1', kind: 'topic', title: 'Alpha', body: 'First body.', tags: ['x'], order: 0, positionMilli: { x: 0, y: 0 }, collapsed: false },
    { id: 'n2', kind: 'note', title: 'Beta', body: 'Second body.', tags: [], order: 0, positionMilli: { x: 0, y: 0 }, collapsed: false },
    { id: 'n3', kind: 'topic', title: 'Gamma', body: '', tags: [], order: 1, positionMilli: { x: 0, y: 0 }, collapsed: false }
  ];
  const edges = [
    { id: 'e1', fromId: 'n1', toId: 'n2', type: 'parent', label: '' },
    { id: 'e10', fromId: 'n1', toId: 'n3', type: 'parent', label: '' }
  ];
  const { text } = exportMarkdown({ workspace, nodes, edges });
  const { roots } = parseMarkdownOutline(text);
  assert.equal(roots.length, 1);
  assert.equal(roots[0].title, 'Alpha');
  assert.equal(roots[0].kind, 'topic');
  assert.equal(roots[0].body, 'First body.');
  assert.deepEqual(roots[0].tags, ['x']);
  const childTitles = roots[0].children.map((c) => c.title);
  assert.deepEqual(childTitles, ['Beta', 'Gamma']);
  const beta = roots[0].children[0];
  assert.equal(beta.kind, 'note');
  assert.equal(beta.body, 'Second body.');
});

test('mermaid export escapes labels and uses valid syntax', () => {
  const workspace = { id: 'ws1', title: 'WS', rootNodeId: 'n1' };
  const nodes = [
    { id: 'n1', title: 'Weird "label" [x]', kind: 'topic' },
    { id: 'n2', title: 'B', kind: 'topic' }
  ];
  const edges = [{ id: 'e1', fromId: 'n1', toId: 'n2', type: 'supports', label: 'has (parens)' }];
  const out = exportMermaid({ workspace, nodes, edges });
  assert.match(out, /^flowchart TD/);
  assert.ok(!out.includes('"label" [x]') || out.includes('#34;') || out.includes('&quot;'));
  assert.match(out, /n_n1\[/);
  assert.match(out, /supports/);
  // every line is either flowchart, node def, or edge def
  for (const line of out.trim().split('\n')) {
    assert.ok(
      line === 'flowchart TD' || /^\s+n_[A-Za-z0-9_]+/.test(line),
      `unexpected mermaid line: ${line}`
    );
  }
});

test('escapeMarkdownText does not corrupt user text', () => {
  assert.equal(escapeMarkdownText('a*b'), 'a\\*b');
  assert.equal(escapeMarkdownText('path\\to'), 'path\\\\to');
  assert.equal(escapeMarkdownText('# not heading'), '\\# not heading');
  assert.equal(escapeMarkdownText('plain text'), 'plain text');
});

test('empty document produces an error warning', () => {
  const { roots, warnings } = parseMarkdownOutline('');
  assert.equal(roots.length, 0);
  assert.ok(warnings.some((w) => w.level === 'error'));
});

test('oversized document is rejected', () => {
  const big = '# Title\n\n' + 'lorem ipsum '.repeat(200000);
  const { warnings, roots } = parseMarkdownOutline(big);
  assert.ok(warnings.some((w) => w.message.includes('2 MB')));
  assert.equal(roots.length, 0);
});
