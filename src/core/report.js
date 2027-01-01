// Reporte anual: compras, ventas, cobros, altas/bajas y tenencia al 31/12
// con ganancia realizada (en el año) y no realizada (al cierre).
import { today, cashBalance } from './model.js';
import { runLedger } from './ledger.js';
import { valuePositions, sumBy } from './valuation.js';
import { add, conv, ZERO, cashFx } from './fx.js';

// Precios y TC al cierre del año: 1) cargados a mano para ese año,
// 2) la foto guardada más cercana <= 31/12, 3) cotización actual (aviso).
export function yearEndBasis(state, year, current) {
  const end = `${year}-12-31`;
  const manual = state.yearEnd?.[year];
  const dates = Object.keys(state.snapshots || {}).filter((d) => d <= end).sort();
  const snap = dates.length ? state.snapshots[dates[dates.length - 1]] : null;
  const base = snap
    ? { source: 'snapshot', date: dates[dates.length - 1], fx: snap.fx, prices: { ...snap.prices }, cash: snap.cash || null }
    : { source: 'current', date: null, fx: current.fx, prices: { ...current.prices }, cash: null };
  if (manual) {
    if (manual.fx?.mep && manual.fx?.ccl) base.fx = manual.fx;
    Object.assign(base.prices, manual.prices || {});
    base.source = snap ? 'snapshot+manual' : 'manual';
  }
  return base;
}

export function buildReport(state, year, pids, current) {
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  const prevEnd = `${year - 1}-12-31`;
  const fxFallback = current.fx;
  const basis = yearEndBasis(state, year, current);

  const endL = runLedger(state, { pids, to: end, fxFallback });
  const prevL = runLedger(state, { pids, to: prevEnd, fxFallback });
  const inYear = endL.events.filter((e) => e.tx.date >= start);

  const buys = inYear.filter((e) => e.kind === 'BUY');
  const sells = inYear.filter((e) => e.kind === 'SELL' || e.kind === 'EXPIRE');
  const income = inYear.filter((e) => e.kind === 'INCOME');

  const holdings = valuePositions(state, endL.positions, basis.prices, basis.fx, end < today() ? end : today());
  const heldAt = (L) => new Set([...L.positions.values()].filter((p) => Math.abs(p.qty) > 1e-9).map((p) => p.key));
  const prevKeys = heldAt(prevL);
  const endKeys = heldAt(endL);
  const altas = [...endKeys].filter((k) => !prevKeys.has(k));
  const bajas = [...prevKeys].filter((k) => !endKeys.has(k));

  const sum = (list, f) => list.reduce((a, e) => (e[f] ? add(a, e[f]) : a), { ...ZERO });
  const realized = sum(sells.concat(buys), 'realized'); // una compra puede cerrar un corto
  const incomeTotal = sum(income.filter((e) => e.tx.sub !== 'AMORT'), 'cash');
  const amortTotal = sum(income.filter((e) => e.tx.sub === 'AMORT'), 'cash');
  const fees = sum(inYear, 'fee');
  const value = sumBy(holdings, 'value');
  const cost = holdings.reduce((a, r) => (r.pos.noCost.length ? a : add(a, r.pos.basis)), { ...ZERO });
  const unrealized = sumBy(holdings, 'pnl');
  const missing = holdings.filter((r) => !r.value);
  const noCost = holdings.filter((r) => r.pos.noCost.length);

  const cashItems = (basis.cash || state.cash.map((c) => ({ ...c, amount: cashBalance(state, c) }))).filter((c) => !pids || pids.has(c.pid));
  const cfx = cashFx(basis.fx, state.settings);
  const cash = cashItems.reduce((a, c) => {
    const v = conv(c.amount, c.ccy, cfx);
    return Number.isFinite(v.ARS) || !cfx ? add(a, v) : a;
  }, { ...ZERO });

  return {
    year, basis, buys, sells, income, holdings, altas, bajas, missing, noCost,
    cashItems, cashFromSnapshot: !!basis.cash,
    totals: { realized, income: incomeTotal, amort: amortTotal, fees, value, cost, unrealized, cash, total: add(value, cash) },
  };
}
