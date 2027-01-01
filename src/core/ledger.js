// Libro de operaciones -> posiciones.
//
// Método de costo promedio, con posiciones con signo (cortos para opciones
// vendidas). El costo ("basis") de cada posición se lleva en las tres monedas
// a la vez, convertido con el tipo de cambio del día de cada operación: así la
// ganancia en dólares no se distorsiona por la devaluación del peso.
//
//   basis    = dinero neto puesto en la posición (negativo si se cobró prima)
//   realized = -(costo retirado + flujo de cierre)
//   unrealized = valor de mercado (con signo) - basis
//   noCost   = cargas iniciales sin precio de compra (price null): mientras haya, no se informa ganancia.
//              Si la cargó la app porque al archivo le faltan compras (auto), el promedio se le pide al
//              usuario aunque esas unidades ya se hayan vendido: la historia no está completa
// El promedio que escribió el usuario (avg: { price, date } en esa carga) reemplaza al calculado a esa fecha.
import { conv, add, sub, scale, neg, ZERO } from './fx.js';
import { unitFactor, incomeAmount } from './model.js';

export const TX_KINDS = {
  BUY: 'Compra',
  SELL: 'Venta',
  INCOME: 'Cobro',
  EXPIRE: 'Venció sin ejercer',
};

// Una opción ejercida o asignada se cierra igual que una vencida (a 0); cambia el nombre.
export const kindLabel = (t) => (t.kind === 'EXPIRE' && t.sub === 'EXERCISE' ? 'Ejercida / asignada' : t.initial ? 'Carga inicial' : TX_KINDS[t.kind]);

export function sortTxs(txs) {
  return txs
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.date < b.t.date ? -1 : a.t.date > b.t.date ? 1 : a.i - b.i))
    .map((x) => x.t);
}

const EPS = 1e-9;
const DUST = 0.01;

// Resto de redondeo después de vender todo: el broker informa las cuotapartes con menos decimales de los que usa.
// { qty, tx: la venta que debió cerrar la posición } o null. Con tx.closes, esa venta la cierra (ver runLedger).
export function leftover(state, pid, key) {
  const qty = runLedger(state, { pids: new Set([pid]) }).positions.get(`${pid}|${key}`)?.qty || 0;
  const tx = sortTxs(state.txs.filter((t) => t.pid === pid && t.key === key && t.kind !== 'INCOME')).at(-1);
  return qty > EPS && qty < DUST && tx.kind === 'SELL' && qty <= tx.qty * 1e-4 ? { qty, tx } : null;
}

// opts: { pids: Set|null, to: 'YYYY-MM-DD'|null, fxFallback: {mep,ccl} }
// Devuelve { positions: Map('pid|key' -> pos), events: [...] }
export function runLedger(state, opts = {}) {
  const { pids = null, to = null, fxFallback = null } = opts;
  const positions = new Map();
  const events = [];
  const ask = new Map(); // pos.id -> carga auto sin precio ni promedio
  const typed = state.txs.filter((t) => t.avg).map((t) => ({ ...t, kind: 'AVG', ...t.avg }));

  for (const tx of sortTxs([...state.txs, ...typed])) {
    if (pids && !pids.has(tx.pid)) continue;
    if (to && tx.date > to) continue;
    const inst = state.instruments[tx.key];
    if (!inst) continue;

    const id = `${tx.pid}|${tx.key}`;
    let pos = positions.get(id);
    if (!pos) {
      pos = { id, pid: tx.pid, key: tx.key, qty: 0, basis: { ...ZERO }, realized: { ...ZERO }, income: { ...ZERO }, fees: { ...ZERO }, noCost: [], firstDate: tx.date };
      positions.set(id, pos);
    }
    const fx = tx.fx && tx.fx.mep && tx.fx.ccl ? tx.fx : fxFallback;
    const approxFx = fx !== tx.fx;

    if (tx.kind === 'INCOME') {
      const cash = conv(incomeAmount(tx), tx.ccy, fx);
      if (tx.sub === 'AMORT') pos.basis = sub(pos.basis, cash); // devolución de capital
      else pos.income = add(pos.income, cash);
      events.push({ tx, inst, kind: 'INCOME', cash, approxFx });
      continue;
    }

    const uf = unitFactor(inst);
    if (tx.kind === 'AVG') {
      if (!(pos.qty > EPS)) continue;
      const target = tx.price * pos.qty * uf, now = pos.basis[tx.ccy];
      // conserva el TC de cada compra, si se conoce
      pos.basis = !pos.noCost.length && now > 0 ? scale(pos.basis, target / now) : conv(target, tx.ccy, fx);
      pos.noCost = [];
      continue;
    }
    let dq;
    let price = Number(tx.price) || 0;
    if (tx.kind === 'BUY') dq = Math.abs(tx.qty);
    else if (tx.kind === 'SELL') dq = -Math.abs(tx.qty);
    else if (tx.kind === 'EXPIRE') { dq = -pos.qty; price = 0; }
    else continue;
    if (Math.abs(dq) < EPS) continue;

    const fee = Number(tx.fee) || 0;
    const feeT = conv(fee, tx.ccy, fx);
    pos.fees = add(pos.fees, feeT);
    let realized = null;
    let rest = dq;

    // parte que cierra posición existente
    if (Math.abs(pos.qty) > EPS && Math.sign(dq) !== Math.sign(pos.qty)) {
      const closeQty = Math.sign(dq) * Math.min(Math.abs(dq), Math.abs(pos.qty));
      const share = Math.abs(closeQty) / Math.abs(dq);
      // el resto descartado sale con su costo; si después aparece una tenencia de verdad, no se descarta
      const whole = tx.closes && pos.qty + closeQty > 0 && pos.qty + closeQty < DUST;
      const removed = whole ? pos.basis : scale(pos.basis, Math.abs(closeQty) / Math.abs(pos.qty));
      const flow = conv(closeQty * price * uf + fee * share, tx.ccy, fx);
      realized = neg(add(removed, flow));
      pos.basis = sub(pos.basis, removed);
      pos.qty = whole ? 0 : pos.qty + closeQty;
      if (pos.noCost.length) realized = null;
      else pos.realized = add(pos.realized, realized);
      rest = dq - closeQty;
      if (Math.abs(pos.qty) < EPS) { pos.qty = 0; pos.basis = { ...ZERO }; pos.noCost = []; }
    }

    // parte que abre o aumenta
    if (Math.abs(rest) > EPS) {
      const share = Math.abs(rest) / Math.abs(dq);
      pos.basis = add(pos.basis, conv(rest * price * uf + fee * share, tx.ccy, fx));
      pos.qty += rest;
      if (tx.price === null) {
        pos.noCost.push(tx.id);
        if (tx.auto && !tx.avg) ask.set(id, tx.id);
      }
    }

    events.push({
      tx, inst, kind: tx.kind,
      gross: tx.price === null ? null : conv(Math.abs(dq) * price * uf, tx.ccy, fx),
      fee: feeT,
      realized,
      approxFx,
    });
  }
  for (const [id, txId] of ask) {
    const pos = positions.get(id);
    if (pos.qty > EPS && !pos.noCost.includes(txId)) pos.noCost.push(txId);
  }
  return { positions, events };
}

// Costo promedio por unidad en una moneda (por unidad de cotización: por 100 VN en bonos)
export function avgPrice(pos, inst, ccy) {
  if (!pos.qty) return 0;
  return pos.basis[ccy] / pos.qty / unitFactor(inst);
}
