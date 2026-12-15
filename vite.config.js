import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, extname } from 'node:path';

/**
 * Build-time stack audit: measures the real language composition of this
 * repository and exposes it to the Admin Inspector as a virtual module.
 * The measured numbers are genuinely computed from source at build time.
 */
function mindAtlasStackAudit() {
  const virtualId = 'virtual:mind-atlas-stack';
  const resolvedVirtualId = '\0' + virtualId;
  const PLAN = { svelte: 46, js: 28, python: 13, kotlin: 7, glsl: 3, css: 3 };
  const EXT_LANG = {
    '.svelte': 'svelte', '.js': 'js', '.mjs': 'js', '.cjs': 'js',
    '.py': 'python', '.kt': 'kotlin',
    '.glsl': 'glsl', '.frag': 'glsl', '.vert': 'glsl', '.css': 'css'
  };
  const SKIP = new Set(['node_modules', 'dist', '.git', '.gradle', '.vite', 'coverage', '__pycache__', '.venv', 'build']);

  function measure() {
    const counts = { svelte: 0, js: 0, python: 0, kotlin: 0, glsl: 0, css: 0 };
    const files = { svelte: 0, js: 0, python: 0, kotlin: 0, glsl: 0, css: 0 };
    let total = 0;
    let tsOffenders = 0;
    const walk = (dir) => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const rel = relative(process.cwd(), join(dir, entry.name));
        const parts = rel.split('/');
        if (parts.some((p) => SKIP.has(p))) continue;
        if (parts.includes('android') && parts.includes('build')) continue;
        if (entry.isDirectory()) {
          walk(join(dir, entry.name));
          continue;
        }
        if (!entry.isFile()) continue;
        if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') || entry.name === 'tsconfig.json') tsOffenders += 1;
        const lang = EXT_LANG[extname(entry.name).toLowerCase()];
        if (!lang) continue;
        let text = '';
        try {
          text = readFileSync(join(dir, entry.name), 'utf8');
        } catch {
          continue;
        }
        const n = text.split('\n').filter((l) => l.trim().length > 0).length;
        counts[lang] += n;
        files[lang] += 1;
        total += n;
      }
    };
    walk(process.cwd());
    const measured = {};
    for (const key of Object.keys(PLAN)) {
      measured[key] = total > 0 ? Math.round((counts[key] / total) * 1000) / 10 : 0;
    }
    return { plan: PLAN, measured, lines: counts, files, total, tsOffenders, checkedAt: new Date().toISOString() };
  }

  return {
    name: 'mind-atlas-stack-audit',
    resolveId(id) {
      return id === virtualId ? resolvedVirtualId : null;
    },
    load(id) {
      if (id !== resolvedVirtualId) return null;
      const stats = measure();
      return `export default ${JSON.stringify(stats)};`;
    }
  };
}

export default defineConfig({
  plugins: [
    mindAtlasStackAudit(),
    svelte(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icons/*.svg'],
      manifest: {
        name: 'MIND-ATLAS — Mind Map & Knowledge Graph Studio',
        short_name: 'MIND-ATLAS',
        description:
          'Offline mind mapping, knowledge graph navigation, Markdown import/export, and graph structure analysis.',
        theme_color: '#080b12',
        background_color: '#080b12',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,woff2,glsl}'],
        // Activate each new service worker immediately and take control of
        // open tabs. Without this, prompt-mode leaves the new worker in
        // "waiting" forever (nothing ever posts SKIP_WAITING), so a plain
        // reload keeps being served the old precached bundle.
        skipWaiting: true,
        clientsClaim: true,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/artifacts\//, /^\/api\//],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/artifacts/'),
            handler: 'NetworkOnly'
          }
        ]
      }
    })
  ],
  build: {
    target: 'es2022',
    sourcemap: false
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    allowedHosts: true
  }
});
