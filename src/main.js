// Investire — punto de entrada: estado, render, acciones y refresco de cotizaciones.
import { load, save, takeSnapshot } from './core/store.js';
import { fetchQuotes, ensureFxHistory } from './core/quotes.js';
import { runLedger } from './core/ledger.js';
import { valuePositions, valueCash, mergeByInstrument, sumBy } from './core/valuation.js';
import { add, ZERO } from './core/fx.js';
import { renderApp } from './ui/views.js';
import { actions } from './ui/actions.js';

export const VERSION = typeof __VERSION__ !== 'undefined' ? __VERSION__ : 'dev';

export const app = {
  state: load(),
  view: { settings: false, tab: 'resumen', pnlBasis: null, split: false, typeFilter: '', txFilter: '', reportYear: null },
  busy: false,
  lastLog: null,
  timer: null,

  commit() {
    try { save(this.state); } catch (e) { toast('No se pudo guardar: ' + e.message); }
    this.render();
  },

  render() {
    const root = document.getElementById('app');
    const scroll = window.scrollY;
    const drawerScroll = root.querySelector('.drawer-body')?.scrollTop || 0;
    const focusId = document.activeElement?.id;
    applyUI();
    root.innerHTML = renderApp(this);
    if (focusId) document.getElementById(focusId)?.focus();
    window.scrollTo(0, scroll);
    const db = root.querySelector('.drawer-body');
    if (db) db.scrollTop = drawerScroll;
  },

  pids() {
    const sel = this.state.selection.filter((id) => this.state.portfolios.some((p) => p.id === id));
    return sel.length ? new Set(sel) : null;
  },

  fx() {
    const f = this.state.quotes.fx;
    return f && f.mep && f.ccl ? f : null;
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
    const cashTotal = cash.reduce((a, c) => add(a, c.value), { ...ZERO });
    const cost = rows.reduce((a, r) => (r.value ? add(a, r.pos.basis) : a), { ...ZERO });
    const realized = [...positions.values()].reduce((a, p) => add(add(a, p.realized), p.income), { ...ZERO });
    return {
      pids, fx, positions, events, rows, groups, cash,
      totals: {
        invested, cash: cashTotal, total: add(invested, cashTotal), cost,
        pnl: sumBy(rows, 'pnl'), day: sumBy(rows, 'day'), realized,
        missing: rows.filter((r) => !r.value),
      },
    };
  },
};

// Apariencia: tema, letra, densidad y ancho se aplican como atributos de <html>
let themeOverride = new URLSearchParams(location.search).get('theme'); // link desde gu2.dev
const darkMQ = window.matchMedia('(prefers-color-scheme: dark)');
darkMQ.addEventListener?.('change', () => app.state.settings.ui.theme === 'system' && applyUI());

export function applyUI() {
  const ui = app.state.settings.ui;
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
  t.classList.add('on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('on'), ms);
}

// ── cotizaciones ──────────────────────────────────────────────────────────
export async function refreshQuotes({ manualClick = false } = {}) {
  const s = app.state;
  if (app.busy) return;
  if (s.settings.refresh === 'manual' && !manualClick) return;
  app.busy = true;
  app.render();
  try {
    const r = await fetchQuotes(s);
    if (r.fx) s.quotes.fx = { ...s.quotes.fx, ...r.fx };
    for (const [k, q] of Object.entries(r.prices)) {
      if (s.instruments[k]?.pinManual) continue; // precio fijado a mano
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
  if (s.settings.sources.fxHist && s.settings.refresh !== 'manual') ensureFxHistory().catch(() => {});
}

export function schedule() {
  clearInterval(app.timer);
  const s = app.state.settings;
  if (s.refresh === 'interval') {
    app.timer = setInterval(() => refreshQuotes(), Math.max(1, Number(s.minutes) || 15) * 60000);
  }
}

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
  if (app.state.settings.refresh !== 'manual') refreshQuotes();
  schedule();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
