// Tests de la interfaz: la app entera corriendo sobre un DOM emulado (happy-dom),
// manejada como lo haría el usuario (clicks, formularios) y mirando lo que se ve.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost:5180/' });
document.body.innerHTML = '<div id="app"></div><dialog id="modal"></dialog><div id="toast"></div>';
globalThis.fetch = async () => { throw new Error('sin red en los tests'); };

const { emptyState } = await import('../src/core/model.js');
const { KEY } = await import('../src/core/store.js');
// sin actualización automática de cotizaciones: los tests no salen a internet
const s0 = emptyState();
s0.settings.refresh = 'manual';
localStorage.setItem(KEY, JSON.stringify(s0));
const { app } = await import('../src/main.js');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const main = () => $('main').textContent.replace(/\s+/g, ' ');
const toastText = () => $('#toast').textContent;
async function click(sel) {
  const el = typeof sel === 'string' ? $(sel) : sel;
  assert.ok(el, `no está ${sel}`);
  el.click();
  await tick();
}
const tab = (id) => click(`nav.tabs [data-tab="${id}"]`);
// completa un campo del formulario abierto como lo haría el usuario
function fill(name, value) {
  const el = $(`#modal [name="${name}"]`);
  assert.ok(el, `el formulario no tiene ${name}`);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
const submit = async () => { $('#modal form').requestSubmit(); await tick(); };
const pf = (name) => app.state.portfolios.find((p) => p.name === name);

before(async () => {
  await tick();
  await click('[data-act="demo"]');
});
after(async () => { await GlobalRegistrator.unregister(); });

test('arranca con datos de ejemplo y muestra el Resumen', () => {
  assert.ok(app.state.portfolios.length >= 2);
  assert.match(main(), /Total en ARS/);
  const tabs = $$('nav.tabs button').map((b) => b.textContent.trim());
  for (const t of ['Resumen', 'Posiciones', 'Operaciones', 'Efectivo', 'Reporte anual']) assert.ok(tabs.includes(t), t);
});

test('cada pestaña se dibuja sin errores', async () => {
  for (const id of $$('nav.tabs button').map((b) => b.dataset.tab)) {
    await tab(id); // cada render reemplaza los botones: se buscan de nuevo
    assert.ok($(`nav.tabs [data-tab="${id}"]`).classList.contains('on'), id);
    assert.ok($('main').children.length > 0, id);
  }
  await tab('resumen');
});

test('cargar una compra de CEDEAR: aparece en Operaciones y descuenta el efectivo', async () => {
  const ar = pf('Broker AR (ejemplo)');
  const ars = app.state.cash.find((c) => c.pid === ar.id && c.ccy === 'ARS');
  const { cashBalance } = await import('../src/core/model.js');
  const before = cashBalance(app.state, ars);
  const n = app.state.txs.length;
  await tab('operaciones');
  await click('[data-act="tx-new"]');
  assert.ok($('#modal').open);
  fill('pid', ar.id);
  fill('kind', 'BUY');
  fill('type', 'CEDEAR');
  fill('symbol', 'MELI');
  fill('ccy', 'ARS');
  fill('cashId', ars.id);
  fill('qty', '10');
  fill('price', '20000');
  await submit();
  assert.equal($('#modal').open, false, toastText());
  assert.equal(app.state.txs.length, n + 1);
  const t = app.state.txs.at(-1);
  assert.equal(t.kind, 'BUY');
  assert.equal(app.state.instruments[t.key].symbol, 'MELI');
  assert.match(main(), /MELI/);
  assert.ok(cashBalance(app.state, ars) <= before - 200000); // bruto + comisión
});

test('no deja vender lo que no está en la cartera', async () => {
  const ar = pf('Broker AR (ejemplo)');
  const n = app.state.txs.length;
  await click('[data-act="tx-new"]');
  fill('pid', ar.id);
  fill('kind', 'SELL');
  fill('type', 'CEDEAR');
  fill('symbol', 'NVDA');
  fill('qty', '5');
  fill('price', '100');
  await submit();
  assert.ok($('#modal').open, 'el formulario sigue abierto');
  assert.match(toastText(), /no se puede vender/);
  assert.equal(app.state.txs.length, n);
  $('#modal').close();
});

test('vender: "Vender todo" llena la cantidad con lo que hay en la cartera', async () => {
  const ar = pf('Broker AR (ejemplo)');
  const key = 'OTHER:FONDO X';
  app.state.instruments[key] = { key, type: 'OTHER', symbol: 'FONDO X', name: '', basis: 1 };
  const tx = (id, kind, date, qty) => app.state.txs.push({ id, pid: ar.id, key, kind, date, qty, price: 1, fee: 0, ccy: 'ARS', fx: null, note: '' });
  tx('fx1', 'BUY', '2026-07-31', 1000.003206); tx('fx2', 'SELL', '2026-09-04', 1000);
  app.commit();
  await click('[data-act="tx-new"]');
  const btn = () => $('#sellall');
  fill('pid', ar.id);
  fill('type', 'OTHER');
  fill('symbol', 'FONDO X');
  $('#modal').close();
  // la ficha ofrece descartar el resto sin cargar otra venta
  await tab('posiciones');
  const n = app.state.txs.length;
  const row = `tr[data-act="inst-open"][data-key="${key}"]`;
  await click(row);
  assert.match($('#modal').textContent, /quedó un resto de 0,003206/);
  await click('#modal [data-rest]');
  assert.equal($(row), null);
  assert.equal(app.state.txs.length, n);
  delete app.state.txs.find((t) => t.id === 'fx2').closes;
  app.commit();
  await click('[data-act="tx-new"]');
  fill('pid', ar.id);
  fill('type', 'OTHER');
  fill('symbol', 'FONDO X');
  assert.equal(btn().hidden, true); // en una compra no hay qué llenar
  fill('kind', 'SELL');
  assert.match(btn().textContent, /^Vender todo: 0,003206$/);
  fill('symbol', 'OTRO');
  assert.equal(btn().hidden, true);
  fill('symbol', 'FONDO X');
  await click(btn());
  assert.equal($('#modal [name="qty"]').value, '0,003206');
  fill('price', '1');
  await submit();
  assert.equal($('#modal').open, false, toastText());
  const { runLedger } = await import('../src/core/ledger.js');
  assert.ok(Math.abs(runLedger(app.state).positions.get(`${ar.id}|${key}`).qty) < 1e-9);
  app.state.txs = app.state.txs.filter((t) => t.key !== key);
  delete app.state.instruments[key];
  app.commit();
});

test('el "monto total" calcula el precio', async () => {
  await click('[data-act="tx-new"]');
  fill('type', 'CEDEAR');
  fill('qty', '4');
  fill('gross', '1000');
  assert.equal(Number($('#modal [name="price"]').value.replace(',', '.')), 250);
  $('#modal').close();
});

test('cobro con concepto Gastos / comisión: cambia la etiqueta y el resumen', async () => {
  await click('[data-act="tx-new"]');
  fill('kind', 'INCOME');
  fill('sub', 'FEE');
  fill('amount', '246.18');
  assert.equal($('#amtlbl').textContent, 'Importe descontado');
  assert.match($('#txcalc').textContent, /Gastos del cobro: −/);
  fill('sub', 'DIV');
  assert.equal($('#amtlbl').textContent, 'Importe cobrado');
  $('#modal').close();
});

test('Posiciones: el selector de monedas nunca queda vacío', async () => {
  await tab('posiciones');
  const on = () => $$('[data-act="pos-ccy"]').filter((b) => b.classList.contains('on')).map((b) => b.dataset.ccy);
  const first = on();
  assert.equal(first.length, 1);
  await click(`[data-act="pos-ccy"][data-ccy="${first[0]}"]`); // apagar la única
  assert.deepEqual(on(), first);
  const other = $$('[data-act="pos-ccy"]').find((b) => !b.classList.contains('on')).dataset.ccy;
  await click(`[data-act="pos-ccy"][data-ccy="${other}"]`);
  assert.equal(on().length, 2);
  assert.match(main(), /Total inversiones/);
});

test('recordatorio de respaldo: se muestra y "Recordarme" lo pospone', async () => {
  app.state.settings.backupDue = null;
  await tab('resumen');
  assert.match(main(), /Todavía no descargaste un respaldo/);
  await click('[data-act="backup-later"]');
  assert.ok(app.state.settings.backupDue > new Date().toISOString().slice(0, 10));
  assert.doesNotMatch(main(), /descargaste un respaldo/);
});

test('aviso de datos dañados: se muestra y se puede ocultar', async () => {
  app.corrupt = { raw: '{roto', backupKey: 'investire:ilegible:x' };
  app.render();
  assert.match(main(), /No se pudieron leer los datos guardados/);
  await click('[data-act="corrupt-dismiss"]');
  assert.doesNotMatch(main(), /No se pudieron leer/);
});

test('datos sin copia aparte: no se guarda nada', async () => {
  const saved = localStorage.getItem(KEY);
  app.corrupt = { raw: '{roto', backupKey: null };
  app.state.portfolios[0].name = 'No debería guardarse';
  app.commit();
  assert.equal(localStorage.getItem(KEY), saved);
  assert.match(main(), /hasta que la descargues no se guarda ningún cambio/);
  app.corrupt = null;
  app.state.portfolios[0].name = 'Broker AR (ejemplo)';
  app.commit();
});

test('otra pestaña guarda: ésta relee los datos y cierra el formulario abierto', async () => {
  await tab('operaciones');
  await click('[data-act="tx-new"]');
  const other = JSON.parse(localStorage.getItem(KEY));
  other.portfolios[0].name = 'Cambiada en otra pestaña';
  localStorage.setItem(KEY, JSON.stringify(other));
  window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
  await tick(10);
  assert.equal(app.state.portfolios[0].name, 'Cambiada en otra pestaña');
  assert.equal($('#modal').open, false);
  assert.match(toastText(), /otra pestaña/);
});

test('los nombres se escapan al dibujarse', async () => {
  app.state.portfolios[0].name = '<img src=x onerror=alert(1)>';
  app.commit();
  assert.equal($$('main img, header img').length, 0);
  assert.match($('header').textContent, /<img src=x/);
});

test('editar una operación de oro deja corregir descripción, peso y ley de la pieza', async () => {
  const s = app.state;
  const gold = Object.values(s.instruments).find((i) => i.type === 'GOLD');
  const t = s.txs.find((x) => x.key === gold.key);
  const { txForm } = await import('../src/ui/forms.js');
  txForm(t);
  await tick();
  for (const n of ['g_desc', 'g_weight', 'g_unit', 'g_fine']) assert.equal($(`#modal [name="${n}"]`).disabled, false, n);
  assert.equal($('#modal [name="type"]').disabled, true); // el tipo identifica al activo
  fill('g_desc', 'Lingote corregido');
  fill('g_weight', '20');
  await submit();
  assert.equal($('#modal').open, false, toastText());
  assert.equal(s.instruments[gold.key].name, 'Lingote corregido');
  assert.equal(s.instruments[gold.key].gold.weight, 20);
});

test('una pieza de oro nueva toma enseguida el precio de la onza y muestra el precio por gramo', async () => {
  const s = app.state;
  const gold = Object.values(s.instruments).find((i) => i.type === 'GOLD');
  s.quotes.prices[gold.key] = { price: 3110.34768, ccy: 'USD', ts: new Date().toISOString(), src: 'Gold-API' };
  const caja = s.portfolios.find((p) => p.name === 'Caja fuerte') || s.portfolios[0];
  await tab('operaciones');
  await click('[data-act="tx-new"]');
  fill('pid', caja.id);
  fill('kind', 'INIT');
  fill('type', 'GOLD');
  fill('g_desc', 'Lingote 10 g');
  fill('g_weight', '10');
  fill('qty', '1');
  fill('price', '1200');
  await submit();
  assert.equal($('#modal').open, false, toastText());
  const inst = Object.values(s.instruments).find((i) => i.name === 'Lingote 10 g');
  assert.equal(s.quotes.prices[inst.key].src, 'Gold-API');
  assert.equal(s.quotes.prices[inst.key].price, 3110.34768);
  await tab('posiciones');
  assert.match(main(), /US\$ 100,00\/g/); // 3110,35 / 31,10 g
});

test('abrir el detalle de un activo desde Posiciones', async () => {
  await tab('posiciones');
  await click('[data-act="inst-open"]');
  assert.ok($('#modal').open);
  assert.match($('#modal').textContent, /Operaciones \(\d+\)/);
  $('#modal').close();
});

test('el selector de carteras muestra la última actividad', async () => {
  const { lastActivity } = await import('../src/core/model.js');
  const p = app.state.portfolios.find((x) => lastActivity(app.state, x.id));
  const chip = $(`.pfbar [data-id="${p.id}"]`);
  const [y, m, d] = lastActivity(app.state, p.id).split('-');
  assert.match(chip.textContent, new RegExp(`Últ\\. actividad ${d}/${m}/${y}`));
});

test('una cartera oculta no se muestra ni se suma en ningún lado hasta volver a mostrarla', async () => {
  const s = app.state;
  const p = s.portfolios.find((x) => x.name === 'Broker exterior (ejemplo)');
  const rowsBefore = app.ctx().rows.length; // sin red no hay TC: se comparan filas, no totales
  assert.ok(app.ctx().rows.some((r) => r.pos.pid === p.id));
  s.selection = [p.id];
  app.view.settings = true; app.render();
  const box = $(`[data-change="pf-visible"][data-id="${p.id}"]`);
  box.checked = false;
  box.dispatchEvent(new Event('change', { bubbles: true }));
  await tick();
  app.view.settings = false; app.render();
  assert.equal(p.hidden, true);
  assert.deepEqual(s.selection, []); // si estaba elegida, sale de la selección
  assert.equal($(`.pfbar [data-id="${p.id}"]`), null);
  const c = app.ctx();
  assert.ok(c.rows.length < rowsBefore);
  assert.ok(c.rows.every((r) => r.pos.pid !== p.id));
  assert.ok(c.cash.every((x) => x.item.pid !== p.id));
  await tab('operaciones');
  assert.doesNotMatch(main(), /Broker exterior \(ejemplo\)/);
  await click('[data-act="tx-new"]');
  assert.ok(![...$('#modal [name="pid"]').options].some((o) => o.value === p.id));
  $('#modal').close();
  // volver a mostrarla
  app.view.settings = true; app.render();
  const box2 = $(`[data-change="pf-visible"][data-id="${p.id}"]`);
  box2.checked = true;
  box2.dispatchEvent(new Event('change', { bubbles: true }));
  await tick();
  app.view.settings = false; app.render();
  assert.equal(p.hidden, undefined);
  assert.ok($(`.pfbar [data-id="${p.id}"]`));
  assert.equal(app.ctx().rows.length, rowsBefore);
});

test('el ojo oculta los importes pero no los activos ni los porcentajes', async () => {
  await tab('posiciones');
  assert.match(main(), /US\$ \d/);
  await click('[data-act="values-toggle"]');
  assert.equal(app.state.settings.ui.hideValues, true);
  assert.doesNotMatch(main(), /(US\$|\$) \d/);
  assert.match(main(), /•••••/);
  assert.match(main(), /KO/);
  assert.match(main(), /\d+,\d+%/);
  await click('[data-act="values-toggle"]');
  assert.match(main(), /US\$ \d/);
});

test('importar del broker: elegir archivo, revisar, importar y deshacer', async () => {
  const { xlsx, MOVES, STATEMENT } = await import('./ppi-fixture.js');
  const ar = app.state.portfolios[0];
  const choose = async (sheets) => {
    const inp = $('#modal [name="file"]');
    Object.defineProperty(inp, 'files', { value: [{ name: 'ppi.xlsx', arrayBuffer: async () => xlsx(sheets) }], configurable: true });
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    await tick(50);
  };
  const body = () => $('#imp').textContent.replace(/\s+/g, ' ');
  const change = (el, v) => { if (typeof v === 'boolean') el.checked = v; else el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
  await tab('posiciones');
  await click('[data-act="broker-import"]'); // también está en Posiciones
  $('#modal').close();
  await tab('operaciones');
  await click('[data-act="broker-import"]');
  fill('pid', ar.id);
  await choose({ Hoja1: [['nada']] });
  assert.match(body(), /No reconozco el formato/);

  const n = app.state.txs.length;
  await choose(MOVES);
  assert.match(body(), /Movimientos de PPI/);
  assert.match(body(), /Control de saldos al 24\/12\/2026/);
  assert.match(body(), /NFLX.*¿Qué tipo de activo es\?|¿Qué tipo de activo es\?.*NFLX/); // sin red no se sabe
  // sólo diciembre
  change($('#imp [data-month="2026-11"]'), false);
  assert.doesNotMatch(body(), /NFLX/);
  for (const el of $$('#imp [data-type]').map((x) => x.dataset.type)) change($(`#imp [data-type="${el}"]`), el === 'VSCVD' ? 'ON' : 'CEDEAR');
  // lo elegido sigue a la vista y se puede corregir
  const v = () => $('#imp [data-type="VSCVD"]');
  const chosen = () => v().querySelector('option[selected]')?.getAttribute('value'); // happy-dom no lo refleja en .value
  assert.equal(chosen(), 'ON');
  change(v(), 'BOND');
  assert.equal(chosen(), 'BOND');
  change(v(), 'ON');
  await submit();
  assert.equal($('#modal').open, false, toastText());
  const added = app.state.txs.slice(n);
  assert.ok(added.length > 0 && added.every((t) => t.date.startsWith('2026-12')));
  const origins = $$('main tbody tr').map((r) => r.querySelector('td .origin')?.title);
  assert.equal(origins.filter((x) => /^Importado de ppi\.xlsx/.test(x)).length, added.length);
  assert.ok(origins.includes('Manual'));

  await click('[data-act="broker-import"]');
  fill('pid', ar.id);
  assert.match($('#imp').textContent, /ppi\.xlsx/);
  await click('#imp [data-undo]');
  $('#confirm [value="yes"]').click();
  await tick(20);
  if ($('#confirm').open) { $('#confirm').close('yes'); await tick(20); }
  assert.equal(app.state.txs.length, n);

  await choose(STATEMENT);
  assert.match(body(), /Estado de cuenta de PPI/);
  assert.equal($('#imp [name="stdate"]').value, '2026-12-16');
  assert.match(body(), /PAMP/);

  const { ORDERS, HOLDINGS } = await import('./balanz-fixture.js');
  await choose(ORDERS);
  assert.match(body(), /Movimientos de Balanz/);
  assert.match(body(), /Órdenes que no se importan 2/);
  assert.doesNotMatch(body(), /PPI|Control de saldos|undefined|NaN/);
  await choose(HOLDINGS);
  assert.match(body(), /Estado de cuenta de Balanz/);
  assert.doesNotMatch(body(), /PPI|Según Balanz.*Efectivo$|undefined|NaN/);
  assert.equal($('#imp [data-cost="2"]').value, '13805,008');
  $('#modal').close();
});

test('borrar todo: sólo lo que está a la vista, y previa confirmación', async () => {
  await tab('operaciones');
  const total = app.state.txs.length;
  const key = app.state.txs[0].key;
  app.view.txFilter = key;
  app.render();
  const shown = $$('main tbody tr').length;
  assert.ok(shown > 0 && shown < total);
  await click('[data-act="tx-del-all"]');
  assert.match($('#confirm').textContent, new RegExp(`Borrar ${shown}`));
  $('#confirm').close('no');
  await tick(20);
  assert.equal(app.state.txs.length, total);
  await click('[data-act="tx-del-all"]');
  $('#confirm').close('yes');
  await tick(20);
  assert.equal(app.state.txs.length, total - shown);
  app.view.txFilter = '';
  app.render();
});

test('sin precio de compra: Posiciones muestra la casilla en blanco y al completarla calcula la ganancia', async () => {
  const t = app.state.txs.find((x) => x.kind === 'BUY' && app.state.instruments[x.key].type === 'CEDEAR' && app.state.txs.filter((y) => y.key === x.key).length === 1);
  Object.assign(t, { initial: true, price: null, fee: 0 });
  delete t.cashId;
  app.state.selection = [t.pid];
  app.render();
  for (const id of ['operaciones', 'reporte', 'resumen', 'posiciones']) { await tab(id); assert.doesNotMatch(main(), /NaN|undefined/, id); }
  assert.match(main(), /1 activo sin precio de compra/);
  const inp = $(`#cost-${t.id}`);
  assert.equal(inp.value, '');
  assert.equal(inp.closest('tr').querySelectorAll('.stack3 .pos, .stack3 .neg').length, 0);
  inp.value = '1.234,5';
  inp.dispatchEvent(new Event('focusout', { bubbles: true }));
  await tick(20);
  assert.equal(t.price, 1234.5);
  assert.equal($(`#cost-${t.id}`), null);
  assert.doesNotMatch(main(), /sin precio de compra/);
  // desde el formulario también se puede dejar en blanco
  await tab('operaciones');
  await click(`[data-act="tx-edit"][data-id="${t.id}"]`);
  fill('price', '');
  await submit();
  assert.equal($('#modal').open, false, toastText());
  assert.equal(app.state.txs.find((x) => x.id === t.id).price, null);
});

test('importar movimientos completa el precio de compra de la carga inicial', async () => {
  const { xlsx, MOVES } = await import('./ppi-fixture.js');
  const s = app.state, pid = s.portfolios[0].id;
  const add = (symbol, qty) => {
    const key = `CEDEAR:${symbol}`;
    s.instruments[key] ||= { key, type: 'CEDEAR', symbol, basis: 1 };
    s.txs = s.txs.filter((t) => t.key !== key || t.pid !== pid);
    s.txs.push({ id: 'ini' + symbol, pid, key, kind: 'BUY', initial: true, date: '2026-12-30', qty, price: null, fee: 0, ccy: 'ARS', fx: null, note: '' });
  };
  add('GOOGL', 28);
  add('NVDA', 10);
  add('KO', 5);
  s.selection = [];
  app.commit();
  await tab('posiciones');
  await click('[data-act="broker-import"]');
  fill('pid', pid);
  const inp = $('#modal [name="file"]');
  Object.defineProperty(inp, 'files', { value: [{ name: 'ppi.xlsx', arrayBuffer: async () => xlsx(MOVES) }], configurable: true });
  inp.dispatchEvent(new Event('change', { bubbles: true }));
  await tick(50);
  const body = () => $('#imp').textContent.replace(/\s+/g, ' ');
  assert.match(body(), /Precio promedio de compra 1 de 3/);
  assert.match(body(), /El archivo no tiene sus compras/);
  const open = $('#imp [data-given="iniNVDA"]');
  open.value = '9.000,5';
  open.dispatchEvent(new Event('change', { bubbles: true }));
  await tick(20);
  assert.match(body(), /Precio promedio de compra 2 de 3/);
  assert.match(body(), /tu precio promedio de compra para toda la tenencia actual/);
  // sólo los precios: se desmarca todo lo demás
  for (const n of $$('#imp [data-pick]:checked').map((x) => x.dataset.pick)) { const el = $(`#imp [data-pick="${n}"]`); el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); }
  for (const t of $$('#imp [data-type]').map((x) => x.dataset.type)) { const el = $(`#imp [data-type="${t}"]`); el.value = 'CEDEAR'; el.dispatchEvent(new Event('change', { bubbles: true })); }
  for (const n of $$('#imp [data-pick]:checked').map((x) => x.dataset.pick)) { const el = $(`#imp [data-pick="${n}"]`); el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); }
  assert.equal($('#modal [type="submit"]').textContent, 'Completar precios');
  await submit();
  assert.equal($('#modal').open, false, toastText());
  assert.match(toastText(), /^2 precios de compra completados\. Falta el precio promedio de ([^:]*, )?KO\b.*: completalo en Posiciones/);
  const of = (sym) => app.state.txs.find((t) => t.id === 'ini' + sym);
  assert.ok(Math.abs(of('GOOGL').price - 241423.98 / 28) < 0.001);
  assert.equal(of('NVDA').price, 9000.5);
  assert.equal(of('KO').price, null);
  assert.equal($('#cost-iniKO').placeholder, 'falta');
});

test('números escritos con cualquier separador', async () => {
  const { parse } = await import('../src/ui/fmt.js');
  for (const v of ['32.389,66', '32.389.66', '32389.66', '32389,66', '32,389.66']) assert.equal(parse(v), 32389.66, v);
  assert.equal(parse('1.234.567'), 1234567);
  assert.equal(parse('1.234.567,5'), 1234567.5);
  assert.equal(parse('0.125'), 0.125);
  assert.ok(Number.isNaN(parse('')));
});

test('ratio de un CEDEAR: sale de la tabla de BYMA y se corrige en la ficha del activo', async () => {
  const pid = app.state.portfolios.find((p) => p.country === 'AR').id;
  const keys = ['XLP', 'ABEV', 'NOEXISTE'].map((symbol) => {
    const key = `CEDEAR:${symbol}`;
    app.state.instruments[key] = { key, type: 'CEDEAR', symbol, name: '', basis: 1 };
    app.state.txs.push({ id: `r-${symbol}`, pid, key, kind: 'BUY', date: '2026-12-01', qty: 32, price: 9000, fee: 0, ccy: 'ARS', fx: null, note: '' });
    return key;
  });
  app.commit();
  await tab('posiciones');
  const row = (k) => `tr[data-act="inst-open"][data-key="${k}"]`;
  assert.match($(row(keys[0])).textContent, /2 acc\. XLP \(16:1\)/);
  assert.match($(row(keys[1])).textContent, /96 acc\. ABEV \(1:3\)/);
  assert.match($(row(keys[2])).textContent, /sin ratio/);
  await click(row(keys[2]));
  fill('ratio', '8');
  await submit();
  assert.match($(row(keys[2])).textContent, /4 acc\. NOEXISTE \(8:1\)/);
  app.state.txs = app.state.txs.filter((t) => !t.id.startsWith('r-'));
  for (const k of keys) delete app.state.instruments[k];
  app.commit();
});

test('importar pregunta si cerrar lo que quedó en una fracción: decide el usuario y se deshace', async () => {
  const { xlsx } = await import('./ppi-fixture.js');
  const { MOVES } = await import('./balanz-fixture.js');
  const pid = app.state.portfolios.find((p) => p.country === 'AR').id;
  const row = (d, date, cash, q) => [d, 'FDUST', 'Fondos', date, q, 1, date, 'Pesos', cash];
  const file = { movimientos: [MOVES.movimientos[0], row('Liquidación de Rescate / 2 / F', '2026-09-04', 1000, 1000), row('Liquidación de Suscripción / 1 / F', '2026-07-31', -1000.01, 1000.003206)] };
  const choose = async () => {
    await tab('operaciones');
    await click('[data-act="broker-import"]');
    $('#modal [name="pid"]').value = pid;
    $('#modal [name="pid"]').dispatchEvent(new Event('change', { bubbles: true }));
    const inp = $('#modal [name="file"]');
    Object.defineProperty(inp, 'files', { value: [{ name: 'm.xlsx', arrayBuffer: async () => xlsx(file) }], configurable: true });
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    await tick(50);
  };
  const key = 'OTHER:FDUST';
  const { runLedger } = await import('../src/core/ledger.js');
  const held = () => runLedger(app.state).positions.get(`${pid}|${key}`)?.qty;
  const pick = () => $(`#imp [data-pick="r${key}"]`);
  // sin marcarla, importa y queda la fracción
  await choose();
  assert.match($('#imp').textContent, /¿Cerrar estas posiciones\?/);
  assert.equal(pick().checked, false);
  await submit();
  assert.ok(Math.abs(held() - 0.003206) < 1e-9);
  // al volver a elegir el archivo, ya cargado, pregunta de nuevo
  const n = app.state.txs.length;
  await choose();
  pick().checked = true;
  pick().dispatchEvent(new Event('change', { bubbles: true }));
  assert.equal($('#modal [type="submit"]').textContent, 'Cerrar posiciones');
  await submit();
  assert.match(toastText(), /^1 posición cerrada/);
  assert.equal(held(), 0);
  assert.equal(app.state.txs.length, n);
  const { undoImport } = await import('../src/core/importer.js');
  undoImport(app.state, app.state.imports.at(-1).id);
  assert.ok(held() > 0);
  undoImport(app.state, app.state.imports.at(-1).id);
  assert.equal(app.state.txs.length, n - 2);
  app.commit();
});

test('caución abierta: Posiciones muestra lo que se cobra al vencer', async () => {
  const pid = app.state.portfolios.find((p) => p.country === 'AR').id;
  const { today } = await import('../src/core/model.js');
  const key = 'CAUCION:PRUEBA';
  app.state.instruments[key] = { key, type: 'CAUCION', symbol: 'PRUEBA', name: 'Caución', basis: 1, quoteCcy: 'ARS', deposit: { tna: 36.5, days: 10, start: today() } };
  app.state.txs.push({ id: 'cau', pid, key, kind: 'BUY', date: today(), qty: 1000000, price: 1, fee: 0, ccy: 'ARS', fx: null, note: '' });
  app.commit();
  await tab('posiciones');
  assert.match($(`tr[data-key="${key}"]`).textContent, /devengado a hoy.*cobrás \$ 1\.010\.000/);
  app.state.txs = app.state.txs.filter((t) => t.id !== 'cau');
  delete app.state.instruments[key];
  app.commit();
});

test('resumen: las filas de ganancia se marcan, siguen marcadas al redibujar y se desmarcan', async () => {
  await tab('resumen');
  const row = (i) => document.querySelectorAll('.pnl-row')[i];
  row(0).click();
  row(1).click();
  app.render();
  assert.equal(row(0).getAttribute('aria-pressed'), 'true');
  assert.equal(row(1).getAttribute('aria-pressed'), 'true');
  row(0).click();
  app.render();
  assert.equal(row(0).getAttribute('aria-pressed'), 'false');
  assert.equal(row(1).getAttribute('aria-pressed'), 'true');
  app.view.pnlMarks.clear();
});
