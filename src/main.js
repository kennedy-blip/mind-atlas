/**
 * MIND-ATLAS entry point — mounts the Svelte 5 app and registers the PWA
 * service worker with an update-ready prompt (never reloads while a graph
 * edit/export is actively processing without asking first).
 */
import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';

const app = mount(App, { target: document.getElementById('app') });

// PWA update prompt — deferred while an export/edit is processing.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // With skipWaiting the plugin's "waiting" event may never fire, so watch
  // controllerchange: when a NEW worker takes control of this page, offer
  // the reload prompt. The first claim (initial install) is not an update.
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    window.dispatchEvent(new CustomEvent('mind-atlas:sw-update-ready'));
    window.dispatchEvent(
      new CustomEvent('mind-atlas:toast', {
        detail: { message: 'A new version of MIND-ATLAS is active — reload when your current edit finishes.', tone: 'info' }
      })
    );
  });
  import('virtual:pwa-register')
    .then(({ registerSW }) => {
      registerSW({
        immediate: true,
        onNeedRefresh() {
          window.dispatchEvent(new CustomEvent('mind-atlas:sw-update-ready'));
          // surface through the app toast system if it is already alive
          const detail = { message: 'A new version of MIND-ATLAS is ready — reload when your current edit finishes.', tone: 'info' };
          window.dispatchEvent(new CustomEvent('mind-atlas:toast', { detail }));
        },
        onOfflineReady() {
          window.dispatchEvent(
            new CustomEvent('mind-atlas:toast', {
              detail: { message: 'MIND-ATLAS is cached — it now works fully offline.', tone: 'success' }
            })
          );
        }
      });
    })
    .catch(() => {
      /* service worker registration is optional; app works without it */
    });
}

export default app;
