// Modelo de datos: tipos de instrumento, monedas y valores por defecto.
//
// Monedas: todo importe lleva una de estas tres etiquetas.
//   ARS  pesos
//   MEP  dólares "locales" (dólar bolsa, cuenta en banco/broker argentino)
//   CCL  dólares "afuera" (contado con liquidación / cable, broker del exterior)
// Las tres vistas se calculan siempre a la vez usando ARS como pivote.
export const CCYS = ['ARS', 'MEP', 'CCL'];
export const CCY_LABEL = { ARS: 'ARS', MEP: 'USD MEP', CCL: 'USD CCL', USDB: 'USD billete', EUR: 'EUR' };
// Monedas posibles de una cuenta de efectivo. USD billete y EUR se pasan a pesos y de ahí a las tres vistas:
//   USDB  dólares en billete, al blue, oficial o MEP según la configuración
//   EUR   euros, cruzando la cotización oficial EUR/USD con el blue
export const CASH_CCYS = ['ARS', 'USDB', 'MEP', 'CCL', 'EUR'];

// basis: el precio se cotiza cada `basis` unidades (bonos/ONs/letras: cada 100 VN)
// mult:  multiplicador del contrato (opciones: 100 acciones por contrato)
// quote: moneda en la que se busca la cotización ('USD' = el dólar de la cartera)
// src:   de dónde se busca el precio
export const TYPES = {
  CEDEAR:   { label: 'CEDEAR',            qty: 'CEDEARs',     basis: 1,   quote: 'ARS', src: 'ar' },
  STOCK_AR: { label: 'Acción argentina',  qty: 'acciones',    basis: 1,   quote: 'ARS', src: 'ar' },
  STOCK_US: { label: 'Acción / ETF exterior', qty: 'acciones', basis: 1,  quote: 'USD', src: 'us' },
  BOND:     { label: 'Bono',              qty: 'VN',          basis: 100, quote: 'ARS', src: 'ar' },
  ON:       { label: 'Obligación negociable', qty: 'VN',      basis: 100, quote: 'ARS', src: 'ar' },
  LETRA:    { label: 'Letra (LECAP/Boncap)', qty: 'VN',       basis: 100, quote: 'ARS', src: 'ar' },
  CRYPTO:   { label: 'Cripto',            qty: 'unidades',    basis: 1,   quote: 'USD', src: 'crypto' },
  GOLD:     { label: 'Oro físico',        qty: 'piezas',      basis: 1,   quote: 'USD', src: 'gold' },
  PF:       { label: 'Plazo fijo',        qty: 'capital',     basis: 1,   quote: 'ARS', src: 'accrual' },
  CAUCION:  { label: 'Caución colocadora', qty: 'capital',    basis: 1,   quote: 'ARS', src: 'accrual' },
  OPTION:   { label: 'Opción',            qty: 'contratos',   basis: 1,   quote: 'USD', src: 'manual' },
  OTHER:    { label: 'Otro (precio manual)', qty: 'unidades', basis: 1,   quote: 'ARS', src: 'manual' },
};

export const FLOW_TYPES = {
  DIV:      'Dividendo',
  COUPON:   'Cupón / renta',
  AMORT:    'Amortización',
  MATURITY: 'Vencimiento (rescate total)',
  INTEREST: 'Intereses',
  FEE:      'Gastos / comisión',
  OTHER:    'Otro cobro',
};

// Importe de un cobro con signo: los gastos del cobro (que el broker descuenta aparte) restan
export const incomeAmount = (tx) => (tx.sub === 'FEE' ? -1 : 1) * (Number(tx.amount) || 0);

// Movimientos de efectivo: el saldo de una cuenta es su saldo inicial más ingresos menos egresos.
export const CASH_MOVE_KINDS = { IN: 'Ingreso', OUT: 'Egreso' };
export const CASH_CONCEPTS = {
  SALARY: 'Salario', TRANSFER: 'Transferencia', DEPOSIT: 'Depósito', WITHDRAW: 'Retiro',
  EXPENSE: 'Gasto', INTEREST: 'Intereses', OTHER: 'Otro',
};

// Saldo = saldo inicial + ingresos − egresos + lo que mueven las operaciones ligadas a la cuenta
// (compras descuentan, ventas y cobros suman). Las operaciones sin cashId no tocan el efectivo.
export function cashBalance(state, item) {
  const moves = (state.cashMoves || []).reduce((a, m) => (m.cashId === item.id ? a + (m.kind === 'OUT' ? -1 : 1) * (Number(m.amount) || 0) : a), 0);
  const trades = (state.txs || []).reduce((a, t) => (t.cashId === item.id ? a + txCashAmount(state, t) : a), 0);
  return (Number(item.amount) || 0) + moves + trades;
}

// Efectivo que mueve una operación, en su moneda: compra = −(bruto + comisión), venta = bruto − comisión, cobro = importe (gastos restan)
export function txCashAmount(state, tx) {
  if (tx.kind === 'INCOME') return incomeAmount(tx);
  if ((tx.kind !== 'BUY' && tx.kind !== 'SELL') || tx.initial) return 0;
  const inst = state.instruments[tx.key];
  if (!inst) return 0;
  const gross = Math.abs(Number(tx.qty) || 0) * (Number(tx.price) || 0) * unitFactor(inst);
  const fee = Number(tx.fee) || 0;
  return tx.kind === 'BUY' ? -(gross + fee) : gross - fee;
}

// Familia de una moneda: los dólares (MEP, CCL, billete) se mueven entre sí uno a uno
export const ccyFamily = (ccy) => (ccy === 'ARS' || ccy === 'EUR' ? ccy : 'USD');

// Cuenta de efectivo de una cartera para una moneda: la de esa moneda o, si no hay, otra de la misma familia.
// No crea cuentas: se definen al dar de alta la cartera.
export function cashAccountFor(state, pid, ccy) {
  const accs = state.cash.filter((c) => c.pid === pid);
  return (accs.find((c) => c.ccy === ccy) || accs.find((c) => ccyFamily(c.ccy) === ccyFamily(ccy)))?.id;
}

// ── Monedas de una cartera ────────────────────────────────────────────────
// Cada moneda elegida es una cuenta de efectivo; CRYPTO habilita cargar criptomonedas.
export const PF_CCYS = ['ARS', 'MEP', 'CCL', 'USDB', 'EUR', 'CRYPTO'];
export function pfCcyChoices(pf) {
  if (pf.kind === 'custody') return ['ARS', 'USDB', 'EUR', 'CRYPTO'];
  if (pf.country === 'EXT') return ['CCL', 'EUR', 'CRYPTO'];
  if (pf.kind === 'wallet') return ['ARS', 'MEP', 'EUR', 'CRYPTO'];
  return ['ARS', 'MEP', 'CCL', 'CRYPTO'];
}
// Sugeridas al crear: broker argentino pesos + MEP + CCL; banco pesos + MEP; exterior dólares;
// billeteras y custodia: las elige el usuario
export function defaultPfCcys(kind, country) {
  if (kind === 'wallet' || kind === 'custody') return [];
  if (country === 'EXT') return ['CCL'];
  return kind === 'bank' ? ['ARS', 'MEP'] : ['ARS', 'MEP', 'CCL'];
}
// Las de la cartera; las carteras anteriores a esta opción se deducen de sus cuentas y operaciones
export function pfCcys(state, pf) {
  if (!pf) return [];
  if (pf.ccys) return pf.ccys;
  const set = new Set(defaultPfCcys(pf.kind, pf.country));
  for (const c of state.cash) if (c.pid === pf.id) set.add(c.ccy);
  if (pf.kind === 'wallet' || state.txs.some((t) => t.pid === pf.id && state.instruments[t.key]?.type === 'CRYPTO')) set.add('CRYPTO');
  if (!set.size) pfCcyChoices(pf).forEach((k) => set.add(k));
  return PF_CCYS.filter((k) => set.has(k));
}
// Monedas en que se operan activos en esa cartera (ARS, MEP o CCL)
export function pfTradeCcys(state, pf) {
  const cc = pfCcys(state, pf);
  const out = ['ARS', 'MEP', 'CCL'].filter((k) => cc.includes(k));
  if (!out.some((k) => k !== 'ARS') && (cc.some((k) => k === 'USDB' || k === 'EUR' || k === 'CRYPTO') || !out.length)) out.push(pf?.usd || 'CCL');
  return out;
}
// Tipos de activo que se pueden cargar en la cartera
export function pfTypes(state, pf) {
  const crypto = pfCcys(state, pf).includes('CRYPTO');
  const base = pf?.kind === 'custody' ? ['GOLD', 'OTHER']
    : pf?.kind === 'wallet' ? ['OTHER']
    : pf?.country === 'EXT' ? ['STOCK_US', 'OPTION', 'GOLD', 'OTHER']
    : Object.keys(TYPES).filter((k) => k !== 'CRYPTO');
  return Object.keys(TYPES).filter((k) => base.includes(k) || (k === 'CRYPTO' && crypto));
}

export const GRAMS_PER_OZ = 31.1034768;

// Ratios CEDEAR de referencia (CEDEARs por acción subyacente). Pueden cambiar
// con splits: la app muestra además un ratio estimado con precios de mercado y
// el usuario puede corregir cualquiera en el instrumento.
export const CEDEAR_RATIOS = {
  AAPL: 20, MSFT: 30, GOOGL: 58, AMZN: 144, META: 24, MELI: 120, KO: 5,
  SPY: 60, QQQ: 20, GLD: 50, DIA: 20, IWM: 10, EEM: 5, BRKB: 22, JPM: 15, V: 18,
  MA: 33, DIS: 12, BABA: 9, AMD: 10, XOM: 10, PFE: 4, MCD: 24, PG: 15,
  JNJ: 15, NFLX: 48, WMT: 18,
};

// Símbolo -> id de CoinGecko para las cripto más comunes.
export const CRYPTO_IDS = {
  BTC: 'bitcoin', ETH: 'ethereum', USDT: 'tether', USDC: 'usd-coin',
  SOL: 'solana', BNB: 'binancecoin', XRP: 'ripple', ADA: 'cardano',
  DOGE: 'dogecoin', DOT: 'polkadot', MATIC: 'matic-network', LTC: 'litecoin',
  AVAX: 'avalanche-2', LINK: 'chainlink', DAI: 'dai', PAXG: 'pax-gold',
  TRX: 'tron', TON: 'the-open-network',
};

// Clase de una cripto para la composición: Bitcoin, stablecoin o altcoin (el resto).
export const STABLECOINS = new Set(['USDT', 'USDC', 'DAI', 'BUSD', 'TUSD', 'FDUSD', 'PYUSD', 'USDP', 'USDE', 'USDS', 'USDD', 'GUSD']);
export const CRYPTO_CLASSES = { BTC: 'Bitcoin', ALT: 'Altcoin', STABLE: 'Stablecoin' };
export function cryptoClass(inst) {
  const sym = String(inst.symbol || '').toUpperCase();
  if (sym === 'BTC') return 'BTC';
  return STABLECOINS.has(sym) ? 'STABLE' : 'ALT';
}

// Comisiones típicas, editables por cartera.
//   pct       % sobre el monto bruto
//   min       mínimo por operación (en la moneda de la operación)
//   perUnit   fijo por unidad (por contrato en opciones, por acción en EE.UU.)
//   fixed     fijo por orden
//   marketPct derechos de mercado %
//   ivaPct    IVA sobre comisión y derechos
export const FEE_PRESETS = {
  AR:  { pct: 0.5, min: 0, perUnit: 0, fixed: 0, marketPct: 0.08, ivaPct: 21 },
  EXT: { pct: 0,   min: 0, perUnit: 0.65, fixed: 0, marketPct: 0, ivaPct: 0 },
  NONE:{ pct: 0,   min: 0, perUnit: 0, fixed: 0, marketPct: 0, ivaPct: 0 },
};

export const PORTFOLIO_KINDS = {
  broker: 'Broker',
  bank: 'Banco',
  wallet: 'Billetera / exchange',
  custody: 'Custodia propia (caja fuerte, cold wallet)',
};

export function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Carteras ocultas (desde Configuración): la app se comporta como si no existieran
export const visiblePfs = (state) => state.portfolios.filter((p) => !p.hidden);
// las visibles como filtro de carteras (null = todas: no hay ocultas)
export function visiblePids(state) {
  const vis = visiblePfs(state);
  return vis.length < state.portfolios.length ? new Set(vis.map((p) => p.id)) : null;
}

// Última actividad de una cartera: operación, movimiento de efectivo o saldo cargado (fecha ISO o null)
export function lastActivity(state, pid) {
  const accs = new Set(state.cash.filter((c) => c.pid === pid).map((c) => c.id));
  let last = null;
  const see = (d) => { if (d && (!last || d > last)) last = d; };
  for (const t of state.txs) if (t.pid === pid) see(t.date);
  for (const m of state.cashMoves || []) if (accs.has(m.cashId)) see(m.date);
  for (const c of state.cash) if (c.pid === pid) see(c.date);
  return last;
}

// Recordatorio de respaldo: vence BACKUP_DAYS después del último descargado ("Más tarde" lo
// pospone BACKUP_SNOOZE). Sin fecha guardada (nunca se descargó uno) se muestra ya.
export const BACKUP_DAYS = 30;
export const BACKUP_SNOOZE = 7;
export function addDays(d, n) {
  const x = new Date(d + 'T12:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);
export const backupDue = (state, d = today()) => state.txs.length > 0 && !(state.settings.backupDue > d);

// Paneles del Resumen y columnas de Posiciones que se pueden mostrar u ocultar
export const PANELS = {
  totales: 'Totales (ARS · MEP · CCL)',
  composicion: 'Composición por tipo y cartera',
  cobros: 'Próximos cobros y vencimientos',
  pnl: 'Ganancia / pérdida por activo',
};
export const POS_COLUMNS = {
  avg: 'Precio promedio', price: 'Precio actual', value: 'Valor (ARS · MEP · CCL)',
  pnl: 'Ganancia / pérdida', bar: 'Barras', weight: 'Peso %',
};

export function defaultUI() {
  return {
    theme: 'dark',          // 'dark' | 'light' | 'system'
    font: 'medium',         // 'small' | 'medium' | 'large'
    density: 'comfortable', // 'comfortable' | 'compact'
    width: 'full',          // 'full' | 'center'
    cols: 2,                // columnas del Resumen debajo de los totales
    panels: Object.keys(PANELS).map((id) => ({ id, on: true })),
    collapsed: [],          // secciones de Configuración cerradas
    columns: Object.fromEntries(Object.keys(POS_COLUMNS).map((k) => [k, true])),
  };
}

export function emptyState() {
  return {
    version: 1,
    settings: {
      refresh: 'start',      // 'start' | 'interval' | 'manual' (100% offline)
      lockMinutes: 5,        // con PIN: minutos sin actividad hasta bloquear
      minutes: 15,
      fxSide: 'venta',       // 'venta' | 'compra' | 'medio'
      cashUsd: 'blue',       // cotización de los dólares billete: 'blue' | 'oficial' | 'mep'
      pnlBasis: 'MEP',       // moneda del gráfico de ganancias
      sources: { fx: true, ar: true, us: true, crypto: true, gold: true, fxHist: true, finnhub: true },
      ui: defaultUI(),
    },
    portfolios: [],
    instruments: {},
    txs: [],
    cash: [],
    cashMoves: [],           // ingresos y egresos de cada cuenta de efectivo
    flows: [],
    quotes: { fx: null, prices: {}, ts: null, log: [] },
    snapshots: {},
    yearEnd: {},
    imports: [],             // archivos de brokers importados (para poder deshacerlos)
    selection: [],           // ids de carteras visibles; vacío = todas
  };
}

// Clave única de instrumento: TIPO:TICKER (el CEDEAR NVDA y la acción NVDA de
// EE.UU. son instrumentos distintos). Opciones: SUBYACENTE YYYY-MM-DD C/P STRIKE
export function instrumentKey(type, symbol, opt) {
  const s = String(symbol || '').trim().toUpperCase();
  if (type === 'OPTION' && opt) return `${s} ${opt.expiry} ${opt.right}${Number(opt.strike)}`;
  return `${type}:${s}`;
}

// Plazo fijo y caución: cada colocación es un instrumento propio con
// deposit = { tna, start, days }. Se compra capital a precio 1 y se valúa con el
// interés simple devengado: 1 + TNA × días transcurridos / 365 (tope: el plazo).
export const isDeposit = (inst) => inst?.type === 'PF' || inst?.type === 'CAUCION';

export function depositMaturity(dep) {
  const d = new Date(dep.start + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + Number(dep.days || 0));
  return d.toISOString().slice(0, 10);
}

export function depositFactor(dep, asOf) {
  const elapsed = Math.round((Date.parse(asOf + 'T12:00:00Z') - Date.parse(dep.start + 'T12:00:00Z')) / 86400000);
  const days = Math.max(0, Math.min(elapsed, Number(dep.days || 0)));
  return 1 + (Number(dep.tna || 0) / 100) * days / 365;
}

// Factor de una operación: importe = cantidad × precio × unitFactor
export function unitFactor(inst) {
  const t = TYPES[inst.type] || TYPES.OTHER;
  const mult = inst.type === 'OPTION' ? Number(inst.option?.multiplier || 100) : 1;
  return mult / (inst.basis || t.basis);
}

// Factor de la cotización: valor = cantidad × cotización × quoteFactor.
// Difiere de unitFactor sólo en el oro: se compra por pieza pero cotiza por onza fina.
export function quoteFactor(inst) {
  return inst.type === 'GOLD' ? goldFineOz(inst) : unitFactor(inst);
}

// Onzas troy finas por pieza de oro
export function goldFineOz(inst) {
  const g = inst.gold || {};
  const w = Number(g.weight || 0);
  const oz = g.unit === 'oz' ? w : w / GRAMS_PER_OZ;
  return oz * Number(g.fineness ?? 0.999);
}
