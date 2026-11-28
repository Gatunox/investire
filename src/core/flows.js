// Agenda de cobros: dividendos, cupones de ONs/bonos, amortizaciones y
// vencimientos de letras, más los vencimientos de opciones abiertas.
import { runLedger } from './ledger.js';
import { TYPES, isDeposit, depositFactor, depositMaturity, today } from './model.js';
import { cedearRatio } from './valuation.js';

// Cuánto se cobra por unidad que se tiene.
// perUnit se carga como lo publica el emisor:
//   bonos/ONs/letras: por cada 100 VN
//   CEDEARs: por CEDEAR, o por acción subyacente si perShare (se divide por el ratio)
export function perHeldUnit(flow, inst) {
  const p = Number(flow.perUnit) || 0;
  const basis = inst.basis || TYPES[inst.type]?.basis || 1;
  if (inst.type === 'CEDEAR' && flow.perShare) {
    const r = cedearRatio(inst);
    return r ? p / r : 0;
  }
  return p / basis;
}

// Para cada cobro, las tenencias por cartera a la fecha del cobro y el importe esperado
export function expandFlows(state, pids) {
  const out = [];
  for (const f of state.flows) {
    const inst = state.instruments[f.key];
    if (!inst) continue;
    const { positions } = runLedger(state, { pids, to: f.date });
    const parts = [];
    for (const pos of positions.values()) {
      if (pos.key !== f.key || pos.qty <= 1e-9) continue;
      parts.push({ pid: pos.pid, qty: pos.qty, amount: pos.qty * perHeldUnit(f, inst) });
    }
    out.push({ flow: f, inst, parts, amount: parts.reduce((a, p) => a + p.amount, 0) });
  }
  return out.sort((a, b) => (a.flow.date < b.flow.date ? -1 : 1));
}

// Plazos fijos y cauciones abiertos, con el importe a cobrar al vencimiento
export function depositMaturities(state, positions) {
  const out = [];
  for (const pos of positions.values()) {
    const inst = state.instruments[pos.key];
    if (!isDeposit(inst) || !inst.deposit || pos.qty < 1e-9) continue;
    const factor = depositFactor(inst.deposit, depositMaturity(inst.deposit));
    out.push({ pos, inst, date: depositMaturity(inst.deposit), factor, amount: pos.qty * factor, ccy: inst.quoteCcy || 'ARS' });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function optionExpiries(state, positions) {
  const out = [];
  for (const pos of positions.values()) {
    const inst = state.instruments[pos.key];
    if (inst?.type !== 'OPTION' || Math.abs(pos.qty) < 1e-9) continue;
    out.push({ pos, inst, date: inst.option.expiry });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

// Opciones que siguen abiertas después de su vencimiento: hay que preguntar cómo terminaron.
// El día del vencimiento todavía se pueden cerrar, así que cuentan desde el día siguiente.
export function expiredOptions(state, positions, asOf = today()) {
  return optionExpiries(state, positions).filter((e) => e.date && e.date < asOf);
}

// Operación con el subyacente al ejercer o ser asignado, al strike:
//   call comprado / put lanzado  -> compra de acciones
//   put comprado / call lanzado  -> venta de acciones
export function exerciseTrade(pos, inst) {
  const o = inst.option;
  const long = pos.qty > 0;
  return {
    kind: long === (o.right === 'C') ? 'BUY' : 'SELL',
    symbol: o.underlying,
    qty: Math.abs(pos.qty) * (Number(o.multiplier) || 100),
    price: Number(o.strike),
    date: o.expiry,
  };
}
