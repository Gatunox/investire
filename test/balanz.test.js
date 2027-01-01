// Importación de Balanz: archivos ficticios con el formato real.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { xlsx } from './ppi-fixture.js';
import { ORDERS, HOLDINGS, MOVES, MOVES2 } from './balanz-fixture.js';
import { emptyState, cashBalance, FEE_PRESETS } from '../src/core/model.js';
import { runLedger } from '../src/core/ledger.js';
import { market } from '../src/core/quotes.js';
import { readXlsx } from '../src/core/xlsx.js';
import { parsePPI } from '../src/core/ppi.js';
import { parseBalanz } from '../src/core/balanz.js';
import { planMoves, applyMoves, planStatement, applyStatement, undoImport, oversold, removeTxs } from '../src/core/importer.js';

const close = (a, b, eps = 0.005) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const read = async (x) => parseBalanz(await readXlsx(xlsx(x)));
beforeEach(() => {
  market.arRaw = Object.fromEntries([['arg_cedears', 'NVDA', 'XLU', 'QQQ'], ['arg_bonds', 'TZXD8'], ['arg_corp', 'YM44O', 'YM44D']]
    .flatMap(([list, ...s]) => s.map((symbol) => [symbol, { symbol, list, c: 1 }])));
  market.ts = 'x';
});
function setup() {
  const s = emptyState();
  s.portfolios.push({ id: 'p', name: 'Balanz', kind: 'broker', country: 'AR', usd: 'MEP', ccys: ['ARS', 'MEP', 'CCL'], fees: { ...FEE_PRESETS.AR } });
  for (const ccy of ['ARS', 'MEP', 'CCL']) s.cash.push({ id: ccy, pid: 'p', ccy, amount: 0, label: ccy, date: '2026-01-01' });
  return s;
}
const data = ({ quotes, ...s }) => s;
const fresh = (plan) => plan.items.filter((x) => x.status === 'new').map((item) => ({ item }));
const by = (list, sym) => list.find((x) => x.sym === sym);

test('órdenes: interpreta cada operación y deja afuera rechazadas y packs', async () => {
  assert.equal(parsePPI(await readXlsx(xlsx(ORDERS))), null);
  const p = await read(ORDERS);
  assert.deepEqual(p.skipped.map((x) => [x.sym, x.skip]), [['YM44O', 'Rechazada'], ['SYP500-EW | PESOS CEDEAR', 'Sus operaciones ya figuran una por una']]);
  assert.deepEqual(p.items.map((x) => [x.date.slice(5), x.op, x.qty]), [
    ['12-23', 'CAUC', 500000], ['12-23', 'BUY', 10], ['12-22', 'CAUC', 500000], ['11-25', 'SELL', 1000.539416],
    ['10-27', 'CASH', undefined], ['10-23', 'BUY', 1000.539416], ['10-16', 'BUY', 7000], ['10-14', 'SELL', 4]]);
  assert.deepEqual([p.items[0].days, p.items[0].end, p.items[0].back], [5, '2026-12-28', 501643.84]); // = Monto
  assert.deepEqual([p.items[2].days, p.items[2].end], [1, '2026-12-23']);
});

test('órdenes: hasta 3 decimales (salvo fondos), bonos cada 100 y comisión estimada', async () => {
  const s = setup();
  const items = planMoves(s, 'p', await read(ORDERS)).items;
  const xlu = by(items, 'XLU');
  assert.equal(xlu.unit, 5085.123);
  close(xlu.fee, 50851.23 * 0.0058 * 1.21);
  close(xlu.cash, -(50851.23 + xlu.fee));
  const fund = by(items, 'BCAHA');
  assert.deepEqual([fund.inst.type, fund.unit, fund.fee], ['OTHER', 258.963413, 0]);
  const plan = planMoves(s, 'p', await read(ORDERS));
  assert.equal(plan.items.find((x) => x.op === 'CASH').status, 'review');
  applyMoves(s, 'p', await read(ORDERS), fresh(plan));
  const bond = s.txs.find((t) => t.key === 'BOND:TZXD8');
  close(bond.price, 89, 1e-9);
  assert.equal(bond.feeMode, 'pct');
  close(runLedger(s).positions.get('p|OTHER:BCAHA').qty, 0, 1e-9);
  assert.deepEqual(oversold(s, 'p', ['CEDEAR:QQQ', 'OTHER:BCAHA']).map((x) => x.key), ['CEDEAR:QQQ']);
});

test('órdenes: reimportar no duplica, cargado a mano con otra comisión es el mismo, y se deshace', async () => {
  const s = setup();
  const p = await read(ORDERS);
  s.instruments['CEDEAR:XLU'] = { key: 'CEDEAR:XLU', type: 'CEDEAR', symbol: 'XLU', basis: 1 };
  s.txs.push({ id: 'mia', pid: 'p', key: 'CEDEAR:XLU', kind: 'BUY', date: '2026-12-23', qty: 10, price: 5085.12, fee: 99, ccy: 'ARS', note: '' });
  s.cashMoves.push({ id: 'tr', cashId: 'ARS', kind: 'IN', sub: 'TRANSFER', date: '2026-10-27', amount: 7000 }); // fue un ingreso
  const before = structuredClone(s);
  const plan = planMoves(s, 'p', p);
  assert.equal(by(plan.items, 'XLU').match.ref.id, 'mia');
  assert.equal(by(plan.items, 'XLU').status, 'same');
  assert.equal(plan.items.find((x) => x.op === 'CASH').status, 'same');
  const b = applyMoves(s, 'p', p, fresh(plan));
  const again = planMoves(s, 'p', p);
  assert.ok(again.items.every((x) => x.status === 'same'), JSON.stringify(again.items.filter((x) => x.status !== 'same')));
  assert.equal(again.appOnly.length, 0);
  undoImport(s, b.id);
  assert.deepEqual(data(s), data(before));
});

test('usar el del archivo conserva la comisión cargada a mano', async () => {
  const s = setup();
  s.instruments['CEDEAR:XLU'] = { key: 'CEDEAR:XLU', type: 'CEDEAR', symbol: 'XLU', basis: 1 };
  s.txs.push({ id: 'mia', pid: 'p', key: 'CEDEAR:XLU', kind: 'BUY', date: '2026-12-22', qty: 10, price: 5085, fee: 99, feeMode: 'manual', ccy: 'ARS', note: '' });
  const p = await read(ORDERS);
  const x = by(planMoves(s, 'p', p).items, 'XLU');
  assert.equal(x.status, 'conflict');
  applyMoves(s, 'p', p, [{ item: x, replace: true }]);
  assert.deepEqual([s.txs[0].date, s.txs[0].fee, s.txs[0].feeMode], ['2026-12-23', 99, 'manual']);
});

const caucion = (date, days) => ({ ordenes: [ORDERS.ordenes[0], [`Caución Colocadora ${days} días`, 'Ejecutada', 1, 'PESOS', 'Pesos', date, '10:00:00', 1000, 36.5, 0, 36.5, 1000]] });

test('caución sin vencer: entra la colocación y, al reimportar ya vencida, sólo el cobro', async () => {
  const s = setup();
  const open = await read(caucion('2026-12-01', 99999));
  applyMoves(s, 'p', open, fresh(planMoves(s, 'p', open)));
  assert.deepEqual(s.txs.map((t) => t.kind), ['BUY']);
  close(cashBalance(s, s.cash[0]), -1000);
  assert.equal(planMoves(s, 'p', open).items[0].status, 'same');
  const due = await read(caucion('2026-12-01', 10));
  const plan = planMoves(s, 'p', due);
  assert.equal(plan.items[0].close, true);
  applyMoves(s, 'p', due, fresh(plan));
  assert.deepEqual(s.txs.map((t) => [t.kind, t.date]), [['BUY', '2026-12-01'], ['SELL', '2026-12-11']]);
  close(cashBalance(s, s.cash[0]), 10);
  assert.equal(planMoves(s, 'p', due).items[0].status, 'same');
});

test('dos cauciones seguidas del mismo capital: la que falta se muestra, no se saltea callada', async () => {
  const s = setup();
  const a = await read(caucion('2026-12-01', 1)), b = await read(caucion('2026-12-02', 1));
  applyMoves(s, 'p', a, fresh(planMoves(s, 'p', a)));
  assert.equal(planMoves(s, 'p', b).items[0].status, 'conflict');
});

test('Mis Instrumentos: precio promedio, moneda real del precio y fondos en dólares', async () => {
  const s = setup();
  const st = await read(HOLDINGS);
  assert.equal(st.date, '2026-12-30');
  const plan = planStatement(s, 'p', st, st.date);
  assert.deepEqual(plan.rows.map((r) => [r.inst.key, r.ccy, r.status, r.avg]), [
    ['BOND:TZXD8', 'ARS', 'new', 89], ['ON:YM44O', 'ARS', 'new', 154040], ['CEDEAR:NVDA', 'ARS', 'new', 13805.008],
    ['CEDEAR:XLU', 'ARS', 'new', 4566.407], ['OTHER:ESTRA3A', 'MEP', 'new', 1.078502]]);
  assert.equal(plan.cash.length, 0);
  const dates = [];
  applyStatement(s, 'p', st, plan.rows.map((r) => ({ ...r, cost: r.avg })), [], { date: st.date, fxOf: (d) => { dates.push(d); return null; } });
  assert.equal(dates[0], '2026-10-15'); // 76 días antes
  assert.ok(planStatement(s, 'p', st, st.date).rows.every((r) => r.status === 'same'));
  // las órdenes anteriores ya están incluidas; una caución que vence después no estaba en el saldo
  assert.ok(planMoves(s, 'p', await read(ORDERS)).items.every((x) => x.status === 'before'));
  const c = await read(caucion('2026-12-29', 2));
  const x = planMoves(s, 'p', c);
  assert.equal(x.items[0].status, 'new');
  applyMoves(s, 'p', c, fresh(x));
  close(cashBalance(s, s.cash[0]), x.items[0].open ? 0 : 1002);
});

test('borrar todas las operaciones de un estado de cuenta permite volver a importar lo anterior', async () => {
  const s = setup();
  const st = await read(HOLDINGS);
  applyStatement(s, 'p', st, planStatement(s, 'p', st, st.date).rows, [], { date: st.date });
  const ids = s.txs.map((t) => t.id);
  removeTxs(s, new Set(ids.slice(1)));
  assert.equal(s.portfolios[0].statementDate, '2026-12-30');
  removeTxs(s, new Set(ids));
  assert.equal(s.portfolios[0].statementDate, undefined);
  assert.ok(planMoves(s, 'p', await read(ORDERS)).items.every((x) => x.status !== 'before'));
});

test('movimientos: comisión real, cauciones en un solo movimiento, cobros y gastos', async () => {
  const s = setup();
  assert.equal(parsePPI(await readXlsx(xlsx(MOVES))), null);
  const p = await read({ movimientos: [['b', ...MOVES.movimientos[0].slice(1)], ...MOVES.movimientos.slice(1)] });
  const plan = planMoves(s, 'p', p);
  assert.deepEqual(plan.items.map((x) => [x.date.slice(5), x.op, x.sub, x.ccy, x.status]), [
    ['12-30', 'CASH', 'DEPOSIT', 'ARS', 'new'], ['12-24', 'INC', 'DIV', 'CCL', 'new'], ['12-24', 'INC', 'FEE', 'ARS', 'new'],
    ['12-23', 'BUY', undefined, 'ARS', 'new'], ['12-23', 'CAUC', undefined, 'ARS', 'new'], ['12-22', 'CAUC', undefined, 'ARS', 'new'],
    ['12-10', 'CASH', 'WITHDRAW', 'ARS', 'new'], ['12-09', 'CASH', 'OTHER', 'ARS', 'review'],
    ['10-16', 'BUY', undefined, 'ARS', 'new'], ['10-14', 'SELL', undefined, 'ARS', 'new']]);
  const [xlu, bond, qqq] = ['XLU', 'TZXD8', 'QQQ'].map((k) => by(plan.items, k));
  assert.equal(xlu.unit, 5085.123);
  close(xlu.fee, 356.9);
  close(bond.unit, 0.89, 1e-9);
  close(bond.fee, 31.15);
  close(qqq.fee, 1180);
  assert.deepEqual(plan.items.filter((x) => x.op === 'CAUC').map((x) => [x.qty, x.back, x.end]), [[500000, 501500.25, '2026-12-28'], [500000, 500250, '2026-12-23']]);
  const b = applyMoves(s, 'p', p, fresh(plan));
  // el efectivo termina en la suma de los importes del archivo
  const sum = (m) => MOVES.movimientos.slice(1).filter((r) => r[7] === m && !/raro/.test(r[0])).reduce((a, r) => a + r[8], 0);
  close(cashBalance(s, s.cash[0]), sum('Pesos'));
  close(cashBalance(s, s.cash[2]), 1.25);
  const again = planMoves(s, 'p', p);
  assert.deepEqual(again.items.filter((x) => x.status !== 'same').map((x) => x.status), ['review']);
  assert.equal(again.appOnly.length, 0);
  undoImport(s, b.id);
  assert.equal(s.txs.length, 0);
});

test('movimientos después de las órdenes: no duplica, y se puede pasar a la comisión real', async () => {
  const s = setup();
  const o = await read(ORDERS), m = await read(MOVES);
  applyMoves(s, 'p', o, fresh(planMoves(s, 'p', o)));
  const plan = planMoves(s, 'p', m);
  assert.ok(plan.items.filter((x) => ['BUY', 'SELL', 'CAUC'].includes(x.op)).every((x) => ['same', 'conflict'].includes(x.status)));
  const x = by(plan.items, 'XLU');
  if (x.status === 'conflict') applyMoves(s, 'p', m, [{ item: x, replace: true }]);
  // y al revés: con los movimientos cargados, las órdenes ya están
  const t = setup();
  applyMoves(t, 'p', m, fresh(planMoves(t, 'p', m)));
  const back = planMoves(t, 'p', o).items.filter((y) => y.date > '2026-12-01');
  assert.ok(back.every((y) => y.status === 'same'), JSON.stringify(back.map((y) => y.status)));
});

test('movimientos sin signo: se deducen las operaciones y el resto va a revisar', async () => {
  const s = setup();
  const p = await read({ movimientos: MOVES.movimientos.map((r, i) => (i ? [...r.slice(0, 8), Math.abs(r[8])] : r)) });
  const items = planMoves(s, 'p', p).items;
  assert.ok(by(items, 'XLU').cash < 0);
  assert.equal(items.filter((x) => x.op === 'CAUC').length, 2);
  assert.equal(items.find((x) => x.sub === 'WITHDRAW').cash, -7000);
  assert.equal(items.filter((x) => x.status === 'review').length, 3);
});

test('movimientos: una colocación con dos vencimientos, fondos con su pase, gastos en pesos y licitaciones', async () => {
  const s = setup();
  const p = await read(MOVES2);
  const plan = planMoves(s, 'p', p);
  const cauc = plan.items.filter((x) => x.op === 'CAUC');
  assert.equal(cauc.length, 2);
  close(cauc[0].qty, 100000, 1); close(cauc[1].qty, 200000, 1);
  close(cauc[0].qty + cauc[1].qty, 300000, 1e-6);
  assert.deepEqual(plan.items.filter((x) => x.op !== 'CAUC').map((x) => [x.sym, x.op, x.sub, x.qty, x.ccy, x.status]), [
    ['BCAHA', 'SELL', undefined, 1000.5, 'ARS', 'new'], ['BCAHA', 'BUY', undefined, 1000.5, 'ARS', 'new'],
    ['TLCPO', 'BUY', undefined, 1000, 'MEP', 'new'], ['TLCPO', 'INC', 'FEE', undefined, 'ARS', 'new'],
    ['YM41O', 'BUY', undefined, 500, 'MEP', 'new'], [undefined, 'CASH', 'OTHER', undefined, 'MEP', 'review']]);
  assert.equal(p.skipped.length, 3);
  applyMoves(s, 'p', p, fresh(plan));
  const open = cauc[1].open ? 203397.26 : 0;
  close(cashBalance(s, s.cash[0]), -300000 + 100273.97 + 203397.26 - open + 260000 - 255000 - 7500);
  close(cashBalance(s, s.cash[1]), -1530);
  close(runLedger(s).positions.get('p|OTHER:BCAHA').qty, 0, 1e-9);
  assert.ok(planMoves(s, 'p', p).items.every((x) => x.status === 'same' || x.status === 'review'));
});
