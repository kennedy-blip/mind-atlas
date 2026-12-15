<script>
  /**
   * NavigationDock — gooey floating dock over the canvas.
   * Every button has an accessible name, tooltip, keyboard equivalent, and
   * performs a real operation (or the store explains why it is unavailable).
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';
  import { spring } from 'svelte/motion';

  const s = atlas.state;

  const items = [
    { id: 'map', label: 'Atlas Canvas', icon: 'M3 12h6m6 0h6M12 3v6m0 6v6', view: 'map', key: '1' },
    { id: 'outline', label: 'Outline', icon: 'M4 6h16M4 12h10M4 18h13', view: 'outline', key: '2' },
    { id: 'markdown', label: 'Markdown Studio', icon: 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5', view: 'markdown', key: '3' },
    { id: 'evidence', label: 'Evidence Matrix (Pro)', icon: 'M4 4h16v16H4zM4 10h16M10 4v16', view: 'evidence', key: '4', gate: 'evidence' },
    { id: 'doctor', label: 'Structure Doctor', icon: 'M12 3l8 4v6c0 5-3.5 7.5-8 8-4.5-.5-8-3-8-8V7z', view: 'doctor', key: '5' },
    { id: 'revisions', label: 'Revisions', icon: 'M12 7v5l3 3M12 3a9 9 0 109 9', view: 'revisions', key: '6' },
    { id: 'admin', label: 'Admin Inspector (Admin)', icon: 'M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M7 16v4', view: 'admin', key: '7', gate: 'admin' }
  ];

  const overlays = [
    { id: 'workspaces', label: 'Workspaces', icon: 'M4 7h7v10H4zM13 7h7v4h-7zM13 15h7v2h-7z' },
    { id: 'search', label: 'Search & Path (Ctrl+K)', icon: 'M11 4a7 7 0 105 12l4 4M11 4a7 7 0 015 12' },
    { id: 'apk', label: 'APK Download Hub', icon: 'M12 4v10m0 0l-4-4m4 4l4-4M5 19h14' }
  ];

  let activeItem = $state('map');
  const indicatorX = spring(0, { stiffness: 0.18, damping: 0.7 });

  $effect(() => {
    activeItem = s.activeView;
  });

  $effect(() => {
    const idx = items.findIndex((i) => i.id === activeItem);
    // approximate indicator offset: 44px buttons + 6px gaps
    indicatorX.set(Math.max(0, idx) * 50);
  });

  function go(view, gate) {
    if (gate && !atlas.can(gate)) {
      atlas.toast(
        gate === 'admin'
          ? 'Admin Inspector needs the ADMIN role — switch it in the top bar (a local interface preference).'
          : 'Evidence Matrix needs the PRO role — switch it in the top bar (a local interface preference).',
        'warning',
        5000
      );
      return;
    }
    atlas.setView(view);
  }

  function openDrawer(name) {
    atlas.toggleDrawer(name, true);
  }

  function exportMenu(e) {
    // Real menu — each entry triggers a real export with real bytes.
    const anchor = e.currentTarget;
    const existing = document.getElementById('export-popover');
    if (existing) {
      existing.remove();
      return;
    }
    const pop = document.createElement('div');
    pop.id = 'export-popover';
    pop.className = 'popover';
    pop.setAttribute('role', 'menu');
    const entries = [
      ['JSON', () => atlas.exportJSON()],
      ['Markdown', () => atlas.exportMarkdownDownload()],
      ['Mermaid', () => atlas.exportMermaidDownload()],
      ['SVG', () => atlas.exportSVGDownload()],
      ['PNG', () => atlas.exportPNGDownload()],
      ['Project ZIP', () => atlas.exportZIP()],
      ['Share pack', () => atlas.exportPack()]
    ];
    for (const [label, fn] of entries) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.textContent = label;
      btn.addEventListener('click', () => {
        pop.remove();
        Promise.resolve(fn()).catch((err) => atlas.toast(String(err && err.message ? err.message : err), 'error'));
      });
      pop.appendChild(btn);
    }
    document.body.appendChild(pop);
    const rect = anchor.getBoundingClientRect();
    pop.style.left = `${Math.min(window.innerWidth - 170, rect.left)}px`;
    pop.style.top = `${Math.max(8, rect.top - entries.length * 34 - 12)}px`;
    const close = (ev) => {
      if (!pop.contains(ev.target) && ev.target !== anchor) {
        pop.remove();
        document.removeEventListener('pointerdown', close);
      }
    };
    setTimeout(() => document.addEventListener('pointerdown', close), 0);
  }
</script>

<nav class="dock" aria-label="Primary navigation">
  <svg width="0" height="0" aria-hidden="true" focusable="false">
    <defs>
      <filter id="goo">
        <feGaussianBlur in="SourceGraphic" stdDeviation="10" result="blur" />
        <feColorMatrix
          in="blur"
          mode="matrix"
          values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 21 -9"
          result="goo"
        />
        <feComposite in="SourceGraphic" in2="goo" operator="atop" />
      </filter>
    </defs>
  </svg>

  <div class="dock-glass" data-goo="on">
    <div class="dock-items">
      {#each items as item (item.id)}
        <button
          type="button"
          class="dock-btn"
          class:active={activeItem === item.id}
          class:locked={item.gate && !atlas.can(item.gate)}
          aria-label={item.label}
          aria-current={activeItem === item.id ? 'page' : undefined}
          title="{item.label} — key {item.key}"
          onclick={() => go(item.view, item.gate)}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
            <path d={item.icon} />
          </svg>
          {#if item.gate && !atlas.can(item.gate)}
            <span class="lock-badge" aria-hidden="true">▲</span>
          {/if}
        </button>
      {/each}

      <span class="dock-sep" aria-hidden="true"></span>

      {#each overlays as item (item.id)}
        <button
          type="button"
          class="dock-btn"
          aria-label={item.label}
          title={item.label}
          onclick={() => openDrawer(item.id)}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
            <path d={item.icon} />
          </svg>
        </button>
      {/each}

      <button type="button" class="dock-btn" aria-label="Export menu" title="Export — real files (Ctrl+E)" onclick={exportMenu}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
          <path d="M12 15V4m0 0L8 8m4-4l4 4M4 15v3a2 2 0 002 2h12a2 2 0 002-2v-3" />
        </svg>
      </button>
    </div>
  </div>
</nav>

<style>
  .dock {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    z-index: 20;
    pointer-events: none;
  }
  .dock-glass {
    pointer-events: auto;
    background: color-mix(in srgb, var(--glass) 82%, transparent);
    border: 1px solid var(--refract);
    border-radius: 999px;
    padding: 6px 8px;
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.35);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
  }
  @supports not (backdrop-filter: blur(1px)) {
    .dock-glass {
      background: var(--glass-fallback);
    }
  }
  :global(html[data-goo='off']) .dock-glass {
    filter: none;
  }
  .dock-items {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .dock-btn {
    position: relative;
    width: 44px;
    height: 44px;
    min-width: 44px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    transition: color 140ms ease, background 140ms ease, border-color 140ms ease;
  }
  .dock-btn:hover,
  .dock-btn:focus-visible {
    color: var(--text);
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    border-color: var(--refract);
    outline: none;
  }
  .dock-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .dock-btn.active {
    color: var(--text);
    background: color-mix(in srgb, var(--accent) 26%, transparent);
    border-color: var(--accent);
  }
  .dock-btn.active::after {
    content: '';
    position: absolute;
    bottom: 3px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }
  .dock-btn.locked {
    opacity: 0.75;
  }
  .lock-badge {
    position: absolute;
    top: 2px;
    right: 2px;
    font-size: 8px;
    color: var(--warn);
  }
  .dock-sep {
    width: 1px;
    height: 26px;
    background: var(--refract);
    margin: 0 3px;
  }
  @media (max-width: 720px) {
    .dock {
      bottom: 8px;
    }
    .dock-btn {
      width: 42px;
      height: 42px;
      min-width: 42px;
    }
  }
</style>
