// Archivos de Balanz, en Excel:
//   Mis Instrumentos  las tenencias (Ticker, Tipo de Instrumento, Nominales, Precio, Precio promedio de compra…), sin el efectivo
//   ordenes           las órdenes (Operacion, Estado, Ticker, Cantidad Operada, Precio Operado…), sin comisiones, saldos ni cobros
//   movimientos       lo que pasó por la cuenta (descripción, Ticker, Concertacion, Cantidad, Precio, Liquidacion, Moneda, Importe), sin saldos
import { norm, columns, cellNum, cellDate, principals, SPLIT } from './ppi.js';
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
  const items = pairCauciones((signed ? joinFunds(dropPasses(list, skipped), skipped) : list).map(({ kind, price, end, qty, ...x }) => ({ ...x, ...readMove({ ...x, kind, price, end, qty }, signed) })));
  items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { broker: 'Balanz', kind: 'moves', fees: true, decimals: DECIMALS, names: {}, balances: [], internal: 0, skipped, items: items.map((x, n) => ({ n, ...x })) };
}

// Pases entre cuentas de la misma moneda ("Renta CV 7.000 a Cable"): en la app son una sola, así que se anulan
function dropPasses(list, skipped) {
  const gone = new Set();
  const manual = list.filter((x) => /^MOVIMIENTO MANUAL/.test(norm(x.desc)));
  for (const a of manual.filter((x) => x.cash > 0)) {
    const b = manual.find((x) => !gone.has(x) && x.ccy === a.ccy && x.date === a.date && Math.abs(x.cash + a.cash) < 0.005);
    if (!b) continue;
    for (const x of [a, b]) { gone.add(x); skipped.push({ date: x.date, desc: x.desc, sym: x.sym || '', skip: 'Pase entre dos cuentas que en la app son una sola' }); }
  }
  return list.filter((x) => !gone.has(x));
}

// Un fondo figura dos veces con signo contrario: la liquidación, y el pase desde o hacia la cuenta ("Suscripción
// desde Balanz"), que a su vez puede tener su recibo o comprobante. El efectivo lo mueve sólo la liquidación.
function joinFunds(list, skipped) {
  const gone = new Set();
  const find = (l, re, cash) => list.find((x) => !gone.has(x) && re.test(norm(x.desc)) && x.ccy === l.ccy && Math.abs(x.cash - cash) < 0.05
    && Math.abs(Date.parse(x.date) - Date.parse(l.date)) <= 5 * 864e5);
  const out = list.map((l) => {
    const name = norm(l.desc).match(FUND)?.[2];
    if (!name) return l;
    const pass = find(l, l.cash < 0 ? /^SUSCRIPCION DESDE / : /^RESCATE A /, -l.cash);
    const slip = pass && find(l, l.cash < 0 ? /^COMPROBANTE DE PAGO/ : /^RECIBO DE COBRO/, l.cash);
    for (const x of [pass, slip]) if (x) { gone.add(x); skipped.push({ date: x.date, desc: x.desc, sym: x.sym || '', skip: 'Pase de la misma suscripción o rescate, que ya entra por su liquidación' }); }
    return { ...l, sym: l.sym || pass?.sym || name, qty: l.qty || pass?.qty || 0 };
  });
  return out.filter((_, i) => !gone.has(list[i]));
}
const FUND = /^LIQUIDACION DE (SUSCRIPCION|RESCATE) \/ \d+ \/ (.+)$/;

function readMove({ desc, ccy, cash, qty, price, end, kind, sym }, signed) {
  const d = norm(desc), abs = Math.abs(cash);
  const review = (why) => ({ op: 'CASH', sub: 'OTHER', sym: undefined, why });
  const hint = TYPES_OF.find(([re]) => re.test(kind))?.[1] || null;
  const m = d.match(/^BOLETO \/ (\d+) \/ (\S+)(?: \/ (\d+))?/);
  if (m?.[2] === 'APCOLCON') return { ...review('Colocación de una caución sin su vencimiento en el archivo'), op: 'OPEN', id: Number(m[1]), cash: -abs };
  if (m?.[2] === 'APCOLFUT') return { ...review('Vencimiento de una caución sin su colocación en el archivo'), op: 'CLOSE', id: Number(m[1]), days: Number(m[3]), end, cash: abs };
  if (signed && FUND.test(d)) {
    if (!(qty > 0)) return review('El archivo no trae la cantidad de cuotapartes');
    return { op: cash < 0 ? 'BUY' : 'SELL', sym, qty, unit: abs / qty, hint: 'OTHER' };
  }
  // una operación en dólares tiene otra fila, en pesos, con sus gastos
  if (m && sym && ccy === 'ARS' && cash < 0 && /\/ (USD|U\$S|US\$)\S*$/.test(d)) return { op: 'INC', sub: 'FEE', hint };
  // un boleto con otro nombre (licitación…) es compra o venta según el signo, si la cantidad por el precio cierra
  const side = (m?.[2] || d).match(/^(COMPRA|VENTA|SUSCRIPCION|RESCATE)\b/)?.[1] || (m && signed && qty > 0 && price > 0 && (cash < 0 ? 'COMPRA' : 'VENTA'));
  if (side && sym) {
    const buy = side === 'COMPRA' || side === 'SUSCRIPCION';
    const unit = price / perUnit(price, qty, abs);
    const fee = buy ? abs - qty * unit : qty * unit - abs;
    if (!(qty > 0) || !(unit > 0) || (signed && buy !== cash < 0) || Math.abs(fee) > abs * 0.05) return review(qty > 0 && unit > 0 ? `${sym}: la cantidad por el precio no da el importe` : `${sym}: el archivo no trae la cantidad o el precio`);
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

// La colocación (APCOLCON) y el vencimiento (APCOLFUT) de una caución son boletos seguidos del mismo día.
// Varias cauciones pueden salir de una sola colocación por el total.
function pairCauciones(items) {
  const used = new Set();
  const opens = items.filter((x) => x.op === 'OPEN').sort((a, b) => a.id - b.id);
  for (const o of opens) {
    const total = -o.cash;
    const fits = (sum) => sum >= total && sum < total * 1.2;
    const after = items.filter((x) => x.op === 'CLOSE' && !used.has(x) && x.id > o.id && x.date === o.date && x.ccy === o.ccy && x.end).sort((a, b) => a.id - b.id);
    const next = opens.find((x) => x.id > o.id && x.date === o.date && x.ccy === o.ccy)?.id ?? Infinity;
    let group = [], sum = 0;
    for (const c of after) { if (c.id > next || sum >= total) break; group.push(c); sum += c.cash; }
    if (!fits(sum)) group = after.filter((c) => fits(c.cash)).slice(0, 1);
    if (!group.length) continue;
    const parts = principals(total, group);
    used.add(o);
    group.forEach((c, i) => {
      used.add(c);
      items.push({ date: o.date, ccy: o.ccy, desc: `Caución colocadora ${c.days} día${c.days > 1 ? 's' : ''}`, op: 'CAUC', qty: parts[i], days: c.days, end: c.end, back: c.cash,
        ...(group.length > 1 && { hintText: SPLIT }) });
    });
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
