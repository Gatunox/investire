// Archivos de Portfolio Personal Inversiones (PPI), en Excel:
//   movimientos       una hoja por moneda (Fecha, Descripción, Cantidad, Precio, Importe, Saldo, Moneda)
//                     y una hoja "Instrumentos" con el nombre de cada especie
//   estado de cuenta  secciones MONEDAS, ACCIONES, CEDEARS, ONS… con sus tenencias

export const norm = (x) => String(x ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();

// número de una celda: numérica, o texto con formato argentino (1.662,32)
export function cellNum(x) {
  if (typeof x === 'number') return x;
  const s = String(x ?? '').replace(/[^\d,.\-]/g, '');
  return s ? Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s) : NaN;
}

// fecha de una celda: número de serie de Excel, dd/mm/aaaa o ISO
export function cellDate(x) {
  if (typeof x === 'number') return x > 20000 && x < 80000 ? new Date(Math.round((Math.floor(x) - 25569) * 864e5)).toISOString().slice(0, 10) : null;
  const s = String(x ?? '');
  const m = s.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return s.match(/^\d{4}-\d{2}-\d{2}/)?.[0] || null;
}

// "Dolar MEP", "Dolar MEP - COM 7340", "DolarCV10000-Op." / "U$D 10000 MEP" → MEP; las dos cuentas CV7000 (operables y Caja de Valores) son dólar cable → CCL
function ccyOf(name) {
  const n = norm(name);
  if (/PESO/.test(n)) return 'ARS';
  if (/MEP|10000/.test(n)) return 'MEP';
  return /7000|CCL|CABLE/.test(n) ? 'CCL' : null;
}

// fila de encabezados → { nombre: columna }
export const columns = (row) => Object.fromEntries(row.map((c, i) => [norm(c), i]).filter(([k]) => k));

// { kind: 'moves' | 'statement', … } o null si no es un archivo de PPI
export function parsePPI(sheets) {
  const tables = [];
  for (const sh of sheets) {
    const h = sh.rows.findIndex((r) => { const c = columns(r); return 'FECHA' in c && 'DESCRIPCION' in c; });
    if (h >= 0) tables.push({ name: sh.name, col: columns(sh.rows[h]), rows: sh.rows.slice(h + 1) });
  }
  if (tables.some((t) => 'IMPORTE' in t.col && 'SALDO' in t.col)) return parseMoves(tables);
  const st = sheets.find((sh) => sh.rows.some((r) => 'CANT. DISPONIBLE' in columns(r)));
  return st ? parseStatement(st.rows) : null;
}

// ── Movimientos ───────────────────────────────────────────────────────────
function parseMoves(tables) {
  const names = {};
  const items = [];
  const balances = []; // saldo que informa cada hoja, fila por fila
  for (const t of tables) {
    const at = (r, k) => r[t.col[k]];
    if (!('IMPORTE' in t.col)) {
      for (const r of t.rows) {
        const m = String(at(r, 'DESCRIPCION') ?? '').match(/^(?:COMPRA|VENTA)\s+(\S+)/i);
        if (m && at(r, 'ESPECIE')) names[m[1].toUpperCase()] = String(at(r, 'ESPECIE')).replace(/\s+/g, ' ').trim();
      }
      continue;
    }
    const rows = [];
    for (const r of t.rows) {
      const date = cellDate(at(r, 'FECHA'));
      const cash = cellNum(at(r, 'IMPORTE'));
      const desc = String(at(r, 'DESCRIPCION') ?? '').replace(/\s+/g, ' ').trim();
      if (!date || !desc || !Number.isFinite(cash)) continue;
      const cell = at(r, 'MONEDA') || t.name;
      const ccy = ccyOf(cell);
      if (!ccy) throw new Error(`No reconozco la moneda "${cell}" de la hoja ${t.name}`);
      rows.push({ date, ccy, cash, saldo: cellNum(at(r, 'SALDO')) });
      if (cash) items.push({ sheet: t.name, date, desc, ccy, cash, ...readMove(desc, cash, Math.abs(cellNum(at(r, 'CANTIDAD')) || 0), cellNum(at(r, 'PRECIO')) || 0) });
    }
    // lo más nuevo primero
    if (rows.length && rows[0].date < rows.at(-1).date) rows.reverse();
    balances.push(rows);
  }
  const { list, internal } = dropInternal(pairCauciones(dropBlocks(items)));
  list.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { broker: 'PPI', kind: 'moves', names, balances, internal, items: list.map((x, n) => ({ n, ...x })) };
}

// el mismo fondo figura con dos nombres
const FUND_ALIAS = { 'BALANZ AHORRO USD - CLASE A': 'BAL.AHUSD.A' };

// Qué es cada movimiento, según su descripción.
// op: BUY, SELL, INC (cobro o gasto de un activo), MAT (vencimiento), CASH (efectivo), CAUC
function readMove(desc, cash, qty, price) {
  const d = norm(desc);
  const sym = d.match(/\/ (\S+)$/)?.[1];
  const review = (why) => ({ op: 'CASH', sub: 'OTHER', why });
  let m = d.match(/^(COMPRA|VENTA) (\S+)$/);
  if (m) {
    // el precio viene por unidad o cada 100 nominales: se elige el que cierra con el importe
    const abs = Math.abs(cash);
    const unit = [price, price / 100].reduce((a, b) => (Math.abs(qty * b - abs) < Math.abs(qty * a - abs) ? b : a));
    const buy = m[1] === 'COMPRA';
    const fee = buy ? abs - qty * unit : qty * unit - abs;
    if (!(qty > 0) || !(unit > 0) || buy !== cash < 0 || Math.abs(fee) > abs * 0.05) return review('La cantidad por el precio no da el importe');
    // un centavo de redondeo en contra no es una comisión negativa: queda en el precio
    return { op: buy ? 'BUY' : 'SELL', sym: m[2], qty, ...(fee < 0 ? { unit: abs / qty, fee: 0 } : { unit, fee: Math.round(fee * 1e6) / 1e6 }) };
  }
  if (sym && /DIVIDENDO|INTEREST PAYMENT|RENTA|CUPON|AMORTIZACION|PARTIAL REDEMPTION|FINAL MATURITY/.test(d)) {
    if (cash < 0) return { op: 'INC', sub: 'FEE', sym };
    if (/FINAL MATURITY/.test(d)) return { op: 'MAT', sym, qty };
    return { op: 'INC', sym, sub: /DIVIDENDO/.test(d) ? 'DIV' : /AMORTIZACION|PARTIAL/.test(d) ? 'AMORT' : 'COUPON' };
  }
  m = d.match(/^LIQUIDACION DE (SUSCRIPCION|RESCATE) \/ \d+ \/ (.+)$/);
  if (m && (m[1] === 'RESCATE') === cash > 0) {
    // el precio de la cuotaparte sale del importe; sin la cantidad no se puede llevar la tenencia
    if (!(qty > 0)) return { op: 'CASH', sub: 'OTHER', hintText: 'El archivo no trae la cantidad de cuotapartes: entra sólo el efectivo' };
    return { op: cash > 0 ? 'SELL' : 'BUY', sym: FUND_ALIAS[m[2]] || m[2], qty, unit: Math.abs(cash) / qty, fee: 0, hint: 'OTHER' };
  }
  if (/^(DES)?BLOQUEO MONETARIO/.test(d)) return { ...review('Bloqueo o desbloqueo de fondos sin su contraparte en el archivo'), op: 'BLOCK' };
  if (/^DEBITO\/CREDITO DE MONEDAS/.test(d)) return { op: 'CASH', sub: 'TRANSFER' };
  if (/^CAUCION COLOCADORA/.test(d) && cash < 0) return { ...review('Caución sin su liquidación en el archivo: no se sabe el plazo'), op: 'OPEN' };
  m = d.match(/^LIQUIDACION CAUCION COLOCADORA (\d+) DIA/);
  if (m && cash > 0) return { ...review('Liquidación de una caución que no está en el archivo'), op: 'CLOSE', days: Number(m[1]) };
  if (/^INGRESO DE FONDOS/.test(d)) return { op: 'CASH', sub: 'DEPOSIT' };
  if (/^RETIRO DE FONDOS/.test(d)) return { op: 'CASH', sub: 'WITHDRAW' };
  if (/^MOVIMIENTO MANUAL/.test(d)) return { op: 'CASH', sub: 'TRANSFER' };
  return review('Concepto que la app no conoce');
}

// PPI bloquea el efectivo de una suscripción hasta que liquida y después lo desbloquea: se anulan
function dropBlocks(items) {
  const gone = new Set();
  for (const a of items.filter((x) => x.op === 'BLOCK' && x.cash < 0)) {
    const b = items.find((x) => x.op === 'BLOCK' && !gone.has(x) && x.ccy === a.ccy && Math.abs(x.cash + a.cash) < 0.005
      && Math.abs(Date.parse(x.date) - Date.parse(a.date)) <= 10 * 864e5);
    if (b) gone.add(a).add(b);
  }
  return items.filter((x) => !gone.has(x)).map((x) => (x.op === 'BLOCK' ? { ...x, op: 'CASH' } : x));
}

// Cada liquidación de caución se junta con su colocación: un solo movimiento con plazo e interés.
// Las que quedan sueltas se pueden importar sólo como movimiento de efectivo.
function pairCauciones(items) {
  const used = new Set();
  for (const c of items.filter((x) => x.op === 'CLOSE').sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const o = items.filter((x) => x.op === 'OPEN' && !used.has(x) && x.ccy === c.ccy && x.date <= c.date
      && Date.parse(c.date) - Date.parse(x.date) <= (c.days + 5) * 864e5
      // los días del concepto pueden no contar el fin de semana o feriado del medio
      && c.cash > -x.cash && (c.cash / -x.cash - 1) * 365 / Math.max(c.days, (Date.parse(c.date) - Date.parse(x.date)) / 864e5) < 2)
      .sort((a, b) => (a.date === b.date ? a.cash - b.cash : a.date < b.date ? 1 : -1))[0];
    if (!o) continue;
    used.add(c).add(o);
    items.push({ date: o.date, end: c.date, ccy: o.ccy, desc: `Caución colocadora ${c.days} día${c.days > 1 ? 's' : ''}`, op: 'CAUC', qty: -o.cash, back: c.cash, days: c.days, cash: c.cash + o.cash });
  }
  // dos cauciones del mismo día pueden salir de un solo débito por el total
  for (const o of items.filter((x) => x.op === 'OPEN' && !used.has(x))) {
    const total = -o.cash;
    const held = (c) => (Date.parse(c.date) - Date.parse(o.date)) / 864e5;
    const left = items.filter((x) => x.op === 'CLOSE' && !used.has(x) && x.ccy === o.ccy && held(x) >= x.days && held(x) <= x.days + 5);
    const pair = left.flatMap((a, i) => left.slice(i + 1).map((b) => [a, b]))
      .find((g) => { const sum = g[0].cash + g[1].cash; return sum > total && (sum / total - 1) * 365 / Math.max(...g.map(held)) < 2; });
    if (!pair) continue;
    used.add(o);
    const parts = principals(total, pair);
    pair.forEach((c, i) => {
      used.add(c);
      items.push({ date: o.date, end: c.date, ccy: o.ccy, desc: `Caución colocadora ${c.days} día${c.days > 1 ? 's' : ''}`, op: 'CAUC', qty: parts[i], back: c.cash, days: c.days, cash: c.cash - parts[i], hintText: SPLIT });
    });
  }
  return items.filter((x) => !used.has(x)).map((x) => (x.op === 'OPEN' || x.op === 'CLOSE' ? { ...x, op: 'CASH' } : x));
}

// Capital de cada caución: el archivo sólo trae el total, se reparte con la tasa que lo explica
export function principals(total, group) {
  const at = (rate) => group.map((c) => c.cash / (1 + rate * c.days / 365));
  let lo = 0, hi = 100;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid).reduce((a, b) => a + b, 0) > total) lo = mid; else hi = mid;
  }
  const out = at(lo).map((v) => Math.round(v * 100) / 100);
  out[0] = Math.round((total - out.slice(1).reduce((a, b) => a + b, 0)) * 100) / 100;
  return out;
}
export const SPLIT = 'Salió junto con otra: el capital de cada una se estima con la misma tasa';

// Pases entre cuentas del broker de la misma moneda (las CV7000, o la CV10000 y la MEP): en la app son
// una sola cuenta, así que se anulan
function dropInternal(items) {
  const gone = new Set();
  for (const a of items) {
    if (a.sub !== 'TRANSFER' || gone.has(a) || a.cash < 0) continue;
    const b = items.find((x) => x.sub === 'TRANSFER' && !gone.has(x) && x.sheet !== a.sheet && x.ccy === a.ccy && x.date === a.date && Math.abs(x.cash + a.cash) < 0.005);
    if (b) gone.add(a).add(b);
  }
  return { list: items.filter((x) => !gone.has(x)), internal: gone.size };
}

// ── Estado de cuenta ──────────────────────────────────────────────────────
const SECTION_TYPES = [[/^ACCIONES/, 'STOCK_AR'], [/^CEDEAR/, 'CEDEAR'], [/^ONS?$|OBLIGACION/, 'ON'], [/LETRA|LECAP/, 'LETRA'], [/BONO|TITULOS PUBLICOS/, 'BOND'], [/FONDO|FCI/, 'OTHER']];

function parseStatement(rows) {
  const positions = [];
  const cash = {};
  const seen = new Set();
  let date = null, section = '', last = '', col = null;
  for (const r of rows) {
    const first = norm(r[0]);
    if (!col && !date) date = r.map((c) => (typeof c === 'string' ? cellDate(c) : null)).find(Boolean) || null;
    if (/^POR /.test(first) && first !== 'POR TIPO DE ACTIVO') break; // las mismas tenencias agrupadas de otra forma
    if (first === 'MONEDA' || first === 'ESPECIE') { col = columns(r); section = last; continue; }
    if (/^(SUB)?TOTAL/.test(first)) { col = null; continue; }
    if (first) last = first;
    if (!col || !first) continue;
    const n = (k) => cellNum(r[col[k]]) || 0;
    const name = String(r[col.DESCRIPCION] ?? '').replace(/\s+/g, ' ').trim();
    const qty = n('CANT. DISPONIBLE') + n('CANT. GARANTIA');
    const id = section + '|' + first + '|' + name;
    if (!qty || seen.has(id)) continue;
    seen.add(id);
    if ('MONEDA' in col) {
      const ccy = first === '$' ? 'ARS' : ccyOf(name);
      if (!ccy) throw new Error(`No reconozco la moneda "${name}" del estado de cuenta`);
      cash[ccy] = Math.round(((cash[ccy] || 0) + qty) * 100) / 100;
      continue;
    }
    // valor en la moneda en que cotiza: dice si el precio es cada 1 o cada 100, y si es en pesos o en dólares
    const own = n('VALOR MONEDA COTIZACION'), ars = n('VALOR CORRIENTE');
    positions.push({
      sym: first, name, qty, type: SECTION_TYPES.find(([re]) => re.test(section))?.[1] || null,
      unit: own ? own / qty : n('PRECIO'), ccy: own && ars / own > 1.5 ? 'MEP' : 'ARS',
    });
  }
  return { broker: 'PPI', kind: 'statement', date, positions, cash };
}
