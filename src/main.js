// Investire — punto de entrada: estado, render, acciones y refresco de cotizaciones.
import { load, reload, save, takeSnapshot, savedUI, unlock, lock, hasPin, KEY } from './core/store.js';
import { defaultUI, visiblePfs } from './core/model.js';
import { fetchQuotes, ensureFxHistory, mergeArTwins } from './core/quotes.js';
import { runLedger } from './core/ledger.js';
import { valuePositions, valueCash, mergeByInstrument, sumBy } from './core/valuation.js';
import { add, ZERO, cashFx } from './core/fx.js';
import { renderApp } from './ui/views.js';
import { actions } from './ui/actions.js';

export const VERSION = typeof __VERSION__ !== 'undefined' ? __VERSION__ : 'dev';

const loaded = load();

export const app = {
  state: loaded.state || null,
  locked: !!loaded.locked,
  corrupt: loaded.corrupt || null, // datos guardados ilegibles: ver aviso en pantalla
  view: { settings: false, tab: 'resumen', pnlBasis: null, pnlMarks: new Set(), split: false, typeFilter: '', txFilter: '', reportYear: null },
  busy: false,
  lastLog: null,
  timer: null,

  commit() {
    if (this.locked) return;
    // datos ilegibles sin copia aparte: no se guarda nada hasta que el usuario los descargue
    if (this.corrupt && !this.corrupt.backupKey) { this.render(); return; }
    try { save(this.state)?.catch?.((e) => toast('No se pudo guardar: ' + e.message)); } catch (e) { toast('No se pudo guardar: ' + e.message); }
    this.render();
  },

  render() {
    const root = document.getElementById('app');
    const scroll = this.locked ? 0 : window.scrollY;
    const drawerScroll = root.querySelector('.drawer-body')?.scrollTop || 0;
    const focusId = document.activeElement?.id;
    const typed = focusId === 'pe-in' || focusId?.startsWith('cost-') ? document.activeElement.value : null; // precio a medio escribir en Posiciones
    applyUI();
    this.rendering = true;
    root.innerHTML = renderApp(this);
    this.rendering = false;
    if (focusId) document.getElementById(focusId)?.focus();
    if (typed != null && document.getElementById(focusId)) document.getElementById(focusId).value = typed;
    window.scrollTo(0, scroll);
    const db = root.querySelector('.drawer-body');
    if (db) db.scrollTop = drawerScroll;
  },

  // carteras a mostrar: las elegidas, o todas las visibles (null = todas, sin ocultas)
  pids() {
    const vis = visiblePfs(this.state).map((p) => p.id);
    const sel = this.state.selection.filter((id) => vis.includes(id));
    if (sel.length) return new Set(sel);
    return vis.length < this.state.portfolios.length ? new Set(vis) : null;
  },

  fx() {
    const f = this.state.quotes.fx;
    return f && f.mep && f.ccl ? cashFx(f, this.state.settings) : null;
  },

  // Todo lo que muestran las vistas, calculado una vez por render
  ctx() {
    const pids = this.pids();
    const fx = this.fx();
    const { positions, events } = runLedger(this.state, { pids, fxFallback: fx });
    const rows = valuePositions(this.state, positions, this.state.quotes.prices, fx);
    const groups = mergeByInstrument(rows);
    const cash = valueCash(this.state, pids, fx);
    const invested = sumBy(rows, 'value');
    const cashTotal = cash.reduce((a, c) => (c.missing ? a : add(a, c.value)), { ...ZERO });
    const cost = rows.reduce((a, r) => (r.pnl ? add(a, r.pos.basis) : a), { ...ZERO });
    const realized = [...positions.values()].reduce((a, p) => add(add(a, p.realized), p.income), { ...ZERO });
    return {
      pids, fx, positions, events, rows, groups, cash,
      totals: {
        invested, cash: cashTotal, total: add(invested, cashTotal), cost,
        pnl: sumBy(rows, 'pnl'), day: sumBy(rows, 'day'), realized,
        missing: rows.filter((r) => !r.value),
        noCost: rows.filter((r) => r.pos.noCost.length),
      },
    };
  },
};

// Apariencia: tema, letra, densidad y ancho se aplican como atributos de <html>
let themeOverride = new URLSearchParams(location.search).get('theme'); // link desde gu2.dev
const darkMQ = window.matchMedia('(prefers-color-scheme: dark)');
darkMQ.addEventListener?.('change', () => applyUI());

export function applyUI() {
  const ui = app.state?.settings.ui || savedUI() || defaultUI();
  const h = document.documentElement;
  let theme = themeOverride || ui.theme;
  if (theme === 'system') theme = darkMQ.matches ? 'dark' : 'light';
  h.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
  h.setAttribute('data-font', ui.font);
  h.setAttribute('data-density', ui.density);
  h.setAttribute('data-width', ui.width);
}

export function clearThemeOverride() { themeOverride = null; }

export function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  // como popover queda por encima de un <dialog> abierto; se reabre para quedar arriba del último
  if (t.showPopover) { if (t.matches(':popover-open')) t.hidePopover(); t.showPopover(); }
  t.classList.add('on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('on'), ms);
}

// ── cotizaciones ──────────────────────────────────────────────────────────
export async function refreshQuotes({ manualClick = false, force = false } = {}) {
  let s = app.state;
  if (app.busy || app.locked) return;
  if (s.settings.refresh === 'manual' && !manualClick && !force) return;
  app.busy = true;
  app.render();
  try {
    const r = await fetchQuotes(s);
    s = app.state; // pudo recargarse desde otra pestaña (o bloquearse) mientras se esperaba
    if (!s) return;
    if (r.fx) s.quotes.fx = { ...s.quotes.fx, ...r.fx };
    mergeArTwins(s);
    for (const [k, q] of Object.entries(r.prices)) {
      if (!s.instruments[k] || s.instruments[k].pinManual) continue; // ya no existe o precio fijado a mano
      s.quotes.prices[k] = q;
    }
    s.quotes.ts = r.ts;
    s.quotes.log = r.log;
    takeSnapshot(s);
    const bad = r.log.filter((l) => !l.ok);
    if (manualClick || bad.length) toast(bad.length ? `Sin respuesta de: ${bad.map((b) => b.src).join(', ')}` : 'Cotizaciones actualizadas');
  } catch (e) {
    toast('Error al actualizar: ' + e.message);
  } finally {
    app.busy = false;
    app.commit();
  }
  if (s?.settings.sources.fxHist && s.settings.refresh !== 'manual') ensureFxHistory().catch(() => {});
}

export function schedule() {
  clearInterval(app.timer);
  const s = app.state.settings;
  if (s.refresh === 'interval') {
    app.timer = setInterval(() => refreshQuotes(), Math.max(1, Number(s.minutes) || 15) * 60000);
  }
}

// ── bloqueo con PIN ──────────────────────────────────────────────────────
// Tras N minutos sin actividad se borra el estado de la memoria y se pide el PIN.
let lastActive = Date.now();
for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  document.addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true, capture: true });
}
function idleCheck() {
  if (app.locked || !hasPin()) return;
  const min = Number(app.state.settings.lockMinutes) || 5;
  if (Date.now() - lastActive > min * 60000) lockNow();
}
setInterval(idleCheck, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) idleCheck(); });

export async function lockNow() {
  if (app.locked || !hasPin()) return;
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  app.view.settings = false;
  await lock();
  app.state = null;
  app.locked = true;
  clearInterval(app.timer);
  app.render();
}

export async function unlockWith(pin) {
  const state = await unlock(pin);
  app.state = state;
  app.locked = false;
  lastActive = Date.now();
  app.render();
  if (state.settings.refresh !== 'manual') refreshQuotes();
  schedule();
}

// ── varias pestañas ─────────────────────────────────────────────────────
// Si otra pestaña guarda, ésta relee los datos para no pisarlos con una versión vieja.
window.addEventListener('storage', async (e) => {
  if (e.key !== KEY && e.key !== null) return;
  const r = await reload();
  const open = document.querySelectorAll('dialog[open]');
  open.forEach((d) => d.close());
  if (r.locked) {
    if (!app.locked) { app.state = null; app.locked = true; clearInterval(app.timer); }
  } else {
    app.state = r.state;
    app.locked = false;
    schedule(); // la frecuencia de actualización pudo cambiar
  }
  app.render();
  if (!app.locked) toast(open.length ? 'Los datos cambiaron en otra pestaña: se recargaron y se cerró el formulario abierto' : 'Datos actualizados desde otra pestaña', 4000);
});

// ── eventos (delegación) ─────────────────────────────────────────────────
function dispatch(e, attr) {
  const el = e.target.closest(`[${attr}]`);
  if (!el) return;
  const name = el.getAttribute(attr);
  const fn = actions[name];
  if (!fn) { console.warn('acción desconocida', name); return; }
  if (attr === 'data-act') e.preventDefault();
  fn(el, e);
}

// Desbloqueo: cada intento fallido agrega una espera creciente
let failures = 0;
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-lock-form]');
  if (!form) return;
  e.preventDefault();
  const pin = form.pin.value;
  if (!pin || app.unlocking) return;
  app.unlocking = true;
  app.lockError = '';
  app.render();
  await new Promise((r) => setTimeout(r, Math.min(failures, 10) * 500 + 30));
  try {
    await unlockWith(pin);
    failures = 0;
  } catch (err) {
    failures++;
    app.lockError = err.message === 'PIN incorrecto' ? 'PIN incorrecto' : 'No se pudo abrir: ' + err.message;
  } finally {
    app.unlocking = false;
    if (app.locked) { app.render(); document.getElementById('pin')?.focus(); }
  }
});

document.addEventListener('click', (e) => dispatch(e, 'data-act'));
document.addEventListener('change', (e) => dispatch(e, 'data-change'));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && app.view.settings && !document.querySelector('dialog[open]')) {
    app.view.settings = false;
    app.render();
  }
});

// ── arranque ─────────────────────────────────────────────────────────────
function boot() {
  app.render();
  if (app.locked) { document.getElementById('pin')?.focus(); }
  else {
    if (app.state.settings.refresh !== 'manual') refreshQuotes();
    schedule();
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
