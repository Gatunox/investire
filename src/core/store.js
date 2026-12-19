// Persistencia 100% local (localStorage del navegador). Nada sale de la máquina.
// Con PIN configurado, lo guardado es un sobre cifrado (ver crypto.js) y la
// clave sólo vive en memoria mientras la sesión está abierta.
import { emptyState, today, cashBalance } from './model.js';
import { cashFx } from './fx.js';
import { isEnvelope, encryptText, decryptEnvelope, decryptWithSession, newSession } from './crypto.js';

export const KEY = 'investire:v1';
const BAD_PREFIX = 'investire:ilegible:'; // copias de datos que no se pudieron leer
const UI_KEY = 'investire:ui'; // apariencia, sin datos: para pintar la pantalla de bloqueo

let session = null;            // { key, salt, iter } mientras está desbloqueado
let pending = Promise.resolve();

export const hasPin = () => !!session;

// { state } si está en claro, o { locked: true } si hace falta el PIN.
// Si lo guardado no se puede leer, se arranca vacío pero antes se aparta una copia
// (para que el próximo guardado no la pise): { state, corrupt: { raw, backupKey } }.
// backupKey es null si no hubo lugar para la copia: entonces no hay que guardar nada.
export function load() {
  let raw = null;
  try {
    raw = localStorage.getItem(KEY);
    if (!raw) return { state: emptyState() };
    const d = JSON.parse(raw);
    if (isEnvelope(d)) return { locked: true };
    return { state: migrate(d) };
  } catch (e) {
    console.error('No se pudo leer el estado guardado', e);
    let backupKey = BAD_PREFIX + new Date().toISOString();
    try { localStorage.setItem(backupKey, raw); } catch { backupKey = null; }
    return { state: emptyState(), corrupt: { raw, backupKey } };
  }
}

// Releer lo guardado (otra pestaña lo cambió). Con PIN se descifra con la clave de la
// sesión; si no sirve (otra pestaña cambió el PIN) se cierra la sesión: { locked: true }.
export async function reload() {
  const raw = localStorage.getItem(KEY);
  let d = null;
  try { d = raw && JSON.parse(raw); } catch { return load(); }
  if (!isEnvelope(d)) { session = null; return load(); }
  if (!session) return { locked: true };
  try {
    return { state: migrate(JSON.parse(await decryptWithSession(d, session))) };
  } catch {
    session = null;
    return { locked: true };
  }
}

export function savedUI() {
  try { return JSON.parse(localStorage.getItem(UI_KEY)) || null; } catch { return null; }
}

export function save(state) {
  localStorage.setItem(UI_KEY, JSON.stringify(state.settings.ui));
  const text = JSON.stringify(state);
  if (!session) {
    localStorage.setItem(KEY, text);
    return;
  }
  const s = session;
  pending = pending.then(() => encryptText(text, s)).then((env) => {
    if (session === s) localStorage.setItem(KEY, JSON.stringify(env));
  });
  return pending;
}

// espera a que termine el último guardado cifrado
export const flush = () => pending.catch(() => {});

export async function unlock(pin) {
  const env = JSON.parse(localStorage.getItem(KEY));
  const r = await decryptEnvelope(env, pin);
  session = r.session;
  return migrate(JSON.parse(r.text));
}

// verifica el PIN contra lo guardado sin cambiar la sesión
export async function checkPin(pin) {
  await flush();
  await decryptEnvelope(JSON.parse(localStorage.getItem(KEY)), pin);
}

export async function setPin(state, pin) {
  await flush();
  session = await newSession(pin);
  await save(state);
}

export async function removePin(state) {
  await flush();
  session = null;
  save(state);
}

export async function lock() {
  await flush();
  session = null;
}

// "Olvidé el PIN": se pierde todo lo guardado
export function wipe() {
  session = null;
  localStorage.removeItem(KEY);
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
    fx: (({ mep, ccl, usdb, eurArs }) => ({ mep, ccl, usdb, eurArs }))(cashFx(state.quotes.fx, state.settings)),
    prices,
    cash: state.cash.map((c) => ({ pid: c.pid, ccy: c.ccy, amount: cashBalance(state, c), label: c.label })),
  };
  const dates = Object.keys(state.snapshots).sort();
  const lastOfYear = new Set();
  const byYear = {};
  for (const x of dates) byYear[x.slice(0, 4)] = x;
  Object.values(byYear).forEach((x) => lastOfYear.add(x));
  const keepFrom = dates.length > 45 ? dates[dates.length - 45] : dates[0];
  for (const x of dates) if (x < keepFrom && !lastOfYear.has(x)) delete state.snapshots[x];
}
