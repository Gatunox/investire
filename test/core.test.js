import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, instrumentKey, goldFineOz, quoteFactor, depositFactor, depositMaturity, cryptoClass, cashBalance, cashAccountFor, pfCcys, pfTradeCcys, pfTypes } from '../src/core/model.js';
import { conv, rateAt, cashFx } from '../src/core/fx.js';
import { runLedger, avgPrice, leftover } from '../src/core/ledger.js';
import { valuePositions, valueCash, mergeByInstrument, estimateRatio } from '../src/core/valuation.js';
import { calcFee, inferFee, feeModes } from '../src/core/fees.js';
import { buildReport } from '../src/core/report.js';
import { market, arBase, mergeArTwins } from '../src/core/quotes.js';
import { expandFlows, depositMaturities, expiredOptions, exerciseTrade } from '../src/core/flows.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

function setup() {
  const s = emptyState();
  s.portfolios.push({ id: 'p1', name: 'AR', usd: 'MEP' }, { id: 'p2', name: 'IB', usd: 'CCL' });
  const add = (type, symbol, extra = {}) => {
    const key = instrumentKey(type, symbol, extra.option);
    s.instruments[key] = { key, type, symbol, ...extra };
    return key;
  };
  return { s, add };
}
let n = 0;
const tx = (o) => ({ id: 't' + n++, fee: 0, ...o });

test('conv usa ARS como pivote', () => {
  const r = conv(100, 'MEP', { mep: 1000, ccl: 1100 });
  close(r.ARS, 100000); close(r.MEP, 100); close(r.CCL, 100000 / 1100);
});

test('rateAt toma el último dato <= fecha', () => {
  const s = [{ fecha: '2025-01-01', venta: 1 }, { fecha: '2025-01-03', venta: 3 }];
  assert.equal(rateAt(s, '2025-01-02', 'venta'), 1);
  assert.equal(rateAt(s, '2025-01-03', 'venta'), 3);
  assert.equal(rateAt(s, '2024-12-31', 'venta'), 0);
});

test('compra en ARS con TC histórico: ganancia en pesos pero pérdida en dólares', () => {
  const { s, add } = setup();
  const k = add('CEDEAR', 'AAPL');
  s.txs.push(tx({ pid: 'p1', date: '2025-01-10', kind: 'BUY', key: k, qty: 10, price: 1000, ccy: 'ARS', fx: { mep: 1000, ccl: 1000 } }));
  const { positions } = runLedger(s, {});
  const pos = positions.get('p1|' + k);
  close(pos.basis.ARS, 10000); close(pos.basis.MEP, 10);
  // hoy: el CEDEAR subió 20% en pesos, pero el dólar subió 50%
  const rows = valuePositions(s, positions, { [k]: { price: 1200, ccy: 'ARS' } }, { mep: 1500, ccl: 1500 });
  close(rows[0].pnl.ARS, 2000);
  close(rows[0].pnl.MEP, 12000 / 1500 - 10);
  assert.ok(rows[0].pnl.MEP < 0);
  close(avgPrice(pos, s.instruments[k], 'ARS'), 1000);
});

test('venta parcial realiza ganancia por costo promedio, con comisiones', () => {
  const { s, add } = setup();
  const k = add('STOCK_US', 'KO');
  const fx = { mep: 1000, ccl: 1000 };
  s.txs.push(tx({ pid: 'p2', date: '2025-01-01', kind: 'BUY', key: k, qty: 10, price: 50, ccy: 'CCL', fee: 1, fx }));
  s.txs.push(tx({ pid: 'p2', date: '2025-02-01', kind: 'BUY', key: k, qty: 10, price: 70, ccy: 'CCL', fee: 1, fx }));
  s.txs.push(tx({ pid: 'p2', date: '2025-03-01', kind: 'SELL', key: k, qty: 5, price: 80, ccy: 'CCL', fee: 1, fx }));
  const { positions, events } = runLedger(s, {});
  const pos = positions.get('p2|' + k);
  assert.equal(pos.qty, 15);
  // costo 1202 / 20 = 60.1 por acción; vendo 5: 400 - 1 - 300.5
  close(events[2].realized.CCL, 98.5);
  close(pos.basis.CCL, 1202 * 0.75);
  close(pos.fees.CCL, 3);
});

test('opción vendida (corto): prima cobrada, recompra y vencimiento', () => {
  const { s, add } = setup();
  const opt = { underlying: 'SPY', right: 'P', strike: 500, expiry: '2025-06-20', multiplier: 100 };
  const k = add('OPTION', 'SPY', { option: opt });
  assert.equal(k, 'SPY 2025-06-20 P500');
  const fx = { mep: 1000, ccl: 1000 };
  s.txs.push(tx({ pid: 'p2', date: '2025-05-01', kind: 'SELL', key: k, qty: 2, price: 5, ccy: 'CCL', fee: 1.3, fx }));
  let L = runLedger(s, {});
  let pos = L.positions.get('p2|' + k);
  assert.equal(pos.qty, -2);
  close(pos.basis.CCL, -998.7);
  // la opción cae a 2: ganancia no realizada = -2*2*100 - (-998.7) = 598.7
  const rows = valuePositions(s, L.positions, { [k]: { price: 2, ccy: 'USD' } }, fx);
  close(rows[0].pnl.CCL, 598.7);
  // recompro 1 a 2, el otro vence
  s.txs.push(tx({ pid: 'p2', date: '2025-06-01', kind: 'BUY', key: k, qty: 1, price: 2, ccy: 'CCL', fee: 0.65, fx }));
  s.txs.push(tx({ pid: 'p2', date: '2025-06-20', kind: 'EXPIRE', key: k, qty: 1, price: 0, ccy: 'CCL', fx }));
  L = runLedger(s, {});
  pos = L.positions.get('p2|' + k);
  assert.equal(pos.qty, 0);
  close(pos.realized.CCL, 998.7 - 200.65);
});

test('una venta que cruza a corto divide cierre y apertura', () => {
  const { s, add } = setup();
  const k = add('OTHER', 'X');
  const fx = { mep: 1, ccl: 1 };
  s.txs.push(tx({ pid: 'p1', date: '2025-01-01', kind: 'BUY', key: k, qty: 1, price: 10, ccy: 'ARS', fx }));
  s.txs.push(tx({ pid: 'p1', date: '2025-01-02', kind: 'SELL', key: k, qty: 3, price: 12, ccy: 'ARS', fx }));
  const { positions, events } = runLedger(s, {});
  const pos = positions.get('p1|' + k);
  assert.equal(pos.qty, -2);
  close(events[1].realized.ARS, 2);
  close(pos.basis.ARS, -24);
});

test('bonos cotizan cada 100 VN; amortización devuelve capital', () => {
  const { s, add } = setup();
  const k = add('BOND', 'AL30');
  const fx = { mep: 1000, ccl: 1100 };
  s.txs.push(tx({ pid: 'p1', date: '2025-01-01', kind: 'BUY', key: k, qty: 1000, price: 60000, ccy: 'ARS', fx }));
  s.txs.push(tx({ pid: 'p1', date: '2025-07-09', kind: 'INCOME', sub: 'AMORT', key: k, amount: 40, ccy: 'MEP', fx }));
  s.txs.push(tx({ pid: 'p1', date: '2025-07-09', kind: 'INCOME', sub: 'COUPON', key: k, amount: 5, ccy: 'MEP', fx }));
  const { positions } = runLedger(s, {});
  const pos = positions.get('p1|' + k);
  close(pos.basis.ARS, 600000 - 40000);
  close(pos.income.MEP, 5);
  const rows = valuePositions(s, positions, { [k]: { price: 65000, ccy: 'ARS' } }, fx);
  close(rows[0].value.ARS, 650000);
});

test('oro: se compra por pieza, cotiza por onza fina', () => {
  const { s, add } = setup();
  const k = add('GOLD', 'Krugerrand', { gold: { weight: 33.93, unit: 'g', fineness: 0.9167 } });
  const inst = s.instruments[k];
  close(goldFineOz(inst), 1.0000, 1e-3);
  close(quoteFactor(inst), goldFineOz(inst));
  s.txs.push(tx({ pid: 'p2', date: '2025-01-01', kind: 'BUY', key: k, qty: 2, price: 2700, ccy: 'CCL', fx: { mep: 1, ccl: 1 } }));
  const { positions } = runLedger(s, {});
  const rows = valuePositions(s, positions, { [k]: { price: 3000, ccy: 'USD' } }, { mep: 1, ccl: 1 });
  close(rows[0].value.CCL, 2 * 3000 * goldFineOz(inst));
});

test('vista combinada suma la misma especie de dos carteras', () => {
  const { s, add } = setup();
  const k = add('CRYPTO', 'BTC');
  const fx = { mep: 1000, ccl: 1000 };
  s.txs.push(tx({ pid: 'p1', date: '2025-01-01', kind: 'BUY', key: k, qty: 0.1, price: 50000, ccy: 'MEP', fx }));
  s.txs.push(tx({ pid: 'p2', date: '2025-01-01', kind: 'BUY', key: k, qty: 0.2, price: 60000, ccy: 'CCL', fx }));
  const { positions } = runLedger(s, {});
  const g = mergeByInstrument(valuePositions(s, positions, { [k]: { price: 70000, ccy: 'USD' } }, fx));
  assert.equal(g.length, 1);
  close(g[0].qty, 0.3);
  close(g[0].pnl.MEP, 0.3 * 70000 - 17000);
});

test('comisiones: cálculo e inferencia desde el boleto', () => {
  const cfg = { pct: 0.5, min: 0, perUnit: 0, fixed: 0, marketPct: 0.08, ivaPct: 21 };
  close(calcFee(cfg, 100000, 10), (500 + 80) * 1.21);
  close(calcFee({ perUnit: 0.65, min: 1 }, 500, 3), 1 + 1.95);
  const inf = inferFee('BUY', 100000, 100701.8);
  close(inf.fee, 701.8); close(inf.pct, 0.7018);
  close(inferFee('SELL', 1000, 990).fee, 10);
});

test('comisiones: forma elegida (porcentaje, por unidad, fija o sin comisión)', () => {
  const cfg = { pct: 0.5, min: 10, perUnit: 0, fixed: 5, marketPct: 0.08, ivaPct: 21 };
  assert.deepEqual(feeModes(cfg), ['pct', 'fixed']);
  assert.deepEqual(feeModes({ perUnit: 0.65 }), ['unit']);
  close(calcFee(cfg, 100000, 10, 'pct'), (500 + 80) * 1.21);
  close(calcFee(cfg, 1000, 10, 'pct'), 13.07); // aplica el mínimo
  close(calcFee(cfg, 100000, 10, 'fixed'), (10 + 80) * 1.21); // el fijo (5) queda bajo el mínimo
  assert.equal(calcFee(cfg, 100000, 10, 'none'), 0);
  assert.deepEqual(feeModes({ min: 1, perUnit: 0.65 }), ['unit']); // el mínimo solo no es una forma
  close(calcFee({ min: 1, perUnit: 0.65 }, 500, 1, 'unit'), 1);
  close(calcFee({ min: 1, perUnit: 0.65 }, 500, 3, 'unit'), 1.95);
});

test('estimación de ratio CEDEAR', () => {
  close(estimateRatio('AAPL', { AAPLC: 17.2 }, { AAPL: 344 }), 20);
  assert.equal(estimateRatio('ZZZ', {}, {}), null);
});

test('reporte anual: compras, ventas, altas, bajas, realizado y no realizado', () => {
  const { s, add } = setup();
  const a = add('CEDEAR', 'AAPL');
  const b = add('CEDEAR', 'KO');
  const fx = { mep: 1000, ccl: 1000 };
  s.txs.push(tx({ pid: 'p1', date: '2024-05-01', kind: 'BUY', key: a, qty: 10, price: 100, ccy: 'ARS', fx }));
  s.txs.push(tx({ pid: 'p1', date: '2025-03-01', kind: 'SELL', key: a, qty: 10, price: 150, ccy: 'ARS', fx }));
  s.txs.push(tx({ pid: 'p1', date: '2025-04-01', kind: 'BUY', key: b, qty: 5, price: 200, ccy: 'ARS', fx }));
  s.txs.push(tx({ pid: 'p1', date: '2025-05-01', kind: 'INCOME', sub: 'DIV', key: b, amount: 30, ccy: 'ARS', fx }));
  s.txs.push(tx({ pid: 'p1', date: '2026-01-05', kind: 'BUY', key: b, qty: 5, price: 300, ccy: 'ARS', fx }));
  s.snapshots['2025-12-31'] = { fx, prices: { [b]: { price: 260, ccy: 'ARS' } } };
  const r = buildReport(s, 2025, null, { fx: { mep: 2000, ccl: 2000 }, prices: {} });
  assert.equal(r.buys.length, 1);
  assert.equal(r.sells.length, 1);
  assert.deepEqual(r.altas, [b]);
  assert.deepEqual(r.bajas, [a]);
  close(r.totals.realized.ARS, 500);
  close(r.totals.income.ARS, 30);
  close(r.totals.value.ARS, 1300);
  close(r.totals.unrealized.ARS, 300);
  assert.equal(r.basis.source, 'snapshot');
});

test('agenda: cupón por cada 100 VN según tenencia a la fecha', () => {
  const { s, add } = setup();
  const k = add('ON', 'YMCXO');
  s.txs.push(tx({ pid: 'p1', date: '2025-01-01', kind: 'BUY', key: k, qty: 5000, price: 100, ccy: 'MEP', fx: { mep: 1, ccl: 1 } }));
  s.flows.push({ id: 'f1', key: k, date: '2025-06-01', type: 'COUPON', perUnit: 4.5, ccy: 'MEP', status: 'pending' });
  s.flows.push({ id: 'f2', key: k, date: '2024-06-01', type: 'COUPON', perUnit: 4.5, ccy: 'MEP', status: 'pending' });
  const f = expandFlows(s, null);
  close(f[1].amount, 225);
  assert.equal(f[0].amount, 0);
});

test('el mismo ticker en distintos tipos son instrumentos distintos', () => {
  assert.notEqual(instrumentKey('CEDEAR', 'NVDA'), instrumentKey('STOCK_US', 'nvda'));
  assert.equal(instrumentKey('CEDEAR', ' aapl '), 'CEDEAR:AAPL');
});

test('plazo fijo: interés simple devengado, tope al vencimiento y cobro como realizado', () => {
  const { s, add } = setup();
  const dep = { tna: 36.5, days: 30, start: '2026-01-01' };
  assert.equal(depositMaturity(dep), '2026-01-31');
  close(depositFactor(dep, '2026-01-11'), 1.01);          // 10 días al 36,5% = 1%
  close(depositFactor(dep, '2026-03-01'), 1.03);          // después del vencimiento no sigue devengando
  close(depositFactor(dep, '2025-12-31'), 1);             // antes de empezar
  const fx = { mep: 1000, ccl: 1000 };
  const key = add('PF', 'X1', { deposit: dep, quoteCcy: 'ARS', name: 'Galicia' });
  s.txs.push(tx({ pid: 'p1', kind: 'BUY', key, date: '2026-01-01', qty: 1_000_000, price: 1, ccy: 'ARS', fx }));
  const { positions } = runLedger(s, {});
  const [row] = valuePositions(s, positions, {}, fx, '2026-01-11');
  close(row.value.ARS, 1_010_000);
  close(row.pnl.ARS, 10_000);
  const [m] = depositMaturities(s, positions);
  assert.equal(m.date, '2026-01-31');
  close(m.amount, 1_030_000);
  // cobro al vencimiento: venta del capital a 1,03
  s.txs.push(tx({ pid: 'p1', kind: 'SELL', key, date: '2026-01-31', qty: 1_000_000, price: 1.03, ccy: 'ARS', fx }));
  const after = runLedger(s, {}).positions.get('p1|' + key);
  close(after.qty, 0);
  close(after.realized.ARS, 30_000);
});

test('caución: el arancel reduce la ganancia realizada', () => {
  const { s, add } = setup();
  const dep = { tna: 29.2, days: 7, start: '2026-02-02' };
  const fx = { mep: 1000, ccl: 1000 };
  const key = add('CAUCION', 'C1', { deposit: dep, quoteCcy: 'ARS' });
  s.txs.push(tx({ pid: 'p1', kind: 'BUY', key, date: '2026-02-02', qty: 365_000, price: 1, fee: 100, ccy: 'ARS', fx }));
  s.txs.push(tx({ pid: 'p1', kind: 'SELL', key, date: depositMaturity(dep), qty: 365_000, price: depositFactor(dep, depositMaturity(dep)), ccy: 'ARS', fx }));
  const p = runLedger(s, {}).positions.get('p1|' + key);
  close(p.realized.ARS, 365_000 * 0.292 * 7 / 365 - 100, 1e-4); // 2044 - 100
});

test('cifrado con PIN: ida y vuelta, PIN incorrecto y sobre sin texto plano', async () => {
  const { newSession, encryptText, decryptEnvelope, isEnvelope } = await import('../src/core/crypto.js');
  const sess = await newSession('1234', 1000); // pocas iteraciones: sólo para el test
  const text = JSON.stringify({ txs: [{ key: 'CEDEAR:AAPL', qty: 100 }], big: 'x'.repeat(200000) });
  const env = await encryptText(text, sess);
  assert.ok(isEnvelope(env));
  assert.ok(!JSON.stringify(env).includes('CEDEAR:AAPL')); // con ':' no puede salir por azar en base64
  const r = await decryptEnvelope(env, '1234');
  assert.equal(r.text, text);
  await assert.rejects(() => decryptEnvelope(env, '1235'), /PIN incorrecto/);
  const env2 = await encryptText(text, sess);
  assert.notEqual(env2.iv, env.iv); // IV nuevo en cada guardado
});

test('clase de cripto: Bitcoin, stablecoin o altcoin', () => {
  assert.equal(cryptoClass({ symbol: 'BTC' }), 'BTC');
  assert.equal(cryptoClass({ symbol: 'usdt' }), 'STABLE');
  assert.equal(cryptoClass({ symbol: 'DAI' }), 'STABLE');
  assert.equal(cryptoClass({ symbol: 'ETH' }), 'ALT');
  assert.equal(cryptoClass({ symbol: 'SOL' }), 'ALT');
});

test('opción vencida abierta: queda pendiente desde el día siguiente y el ejercicio va al strike', () => {
  const { s, add } = setup();
  const mk = (right) => add('OPTION', 'KO', { option: { underlying: 'KO', right, strike: 90, expiry: '2025-06-20', multiplier: 100 } });
  const put = mk('P'), call = mk('C');
  const fx = { mep: 1000, ccl: 1000 };
  s.txs.push(tx({ pid: 'p2', date: '2025-05-01', kind: 'SELL', key: put, qty: 2, price: 5, ccy: 'CCL', fee: 0, fx }));
  s.txs.push(tx({ pid: 'p2', date: '2025-05-01', kind: 'BUY', key: call, qty: 1, price: 3, ccy: 'CCL', fee: 0, fx }));
  let L = runLedger(s, {});
  assert.equal(expiredOptions(s, L.positions, '2025-06-20').length, 0); // el día del vencimiento todavía se puede cerrar
  assert.equal(expiredOptions(s, L.positions, '2025-06-21').length, 2);
  // put lanzado ITM -> asignación: compra 200 acciones a 90; call comprado ITM -> ejercicio: compra 100 a 90
  const tr = (k) => exerciseTrade(L.positions.get('p2|' + k), s.instruments[k]);
  assert.deepEqual(tr(put), { kind: 'BUY', symbol: 'KO', qty: 200, price: 90, date: '2025-06-20' });
  assert.equal(tr(call).kind, 'BUY');
  L.positions.get('p2|' + put).qty = 2; // put comprado -> venta
  assert.equal(tr(put).kind, 'SELL');
  L.positions.get('p2|' + call).qty = -1; // call lanzado -> venta
  assert.equal(tr(call).kind, 'SELL');
  // cerrar el put lanzado sin ejercer: la prima queda como ganancia y deja de estar pendiente
  s.txs.push(tx({ pid: 'p2', date: '2025-06-20', kind: 'EXPIRE', key: put, qty: 0, price: 0, ccy: 'CCL', fx }));
  L = runLedger(s, {});
  close(L.positions.get('p2|' + put).realized.CCL, 1000);
  assert.deepEqual(expiredOptions(s, L.positions, '2025-06-21').map((e) => e.inst.key), [call]);
});

test('efectivo: saldo inicial más ingresos menos egresos', () => {
  const s = emptyState();
  s.cash.push({ id: 'c1', pid: 'p1', label: 'Caja fuerte', ccy: 'MEP', amount: 1000, date: '2026-01-01' });
  s.cash.push({ id: 'c2', pid: 'p2', label: 'Banco', ccy: 'ARS', amount: 0, date: '2026-01-01' });
  s.cashMoves.push({ id: 'm1', cashId: 'c1', kind: 'IN', sub: 'SALARY', date: '2026-02-01', amount: 500 });
  s.cashMoves.push({ id: 'm2', cashId: 'c1', kind: 'OUT', sub: 'EXPENSE', date: '2026-02-05', amount: 200 });
  s.cashMoves.push({ id: 'm3', cashId: 'c2', kind: 'IN', sub: 'SALARY', date: '2026-02-01', amount: 2000000 });
  assert.equal(cashBalance(s, s.cash[0]), 1300);
  const v = valueCash(s, new Set(['p1']), { mep: 1000, ccl: 1100 });
  assert.equal(v.length, 1);
  assert.equal(v[0].balance, 1300);
  close(v[0].value.ARS, 1300000);
  close(valueCash(s, null, { mep: 1000, ccl: 1100 })[1].value.MEP, 2000);
});

test('efectivo: compras descuentan, ventas y cobros suman (sólo operaciones ligadas a la cuenta)', () => {
  const { s, add } = setup();
  const k = add('STOCK_US', 'KO');
  const b = add('BOND', 'AL30');
  assert.equal(cashAccountFor(s, 'p2', 'CCL'), undefined); // no crea cuentas
  const acc = { id: 'c-usd', pid: 'p2', ccy: 'CCL', amount: 10000 };
  s.cash.push(acc);
  const cid = cashAccountFor(s, 'p2', 'MEP'); // otra moneda de la misma familia (dólares)
  assert.equal(cid, 'c-usd');
  s.txs.push(tx({ pid: 'p2', date: '2026-02-01', kind: 'BUY', key: k, qty: 10, price: 60, ccy: 'CCL', fee: 1, cashId: cid }));
  s.txs.push(tx({ pid: 'p2', date: '2026-03-01', kind: 'SELL', key: k, qty: 4, price: 70, ccy: 'CCL', fee: 1, cashId: cid }));
  s.txs.push(tx({ pid: 'p2', date: '2026-03-15', kind: 'INCOME', sub: 'DIV', key: k, amount: 3, ccy: 'CCL', cashId: cid }));
  s.txs.push(tx({ pid: 'p2', date: '2026-04-01', kind: 'BUY', key: b, qty: 1000, price: 50, ccy: 'CCL', fee: 0, cashId: cid })); // cada 100 VN
  s.txs.push(tx({ pid: 'p2', date: '2026-04-02', kind: 'BUY', key: k, qty: 1, price: 60, ccy: 'CCL', fee: 0 })); // sin cuenta: no mueve
  s.txs.push(tx({ pid: 'p2', date: '2026-01-01', kind: 'BUY', key: k, qty: 5, price: 40, ccy: 'CCL', fee: 0, initial: true, cashId: cid })); // carga inicial: no mueve
  close(cashBalance(s, acc), 10000 - 601 + 279 + 3 - 500);
  assert.equal(runLedger(s, {}).positions.get('p2|' + k).qty, 12); // pero sí suma a la tenencia
});

test('efectivo en USD billete y EUR: billete según configuración, euro cruzado al blue', () => {
  const raw = { mep: 1600, ccl: 1700, oficial: 1500, blue: 1800, eur: 1650 };
  let fx = cashFx(raw, { cashUsd: 'blue' });
  close(conv(100, 'USDB', fx).ARS, 180000);
  close(conv(100, 'EUR', fx).ARS, 100 * (1650 / 1500) * 1800); // 198.000
  close(conv(100, 'EUR', fx).MEP, 198000 / 1600);
  close(conv(100, 'USDB', cashFx(raw, { cashUsd: 'oficial' })).ARS, 150000);
  close(conv(100, 'USDB', cashFx(raw, { cashUsd: 'mep' })).MEP, 100);
  // sin cotización del euro no hay valor (no suma a los totales)
  assert.ok(Number.isNaN(conv(100, 'EUR', cashFx({ mep: 1600, ccl: 1700 }, {})).ARS));
  const s = emptyState();
  s.cash.push({ id: 'c1', pid: 'p1', label: 'Euros', ccy: 'EUR', amount: 100 }, { id: 'c2', pid: 'p1', label: 'Pesos', ccy: 'ARS', amount: 1000 });
  const v = valueCash(s, null, cashFx({ mep: 1600, ccl: 1700 }, {}));
  assert.deepEqual(v.map((x) => x.missing), [true, false]);
});

test('monedas de una cartera: elegidas, deducidas de las cuentas y lo que habilitan', () => {
  const s = emptyState();
  const ar = { id: 'a', kind: 'broker', country: 'AR', usd: 'MEP' };
  const caja = { id: 'c', kind: 'custody', country: 'AR', usd: 'MEP', ccys: ['USDB', 'CRYPTO'] };
  const ext = { id: 'e', kind: 'broker', country: 'EXT', usd: 'CCL', ccys: ['CCL'] };
  s.portfolios.push(ar, caja, ext);
  assert.deepEqual(pfCcys(s, ar), ['ARS', 'MEP', 'CCL']); // cartera vieja: las sugeridas
  assert.deepEqual(pfTradeCcys(s, caja), ['MEP']); // dólares billete: se opera en el dólar de la cartera
  assert.deepEqual(pfTypes(s, caja), ['CRYPTO', 'GOLD', 'OTHER']);
  assert.ok(!pfTypes(s, ar).includes('CRYPTO'));
  assert.deepEqual(pfTypes(s, ext), ['STOCK_US', 'GOLD', 'OPTION', 'OTHER']);
  assert.deepEqual(pfTradeCcys(s, ext), ['CCL']);
});

test('AL30D y AL30C son la misma especie que AL30; YPFD no se recorta', () => {
  market.arRaw = {
    AL30: { list: 'arg_bonds', c: 84000 }, AL30D: { list: 'arg_bonds', c: 50.8 }, AL30C: { list: 'arg_bonds', c: 48 },
    YPFD: { list: 'arg_stocks', c: 5685 }, YPFDD: { list: 'arg_stocks', c: 3.4 },
  };
  market.ts = '2026-12-13T00:00:00Z';
  assert.equal(arBase('AL30D'), 'AL30');
  assert.equal(arBase('AL30C'), 'AL30');
  assert.equal(arBase('YPFD'), 'YPFD');
  assert.equal(arBase('YPFDD'), 'YPFD');
  const s = emptyState();
  s.portfolios.push({ id: 'p1', name: 'PPI', usd: 'MEP' });
  s.instruments['BOND:AL30D'] = { key: 'BOND:AL30D', type: 'BOND', symbol: 'AL30D', basis: 100 };
  s.instruments['BOND:AL30'] = { key: 'BOND:AL30', type: 'BOND', symbol: 'AL30', basis: 100 };
  s.quotes.prices['BOND:AL30D'] = { price: 50.8, ccy: 'MEP' };
  const fx = { mep: 1665, ccl: 1761 };
  s.txs.push({ id: 'a', pid: 'p1', kind: 'BUY', key: 'BOND:AL30D', date: '2026-12-13', qty: 1936, price: 51.38, ccy: 'MEP', fee: 0, fx });
  s.txs.push({ id: 'b', pid: 'p1', kind: 'SELL', key: 'BOND:AL30', date: '2026-12-13', qty: 1936, price: 83965, ccy: 'ARS', fee: 0, fx });
  assert.equal(mergeArTwins(s), true);
  assert.ok(!s.instruments['BOND:AL30D'] && !s.quotes.prices['BOND:AL30D']);
  assert.ok(s.txs.every((t) => t.key === 'BOND:AL30'));
  assert.equal(s.txs[0].ccy, 'MEP');
  assert.equal(runLedger(s).positions.get('p1|BOND:AL30').qty, 0);
  market.arRaw = {}; market.ts = null;
});

test('gastos del cobro: se cargan aparte, en su moneda, y restan del cobro y del efectivo', () => {
  const { s, add } = setup();
  const v = add('CEDEAR', 'V');
  const usd = { id: 'c-ccl', pid: 'p1', ccy: 'CCL', amount: 0 }, ars = { id: 'c-ars', pid: 'p1', ccy: 'ARS', amount: 1000 };
  s.cash.push(usd, ars);
  const fx = { mep: 1600, ccl: 1700 };
  s.txs.push(tx({ pid: 'p1', date: '2026-01-01', kind: 'BUY', key: v, qty: 100, price: 1000, ccy: 'ARS', fx, initial: true }));
  s.txs.push(tx({ pid: 'p1', date: '2026-12-01', kind: 'INCOME', sub: 'INTEREST', key: v, amount: 42.5, ccy: 'CCL', fx, cashId: usd.id }));
  s.txs.push(tx({ pid: 'p1', date: '2026-12-01', kind: 'INCOME', sub: 'FEE', key: v, amount: 246.18, ccy: 'ARS', fx, cashId: ars.id }));
  close(cashBalance(s, usd), 42.5);
  close(cashBalance(s, ars), 1000 - 246.18);
  close(runLedger(s, {}).positions.get('p1|' + v).income.ARS, 42.5 * 1700 - 246.18);
});

test('recordatorio de respaldo: sin datos no; sin respaldo sí; vence a los 30 días o al posponer', async () => {
  const { backupDue, addDays, daysBetween } = await import('../src/core/model.js');
  const { s } = setup();
  assert.equal(backupDue(s, '2026-12-19'), false);
  s.txs.push(tx({ pid: 'p1', date: '2026-01-01', kind: 'BUY', key: 'x', qty: 1, price: 1, ccy: 'ARS' }));
  assert.equal(backupDue(s, '2026-12-19'), true);
  s.settings.backupDue = addDays('2026-12-19', 30);
  assert.equal(s.settings.backupDue, '2027-01-18');
  assert.equal(backupDue(s, '2027-01-17'), false);
  assert.equal(backupDue(s, '2027-01-18'), true);
  assert.equal(daysBetween('2026-11-19', '2026-12-19'), 30);
});

test('acción de EE.UU. que no trae Data912: Finnhub con clave; si no, aproximada por su CEDEAR con margen', async () => {
  const { fetchQuotes, fromCedear, cedearSpread } = await import('../src/core/quotes.js');
  const { s, add } = setup();
  const gld = add('STOCK_US', 'GLD');
  const vt = add('STOCK_US', 'VT');
  const aapl = add('STOCK_US', 'AAPL');
  s.settings.sources = { ...s.settings.sources, fx: false, crypto: false, gold: false, fxHist: false };
  s.quotes.fx = { mep: 1700, ccl: 1750 };
  const ced = [{ symbol: 'GLD', c: 11690, v: 1, pct_change: -1 }, { symbol: 'AAPL', c: 29750, v: 1 }];
  const lists = { arg_cedears: ced, usa_stocks: [{ symbol: 'AAPL', c: 340 }] };
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.host === 'finnhub.io') {
      if (u.searchParams.get('token') !== 'k') return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, json: async () => (u.searchParams.get('symbol') === 'VT' ? { c: 140.5, dp: 0.4, t: 0 } : { c: 0 }) };
    }
    return { ok: true, json: async () => lists[u.pathname.split('/').pop()] || [] };
  };
  try {
    // sin clave: no se llama a Finnhub; GLD sale del CEDEAR (ratio 50), VT queda sin precio
    let r = await fetchQuotes(s);
    assert.ok(!calls.some((u) => u.includes('finnhub')));
    close(r.prices[gld].price, (11690 * 50) / 1750);
    assert.equal(r.prices[gld].src, 'CEDEAR ÷ CCL');
    assert.equal(r.prices[gld].approx, 1); // un solo CEDEAR para comparar: margen por defecto
    assert.equal(r.prices[vt], undefined);
    assert.equal(r.prices[aapl].src, 'Data912');
    // con clave: VT de Finnhub; GLD (Finnhub no lo da en este caso) sigue aproximado; AAPL no se pide
    s.settings.finnhubKey = 'k';
    r = await fetchQuotes(s);
    assert.equal(r.prices[vt].price, 140.5);
    assert.equal(r.prices[vt].src, 'Finnhub');
    assert.equal(r.prices[vt].approx, undefined);
    assert.equal(r.prices[gld].src, 'CEDEAR ÷ CCL');
    assert.ok(!calls.some((u) => u.includes('finnhub') && u.includes('AAPL')));
    // clave inválida: lo avisa
    s.settings.finnhubKey = 'mala';
    r = await fetchQuotes(s);
    assert.equal(r.log.find((l) => l.src === 'Finnhub').err, 'clave inválida');
  } finally {
    globalThis.fetch = realFetch;
  }
  // margen: percentil 90 de lo que se apartan los CEDEARs que cotizan en los dos mercados
  market.arRaw = {}; market.us = {};
  const ratios = { AAPL: 20, MSFT: 30, KO: 5, JPM: 15, V: 18, PG: 15 };
  const off = [0.1, -0.2, 0.3, -0.4, 0.5, 2];
  Object.entries(ratios).forEach(([sym, ratio], i) => {
    market.us[sym] = 100;
    market.arRaw[sym] = { symbol: sym, c: (100 * (1 + off[i] / 100) * 1000) / ratio, v: 1, list: 'arg_cedears' };
  });
  close(fromCedear('AAPL', 1000, 20).price, 100.1);
  assert.equal(cedearSpread(1000), 0.5);
  market.arRaw = {}; market.us = {}; market.ar = {}; market.ts = null;
});

test('última actividad de una cartera: operaciones, movimientos y saldos', async () => {
  const { lastActivity } = await import('../src/core/model.js');
  const { s } = setup();
  assert.equal(lastActivity(s, 'p1'), null);
  s.txs.push(tx({ pid: 'p1', date: '2026-03-01', kind: 'BUY', key: 'x', qty: 1, price: 1, ccy: 'ARS' }));
  s.cash.push({ id: 'c1', pid: 'p1', ccy: 'ARS', amount: 0, date: '2026-02-01' });
  s.cashMoves = [{ id: 'm1', cashId: 'c1', kind: 'IN', amount: 1, date: '2026-05-10' }];
  s.txs.push(tx({ pid: 'p2', date: '2026-09-01', kind: 'BUY', key: 'x', qty: 1, price: 1, ccy: 'ARS' }));
  assert.equal(lastActivity(s, 'p1'), '2026-05-10');
});

test('resto de redondeo: la última venta lo cierra sin otro movimiento, y una tenencia de verdad no se descarta', () => {
  const { s, add } = setup();
  const k = add('OTHER', 'FONDO');
  const fx = { mep: 1000, ccl: 1000 };
  s.txs.push(tx({ pid: 'p1', date: '2026-07-31', kind: 'BUY', key: k, qty: 1000.003, price: 1, ccy: 'MEP', fx }));
  assert.equal(leftover(s, 'p1', k), null); // todavía sin vender
  const sell = tx({ pid: 'p1', date: '2026-09-04', kind: 'SELL', key: k, qty: 1000, price: 1.1, ccy: 'MEP', fx });
  s.txs.push(sell);
  const r = leftover(s, 'p1', k);
  close(r.qty, 0.003);
  assert.equal(r.tx, sell);
  sell.closes = true;
  let pos = runLedger(s).positions.get('p1|' + k);
  assert.deepEqual([pos.qty, pos.basis.MEP], [0, 0]);
  close(pos.realized.MEP, 1100 - 1000.003); // el costo del resto también sale
  assert.equal(leftover(s, 'p1', k), null);
  s.txs.unshift(tx({ pid: 'p1', date: '2026-07-01', kind: 'BUY', key: k, qty: 50, price: 1, ccy: 'MEP', fx }));
  close(runLedger(s).positions.get('p1|' + k).qty, 50.003);
  // vender casi todo de algo valioso no es un resto
  const btc = add('CRYPTO', 'BTC');
  s.txs.push(tx({ pid: 'p1', date: '2026-07-01', kind: 'BUY', key: btc, qty: 1, price: 1, ccy: 'MEP', fx }), tx({ pid: 'p1', date: '2026-07-02', kind: 'SELL', key: btc, qty: 0.995, price: 1, ccy: 'MEP', fx }));
  assert.equal(leftover(s, 'p1', btc), null);
});
