// Persistencia 100% local (localStorage del navegador). Nada sale de la máquina.
import { emptyState, today } from './model.js';

const KEY = 'investire:v1';

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyState();
    return migrate(JSON.parse(raw));
  } catch (e) {
    console.error('No se pudo leer el estado guardado', e);
    return emptyState();
  }
}

export function save(state) {
  localStorage.setItem(KEY, JSON.stringify(state));
}

export function migrate(s) {
  const base = emptyState();
  const out = { ...base, ...s };
  out.settings = { ...base.settings, ...(s.settings || {}) };
  out.settings.sources = { ...base.settings.sources, ...(s.settings?.sources || {}) };
  const ui = { ...base.settings.ui, ...(s.settings?.ui || {}) };
  const savedCols = s.settings?.ui?.columns || {};
  if (ui.width === 'normal') ui.width = 'full'; // antes 'normal' era el centrado por defecto
  ui.columns = Object.fromEntries(Object.entries(base.settings.ui.columns).map(([k, v]) => [k, savedCols[k] ?? v]));
  // paneles nuevos que no estaban en lo guardado van al final
  const known = new Set(ui.panels.map((p) => p.id));
  ui.panels = ui.panels.filter((p) => base.settings.ui.panels.some((b) => b.id === p.id))
    .concat(base.settings.ui.panels.filter((p) => !known.has(p.id)));
  out.settings.ui = ui;
  out.quotes = { ...base.quotes, ...(s.quotes || {}) };
  return out;
}

export function exportJSON(state) {
  return JSON.stringify({ app: 'investire', exported: new Date().toISOString(), state }, null, 2);
}

export function importJSON(text) {
  const d = JSON.parse(text);
  if (d.app !== 'investire' || !d.state) throw new Error('El archivo no es un respaldo de Investire');
  return migrate(d.state);
}

// Foto diaria de precios, TC y efectivo: permite valuar al 31/12 aunque el
// reporte se haga en enero. Se guardan los últimos 45 días y el último día de cada año.
export function takeSnapshot(state) {
  if (!state.quotes.fx) return;
  const d = today();
  const held = new Set(state.txs.map((t) => t.key));
  const prices = {};
  for (const [k, q] of Object.entries(state.quotes.prices)) {
    if (held.has(k)) prices[k] = { price: q.price, ccy: q.ccy };
  }
  state.snapshots[d] = {
    fx: { mep: state.quotes.fx.mep, ccl: state.quotes.fx.ccl },
    prices,
    cash: state.cash.map((c) => ({ pid: c.pid, ccy: c.ccy, amount: c.amount, label: c.label })),
  };
  const dates = Object.keys(state.snapshots).sort();
  const lastOfYear = new Set();
  const byYear = {};
  for (const x of dates) byYear[x.slice(0, 4)] = x;
  Object.values(byYear).forEach((x) => lastOfYear.add(x));
  const keepFrom = dates.length > 45 ? dates[dates.length - 45] : dates[0];
  for (const x of dates) if (x < keepFrom && !lastOfYear.has(x)) delete state.snapshots[x];
}
