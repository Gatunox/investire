import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// localStorage de mentira (node no trae uno); `full` simula el cupo agotado
const mem = new Map();
let full = false;
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { if (full) throw new Error('QuotaExceededError'); mem.set(k, String(v)); },
  removeItem: (k) => mem.delete(k),
};

const { load, reload, save, flush, setPin, removePin, lock, unlock, migrate, exportJSON, importJSON, KEY } = await import('../src/core/store.js');
const { emptyState } = await import('../src/core/model.js');
const { newSession, encryptText } = await import('../src/core/crypto.js');

beforeEach(async () => { await lock(); mem.clear(); full = false; });

const withData = () => {
  const s = emptyState();
  s.portfolios.push({ id: 'p1', name: 'AR' });
  return s;
};

test('load: sin nada guardado arranca vacío', () => {
  const r = load();
  assert.deepEqual(r.state, emptyState());
  assert.equal(r.corrupt, undefined);
});

test('load: datos ilegibles se apartan en una copia que el próximo guardado no pisa', () => {
  mem.set(KEY, '{"portfolios": [ roto');
  const r = load();
  assert.deepEqual(r.state.portfolios, []);
  assert.equal(r.corrupt.raw, '{"portfolios": [ roto');
  assert.match(r.corrupt.backupKey, /^investire:ilegible:/);
  save(withData());
  assert.equal(mem.get(r.corrupt.backupKey), '{"portfolios": [ roto');
  assert.equal(JSON.parse(mem.get(KEY)).portfolios[0].name, 'AR');
});

test('load: si no hay lugar para la copia lo avisa (backupKey null)', () => {
  mem.set(KEY, 'no es json');
  full = true;
  const r = load();
  assert.equal(r.corrupt.backupKey, null);
  assert.equal(r.corrupt.raw, 'no es json');
});

test('reload: lee lo que guardó otra pestaña', async () => {
  save(withData());
  const r = await reload();
  assert.equal(r.state.portfolios[0].name, 'AR');
});

test('reload con PIN: descifra con la clave de la sesión; si otra pestaña cambió el PIN, bloquea', async () => {
  await setPin(withData(), '1234');
  await flush();
  assert.equal(load().locked, true);
  // otra pestaña con la misma sesión guarda un cambio
  const s = withData(); s.portfolios[0].name = 'Cambiado';
  await save(s);
  assert.equal((await reload()).state.portfolios[0].name, 'Cambiado');
  // otra pestaña cambia el PIN: la clave de esta sesión ya no sirve
  mem.set(KEY, JSON.stringify(await encryptText(JSON.stringify(withData()), await newSession('9999', 1000))));
  assert.equal((await reload()).locked, true);
  await assert.rejects(unlock('1234'), /PIN incorrecto/);
});

test('reload: si otra pestaña quitó el PIN, se leen los datos en claro', async () => {
  await setPin(withData(), '1234');
  await flush();
  await removePin(withData());
  assert.equal((await reload()).state.portfolios[0].name, 'AR');
});

test('migrate completa lo que falta de versiones anteriores', () => {
  const base = emptyState();
  const old = {
    portfolios: [{ id: 'p1' }],
    settings: { refresh: 'manual', sources: { us: false }, ui: { width: 'normal', columns: { pnl: false, inventada: true }, panels: [{ id: 'viejo', on: true }, { id: base.settings.ui.panels[1].id, on: false }] } },
  };
  const m = migrate(old);
  assert.equal(m.settings.refresh, 'manual');
  assert.equal(m.settings.lockMinutes, base.settings.lockMinutes);
  assert.deepEqual(m.settings.sources, { ...base.settings.sources, us: false });
  assert.equal(m.settings.ui.width, 'full');
  assert.equal(m.settings.ui.columns.pnl, false);
  assert.equal('inventada' in m.settings.ui.columns, false);
  // paneles: se quita el que ya no existe, se respeta el orden guardado y los nuevos van al final
  assert.deepEqual(m.settings.ui.panels[0], { id: base.settings.ui.panels[1].id, on: false });
  assert.deepEqual(m.settings.ui.panels.map((p) => p.id).sort(), base.settings.ui.panels.map((p) => p.id).sort());
  assert.deepEqual(m.txs, []);
  assert.deepEqual(m.quotes.prices, base.quotes.prices);
});

test('exportar / importar respaldo', () => {
  const s = withData();
  assert.equal(importJSON(exportJSON(s)).portfolios[0].name, 'AR');
  assert.throws(() => importJSON('{"state":{}}'), /no es un respaldo/);
});
