// Importación de PPI: archivos ficticios con el formato real (hojas, encabezados y textos).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { xlsx, MOVES, STATEMENT } from './ppi-fixture.js';
import { emptyState, cashBalance } from '../src/core/model.js';
import { runLedger } from '../src/core/ledger.js';
import { valuePositions, mergeByInstrument } from '../src/core/valuation.js';
import { buildReport } from '../src/core/report.js';
import { market, arBase, mergeArTwins } from '../src/core/quotes.js';
import { readXlsx } from '../src/core/xlsx.js';
import { parsePPI, cellNum, cellDate } from '../src/core/ppi.js';
import { planMoves, applyMoves, planStatement, applyStatement, undoImport, reportedBalances, appBalance, squareCash, oversold, resolveSym, importedIds, planCosts, applyCosts, historyGaps, openingPrice, addOpenings, setAverage } from '../src/core/importer.js';

const close = (a, b, eps = 0.005) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const L = (list, ...syms) => syms.map((symbol) => [symbol, { symbol, list, c: 1 }]);
beforeEach(() => {
  market.arRaw = Object.fromEntries([...L('arg_cedears', 'NVDA', 'GOOGL', 'NFLX', 'V', 'KO'), ...L('arg_stocks', 'PAMP', 'PAMPD'),
    ...L('arg_bonds', 'AL30', 'AL30D', 'AL30C'), ...L('arg_corp', 'YMCJO', 'YMCJD', 'YMCJC', 'VSCVO', 'VSCVD')]);
  market.ts = 'x';
});
function setup() {
  const s = emptyState();
  s.portfolios.push({ id: 'p', name: 'PPI', kind: 'broker', country: 'AR', usd: 'MEP', ccys: ['ARS', 'MEP', 'CCL'] });
  for (const ccy of ['ARS', 'MEP', 'CCL']) s.cash.push({ id: ccy, pid: 'p', ccy, amount: 0, label: ccy, date: '2026-01-01' });
  return s;
}
const moves = async () => parsePPI(await readXlsx(xlsx(MOVES)));
// sin las cotizaciones: el precio provisorio de un activo que ya estaba puede quedar
const data = ({ quotes, ...s }) => s;
const all = (plan) => plan.items.filter((x) => x.status === 'new').map((item) => ({ item }));
const find = (list, d) => list.find((x) => x.desc.startsWith(d));

test('ONs: el ticker en dólares pasa al de pesos, que es el que tiene precio', () => {
  assert.equal(arBase('YMCJD'), 'YMCJO');
  assert.equal(arBase('YMCJ'), 'YMCJO'); // guardado así por versiones anteriores
  assert.equal(arBase('AL30D'), 'AL30');
  assert.equal(arBase('PAMP'), 'PAMP');
  const s = setup();
  s.instruments['ON:YMCJ'] = { key: 'ON:YMCJ', type: 'ON', symbol: 'YMCJ' };
  s.txs.push({ id: 'a', pid: 'p', key: 'ON:YMCJ', kind: 'BUY' });
  assert.equal(mergeArTwins(s), true);
  assert.equal(s.txs[0].key, 'ON:YMCJO');
});

test('celdas: números y fechas en cualquiera de sus formas', () => {
  assert.equal(cellNum('1.662,32'), 1662.32);
  assert.equal(cellNum('-0,02'), -0.02);
  assert.equal(cellNum(-5.5), -5.5);
  assert.equal(cellDate('24/12/2026'), '2026-12-24');
  assert.equal(cellDate(46380), '2026-12-24');
});

test('Excel: rechaza lo que no es .xlsx', async () => {
  await assert.rejects(readXlsx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]).buffer), /\.xls/);
  await assert.rejects(readXlsx(new TextEncoder().encode('%PDF-1.7').buffer), /No es un archivo de Excel/);
  assert.equal(parsePPI(await readXlsx(xlsx({ Hoja1: [['a', 'b'], [1, 2]] }))), null);
});

test('movimientos: interpreta cada concepto', async () => {
  const p = await moves();
  const go = find(p.items, 'COMPRA GOOGL');
  assert.deepEqual([go.op, go.qty, go.unit, go.ccy, go.date], ['BUY', 28, 8555, 'ARS', '2026-12-18']);
  close(go.fee, 1883.98);
  const nf = find(p.items, 'VENTA NFLX');
  assert.deepEqual([nf.op, nf.qty], ['SELL', 259]);
  close(nf.fee, 4502.89);
  close(find(p.items, 'COMPRA YMCJD').unit, 1.03); // cotiza cada 100
  const nv = p.items.filter((x) => x.sym === 'NVDA');
  assert.deepEqual(nv.map((x) => [x.ccy, x.sub]).sort(), [['ARS', 'FEE'], ['CCL', 'DIV'], ['MEP', 'FEE']]);
  const ca = p.items.find((x) => x.op === 'CAUC');
  assert.deepEqual([ca.qty, ca.back, ca.days], [6325985, 6329964.35, 1]);
  assert.equal(p.internal, 2); // pase entre las dos cuentas CV7000
  assert.equal(find(p.items, 'Algo raro').why, 'Concepto que la app no conoce');
  assert.equal(p.names.GOOGL, 'Alphabet');
  assert.deepEqual(reportedBalances(p, '2026-12-31'), { ARS: 3177.46, MEP: 4.82, CCL: 103.49 });
});

test('importar todo sobre la tenencia inicial: saldos, ONs cada 100 y vencimientos', async () => {
  const s = setup();
  const p = await moves();
  for (const [key, type, symbol, qty] of [['CEDEAR:NFLX', 'CEDEAR', 'NFLX', 259], ['LETRA:S30N6', 'LETRA', 'S30N6', 1000]]) {
    s.instruments[key] = { key, type, symbol, basis: type === 'LETRA' ? 100 : 1 };
    s.txs.push({ id: key, pid: 'p', key, kind: 'BUY', initial: true, date: '2026-09-30', qty, price: 1, fee: 0, ccy: 'ARS' });
  }
  const plan = planMoves(s, 'p', p);
  const before = structuredClone(s);
  const chosen = all(plan);
  const b = applyMoves(s, 'p', p, chosen, { file: 'x.xlsx' });
  const sum = (c) => chosen.filter(({ item }) => item.ccy === c).reduce((a, { item }) => a + item.cash, 0);
  for (const c of ['ARS', 'MEP', 'CCL']) close(cashBalance(s, s.cash.find((x) => x.id === c)), sum(c));
  const pos = runLedger(s).positions;
  assert.equal(pos.get('p|CEDEAR:NFLX').qty, 0);
  assert.equal(pos.get('p|LETRA:S30N6').qty, 0); // vencida
  const on = s.txs.find((t) => t.key === 'ON:YMCJO' && t.kind === 'BUY');
  close(on.price, 103);
  assert.equal(s.txs.find((t) => t.key === 'ON:VSCVO' && t.kind === 'INCOME' && t.ccy === 'CCL').sub, 'COUPON');
  assert.deepEqual(oversold(s, 'p', ['CEDEAR:NFLX', 'BOND:AL30']), []);
  // otra vez el mismo archivo: no entra nada
  const again = planMoves(s, 'p', p);
  assert.deepEqual([...new Set(again.items.map((x) => x.status))].sort(), ['review', 'same']);
  assert.equal(again.appOnly.length, 0);
  // y se deshace entero
  undoImport(s, b.id);
  assert.deepEqual(data(s), data(before));
});

test('lo cargado a mano: igual no entra, parecido es conflicto, y lo que falta en el archivo se avisa', async () => {
  const s = setup();
  const p = await moves();
  const K = 'CEDEAR:GOOGL';
  s.instruments[K] = { key: K, type: 'CEDEAR', symbol: 'GOOGL', basis: 1 };
  s.instruments['CEDEAR:NVDA'] = { key: 'CEDEAR:NVDA', type: 'CEDEAR', symbol: 'NVDA', basis: 1 };
  const t = (o) => ({ pid: 'p', fee: 0, note: '', ...o });
  s.txs.push(
    t({ id: 'mia', kind: 'BUY', key: K, date: '2026-12-17', qty: 28, price: 8555, fee: 1500, ccy: 'ARS', note: 'mi nota' }),
    t({ id: 'div', kind: 'INCOME', sub: 'DIV', key: 'CEDEAR:NVDA', date: '2026-12-24', amount: 1.57, ccy: 'CCL' }),
    t({ id: 'otra', kind: 'BUY', key: 'CEDEAR:NVDA', date: '2026-12-10', qty: 3, price: 10, ccy: 'ARS' }),
  );
  s.cashMoves.push({ id: 'dep', cashId: 'MEP', kind: 'IN', sub: 'DEPOSIT', date: '2026-12-11', amount: 1000 });
  const plan = planMoves(s, 'p', p);
  const go = find(plan.items, 'COMPRA GOOGL');
  assert.equal(go.status, 'conflict');
  assert.equal(go.match.ref.id, 'mia');
  assert.equal(plan.items.find((x) => x.sub === 'DIV').status, 'same');
  assert.equal(find(plan.items, 'Ingreso de Fondos').status, 'same');
  assert.deepEqual(plan.appOnly.map((x) => x.ref.id), ['otra']);
  // usar el del archivo: conserva id y nota; deshacer devuelve lo anterior
  const before = structuredClone(s);
  const b = applyMoves(s, 'p', p, [{ item: go, replace: true }]);
  const now = s.txs.find((x) => x.id === 'mia');
  assert.deepEqual([now.date, now.note], ['2026-12-18', 'mi nota']);
  close(now.fee, 1883.98);
  assert.equal(s.txs.length, 3);
  undoImport(s, b.id);
  assert.deepEqual(data(s), data(before));
});

test('dos compras iguales el mismo día no se confunden con una sola cargada', async () => {
  const s = setup();
  const p = await moves();
  const go = find(p.items, 'COMPRA GOOGL');
  p.items.push({ ...go, n: 999 });
  applyMoves(s, 'p', p, [{ item: { ...go, inst: resolveSym(s, 'p', 'GOOGL') } }]);
  const st = planMoves(s, 'p', p).items.filter((x) => x.sym === 'GOOGL' && x.op === 'BUY').map((x) => x.status);
  assert.deepEqual(st.sort(), ['new', 'same']);
});

test('ventas sin la tenencia cargada se detectan; un ticker desconocido pide el tipo', async () => {
  const s = setup();
  const p = await moves();
  const plan = planMoves(s, 'p', p);
  applyMoves(s, 'p', p, all(plan));
  assert.deepEqual(oversold(s, 'p', ['CEDEAR:NFLX']), [{ key: 'CEDEAR:NFLX', date: '2026-11-30', qty: 259, loaded: false }]);
  market.arRaw = {};
  const s2 = setup();
  assert.equal(planMoves(s2, 'p', p).items.find((x) => x.sym === 'NFLX').status, 'type');
  assert.equal(planMoves(s2, 'p', p, { NFLX: 'CEDEAR' }).items.find((x) => x.sym === 'NFLX').status, 'new');
});

test('estado de cuenta: carga tenencias y saldos; los movimientos anteriores ya no entran', async () => {
  const s = setup();
  const st = parsePPI(await readXlsx(xlsx(STATEMENT)));
  assert.equal(st.date, '2026-12-16');
  assert.deepEqual(st.cash, { ARS: 3177.46, MEP: 4.82, CCL: 103.49 });
  const plan = planStatement(s, 'p', st, st.date);
  assert.deepEqual(plan.rows.map((r) => [r.inst.key, r.qty, r.ccy, r.status]), [
    ['STOCK_AR:PAMP', 164, 'ARS', 'new'], ['CEDEAR:NVDA', 50, 'ARS', 'new'], ['ON:YMCJO', 405, 'MEP', 'new']]);
  close(plan.rows[2].price, 103);
  const before = structuredClone(s);
  const b = applyStatement(s, 'p', st, [{ ...plan.rows[0], cost: 4000 }, plan.rows[1], plan.rows[2]], ['ARS', 'MEP', 'CCL'], { date: st.date });
  assert.equal(s.txs[0].price, 4000);
  close(appBalance(s, 'p', 'CCL', '2026-12-31'), 103.49);
  const again = planStatement(s, 'p', st, st.date);
  assert.ok([...again.rows, ...again.cash].every((r) => r.status === 'same'));
  const p = await moves();
  const mv = planMoves(s, 'p', p).items;
  assert.ok(mv.every((x) => (x.status === 'before') === (x.date <= '2026-12-16')));
  assert.ok(mv.some((x) => x.status === 'new'));
  undoImport(s, b.id);
  assert.deepEqual(data(s), data(before));
});

test('una compra anterior a la carga inicial no entra y dice qué carga ya la incluye', async () => {
  const s = setup();
  const p = await moves();
  const K = 'CEDEAR:GOOGL';
  s.instruments[K] = { key: K, type: 'CEDEAR', symbol: 'GOOGL', basis: 1 };
  s.txs.push({ id: 'ini', pid: 'p', key: K, kind: 'BUY', initial: true, date: '2026-12-30', qty: 500, price: 1, fee: 0, ccy: 'ARS' });
  const go = find(planMoves(s, 'p', p).items, 'COMPRA GOOGL');
  assert.equal(go.status, 'before');
  assert.equal(go.by.id, 'ini');
});

test('vencimiento sin la tenencia cargada: entra como efectivo y al reimportar ya figura cargado', async () => {
  const s = setup();
  const p = await moves();
  const mat = (st) => planMoves(st, 'p', p).items.find((x) => x.op === 'MAT');
  const b = applyMoves(s, 'p', p, [{ item: mat(s) }]);
  assert.equal(s.txs.length, 0);
  assert.equal(s.cashMoves[0].amount, 1313.2);
  assert.equal(mat(s).status, 'same');
  assert.equal(planMoves(s, 'p', p).appOnly.length, 0);
  assert.ok(importedIds(s).has(s.cashMoves[0].id));
  // importado dos veces por error: el de más se ve como sobrante
  applyMoves(s, 'p', p, [{ item: p.items.find((x) => x.op === 'MAT') }].map(({ item }) => ({ item: { ...item, inst: mat(s).inst } })));
  assert.equal(planMoves(s, 'p', p).appOnly.length, 1);
  undoImport(s, b.id);
  assert.equal(s.cashMoves.length, 1);
});

test('ajustar el saldo inicial deja la cuenta igual que el broker', async () => {
  const s = setup();
  const p = await moves();
  const b = applyMoves(s, 'p', p, all(planMoves(s, 'p', p)));
  const rep = reportedBalances(p, '2026-12-24');
  squareCash(s, b, rep, '2026-12-24');
  for (const [c, v] of Object.entries(rep)) close(appBalance(s, 'p', c, '2026-12-24'), v);
  undoImport(s, b.id);
  close(s.cash.find((c) => c.id === 'ARS').amount, 0);
});

test('estado de cuenta sin precio de compra: queda en blanco y no inventa ganancia', async () => {
  const s = setup();
  const st = parsePPI(await readXlsx(xlsx(STATEMENT)));
  const fx = { mep: 1000, ccl: 1000 };
  applyStatement(s, 'p', st, planStatement(s, 'p', st, st.date).rows, [], { date: st.date, fxOf: () => fx });
  assert.ok(s.txs.every((t) => t.price === null));
  const t = s.txs.find((x) => x.key === 'STOCK_AR:PAMP');
  const rows = () => valuePositions(s, runLedger(s, { fxFallback: fx }).positions, s.quotes.prices, fx);
  const pamp = () => rows().find((r) => r.inst.symbol === 'PAMP');
  assert.equal(pamp().pnl, null);
  close(pamp().value.ARS, 815900);
  assert.equal(mergeByInstrument(rows())[0].pnl, null);
  // una venta parcial tampoco informa ganancia realizada
  s.txs.push({ id: 'v', pid: 'p', key: t.key, kind: 'SELL', date: '2026-12-20', qty: 64, price: 5000, fee: 0, ccy: 'ARS', fx });
  assert.equal(runLedger(s).events.at(-1).realized, null);
  assert.equal(pamp().pos.realized.ARS, 0);
  const rep = buildReport(s, 2026, null, { fx, prices: s.quotes.prices });
  assert.deepEqual([rep.totals.cost.ARS, rep.totals.realized.ARS, rep.noCost.length], [0, 0, 3]);
  t.price = 4000;
  close(pamp().pnl.ARS, 100 * 975);
  close(pamp().pos.realized.ARS, 64 * 1000);
});

// compras y ventas de un CEDEAR antes de una carga inicial de `held` unidades sin precio
function costCase(held, trades, ccy = 'ARS') {
  const s = setup();
  s.instruments['CEDEAR:NVDA'] = { key: 'CEDEAR:NVDA', type: 'CEDEAR', symbol: 'NVDA', basis: 1 };
  s.txs.push({ id: 'ini', pid: 'p', key: 'CEDEAR:NVDA', kind: 'BUY', initial: true, date: '2026-12-16', qty: held, price: null, fee: 0, ccy, fx: { mep: 1600, ccl: 1600 }, note: '' });
  const parsed = { names: {}, balances: [], items: trades.map(([op, date, qty, unit, fee = 0], n) => ({ n, op, date, sym: 'NVDA', qty, unit, fee, ccy: 'ARS', desc: op, cash: op === 'BUY' ? -(qty * unit + fee) : qty * unit - fee })) };
  return { s, parsed, plan: (o) => planCosts(s, 'p', parsed, planMoves(s, 'p', parsed).items, o) };
}
const fxOf = (d) => (d < '2026-07' ? { mep: 1000, ccl: 1250 } : { mep: 2000, ccl: 2000 });

test('precio promedio: con todas las compras es exacto, también en dólares, y se deshace', () => {
  const { s, parsed, plan } = costCase(100, [['BUY', '2026-03-01', 80, 1000, 800], ['SELL', '2026-08-01', 40, 3000], ['BUY', '2026-09-01', 60, 2000]]);
  const [r] = plan({ fxOf });
  assert.deepEqual([r.status, r.open], ['full', 0]);
  close(r.price, (40 * 1010 + 60 * 2000) / 100); // la venta se lleva su parte al promedio
  const before = structuredClone(s);
  const b = applyMoves(s, 'p', parsed, []);
  applyCosts(s, b, [r]);
  const pos = runLedger(s).positions.get('p|CEDEAR:NVDA');
  assert.equal(pos.qty, 100); // la cantidad no cambia
  close(pos.basis.MEP, 40 * 1010 / 1000 + 60 * 2000 / 2000);
  close(pos.basis.CCL, 40 * 1010 / 1250 + 60 * 2000 / 2000);
  assert.equal(plan({ fxOf }).length, 0); // ya tiene precio: no se pisa
  undoImport(s, b.id);
  assert.deepEqual(data(s), data(before));
});

test('precio promedio: si faltan compras no se inventa: vale el promedio que escriba el usuario', () => {
  const { s, parsed, plan } = costCase(100, [['BUY', '2026-10-01', 30, 2000], ['BUY', '2026-12-20', 50, 2000]]);
  const [r] = plan({ fxOf });
  assert.deepEqual([r.status, r.open, r.price], ['partial', 70, undefined]);
  assert.equal(plan({ fxOf, given: { ini: 1300 } })[0].price, 1300);
  // el promedio que muestra el broker ya incluye la compra posterior a la carga, que entra en la misma importación
  const p = planMoves(s, 'p', parsed);
  const b = applyMoves(s, 'p', parsed, all(p));
  applyCosts(s, b, planCosts(s, 'p', parsed, p.items, { fxOf, given: { ini: 1500 } }));
  close(s.txs.find((t) => t.id === 'ini').price, 1250);
});

test('precio promedio: operaciones que no cierran, otra moneda sin TC y archivos posteriores', () => {
  assert.equal(costCase(10, [['BUY', '2026-10-01', 30, 2000]]).plan({ fxOf })[0].status, 'mismatch');
  assert.equal(costCase(10, [['SELL', '2026-09-01', 5, 2000], ['BUY', '2026-10-01', 15, 2000]]).plan({ fxOf })[0].status, 'mismatch');
  const usd = costCase(30, [['BUY', '2026-10-01', 30, 2000]], 'MEP');
  assert.equal(usd.plan()[0].status, 'nofx');
  close(usd.plan({ fxOf })[0].price, 1);
  assert.equal(costCase(30, [['BUY', '2026-12-20', 5, 2000]]).plan({ fxOf }).length, 0);
  // sin TC pero en la misma moneda: el precio sale igual
  const r = costCase(30, [['BUY', '2026-10-01', 30, 2000]]).plan()[0];
  assert.deepEqual([r.price, r.fx.mep], [2000, 1600]);
});

test('movimientos solos: avisa si no empiezan desde el inicio, y no molesta si ya hay historia', async () => {
  const s = setup();
  const p = await moves();
  const gaps = (st, q = p) => historyGaps(st, 'p', q, planMoves(st, 'p', q).items);
  const g = gaps(s);
  close(g.balances.MEP, 22.67); // 424,09 − 401,42
  assert.ok(g.syms.includes('NVDA') && g.syms.includes('S30N6') && !g.syms.includes('GOOGL'));
  s.cashMoves.push({ id: 'a', cashId: 'ARS', kind: 'IN', sub: 'DEPOSIT', date: '2026-01-02', amount: 1 });
  assert.equal(gaps(s), null);
  // desde cero: el primer saldo es el primer importe
  const H = ['Fecha', 'Descripción', 'Cantidad', 'Precio', 'Importe', 'Saldo', 'Moneda'];
  const full = parsePPI(await readXlsx(xlsx({ Pesos: [H, ['02/03/2026', 'COMPRA NVDA', 10, 90, -900, 100, 'Pesos'], ['02/03/2026', 'Ingreso de Fondos', 0, 0, 1000, 1000, 'Pesos']] })));
  assert.equal(gaps(setup(), full), null);
});

test('estado de cuenta después de los movimientos: suma lo que falta antes de ellos', () => {
  const s = setup();
  const K = 'CEDEAR:NVDA';
  s.instruments[K] = { key: K, type: 'CEDEAR', symbol: 'NVDA', basis: 1 };
  const t = (id, kind, date, qty, price) => ({ id, pid: 'p', key: K, kind, date, qty, price, fee: 0, ccy: 'ARS', fx: null, note: '' });
  s.txs.push(t('a', 'BUY', '2026-10-01', 30, 2000), t('b', 'SELL', '2026-11-01', 10, 2500));
  const st = (avg) => ({ positions: [{ sym: 'NVDA', name: '', qty: 90, type: 'CEDEAR', unit: 2600, ccy: 'ARS', avg }], cash: {} });
  const before = structuredClone(s);
  const [r] = planStatement(s, 'p', st(), '2026-12-16').rows;
  assert.deepEqual([r.status, r.held, r.add, r.start, r.avg], ['short', 20, 70, '2026-09-30', 0]);
  const b = applyStatement(s, 'p', st(), [r], [], { date: '2026-12-16' });
  const pos = () => runLedger(s).positions.get(`p|${K}`);
  assert.equal(pos().qty, 90);
  assert.equal(pos().noCost.length, 1);
  s.txs.find((x) => x.initial).price = 1000;
  close(pos().basis.ARS / 90, (70 * 1000 + 30 * 2000) / 100); // la venta no cambia el promedio
  assert.equal(planStatement(s, 'p', st(), '2026-12-16').rows[0].status, 'same');
  // un archivo más viejo, importado después, completa el precio de esas 70
  s.txs.find((x) => x.initial).price = null;
  const old = { names: {}, balances: [], items: [{ n: 0, op: 'BUY', date: '2026-03-01', sym: 'NVDA', qty: 70, unit: 900, fee: 0, ccy: 'ARS', desc: 'x', cash: -63000 }] };
  const [c] = planCosts(s, 'p', old, planMoves(s, 'p', old).items);
  assert.deepEqual([c.status, c.price], ['full', 900]);
  undoImport(s, b.id);
  assert.deepEqual(data(s), data(before));
  // con el promedio de toda la tenencia se despeja el de las que faltan
  const [q] = planStatement(s, 'p', st(1300), '2026-12-16').rows;
  assert.equal(q.avg, 1300);
  const b2 = applyStatement(s, 'p', st(), [{ ...q, cost: q.avg }], [], { date: '2026-12-16' });
  const ini = s.txs.find((x) => x.initial);
  close(ini.price, 1000);
  close(pos().basis.ARS / pos().qty, 1300);
  assert.equal(openingPrice(s, ini, 100), 0); // menos que lo ya pagado por las otras: no cierra
  undoImport(s, b2.id);
  // con carga inicial previa la diferencia es otra cosa: no se toca
  s.txs.unshift({ ...t('i', 'BUY', '2026-09-01', 5, 1), initial: true });
  assert.equal(planStatement(s, 'p', st(), '2026-12-16').rows[0].status, 'diff');
});

test('PPI: las cuentas CV10000 y COM 7340 son USD MEP y sus pases se anulan', async () => {
  const H = ['Fecha', 'Descripción', 'Cantidad', 'Precio', 'Importe', 'Saldo', 'Moneda'];
  const canje = 'Movimiento Manual / Canje de monedas USD10000OP/USD BOL 868406';
  const p = parsePPI(await readXlsx(xlsx({
    'Dolar MEP': [H, ['07/05/2026', canje, 0, 0, 2.04, 12.04, 'Dolar MEP']],
    'DolarCV10000-Op.': [H, ['07/05/2026', canje, 0, 0, -2.04, 0, 'DolarCV10000-Op.'], ['30/04/2026', 'Renta / AO28', 0, 0, 2.04, 2.04, 'DolarCV10000-Op.']],
    'Dolar MEP - COM 7340': [H, ['02/03/2026', 'Ingreso de Fondos', 0, 0, 5, 5, 'Dolar MEP - COM 7340']],
  })));
  assert.equal(p.internal, 2);
  assert.deepEqual(p.items.map((x) => [x.ccy, x.op, x.sub, x.sym]), [['MEP', 'INC', 'COUPON', 'AO28'], ['MEP', 'CASH', 'DEPOSIT', undefined]]);
  assert.deepEqual(reportedBalances(p, '2026-12-31'), { MEP: 17.04 });
});

test('PPI: fondos, bloqueos de suscripciones y débito/crédito de monedas', async () => {
  const H = ['Fecha', 'Descripción', 'Cantidad', 'Precio', 'Importe', 'Saldo', 'Moneda'];
  const row = (d, t, q, i) => [d, t, q, 0, i, 0, 'Dolar MEP'];
  const p = parsePPI(await readXlsx(xlsx({ 'Dolar MEP': [H,
    row('15/05/2026', 'Liquidación de Rescate / 1292311 / BAL.AHUSD.A', -80, 103),
    row('17/03/2026', 'Liquidación de Suscripción / 1241543 / Balanz Ahorro USD - Clase A', 80, -100),
    row('08/01/2026', 'Liquidación de Suscripción / 1330356 / Galileo Ahorro - Clase A', 0, -50),
    row('11/11/2024', 'Liquidación de Suscripción / 869654 / BZ.RF USD.A', 10, -20),
    row('11/11/2024', 'Desbloqueo Monetario por Liquidación de Suscripción / 869654 / BZ.RF USD.A', 0, 20),
    row('08/11/2024', 'Bloqueo Monetario por Suscripción de FCI BZ.RF USD.A / Pendiente de Liquidación', 0, -20),
    row('29/10/2024', 'Débito/Crédito de Monedas Nro. 137647 / 29/10/2024', 0, -7)] })));
  assert.deepEqual(p.items.map((x) => [x.op, x.sym, x.why]), [['SELL', 'BAL.AHUSD.A', undefined], ['BUY', 'BAL.AHUSD.A', undefined],
    ['CASH', undefined, undefined], ['BUY', 'BZ.RF USD.A', undefined], ['CASH', undefined, undefined]]);
  const s = setup();
  const plan = planMoves(s, 'p', p);
  assert.ok(plan.items.every((x) => x.status === 'new' && (!x.inst || x.inst.type === 'OTHER')));
  applyMoves(s, 'p', p, all(plan));
  close(cashBalance(s, s.cash.find((c) => c.ccy === 'MEP')), 103 - 100 - 50 - 20 - 7);
  assert.equal(runLedger(s).positions.get('p|OTHER:BAL.AHUSD.A').qty, 0);
  assert.ok(planMoves(s, 'p', p).items.every((x) => x.status === 'same'));
});

test('caución de un fin de semana largo con tasa alta: se empareja por los días reales', async () => {
  const H = ['Fecha', 'Descripción', 'Cantidad', 'Precio', 'Importe', 'Saldo', 'Moneda'];
  const p = parsePPI(await readXlsx(xlsx({ Pesos: [H, ['28/07/2025', 'Liquidación caución colocadora 1 día', 0, 0, 100800, 0, 'Pesos'], ['25/07/2025', 'Caución colocadora', 0, 0, -100000, 0, 'Pesos']] })));
  assert.deepEqual(p.items.map((x) => x.op), ['CAUC']);
});

test('ventas de algo que ya se tenía: entra la tenencia previa y el estado de cuenta la completa', () => {
  const s = setup();
  const K = 'CEDEAR:NVDA';
  const item = (n, op, date, qty, unit) => ({ n, op, date, sym: 'NVDA', qty, unit, fee: 0, ccy: 'ARS', desc: op, cash: (op === 'BUY' ? -1 : 1) * qty * unit });
  const parsed = { names: {}, balances: [], items: [item(0, 'BUY', '2026-10-01', 100, 2000), item(1, 'SELL', '2026-09-20', 224, 1500), item(2, 'BUY', '2026-09-10', 50, 1000)] };
  const empty = structuredClone(s);
  const b = applyMoves(s, 'p', parsed, all(planMoves(s, 'p', parsed)));
  const short = oversold(s, 'p', [K]);
  assert.deepEqual(short, [{ key: K, date: '2026-09-20', qty: 174, loaded: false }]);
  addOpenings(s, b, short);
  const ini = () => s.txs.find((t) => t.initial);
  assert.deepEqual([ini().date, ini().qty, ini().price], ['2026-09-09', 174, null]);
  assert.deepEqual(oversold(s, 'p', [K]), []);
  const ev = runLedger(s);
  assert.equal(ev.positions.get(`p|${K}`).qty, 100);
  assert.equal(ev.events.find((e) => e.kind === 'SELL').realized, null); // no se sabe cuánto se ganó
  assert.ok(planMoves(s, 'p', parsed).items.every((x) => x.status === 'same'));
  assert.equal(planCosts(s, 'p', parsed, planMoves(s, 'p', parsed).items).length, 0);
  // otro archivo, más nuevo, vende todavía más: también amplía la misma carga
  const more = { names: {}, balances: [], items: [item(0, 'SELL', '2026-11-20', 130, 1500)] };
  const s2 = structuredClone(s);
  const b3 = applyMoves(s2, 'p', more, all(planMoves(s2, 'p', more)));
  addOpenings(s2, b3, oversold(s2, 'p', [K]));
  assert.deepEqual(s2.txs.filter((t) => t.initial).map((t) => t.qty), [204]);
  undoImport(s2, b3.id);
  assert.deepEqual(data(s2), data(s));
  // el informe dice que había más: amplía la misma carga
  const mid = structuredClone(s);
  const st = { positions: [{ sym: 'NVDA', name: '', qty: 400, type: 'CEDEAR', unit: 2600, ccy: 'ARS' }], cash: {} };
  const [r] = planStatement(s, 'p', st, '2026-12-16').rows;
  assert.deepEqual([r.status, r.add], ['short', 300]);
  const b2 = applyStatement(s, 'p', st, [{ ...r, cost: 1700 }], [], { date: '2026-12-16' });
  assert.equal(s.txs.filter((t) => t.initial).length, 1);
  assert.equal(ini().qty, 474);
  const pos = runLedger(s).positions.get(`p|${K}`);
  assert.equal(pos.qty, 400);
  close(pos.basis.ARS / 400, 1700);
  undoImport(s, b2.id);
  assert.deepEqual(data(s), data(mid));
  undoImport(s, b.id);
  assert.deepEqual(data(s), data(empty));
});

const letra = (sub = 'AMORT') => {
  const s = setup(), K = 'LETRA:S12S5';
  s.instruments[K] = { key: K, type: 'LETRA', symbol: 'S12S5', basis: 100 };
  const parsed = { names: {}, balances: [], items: [
    { n: 0, op: 'INC', sub, date: '2025-09-12', sym: 'S12S5', ccy: 'ARS', desc: 'Renta y amortización / S12S5', cash: 1500 },
    { n: 1, op: 'BUY', date: '2025-08-01', sym: 'S12S5', qty: 1000, unit: 1.4, fee: 0, ccy: 'ARS', desc: 'COMPRA S12S5', cash: -1400 }] };
  return { s, K, parsed, pos: () => runLedger(s).positions.get(`p|${K}`) };
};
const st0 = { positions: [], cash: {} };

test('la amortización de una letra es su vencimiento: se cobra y se da de baja', () => {
  const { s, parsed, pos } = letra();
  applyMoves(s, 'p', parsed, all(planMoves(s, 'p', parsed)), { fxOf });
  assert.equal(pos().qty, 0);
  close(pos().realized.ARS, 100);
  close(cashBalance(s, s.cash.find((c) => c.ccy === 'ARS')), 100);
  assert.ok(planMoves(s, 'p', parsed).items.every((x) => x.status === 'same'));
});

test('estado de cuenta: da de baja lo que ya no figura, sin mover el efectivo', () => {
  const { s, K, parsed, pos } = letra();
  applyMoves(s, 'p', parsed, all(planMoves(s, 'p', parsed)).filter(({ item }) => item.op === 'BUY'), { fxOf });
  const cash = () => cashBalance(s, s.cash.find((c) => c.ccy === 'ARS'));
  // sin registro de cómo salió: al costo, sin resultado en ninguna moneda
  const before = structuredClone(s), c0 = cash();
  const [g] = planStatement(s, 'p', st0, '2026-12-31').appOnly;
  assert.deepEqual([g.key, g.paid], [K, false]);
  const b = applyStatement(s, 'p', st0, [], [], { date: '2026-12-31', fxOf, gone: [g] });
  assert.equal(pos().qty, 0);
  for (const c of ['ARS', 'MEP', 'CCL']) close(pos().realized[c], 0);
  assert.equal(cash(), c0);
  undoImport(s, b.id);
  assert.deepEqual(data(s), data(before));
  // importada antes de este arreglo: el cobro está, los títulos también
  s.txs.push({ id: 'am', pid: 'p', key: K, kind: 'INCOME', sub: 'AMORT', date: '2025-09-12', amount: 1500, qty: 0, price: 0, fee: 0, ccy: 'ARS', fx: fxOf('2025-09-12'), cashId: s.cash.find((c) => c.ccy === 'ARS').id });
  assert.equal(planMoves(s, 'p', parsed).items[0].status, 'same');
  const [p] = planStatement(s, 'p', st0, '2026-12-31').appOnly;
  assert.equal(p.paid, true);
  const c1 = cash();
  applyStatement(s, 'p', st0, [], [], { date: '2026-12-31', fxOf, gone: [p] });
  assert.equal(pos().qty, 0);
  close(pos().realized.ARS, 100);
  assert.equal(cash(), c1);
  assert.equal(s.txs.at(-1).date, '2025-09-12');
  assert.equal(planStatement(s, 'p', st0, '2026-12-31').appOnly.length, 0);
});

test('si faltan compras en el archivo el promedio se pregunta, aunque lo previo ya se haya vendido', () => {
  const s = setup(), K = 'CEDEAR:NVDA';
  s.instruments[K] = { key: K, type: 'CEDEAR', symbol: 'NVDA', basis: 1 };
  const item = (n, op, date, qty, unit) => ({ n, op, date, sym: 'NVDA', qty, unit, fee: 0, ccy: 'ARS', desc: op, cash: (op === 'BUY' ? -1 : 1) * qty * unit });
  const parsed = { names: {}, balances: [], items: [item(0, 'BUY', '2026-08-01', 980, 32705), item(1, 'SELL', '2026-02-01', 624, 20000)] };
  const b = applyMoves(s, 'p', parsed, all(planMoves(s, 'p', parsed)), { fxOf });
  addOpenings(s, b, oversold(s, 'p', [K]), { fxOf });
  const pos = () => runLedger(s).positions.get(`p|${K}`), ini = s.txs.find((t) => t.auto);
  assert.equal(pos().qty, 980);
  assert.deepEqual(pos().noCost, [ini.id]);
  assert.ok(setAverage(s, ini, 32389.66));
  assert.deepEqual(pos().noCost, []);
  close(pos().basis.ARS / 980, 32389.66);
  close(pos().basis.MEP / 980, 32389.66 / 2000); // con el TC de la compra
  // una compra posterior promedia sobre lo escrito; y se puede corregir
  s.txs.push({ id: 'z', pid: 'p', key: K, kind: 'BUY', date: '2026-12-01', qty: 20, price: 40000, fee: 0, ccy: 'ARS', fx: fxOf('2026-12-01') });
  close(pos().basis.ARS, 980 * 32389.66 + 20 * 40000, 0.05);
  setAverage(s, ini, 30000);
  close(pos().basis.ARS, 1000 * 30000, 0.05);
  // vendido todo, no hay nada que preguntar
  delete ini.avg;
  s.txs.push({ id: 'v', pid: 'p', key: K, kind: 'SELL', date: '2026-12-02', qty: 1000, price: 1, fee: 0, ccy: 'ARS', fx: null });
  assert.deepEqual(pos().noCost, []);
});

test('el promedio se pregunta en la moneda de la posición aunque la primera operación haya sido en dólares', () => {
  const s = setup(), K = 'CEDEAR:NVDA', fx = { mep: 1500, ccl: 1550 };
  s.instruments[K] = { key: K, type: 'CEDEAR', symbol: 'NVDA', basis: 1 };
  s.txs.push({ id: '1', pid: 'p', key: K, kind: 'SELL', date: '2024-10-24', qty: 624, price: 15, fee: 0, ccy: 'MEP', fx },
    { id: '2', pid: 'p', key: K, kind: 'BUY', date: '2025-10-24', qty: 980, price: 32705, fee: 0, ccy: 'ARS', fx });
  addOpenings(s, { pid: 'p', ids: [], replaced: [] }, oversold(s, 'p', [K]), { fxOf: () => fx });
  const t = s.txs.find((x) => x.auto), avg = () => runLedger(s).positions.get(`p|${K}`).basis.ARS / 980;
  assert.equal(t.ccy, 'MEP');
  setAverage(s, t, 32389.66); // así quedaba mal: se corrige volviendo a escribirlo
  setAverage(s, t, 32389.66, 'ARS');
  close(avg(), 32389.66);
});

test('cauciones: un solo débito por dos colocaciones se reparte entre las dos liquidaciones', async () => {
  const H = ['Fecha', 'Descripción', 'Cantidad', 'Precio', 'Importe', 'Saldo', 'Moneda'];
  const p = parsePPI(await readXlsx(xlsx({ Pesos: [H,
    ['14/08/2025', 'Liquidación caución colocadora 7 días', 0, 0, 200767.12, 0, 'Pesos'], // 20 %
    ['12/08/2025', 'Liquidación caución colocadora 5 días', 0, 0, 100273.97, 0, 'Pesos'],
    ['07/08/2025', 'Caución colocadora', 0, 0, -300000, 0, 'Pesos']] })));
  assert.deepEqual(p.items.map((x) => [x.op, x.date, x.end]).sort(), [['CAUC', '2025-08-07', '2025-08-12'], ['CAUC', '2025-08-07', '2025-08-14']]);
  const q = p.items.map((x) => x.qty).sort((a, b) => a - b);
  close(q[0], 100000, 1);
  close(q[0] + q[1], 300000, 1e-6);
  const s = setup();
  const plan = planMoves(s, 'p', p);
  applyMoves(s, 'p', p, all(plan));
  close(cashBalance(s, s.cash[0]), 1041.09);
  assert.ok(planMoves(s, 'p', p).items.every((x) => x.status === 'same'));
});
