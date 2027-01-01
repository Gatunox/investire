// Importación de archivos de brokers: compara lo que trae el archivo con lo ya cargado en la
// cartera, lo aplica y permite deshacerlo. No sabe de formatos: recibe lo que leyó cada lector (ppi.js, balanz.js).
import { TYPES, CCYS, uid, instrumentKey, unitFactor, cashBalance, txCashAmount, daysBetween, addDays, today } from './model.js';
import { market, arBase } from './quotes.js';
import { runLedger, sortTxs, leftover } from './ledger.js';
import { calcFee, feeModes } from './fees.js';

const NEAR = 7;       // días de diferencia para sospechar que es el mismo movimiento
const EPS = 1e-6;
export const AR_TYPES = ['CEDEAR', 'STOCK_AR', 'BOND', 'ON', 'LETRA', 'OTHER'];
const LIST_TYPE = { arg_cedears: 'CEDEAR', arg_stocks: 'STOCK_AR', arg_bonds: 'BOND', arg_corp: 'ON', arg_notes: 'LETRA' };

// Mismo título aunque el ticker sea el de otra moneda de pago (YMCJD / YMCJO)
const stem = (s) => (/^[A-Z0-9]{4}[OCD]$/.test(s) ? s.slice(0, 4) : s);
const sameSym = (a, b) => a === b || arBase(a) === arBase(b) || stem(a) === stem(b);

// Instrumento que corresponde a un ticker del archivo: { key, type, symbol } (type null = no se sabe)
// type: el que eligió el usuario; hint: el que dice el archivo
export function resolveSym(state, pid, sym, { type = null, hint = null, name = '' } = {}) {
  const own = Object.values(state.instruments).filter((i) => AR_TYPES.includes(i.type) && sameSym(i.symbol, sym) && (!type || i.type === type));
  const inst = own.find((i) => state.txs.some((t) => t.pid === pid && t.key === i.key)) || own[0];
  if (inst) return { key: inst.key, type: inst.type, symbol: inst.symbol };
  const symbol = arBase(sym);
  const t = type || hint || (/^[ST]\d\d[A-Z]\d$/.test(sym) ? 'LETRA' : LIST_TYPE[market.arRaw[symbol]?.list])
    || (/^CEDEAR\b/i.test(name) ? 'CEDEAR' : /^ON\b/i.test(name) ? 'ON' : /^BONOS?\b/i.test(name) ? 'BOND' : /\bESCRIT\b/i.test(name) ? 'STOCK_AR' : null);
  return { key: t && instrumentKey(t, symbol), type: t, symbol };
}

// Importes y precios con un máximo de decimales (parsed.decimals), según se ven en la app (bonos: cada 100).
// Los fondos no: la cuotaparte vale poco y se compran fracciones.
const factorOf = (type) => unitFactor({ type, basis: TYPES[type].basis });
function roundTo(v, decimals, type) {
  const k = 10 ** decimals;
  return decimals && type !== 'OTHER' ? Math.round(v * k) / k : v;
}

// Lo que el archivo no trae: la comisión se estima con la de la cartera, y una caución sin vencer
// sólo tiene la colocación
function complete(state, pid, parsed, x) {
  if (x.op === 'CAUC') {
    x.open = x.end > today();
    x.cash = x.open ? -x.qty : x.back - x.qty;
  } else if (x.unit && parsed.fees) {
    // el importe ya tiene la comisión: es lo que no explica la cantidad por el precio
    const uf = x.inst.type ? factorOf(x.inst.type) : 1, abs = Math.abs(x.cash);
    x.unit = roundTo(x.unit / uf, parsed.decimals, x.inst.type) * uf;
    const fee = x.op === 'BUY' ? abs - x.qty * x.unit : x.qty * x.unit - abs;
    Object.assign(x, fee < 0 ? { unit: abs / x.qty, fee: 0 } : { fee: Math.round(fee * 1e6) / 1e6 });
  } else if (x.unit && !Number.isFinite(x.cash)) {
    const uf = x.inst.type ? factorOf(x.inst.type) : 1;
    x.unit = roundTo(x.unit / uf, parsed.decimals, x.inst.type) * uf;
    x.gross = x.qty * x.unit;
    const cfg = state.portfolios.find((p) => p.id === pid)?.fees;
    x.feeMode = (x.hint !== 'OTHER' && feeModes(cfg)[0]) || 'none';
    x.fee = calcFee(cfg, x.gross, x.qty, x.feeMode);
    x.cash = x.op === 'BUY' ? -(x.gross + x.fee) : x.gross - x.fee;
  }
  return x;
}

// ── comparación de movimientos ────────────────────────────────────────────
// Cada movimiento del archivo queda en un estado:
//   new       no está en la app
//   same      ya está cargado igual
//   conflict  hay uno parecido (match) que difiere en algo
//   review    no se entiende del todo (why): sólo se puede importar como movimiento de efectivo
//   before    anterior a la carga inicial (by) o al estado de cuenta (cut), que ya lo incluyen
//   type      falta saber qué tipo de activo es
// appOnly: lo que está en la app en ese período y no en el archivo.
export function planMoves(state, pid, parsed, types = {}) {
  const accs = new Map(state.cash.filter((c) => c.pid === pid).map((c) => [c.id, c]));
  const pool = [
    ...state.txs.filter((t) => t.pid === pid && state.instruments[t.key]).map((t) => {
      const inst = state.instruments[t.key];
      const cash = t.initial ? -t.qty * t.price * unitFactor(inst) : txCashAmount(state, t);
      return { list: 'txs', ref: t, sym: inst.symbol, type: inst.type, ccy: t.ccy, date: t.date, cash, gross: t.qty * t.price * unitFactor(inst) };
    }),
    ...state.cashMoves.filter((m) => accs.has(m.cashId)).map((m) => ({ list: 'cashMoves', ref: m, ccy: accs.get(m.cashId).ccy, date: m.date, cash: (m.kind === 'OUT' ? -1 : 1) * m.amount })),
  ];
  const items = parsed.items.map((x) => (x.sym ? { ...x, inst: resolveSym(state, pid, x.sym, { type: types[x.sym], hint: x.hint, name: parsed.names[x.sym] }) } : { ...x }))
    // una letra paga todo junto al vencer: su amortización la cierra
    .map((x) => (x.op === 'INC' && x.sub === 'AMORT' && x.inst.type === 'LETRA' ? { ...x, op: 'MAT' } : x))
    .map((x) => complete(state, pid, parsed, x));
  const sameQty = (a, b) => Math.abs(a - b) < (parsed.decimals ? 10 ** -parsed.decimals : EPS);

  const related = (x, p) => {
    const near = Math.abs(daysBetween(x.date, p.date)) <= NEAR;
    if (!near) return false;
    const t = p.ref;
    if (x.op === 'CASH') return p.list === 'cashMoves' && p.ccy === x.ccy && Math.abs((x.unsigned ? -Math.abs(p.cash) : p.cash) - x.cash) < 0.005;
    // un vencimiento sin la tenencia cargada entró sólo como efectivo
    if (x.op === 'MAT' && p.list === 'cashMoves') return p.ccy === x.ccy && Math.abs(p.cash - x.cash) < 0.005;
    if (p.list !== 'txs') return false;
    if (x.op === 'CAUC') return p.type === 'CAUCION' && t.kind === 'BUY' && Math.abs(t.qty - x.qty) < 0.005;
    if (!sameSym(p.sym, x.sym)) return false;
    if (x.op === 'MAT') return t.kind === 'SELL' || (t.kind === 'INCOME' && ['MATURITY', 'AMORT'].includes(t.sub));
    if (x.op === 'INC') return t.kind === 'INCOME' && (t.sub === 'FEE') === (x.sub === 'FEE') && (p.ccy === x.ccy || Math.abs(p.cash - x.cash) < 0.005);
    return t.kind === x.op && (sameQty(t.qty, x.qty) || p.date === x.date);
  };
  const exact = (x, p) => {
    if (p.date !== x.date || p.ccy !== x.ccy || !related(x, p)) return false;
    if (x.op === 'CAUC') return true;
    if (x.qty && x.op !== 'MAT' && !sameQty(p.ref.qty, x.qty)) return false;
    if (x.unsigned) return true;
    // sin la comisión en el archivo se compara lo operado
    if (x.feeMode) return Math.abs(p.gross - x.gross) <= Math.max(0.05, x.gross * 1e-4);
    return Math.abs(p.cash - x.cash) <= Math.max(0.05, Math.abs(x.cash) * 1e-4) && (x.op !== 'INC' || Math.abs(p.cash - x.cash) < 0.005);
  };
  const used = new Set();
  for (const x of items) {
    const p = pool.find((q) => !used.has(q) && exact(x, q));
    if (!p) continue;
    used.add(p);
    x.match = p;
    // una caución que se importó sin vencer: ahora falta sólo el cobro
    x.close = x.op === 'CAUC' && !x.open && !state.txs.some((t) => t.key === p.ref.key && t.kind === 'SELL');
    x.status = x.close ? 'new' : 'same';
    if (x.close) Object.assign(x, { cash: x.back, desc: `Vencimiento · ${x.desc}` });
  }
  // parecidos: primero los más cercanos en fecha
  const pairs = items.filter((x) => !x.status).flatMap((x) => pool.filter((p) => !used.has(p) && related(x, p))
    .map((p) => ({ x, p, d: Math.abs(daysBetween(x.date, p.date)) + (p.ref.qty && x.qty && !sameQty(p.ref.qty, x.qty) ? 100 : 0) + (p.ccy !== x.ccy ? 50 : 0) })))
    .sort((a, b) => a.d - b.d);
  for (const { x, p } of pairs) {
    if (x.status || used.has(p)) continue;
    used.add(p);
    x.match = p;
    x.status = x.op === 'MAT' && p.list === 'cashMoves' ? 'same' : 'conflict';
  }
  const cut = state.portfolios.find((p) => p.id === pid)?.statementDate;
  const initial = (x) => sortTxs(state.txs).find((t) => t.pid === pid && t.initial && t.date >= x.date && sameSym(state.instruments[t.key]?.symbol || '', x.sym));
  for (const x of items) {
    if (x.status) continue;
    const by = ['BUY', 'SELL', 'MAT'].includes(x.op) ? initial(x) : null;
    // colocada antes del estado de cuenta y vencida después: ese capital no estaba en el saldo
    if (x.op === 'CAUC' && cut && x.date <= cut && x.end > cut) Object.assign(x, { status: 'new', initial: true });
    else if (by || (cut && x.date <= cut)) Object.assign(x, { status: 'before', by, cut });
    else if (x.why) x.status = 'review';
    else x.status = x.inst && !x.inst.type ? 'type' : 'new';
  }
  const dates = items.map((x) => x.date).sort();
  const appOnly = pool.filter((p) => !used.has(p) && !p.ref.initial && p.date >= dates[0] && p.date <= dates.at(-1)
    && !(p.type === 'CAUCION' && p.ref.kind === 'SELL'));
  return { items, appOnly };
}

// ── precio promedio de las cargas iniciales que no lo tienen ──────────────
// Las compras y ventas del archivo anteriores a la carga no suman cantidad, pero dicen cuánto se pagó.
// open = lo que ya había antes del archivo: tenencia − compras + ventas.
//   full      open = 0: están todas las compras, el promedio es exacto
//   partial   falta el costo de `open` unidades
//   mismatch  las operaciones no cierran con la tenencia (títulos transferidos, cambio de ratio…)
//   nofx      se pagó en otra moneda y no hay tipo de cambio de esa fecha
// Cuando no se puede calcular vale el promedio actual que escriba el usuario: given[id]
export function planCosts(state, pid, parsed, items, { fxOf = () => null, given = {} } = {}) {
  const from = items.map((x) => x.date).sort()[0];
  const eps = parsed.decimals ? 10 ** -parsed.decimals : EPS;
  const { positions } = runLedger(state, { pids: new Set([pid]) });
  return state.txs.filter((t) => t.pid === pid && t.initial && !t.auto && t.price === null && from <= t.date).map((t) => {
    const inst = state.instruments[t.key], uf = unitFactor(inst);
    const mine = items.filter((x) => x.status === 'before' && ((x.by === t && x.op !== 'MAT')
      || (x.op === 'INC' && x.sub === 'AMORT' && x.date <= t.date && x.inst.key === t.key)));
    const trades = mine.filter((x) => x.op !== 'INC');
    const open = t.qty - trades.reduce((a, x) => a + (x.op === 'BUY' ? x.qty : -x.qty), 0);
    const row = { id: t.id, inst, ccy: t.ccy, qty: t.qty, open: Math.abs(open) < eps ? 0 : open, from };
    const typed = given[t.id] > 0 ? { price: given[t.id], fx: t.fx } : {};
    if (open <= -eps) return { ...row, ...typed, status: 'mismatch' };
    if (row.open) return { ...row, ...typed, status: 'partial' };
    const rank = { BUY: 0, INC: 1, SELL: 2 };
    const base = (x) => ({ pid, key: t.key, date: x.date, ccy: x.ccy, fx: fxOf(x.date) });
    const txs = [...mine].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : rank[a.op] - rank[b.op]))
      .map((x) => (x.op === 'INC' ? { ...base(x), kind: 'INCOME', sub: 'AMORT', amount: Math.abs(x.cash) } : { ...base(x), kind: x.op, qty: x.qty, price: x.unit / uf, fee: x.fee }));
    let held = 0;
    for (const x of txs) {
      if (x.qty) held += x.kind === 'BUY' ? x.qty : -x.qty;
      if (held < -eps) return { ...row, ...typed, status: 'mismatch' };
    }
    const { basis, qty } = runLedger({ instruments: { [t.key]: inst }, txs }).positions.get(`${pid}|${t.key}`);
    const price = basis[t.ccy] / qty / uf;
    if (!(price > 0)) return { ...row, ...typed, status: Number.isFinite(price) ? 'mismatch' : 'nofx' };
    // el TC que reproduce el costo en las tres monedas, cada compra con el de su día
    const fx = basis.MEP > 0 && basis.CCL > 0 && basis.ARS > 0 ? { mep: basis.ARS / basis.MEP, ccl: basis.ARS / basis.CCL } : t.fx;
    return { ...row, status: 'full', price, fx };
    // de lo que ya se vendió entero no hay un promedio actual para pedir
  }).filter((r) => r.status === 'full' || positions.get(`${pid}|${r.inst.key}`).noCost.includes(r.id));
}

export function applyCosts(state, b, rows) {
  b.costs = [];
  for (const r of rows) {
    const t = state.txs.find((x) => x.id === r.id);
    if (!(r.price > 0) || t?.price !== null) continue;
    // el promedio escrito es el de hoy: incluye lo comprado después de la carga
    const price = r.status === 'full' ? r.price : openingPrice(state, t, r.price);
    if (!price) continue;
    b.costs.push({ id: t.id, fx: t.fx, set: price });
    Object.assign(t, { price, fx: r.fx });
  }
}

// Saldo que informa el broker a una fecha, por moneda (la CCL junta dos cuentas)
export function reportedBalances(parsed, to) {
  const out = {};
  for (const rows of parsed.balances) {
    const r = rows.find((x) => x.date <= to);
    if (r && Number.isFinite(r.saldo)) out[r.ccy] = Math.round(((out[r.ccy] || 0) + r.saldo) * 100) / 100;
  }
  return out;
}

// Señales de que los movimientos no empiezan desde el inicio de la cuenta, cuando la cartera no tiene nada
// anterior: { balances: saldo previo por moneda, syms: cobros de activos sin su compra } o null
export function historyGaps(state, pid, parsed, items) {
  const from = items.map((x) => x.date).sort()[0];
  const accs = new Set(state.cash.filter((c) => c.pid === pid).map((c) => c.id));
  if (state.txs.some((t) => t.pid === pid && (t.initial || t.date < from)) || state.cashMoves.some((m) => accs.has(m.cashId) && m.date < from)) return null;
  const balances = {};
  for (const rows of parsed.balances) {
    // el orden dentro del primer día no es seguro: alcanza con que alguna fila arranque de cero
    const first = rows.filter((r) => r.date === rows.at(-1).date && Number.isFinite(r.saldo));
    if (!first.length || first.some((r) => Math.abs(r.saldo - r.cash) < 0.005)) continue;
    const r = first.at(-1);
    balances[r.ccy] = (balances[r.ccy] || 0) + r.saldo - r.cash;
  }
  const syms = [...new Set(items.filter((x) => (x.op === 'INC' || x.op === 'MAT')
    && !items.some((y) => y.op === 'BUY' && y.date <= x.date && sameSym(y.sym, x.sym))).map((x) => x.inst.symbol))];
  return Object.keys(balances).length || syms.length ? { balances, syms } : null;
}

const account = (state, pid, ccy) => state.cash.find((c) => c.pid === pid && c.ccy === ccy);
// saldo de la app a una fecha, por moneda
export function appBalance(state, pid, ccy, to) {
  const c = account(state, pid, ccy);
  if (!c) return 0;
  return cashBalance({ ...state, txs: state.txs.filter((t) => t.date <= to), cashMoves: state.cashMoves.filter((m) => m.date <= to) }, c);
}

// Activos que quedarían vendidos en descubierto al cierre de algún día: [{ key, date, qty }], con la fecha
// en que empieza y el mayor faltante. loaded: ya tiene una carga inicial, así que no es tenencia previa
export function oversold(state, pid, keys) {
  const out = [];
  for (const key of keys) {
    const txs = sortTxs(state.txs.filter((t) => t.pid === pid && t.key === key && t.kind !== 'INCOME'));
    let held = 0, o = null;
    for (let i = 0; i < txs.length; i++) {
      held += (txs[i].kind === 'BUY' ? 1 : -1) * Math.abs(txs[i].qty);
      if (held < -EPS && txs[i + 1]?.date !== txs[i].date) o = { key, date: o?.date || txs[i].date, qty: Math.max(o?.qty || 0, -held), loaded: txs.some((t) => t.initial && !t.auto) };
    }
    if (o) out.push(o);
  }
  return out;
}

// ── aplicar y deshacer ────────────────────────────────────────────────────
function newBatch(state, pid, file, kind) {
  const b = { id: uid(), date: today(), pid, file, kind, n: 0, ids: [], replaced: [], cash: [], accs: [], insts: [] };
  state.imports.push(b);
  return b;
}
function useAccount(state, b, ccy, date) {
  let c = account(state, b.pid, ccy);
  if (!c) {
    c = { id: uid(), pid: b.pid, label: { ARS: 'Pesos', MEP: 'USD MEP', CCL: 'USD CCL' }[ccy], ccy, amount: 0, date };
    state.cash.push(c);
    b.accs.push(c.id);
    const pf = state.portfolios.find((p) => p.id === b.pid);
    if (pf.ccys && !pf.ccys.includes(ccy)) pf.ccys = [...pf.ccys, ccy];
  }
  return c;
}
function useInstrument(state, b, { key, type, symbol }, name, extra = {}) {
  if (!state.instruments[key]) {
    state.instruments[key] = { key, type, symbol, name: name || '', basis: TYPES[type].basis, ...extra };
    b.insts.push(key);
  }
  return state.instruments[key];
}
// hasta que lleguen las cotizaciones, el precio es el del archivo
function seedPrice(state, inst, price, ccy) {
  if (price > 0 && !state.quotes.prices[inst.key]) state.quotes.prices[inst.key] = { price, ccy, ts: new Date().toISOString(), src: 'manual' };
}
function adjustCash(state, b, ccy, delta, date) {
  const c = useAccount(state, b, ccy, date);
  c.amount = Math.round(((Number(c.amount) || 0) + delta) * 100) / 100;
  b.cash.push({ id: c.id, delta });
}

// chosen: [{ item, replace }] — replace: pisa el movimiento parecido que ya estaba.
// fxOf(fecha) → { mep, ccl } | null. Devuelve el lote, que queda en state.imports.
export function applyMoves(state, pid, parsed, chosen, { file = '', fxOf = () => null } = {}) {
  const b = newBatch(state, pid, file, 'moves');
  const rank = { BUY: 0, CAUC: 0, SELL: 2, MAT: 3 };
  const list = [...chosen].sort((x, y) => (x.item.date < y.item.date ? -1 : x.item.date > y.item.date ? 1 : (rank[x.item.op] ?? 1) - (rank[y.item.op] ?? 1)));
  for (const { item: x, replace } of list) {
    const acc = useAccount(state, b, x.ccy, x.date);
    const old = replace ? x.match : null;
    const put = (where, rec) => {
      if (old) {
        // conserva el id (y la nota): los cobros agendados siguen apuntando a la misma operación
        const i = state[where].findIndex((r) => r.id === old.ref.id);
        b.replaced.push({ list: where, rec: state[where][i] });
        state[where][i] = { ...rec, id: old.ref.id, note: old.ref.note || rec.note };
      } else {
        state[where].push({ id: uid(), ...rec });
        b.ids.push(state[where].at(-1).id);
      }
    };
    const move = (sub) => put('cashMoves', { cashId: acc.id, kind: x.cash < 0 ? 'OUT' : 'IN', sub, date: x.date, amount: Math.abs(x.cash), note: x.desc });
    const tx = (key, date, rest) => put('txs', { pid, key, date, ccy: x.ccy, fx: fxOf(date), note: '', cashId: acc.id, ...rest });
    b.n++;
    if (x.op === 'CASH') { move(x.sub); continue; }
    if (x.op === 'CAUC') {
      const collect = (key) => tx(key, x.end, { kind: 'SELL', qty: x.qty, price: x.back / x.qty, fee: 0, note: 'Vencimiento' });
      if (x.close) { collect(x.match.ref.key); continue; }
      const symbol = uid().toUpperCase();
      const key = instrumentKey('CAUCION', symbol);
      const tna = Math.round((x.back / x.qty - 1) * 365 / x.days * 1e4) / 100;
      useInstrument(state, b, { key, type: 'CAUCION', symbol }, TYPES.CAUCION.label, { deposit: { tna, days: x.days, start: x.date }, quoteCcy: x.ccy });
      tx(key, x.date, { kind: 'BUY', qty: x.qty, price: 1, fee: 0, ...(x.initial && { initial: true }) });
      if (!x.open) collect(key);
      continue;
    }
    if (x.op === 'MAT') {
      const held = runLedger(state, { pids: new Set([pid]), to: x.date }).positions.get(`${pid}|${x.inst.key}`)?.qty || 0;
      const qty = old?.ref.kind === 'SELL' ? old.ref.qty : x.qty ? Math.min(x.qty, held) : held;
      // sin la tenencia cargada no hay qué cerrar: entra sólo el efectivo
      if (!(qty > EPS)) { if (!old) move('OTHER'); continue; }
      const inst = state.instruments[x.inst.key];
      tx(x.inst.key, x.date, { kind: 'SELL', qty, price: x.cash / (qty * unitFactor(inst)), fee: 0, note: 'Vencimiento' });
      continue;
    }
    const inst = useInstrument(state, b, x.inst, parsed.names[x.sym]);
    if (x.op === 'INC') {
      const debt = TYPES[inst.type].basis === 100;
      tx(inst.key, x.date, { kind: 'INCOME', sub: x.sub === 'COUPON' && !debt ? 'INTEREST' : x.sub, amount: Math.abs(x.cash), qty: 0, price: 0, fee: 0 });
      continue;
    }
    const price = x.unit / unitFactor(inst);
    tx(inst.key, x.date, { kind: x.op, qty: x.qty, price, ...(x.feeMode && old ? { fee: old.ref.fee, feeMode: old.ref.feeMode } : { fee: x.fee, feeMode: x.feeMode || 'manual' }) });
    seedPrice(state, inst, price, x.ccy);
  }
  return b;
}

// Lo vendido sin su compra ya se tenía de antes: entra como carga inicial anterior a la primera operación,
// sin precio de compra. auto: la puso la app; un estado de cuenta importado después puede ampliarla
export function addOpenings(state, b, short, { fxOf = () => null } = {}) {
  for (const o of short) {
    const i = state.txs.findIndex((t) => t.pid === b.pid && t.key === o.key && t.auto);
    if (i >= 0) {
      b.replaced.push({ list: 'txs', rec: state.txs[i] });
      state.txs[i] = { ...state.txs[i], qty: state.txs[i].qty + o.qty, price: null };
      delete state.txs[i].avg;
      continue;
    }
    const first = sortTxs(state.txs.filter((t) => t.pid === b.pid && t.key === o.key))[0];
    const id = uid(), date = addDays(first.date, -1);
    state.txs.push({ id, pid: b.pid, kind: 'BUY', key: o.key, date, qty: o.qty, price: null, fee: 0, ccy: first.ccy, fx: fxOf(date), note: 'Tenencia anterior al archivo', initial: true, auto: true });
    b.ids.push(id);
  }
}

// Corrige el saldo inicial de las cuentas para que cierren con el saldo del broker a esa fecha
export function squareCash(state, b, targets, to) {
  for (const [ccy, v] of Object.entries(targets)) {
    const delta = v - appBalance(state, b.pid, ccy, to);
    if (Math.abs(delta) >= 0.005) adjustCash(state, b, ccy, delta, to);
  }
}

// ── estado de cuenta ──────────────────────────────────────────────────────
// Precio que tiene que llevar una carga inicial (tx) para que el promedio de toda la tenencia dé `avg`,
// contando las demás operaciones del activo. El costo es lineal en ese precio: alcanza con probar con 0
// y con 1. Devuelve 0 si no cierra (lo ya comprado cuesta más que ese promedio, o falta el TC).
export function openingPrice(state, tx, avg, to = null) {
  const inst = state.instruments[tx.key];
  const others = state.txs.filter((t) => t.pid === tx.pid && t.key === tx.key && t.id !== tx.id);
  const at = (price) => runLedger({ instruments: { [tx.key]: inst }, txs: [{ ...tx, price }, ...others] }, { to }).positions.get(`${tx.pid}|${tx.key}`);
  const zero = at(0), c0 = zero.basis[tx.ccy];
  const p = (avg * zero.qty * unitFactor(inst) - c0) / (at(1).basis[tx.ccy] - c0);
  return p > 0 && Number.isFinite(p) ? p : 0;
}

// Guarda en una carga inicial sin precio el promedio de toda la tenencia que escribió el usuario.
// Si ya se vendió todo lo de esa carga, su precio no cambia el promedio de hoy: queda como avg.
// La moneda de una carga auto es la de la primera operación, que puede no ser en la que se escribe el promedio.
export function setAverage(state, tx, avg, ccy = tx.ccy) {
  if (tx.auto) tx.ccy = ccy;
  const { avg: _, ...clean } = tx;
  const price = openingPrice(state, clean, avg);
  if (price) { delete tx.avg; tx.price = price; return true; }
  if (!tx.auto) return false;
  tx.price = null;
  tx.avg = { price: avg, date: state.txs.filter((t) => t.pid === tx.pid && t.key === tx.key).map((t) => t.date).sort().at(-1) };
  return true;
}

// Compara tenencias y saldos con la cartera a esa fecha: new (no está), same, short (hay movimientos
// cargados pero falta lo que ya se tenía antes de ellos) o diff. add: cuánto sumar, con fecha start
export function planStatement(state, pid, parsed, date, types = {}) {
  const { positions } = runLedger(state, { pids: new Set([pid]), to: date });
  const seen = new Set();
  const rows = parsed.positions.map((p, n) => {
    const inst = resolveSym(state, pid, p.sym, { type: types[p.sym], hint: p.type, name: p.name });
    const held = positions.get(`${pid}|${inst.key}`)?.qty || 0;
    seen.add(inst.key);
    const shown = (v) => roundTo(inst.type ? v / factorOf(inst.type) : v, parsed.decimals, inst.type);
    const near = Math.abs(held - p.qty) < (parsed.decimals ? 10 ** -parsed.decimals : EPS);
    const txs = state.txs.filter((t) => t.pid === pid && t.key === inst.key);
    const status = !inst.type ? 'type' : near ? 'same' : Math.abs(held) < EPS ? 'new' : held < p.qty && !txs.some((t) => t.initial && !t.auto) ? 'short' : 'diff';
    const first = txs.map((t) => t.date).sort()[0];
    const add = p.qty - held, start = first && first <= date ? addDays(first, -1) : date;
    return { n, ...p, inst, held, add, start, price: shown(p.unit), avg: p.avg ? shown(p.avg) : 0, status };
  });
  const cash = CCYS.filter((k) => parsed.cash[k]).map((ccy) => {
    const now = appBalance(state, pid, ccy, date);
    const acc = account(state, pid, ccy);
    const empty = !acc || (!Number(acc.amount) && !state.cashMoves.some((m) => m.cashId === acc.id) && !state.txs.some((t) => t.cashId === acc.id));
    return { ccy, amount: parsed.cash[ccy], now, status: Math.abs(now - parsed.cash[ccy]) < 0.005 ? 'same' : empty ? 'new' : 'diff' };
  });
  // paid: el capital ya se cobró, así que no quedan títulos aunque la app los siga mostrando
  const appOnly = [...positions.values()].filter((p) => Math.abs(p.qty) > EPS && !seen.has(p.key) && AR_TYPES.includes(state.instruments[p.key].type))
    .map((p) => ({ ...p, paid: state.txs.some((t) => t.pid === pid && t.key === p.key && t.kind === 'INCOME' && t.sub === 'AMORT' && t.date <= date) }));
  return { rows, cash, appOnly };
}

// rows: filas de planStatement (con `cost` si se sabe el precio promedio de toda la tenencia; si no, queda en blanco); ccys: saldos a cargar
// gone: posiciones (de appOnly) que ya no figuran en el informe y se dan de baja.
export function applyStatement(state, pid, parsed, rows, ccys, { date, file = '', fxOf = () => null, gone = [] } = {}) {
  const pf = state.portfolios.find((p) => p.id === pid);
  const fresh = !state.txs.some((t) => t.pid === pid);
  const b = newBatch(state, pid, file, 'statement');
  for (const r of rows) {
    const inst = useInstrument(state, b, r.inst, r.name);
    const id = uid();
    // con la antigüedad promedio, el costo en dólares sale del TC de cuando se compró
    const fx = fxOf(r.days && r.start === date ? addDays(date, -r.days) : r.start);
    const tx = { id, pid, kind: 'BUY', key: inst.key, date: r.start, qty: r.add, price: r.cost || null, fee: 0, ccy: r.ccy, fx, note: '', initial: true };
    if (r.cost && r.start !== date) tx.price = openingPrice(state, tx, r.cost, date) || null;
    const i = state.txs.findIndex((t) => t.pid === pid && t.key === inst.key && t.auto);
    if (i >= 0) {
      const old = state.txs[i], more = { ...old, qty: old.qty + r.add, price: null };
      delete more.avg;
      if (r.cost) more.price = openingPrice(state, more, r.cost, date) || null;
      b.replaced.push({ list: 'txs', rec: old });
      state.txs[i] = more;
    } else {
      state.txs.push(tx);
      b.ids.push(id);
    }
    b.n++;
    seedPrice(state, inst, r.price, r.ccy);
  }
  // sale sin mover el efectivo: el saldo lo da el informe. Con el capital ya cobrado, la ganancia es lo cobrado menos
  // el costo; si no se sabe cómo salió, va al costo (con el TC que lo deja en cero en todas las monedas)
  for (const p of gone) {
    if (closeRest(state, b, p.key)) { b.n++; continue; }
    const txs = sortTxs(state.txs.filter((t) => t.pid === pid && t.key === p.key && t.date <= date));
    const { ccy } = txs.findLast((t) => t.kind === 'BUY'), id = uid(), k = p.basis;
    const atCost = !p.paid && !p.noCost.length && k.ARS > 0 && k.MEP > 0 && k.CCL > 0;
    const day = p.paid ? txs.at(-1).date : date;
    state.txs.push({ id, pid, kind: 'SELL', key: p.key, date: day, qty: p.qty, price: atCost ? k[ccy] / p.qty / unitFactor(state.instruments[p.key]) : 0, fee: 0, ccy,
      fx: atCost ? { mep: k.ARS / k.MEP, ccl: k.ARS / k.CCL } : fxOf(day), note: 'Baja: no figura en el estado de cuenta' });
    b.ids.push(id);
    b.n++;
  }
  const targets = Object.fromEntries(ccys.map((k) => [k, parsed.cash[k]]));
  squareCash(state, b, targets, date);
  b.n += b.cash.length;
  // los movimientos hasta esta fecha ya están incluidos en las tenencias
  if (fresh && rows.length) { pf.statementDate = date; b.cut = true; }
  return b;
}

// Restos de redondeo de posiciones ya vendidas: [{ key, qty, tx }]
export const leftovers = (state, pid) => [...runLedger(state, { pids: new Set([pid]) }).positions.values()]
  .map((p) => ({ key: p.key, ...leftover(state, pid, p.key) })).filter((r) => r.tx);

// La última venta cierra la posición: no hace falta otro movimiento
export function closeRest(state, b, key) {
  const t = leftover(state, b.pid, key)?.tx;
  if (!t) return false;
  if (!b.ids.includes(t.id) && !b.replaced.some((x) => x.rec.id === t.id)) b.replaced.push({ list: 'txs', rec: { ...t } });
  t.closes = true;
  b.rests = (b.rests || 0) + 1;
  return true;
}

// Operaciones y movimientos que vinieron de un archivo: id → importación (el resto se cargó a mano)
export const importedIds = (state) => new Map(state.imports.flatMap((b) => [...b.ids, ...b.replaced.map((r) => r.rec.id)].map((id) => [id, b])));

// Borra operaciones: los cobros que dependían de ellas vuelven a pendientes, y si no queda nada de un
// estado de cuenta importado, los movimientos anteriores a su fecha se pueden volver a importar
export function removeTxs(state, ids) {
  state.txs = state.txs.filter((t) => !ids.has(t.id));
  for (const f of state.flows) if (f.txIds?.some((i) => ids.has(i))) { f.status = 'pending'; f.txIds = f.txIds.filter((i) => !ids.has(i)); }
  for (const b of state.imports) {
    if (!b.cut || state.txs.some((t) => b.ids.includes(t.id))) continue;
    delete state.portfolios.find((p) => p.id === b.pid)?.statementDate;
    delete b.cut;
  }
}

export function undoImport(state, id) {
  const b = state.imports.find((x) => x.id === id);
  if (!b) return;
  const ids = new Set(b.ids);
  state.txs = state.txs.filter((t) => !ids.has(t.id));
  state.cashMoves = state.cashMoves.filter((m) => !ids.has(m.id));
  for (const { list, rec } of b.replaced) {
    const i = state[list].findIndex((r) => r.id === rec.id);
    if (i >= 0) state[list][i] = rec;
  }
  for (const { id: tid, fx, set } of b.costs || []) {
    const t = state.txs.find((x) => x.id === tid);
    if (t?.price === set) Object.assign(t, { price: null, fx }); // si después se corrigió a mano, queda
  }
  for (const { id: cid, delta } of b.cash) {
    const c = state.cash.find((x) => x.id === cid);
    if (c) c.amount = Math.round((c.amount - delta) * 100) / 100;
  }
  state.cash = state.cash.filter((c) => !(b.accs.includes(c.id) && Math.abs(c.amount) < 0.005
    && !state.txs.some((t) => t.cashId === c.id) && !state.cashMoves.some((m) => m.cashId === c.id)));
  for (const k of b.insts) {
    if (state.txs.some((t) => t.key === k) || state.flows.some((f) => f.key === k)) continue;
    delete state.instruments[k];
    delete state.quotes.prices[k];
  }
  if (b.cut) delete state.portfolios.find((p) => p.id === b.pid)?.statementDate;
  state.imports = state.imports.filter((x) => x.id !== id);
}
