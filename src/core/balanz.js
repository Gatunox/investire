// Archivos de Balanz, en Excel:
//   Mis Instrumentos  las tenencias (Ticker, Tipo de Instrumento, Nominales, Precio, Precio promedio de compra…), sin el efectivo
//   ordenes           las órdenes (Operacion, Estado, Ticker, Cantidad Operada, Precio Operado…), sin comisiones, saldos ni cobros
//   movimientos       lo que pasó por la cuenta (descripción, Ticker, Concertacion, Cantidad, Precio, Liquidacion, Moneda, Importe), sin saldos
import { norm, columns, cellNum, cellDate } from './ppi.js';
import { depositMaturity } from './model.js';

export const DECIMALS = 3; // Balanz exporta importes y precios con muchos más
const clean = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();

// "Pesos", "Dólares", "US Dollar (Cable)", "Dólares C.V. 7000" (dólar cable, igual que en PPI)
function ccyOf(name) {
  const n = norm(name);
  if (/PESO/.test(n)) return 'ARS';
  if (/CABLE|CCL|7000/.test(n)) return 'CCL';
  return /DOLAR|DOLLAR|USD|MEP/.test(n) ? 'MEP' : null;
}
// ¿el precio viene por unidad o cada 100 nominales? El que cierra con el importe
const perUnit = (price, qty, amount) => (amount > 0 && Math.abs(qty * price / 100 - amount) < Math.abs(qty * price - amount) ? 100 : 1);

function table(sheets, ...need) {
  for (const sh of sheets) {
    const h = sh.rows.findIndex((r) => { const c = columns(r); return need.every((k) => k in c); });
    if (h < 0) continue;
    const col = columns(sh.rows[h]);
    return sh.rows.slice(h + 1).map((r) => (k) => r[col[k] ?? k]);
  }
  return null;
}

// { kind: 'moves' | 'statement', … } o null si no es un archivo de Balanz
export function parseBalanz(sheets) {
  const orders = table(sheets, 'OPERACION', 'ESTADO', 'TICKER', 'CANTIDAD OPERADA', 'PRECIO OPERADO');
  if (orders) return parseOrders(orders);
  const moves = table(sheets, 'TICKER', 'CONCERTACION', 'LIQUIDACION', 'MONEDA', 'IMPORTE');
  if (moves) return parseMoves(moves);
  const held = table(sheets, 'TICKER', 'TIPO DE INSTRUMENTO', 'NOMINALES', 'PRECIO');
  return held && parseHoldings(held);
}

// ── Órdenes ───────────────────────────────────────────────────────────────
function parseOrders(rows) {
  const items = [], skipped = [];
  for (const at of rows) {
    const date = cellDate(at('FECHA')), desc = clean(at('OPERACION'));
    if (!date || !desc) continue;
    const ccy = ccyOf(at('MONEDA'));
    if (!ccy) throw new Error(`No reconozco la moneda "${at('MONEDA')}" de la orden ${at('ID ORDEN')}`);
    const base = { date, time: clean(at('HORA')), ccy, desc };
    const r = readOrder(at, base);
    (r.skip ? skipped : items).push({ ...base, ...r });
  }
  items.sort((a, b) => (a.date + a.time < b.date + b.time ? 1 : a.date + a.time > b.date + b.time ? -1 : 0));
  return { broker: 'Balanz', kind: 'moves', decimals: DECIMALS, names: {}, balances: [], internal: 0, skipped, items: items.map((x, n) => ({ n, ...x })) };
}

function readOrder(at, { date }) {
  const d = norm(at('OPERACION'));
  const sym = norm(at('TICKER'));
  const qty = cellNum(at('CANTIDAD OPERADA')), price = cellNum(at('PRECIO OPERADO')), amount = cellNum(at('MONTO'));
  const skip = (why) => ({ skip: why, sym });
  // lo no operado viene en −1
  if (norm(at('ESTADO')) !== 'EJECUTADA' && !(qty > 0)) return skip(clean(at('ESTADO')));
  if (/ PACK$/.test(d)) return skip('Sus operaciones ya figuran una por una');
  if (/^TRANSFERENCIA/.test(d)) {
    return amount ? { op: 'CASH', sub: 'WITHDRAW', cash: -Math.abs(amount), unsigned: true, why: 'El archivo no dice si la plata entró o salió: se toma como un retiro' } : skip('Sin importe');
  }
  if (!(qty > 0) || !(price > 0)) return skip('Sin cantidad o precio operado');
  let m = d.match(/^CAUCION COLOCADORA (\d+) ?(HS|DIA)/);
  if (m) {
    const days = m[2] === 'HS' ? Number(m[1]) / 24 : Number(m[1]);
    const end = depositMaturity({ start: date, days });
    return { op: 'CAUC', desc: `Caución colocadora ${days} día${days > 1 ? 's' : ''}`, qty, days, end, back: Math.round(qty * (1 + price / 100 * days / 365) * 100) / 100 };
  }
  const fund = d.match(/^(SUSCRIPCION|RESCATE)\b/);
  if (fund) return { op: fund[1] === 'RESCATE' ? 'SELL' : 'BUY', sym, qty, unit: price, hint: 'OTHER' };
  m = d.match(/^(COMPRA|VENTA)\b/);
  // Monto es el de la orden: cantidad y precio pedidos, no los operados
  if (m) return { op: m[1] === 'VENTA' ? 'SELL' : 'BUY', sym, qty, unit: price / perUnit(cellNum(at('PRECIO')), cellNum(at('CANTIDAD')), amount) };
  return skip('Operación que la app no conoce');
}

// ── Movimientos ───────────────────────────────────────────────────────────
function parseMoves(rows) {
  const list = [], skipped = [];
  for (const at of rows) {
    const date = cellDate(at('CONCERTACION')), desc = clean(at('DESCRIPCION') ?? at(0));
    if (!date || !desc) continue;
    const ccy = ccyOf(at('MONEDA'));
    if (!ccy) throw new Error(`No reconozco la moneda "${at('MONEDA')}" de ${desc}`);
    const base = { date, ccy, desc, sym: norm(at('TICKER')) || undefined };
    const cash = Math.round(cellNum(at('IMPORTE')) * 100) / 100;
    if (!cash) { skipped.push({ ...base, sym: base.sym || '', skip: 'Sin importe' }); continue; }
    list.push({ ...base, cash, end: cellDate(at('LIQUIDACION')), qty: Math.abs(cellNum(at('CANTIDAD'))) || 0, price: cellNum(at('PRECIO')), kind: norm(at('TIPO DE INSTRUMENTO')) });
  }
  // una compra o una colocación siempre es un egreso: si figura en positivo, el signo no dice nada
  const signed = !list.some((x) => x.cash > 0 && /^BOLETO \/ \d+ \/ (COMPRA|APCOLCON)\b/.test(norm(x.desc)));
  const items = pairCauciones(list.map(({ kind, price, end, qty, ...x }) => ({ ...x, ...readMove({ ...x, kind, price, end, qty }, signed) })));
  items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { broker: 'Balanz', kind: 'moves', fees: true, decimals: DECIMALS, names: {}, balances: [], internal: 0, skipped, items: items.map((x, n) => ({ n, ...x })) };
}

function readMove({ desc, cash, qty, price, end, kind, sym }, signed) {
  const d = norm(desc), abs = Math.abs(cash);
  const review = (why) => ({ op: 'CASH', sub: 'OTHER', sym: undefined, why });
  const hint = TYPES_OF.find(([re]) => re.test(kind))?.[1] || null;
  const m = d.match(/^BOLETO \/ (\d+) \/ (\S+)(?: \/ (\d+))?/);
  if (m?.[2] === 'APCOLCON') return { ...review('Colocación de una caución sin su vencimiento en el archivo'), op: 'OPEN', id: Number(m[1]), cash: -abs };
  if (m?.[2] === 'APCOLFUT') return { ...review('Vencimiento de una caución sin su colocación en el archivo'), op: 'CLOSE', id: Number(m[1]), days: Number(m[3]), end, cash: abs };
  const side = (m?.[2] || d).match(/^(COMPRA|VENTA|SUSCRIPCION|RESCATE)\b/)?.[1];
  if (side && sym) {
    const buy = side === 'COMPRA' || side === 'SUSCRIPCION';
    const unit = price / perUnit(price, qty, abs);
    const fee = buy ? abs - qty * unit : qty * unit - abs;
    if (!(qty > 0) || !(unit > 0) || (signed && buy !== cash < 0) || Math.abs(fee) > abs * 0.05) return review('La cantidad por el precio no da el importe');
    return { op: buy ? 'BUY' : 'SELL', sym, qty, unit, hint, cash: buy ? -abs : abs };
  }
  if (/^RECIBO DE COBRO/.test(d) && (!signed || cash > 0)) return { op: 'CASH', sub: 'DEPOSIT', cash: abs };
  if (/^COMPROBANTE DE PAGO/.test(d) && (!signed || cash < 0)) return { op: 'CASH', sub: 'WITHDRAW', cash: -abs };
  if (!signed) return review('El archivo no dice si la plata entró o salió');
  if (sym && /DIVIDENDO|RENTA|CUPON|INTERES|AMORTIZACION/.test(d)) {
    if (cash < 0) return { op: 'INC', sub: 'FEE', hint };
    const amort = /AMORTIZACION/.test(d);
    if (amort && /RENTA|INTERES/.test(d) && hint !== 'LETRA') return review('Junta renta y amortización en un solo importe');
    return { op: 'INC', hint, sub: /DIVIDENDO/.test(d) ? 'DIV' : amort ? 'AMORT' : 'COUPON' };
  }
  return review('Concepto que la app no conoce');
}

// La colocación (APCOLCON) y el vencimiento (APCOLFUT) de una caución son dos boletos seguidos del mismo día
function pairCauciones(items) {
  const used = new Set();
  const byId = (a, b) => a.id - b.id;
  for (const o of items.filter((x) => x.op === 'OPEN').sort(byId)) {
    const c = items.filter((x) => x.op === 'CLOSE' && !used.has(x) && x.id > o.id && x.date === o.date && x.ccy === o.ccy && x.end && x.cash >= -o.cash && x.cash < -o.cash * 1.2).sort(byId)[0];
    if (!c) continue;
    used.add(o).add(c);
    items.push({ date: o.date, ccy: o.ccy, desc: `Caución colocadora ${c.days} día${c.days > 1 ? 's' : ''}`, op: 'CAUC', qty: -o.cash, days: c.days, end: c.end, back: c.cash });
  }
  // un vencimiento suelto mueve el efectivo el día que se cobra
  return items.filter((x) => !used.has(x)).map(({ id, ...x }) => (x.op === 'OPEN' ? { ...x, op: 'CASH' } : x.op === 'CLOSE' ? { ...x, op: 'CASH', date: x.end || x.date } : x));
}

// ── Tenencias ─────────────────────────────────────────────────────────────
const TYPES_OF = [[/^CEDEAR/, 'CEDEAR'], [/^CORPORATIVO|^ON|OBLIGACION/, 'ON'], [/^LETRA/, 'LETRA'], [/^BONO/, 'BOND'], [/^ACCION/, 'STOCK_AR'], [/^FONDO/, 'OTHER']];

function parseHoldings(rows) {
  const list = [];
  let date = null;
  for (const at of rows) {
    const sym = norm(at('TICKER')), qty = cellNum(at('NOMINALES')), price = cellNum(at('PRECIO'));
    if (!sym || !(qty > 0) || !(price > 0)) continue;
    const d = cellDate(at('FECHA'));
    if (d && !(date > d)) date = d;
    const value = cellNum(at('VALOR ACTUAL')), kind = norm(at('TIPO DE INSTRUMENTO'));
    const k = perUnit(price, qty, value);
    list.push({
      sym, qty, name: clean(at('DESCRIPCION')), type: TYPES_OF.find(([re]) => re.test(kind))?.[1] || null,
      unit: price / k, avg: cellNum(at('PRECIO PROMEDIO DE COMPRA')) / k || 0, days: Math.round(cellNum(at('DIAS PROMEDIO DE TENENCIA'))) || 0,
      fund: /^FONDO/.test(kind), money: ccyOf(at('MONEDA')), perPct: value / cellNum(at('PORCENTAJE DE TENENCIA')),
    });
  }
  // "Moneda" es la del título, no la del precio: una ON en dólares figura en pesos. Lo dice el peso en
  // la cartera: en dólares, cada 1% son muchas menos unidades que en pesos.
  const ok = (v) => v > 0 && Number.isFinite(v);
  const refs = list.filter((p) => p.money === 'ARS' && ok(p.perPct)).map((p) => p.perPct).sort((a, b) => a - b);
  const ref = refs[Math.floor(refs.length / 2)];
  const inUsd = (p) => p.money !== 'ARS' && p.money && (ref && ok(p.perPct) ? ref / p.perPct > 20 : p.fund);
  const positions = list.map(({ fund, money, perPct, ...p }) => ({ ...p, ccy: inUsd({ fund, money, perPct }) ? money : 'ARS' }));
  return { broker: 'Balanz', kind: 'statement', decimals: DECIMALS, date, positions, cash: {} };
}
