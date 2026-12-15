#!/usr/bin/env node
/**
 * Zero-TypeScript guard for MIND-ATLAS.
 * Fails immediately (exit 1) if the repository contains:
 *   - a .ts or .tsx file
 *   - a tsconfig.json
 *   - a Svelte/JS/HTML file declaring the TypeScript script language attribute
 *     (either quote style)
 *
 * Excludes only generated/dependency directories:
 *   node_modules, dist, .git, .gradle, and gradle build outputs under android.
 * Android source files are NOT excluded.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, basename } from 'node:path';

const ROOT = process.cwd();

const EXCLUDED_DIRS = new Set(['node_modules', 'dist', '.git', '.gradle', '.vite', 'coverage', '__pycache__', '.venv']);

function isExcluded(relPath) {
  const parts = relPath.split('/');
  for (const part of parts) {
    if (EXCLUDED_DIRS.has(part)) return true;
  }
  // android/**/build (gradle build output)
  if (parts.includes('android') && parts.includes('build')) return true;
  return false;
}

const offenders = [];
const langTsPattern = /lang\s*=\s*["']ts["']/g;

function scan(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const rel = relative(ROOT, full);
    if (isExcluded(rel)) continue;
    if (entry.isDirectory()) {
      scan(full);
      continue;
    }
    if (!entry.isFile()) continue;

    const name = entry.name;
    if (name.endsWith('.ts') || name.endsWith('.tsx')) {
      offenders.push({ path: rel, reason: 'TypeScript source file (.ts/.tsx)' });
      continue;
    }
    if (name === 'tsconfig.json') {
      offenders.push({ path: rel, reason: 'TypeScript configuration (tsconfig.json)' });
      continue;
    }
    if (/\.(svelte|js|mjs|cjs|html|jsx)$/.test(name)) {
      let text;
      try {
        text = readFileSync(full, 'utf8');
      } catch {
        continue;
      }
      langTsPattern.lastIndex = 0;
      if (langTsPattern.test(text)) {
        offenders.push({ path: rel, reason: 'TypeScript language attribute found on a script tag' });
      }
    }
  }
}

scan(ROOT);

if (offenders.length > 0) {
  console.error('Zero-TypeScript guard FAILED. Offending paths:');
  for (const o of offenders) {
    console.error(`  ${o.path} — ${o.reason}`);
  }
  console.error(`${offenders.length} violation(s) found.`);
  process.exit(1);
}

console.log('Zero-TypeScript guard passed: no TypeScript sources, no tsconfig.json, no TypeScript language attributes.');
