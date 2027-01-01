// Valuación de posiciones y efectivo con las cotizaciones actuales (o de una
// foto histórica para el reporte anual).
import { conv, add, sub, ZERO, resolveCcy } from './fx.js';
import { quoteFactor, unitFactor, CEDEAR_RATIOS, isDeposit, depositFactor, depositMaturity, today, cashBalance } from './model.js';

// prices: { key: { price, ccy, pct?, ts?, src? } }   fx: { mep, ccl }
// asOf: fecha de valuación (plazos fijos y cauciones devengan hasta ese día)
export function valuePositions(state, positions, prices, fx, asOf = today()) {
  const rows = [];
  for (const pos of positions.values()) {
    if (Math.abs(pos.qty) < 1e-9) continue;
    const inst = state.instruments[pos.key];
    const pf = state.portfolios.find((p) => p.id === pos.pid);
    const q = isDeposit(inst) && inst.deposit
      ? { price: depositFactor(inst.deposit, asOf), ccy: inst.quoteCcy || 'ARS', src: asOf >= depositMaturity(inst.deposit) ? 'vencido' : 'devengado' }
      : prices[pos.key];
    let value = null, day = null;
    if (q && Number.isFinite(q.price)) {
      const ccy = resolveCcy(q.ccy, pf);
      value = conv(pos.qty * q.price * quoteFactor(inst), ccy, fx);
      if (Number.isFinite(q.pct) && q.pct !== 0) {
        const k = q.pct / (100 + q.pct);
        day = { ARS: value.ARS * k, MEP: value.MEP * k, CCL: value.CCL * k };
      }
    }
    const pnl = value && !pos.noCost.length ? sub(value, pos.basis) : null;
    rows.push({ pos, inst, pf, quote: q || null, value, pnl, day, pct: pnl ? pctOf(pnl, pos.basis) : null });
  }
  return rows;
}

function pctOf(pnl, basis) {
  const r = {};
  for (const c of ['ARS', 'MEP', 'CCL']) r[c] = basis[c] ? (pnl[c] / Math.abs(basis[c])) * 100 : null;
  return r;
}

export function valueCash(state, pids, fx) {
  return state.cash
    .filter((c) => !pids || pids.has(c.pid))
    .map((c) => {
      const balance = cashBalance(state, c);
      const value = conv(balance, c.ccy, fx);
      // con TC pero sin cotización de esa moneda (p. ej. euro sin actualizar): no suma a los totales
      return { item: c, balance, value, missing: !!fx && !Number.isFinite(value.ARS) };
    });
}

export function sumBy(rows, field) {
  return rows.reduce((acc, r) => (r[field] ? add(acc, r[field]) : acc), { ...ZERO });
}

// Agrupa filas de distintas carteras por instrumento (vista combinada)
export function mergeByInstrument(rows) {
  const m = new Map();
  for (const r of rows) {
    let g = m.get(r.inst.key);
    if (!g) {
      g = { inst: r.inst, quote: r.quote, qty: 0, basis: { ...ZERO }, value: { ...ZERO }, pnl: { ...ZERO }, day: { ...ZERO }, hasValue: true, noCost: [], pfs: [], rows: [] };
      m.set(r.inst.key, g);
    }
    g.qty += r.pos.qty;
    g.basis = add(g.basis, r.pos.basis);
    g.noCost = g.noCost.concat(r.pos.noCost);
    if (r.value) { g.value = add(g.value, r.value); g.pnl = g.pnl && r.pnl && add(g.pnl, r.pnl); } else g.hasValue = false;
    if (r.day) g.day = add(g.day, r.day);
    g.pfs.push(r.pf);
    g.rows.push(r);
  }
  for (const g of m.values()) g.pct = g.pnl && pctOf(g.pnl, g.basis);
  return [...m.values()];
}

export function avgIn(group, ccy) {
  return group.qty ? group.basis[ccy] / group.qty / unitFactor(group.inst) : 0;
}

// Ratio CEDEAR estimado con precios: precio subyacente USD / precio CEDEAR en CCL
export function estimateRatio(symbol, ar, us, fx) {
  const u = us?.[symbol];
  if (!u) return null;
  const c = ar?.[symbol + 'C'];
  let cedearUsd = c && c > 0 ? c : null;
  if (!cedearUsd && ar?.[symbol] && fx?.ccl) cedearUsd = ar[symbol] / fx.ccl;
  if (!cedearUsd) return null;
  return u / cedearUsd;
}

export function cedearRatio(inst) {
  return Number(inst.ratio) || CEDEAR_RATIOS[inst.symbol] || null;
}
