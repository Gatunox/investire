// Cotizaciones remotas. Es lo ÚNICO que la app trae de internet: nunca se envía
// ningún dato del usuario, sólo se piden listas públicas de precios.
import { CRYPTO_IDS, TYPES, CEDEAR_RATIOS, instrumentKey } from './model.js';
import { pickRate, rateAt } from './fx.js';

const D912 = 'https://data912.com/live/';
const FINNHUB = 'https://finnhub.io/api/v1/quote';
export const AR_LISTS = ['arg_cedears', 'arg_stocks', 'arg_bonds', 'arg_corp', 'arg_notes'];

export const SOURCES = [
  { id: 'fx', name: 'DolarApi', site: 'https://dolarapi.com', urls: ['https://dolarapi.com/v1/dolares', 'https://dolarapi.com/v1/cotizaciones/eur'],
    gives: 'Dólar MEP (bolsa), CCL, oficial, blue y cripto; euro oficial' },
  { id: 'ar', name: 'Data912', site: 'https://data912.com', urls: AR_LISTS.map((l) => D912 + l),
    gives: 'CEDEARs, acciones argentinas, bonos, ONs y letras (BYMA, puede tener demora)' },
  { id: 'us', name: 'Data912', site: 'https://data912.com', urls: [D912 + 'usa_stocks'],
    gives: 'Acciones de EE.UU. y algunos ETFs (y precio del subyacente de los CEDEARs). Lo que no trae y tiene CEDEAR se aproxima: CEDEAR × ratio ÷ CCL' },
  { id: 'crypto', name: 'CoinGecko', site: 'https://www.coingecko.com', urls: ['https://api.coingecko.com/api/v3/simple/price'],
    gives: 'Criptomonedas en USD con variación 24 h' },
  { id: 'gold', name: 'Gold-API', site: 'https://gold-api.com', urls: ['https://api.gold-api.com/price/XAU'],
    gives: 'Onza troy de oro (XAU) en USD' },
  { id: 'fxHist', name: 'ArgentinaDatos', site: 'https://argentinadatos.com',
    urls: ['https://api.argentinadatos.com/v1/cotizaciones/dolares/bolsa', 'https://api.argentinadatos.com/v1/cotizaciones/dolares/contadoconliqui'],
    gives: 'MEP y CCL históricos: fijan el tipo de cambio de cada operación según su fecha' },
  { id: 'finnhub', name: 'Finnhub', site: 'https://finnhub.io', urls: [FINNHUB],
    gives: 'Acciones y ETFs de EE.UU. que no trae Data912 (GLD, VT…). Necesita tu clave gratuita de finnhub.io', key: true },
];

async function getJSON(url, timeout = 20000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

// Listas de mercado en memoria (también alimentan el autocompletado de tickers)
export const market = { ar: {}, arRaw: {}, us: {}, ts: null };

function lastPrice(x) {
  if (x.c != null && x.c > 0) return x.c;
  if (x.px_bid > 0 && x.px_ask > 0) return (x.px_bid + x.px_ask) / 2;
  return null;
}

// Moneda de un ticker de BYMA según el sufijo: "AL30D"/"YMCXD" en MEP,
// "AL30C"/"YMCXC" en CCL. Sólo si existe una especie hermana (AL30, YMCXO,
// o la par D/C) en la misma lista: así "YPFD" (pesos) no se confunde.
export function arCcy(symbol) {
  const last = symbol.slice(-1);
  if (symbol.length < 3 || (last !== 'D' && last !== 'C')) return 'ARS';
  const list = market.arRaw[symbol]?.list;
  const base = symbol.slice(0, -1);
  const twin = base + (last === 'D' ? 'C' : 'D');
  const sib = list && [base, base + 'O', twin].some((s) => market.arRaw[s]?.list === list);
  if (!sib) return 'ARS';
  return last === 'D' ? 'MEP' : 'CCL';
}

// Especie en pesos de un ticker de BYMA (es el mismo título, otra moneda de pago):
// AL30D / AL30C → AL30, y en las ONs YMCJD / YMCJC (o YMCJ a secas) → YMCJO.
export function arBase(symbol) {
  const raw = market.arRaw;
  if (!symbol) return symbol;
  if (arCcy(symbol) !== 'ARS') {
    const base = symbol.slice(0, -1);
    return [base, base + 'O'].find((x) => raw[x]?.list === raw[symbol].list) || symbol;
  }
  return !raw[symbol] && raw[symbol + 'O']?.list === 'arg_corp' ? symbol + 'O' : symbol;
}

// Junta instrumentos cargados con el ticker en dólares (AL30D) con su especie (AL30):
// las operaciones pasan a la especie y conservan su moneda. Devuelve true si cambió algo.
export function mergeArTwins(state) {
  if (!market.ts) return false;
  let changed = false;
  for (const inst of Object.values(state.instruments)) {
    if (TYPES[inst.type]?.src !== 'ar') continue;
    const base = arBase(inst.symbol);
    if (base === inst.symbol) continue;
    const key = instrumentKey(inst.type, base);
    if (!state.instruments[key]) {
      state.instruments[key] = { ...inst, key, symbol: base };
      delete state.instruments[key].quoteCcy;
      const q = arQuote(base);
      if (q) state.quotes.prices[key] = { ...q, ts: market.ts, src: 'Data912' };
    }
    for (const t of state.txs) if (t.key === inst.key) t.key = key;
    delete state.instruments[inst.key];
    delete state.quotes.prices[inst.key];
    changed = true;
  }
  return changed;
}

// Para un ticker argentino: precio y moneda
export function arQuote(symbol) {
  const x = market.arRaw[symbol];
  if (!x) return null;
  const price = lastPrice(x);
  if (price == null) return null;
  return { price, ccy: arCcy(symbol), pct: x.pct_change ?? null };
}

// Listas de BYMA: precios y a qué tipo de activo pertenece cada ticker
export async function loadArLists() {
  const lists = await Promise.all(AR_LISTS.map((l) => getJSON(D912 + l).then((rows) => ({ l, rows }))));
  market.arRaw = {}; market.ar = {};
  for (const { l, rows } of lists) for (const x of rows) {
    market.arRaw[x.symbol] = { ...x, list: l };
    market.ar[x.symbol] = lastPrice(x);
  }
  market.ts = new Date().toISOString();
}

// Trae todo lo que hace falta para los instrumentos cargados.
// Devuelve { fx, prices, log } — prices sólo incluye lo que se pudo obtener.
export async function fetchQuotes(state) {
  const on = state.settings.sources;
  const insts = Object.values(state.instruments);
  const has = (src) => insts.some((i) => (TYPES[i.type]?.src || 'manual') === src);
  const hasCedear = insts.some((i) => i.type === 'CEDEAR');
  const log = [];
  const prices = {};
  let fx = null;
  const now = new Date().toISOString();
  const side = state.settings.fxSide;

  const jobs = [];

  if (on.fx) {
    const eur = getJSON(SOURCES[0].urls[1]).catch(() => null); // si falla, el resto del TC sigue
    jobs.push(Promise.all([getJSON(SOURCES[0].urls[0]), eur]).then(([rows, eurRow]) => {
      const by = Object.fromEntries(rows.map((r) => [r.casa, r]));
      fx = {
        mep: pickRate(by.bolsa, side), ccl: pickRate(by.contadoconliqui, side),
        oficial: pickRate(by.oficial, side), blue: pickRate(by.blue, side), cripto: pickRate(by.cripto, side),
        eur: pickRate(eurRow, side) || undefined,
        ts: by.bolsa?.fechaActualizacion || now, src: 'DolarApi',
      };
      log.push({ src: 'DolarApi', ok: true, n: rows.length });
    }).catch((e) => log.push({ src: 'DolarApi', ok: false, err: String(e.message || e) })));
  }

  if (on.ar && (has('ar') || hasCedear || has('us'))) { // con acciones de EE.UU.: para aproximar las que no trae Data912
    jobs.push(loadArLists().then(() => {
        log.push({ src: 'Data912 BYMA', ok: true, n: Object.keys(market.arRaw).length });
      }).catch((e) => log.push({ src: 'Data912 BYMA', ok: false, err: String(e.message || e) })));
  }

  if (on.us && (has('us') || hasCedear)) {
    jobs.push(getJSON(D912 + 'usa_stocks').then((rows) => {
      market.us = {};
      market.usRaw = {};
      for (const x of rows) { market.us[x.symbol] = lastPrice(x); market.usRaw[x.symbol] = x; }
      log.push({ src: 'Data912 USA', ok: true, n: rows.length });
    }).catch((e) => log.push({ src: 'Data912 USA', ok: false, err: String(e.message || e) })));
  }

  const cryptos = insts.filter((i) => i.type === 'CRYPTO');
  if (on.crypto && cryptos.length) {
    const ids = [...new Set(cryptos.map(cgId))];
    const url = `${SOURCES[3].urls[0]}?ids=${ids.map(encodeURIComponent).join(',')}&vs_currencies=usd&include_24hr_change=true`;
    jobs.push(getJSON(url).then((d) => {
      for (const i of cryptos) {
        const r = d[cgId(i)];
        if (r?.usd) prices[i.key] = { price: r.usd, ccy: 'USD', pct: r.usd_24h_change ?? null, ts: now, src: 'CoinGecko' };
      }
      log.push({ src: 'CoinGecko', ok: true, n: Object.keys(d).length });
    }).catch((e) => log.push({ src: 'CoinGecko', ok: false, err: String(e.message || e) })));
  }

  if (on.gold && has('gold')) {
    jobs.push(getJSON(SOURCES[4].urls[0]).then((d) => {
      for (const i of insts.filter((x) => x.type === 'GOLD')) prices[i.key] = { price: d.price, ccy: 'USD', ts: d.updatedAt || now, src: 'Gold-API' };
      log.push({ src: 'Gold-API', ok: true, n: 1 });
    }).catch((e) => log.push({ src: 'Gold-API', ok: false, err: String(e.message || e) })));
  }

  await Promise.all(jobs);

  // Acciones / ETFs de EE.UU. que Data912 no trae: Finnhub (con clave) y si no, aproximado por su CEDEAR
  const usMissing = [...new Set(insts.filter((i) => TYPES[i.type]?.src === 'us' && !market.us[i.symbol]).map((i) => i.symbol))];
  const token = (state.settings.finnhubKey || '').trim();
  const fh = {};
  if (on.us && on.finnhub && token && usMissing.length) {
    let err = null;
    await Promise.all(usMissing.map((sym) => getJSON(`${FINNHUB}?symbol=${encodeURIComponent(sym)}&token=${encodeURIComponent(token)}`)
      .then((d) => { if (d?.c > 0) fh[sym] = d; }).catch((e) => { err = err || e; })));
    if (err && !Object.keys(fh).length) log.push({ src: 'Finnhub', ok: false, err: /HTTP 40[13]/.test(err.message) ? 'clave inválida' : String(err.message || err) });
    else log.push({ src: 'Finnhub', ok: true, n: Object.keys(fh).length });
  }
  const ccl = fx?.ccl || state.quotes.fx?.ccl;
  const spread = cedearSpread(ccl);

  for (const i of insts) {
    const src = TYPES[i.type]?.src;
    if (src === 'ar' && market.ts) {
      const q = arQuote(i.symbol);
      if (q) prices[i.key] = { ...q, ccy: i.quoteCcy || q.ccy, ts: now, src: 'Data912' };
    } else if (src === 'us' && market.us[i.symbol]) {
      const x = market.usRaw[i.symbol];
      prices[i.key] = { price: market.us[i.symbol], ccy: 'USD', pct: x?.pct_change ?? null, ts: now, src: 'Data912' };
    } else if (src === 'us' && fh[i.symbol]) {
      const d = fh[i.symbol];
      prices[i.key] = { price: d.c, ccy: 'USD', pct: d.dp ?? null, ts: d.t ? new Date(d.t * 1000).toISOString() : now, src: 'Finnhub' };
    } else if (src === 'us') {
      const q = fromCedear(i.symbol, ccl, cedearRatioOf(state, i.symbol));
      if (q) prices[i.key] = { ...q, ts: now, src: 'CEDEAR ÷ CCL', approx: spread };
    }
  }
  return { fx, prices, log, ts: now };
}

// Ratio de un CEDEAR: el cargado en un instrumento de la cartera o el de la tabla
function cedearRatioOf(state, symbol) {
  const own = Object.values(state.instruments).find((x) => x.type === 'CEDEAR' && x.symbol === symbol && Number(x.ratio) > 0);
  return Number(own?.ratio) || CEDEAR_RATIOS[symbol] || null;
}

// Precio en USD de una acción de EE.UU. a partir de su CEDEAR en BYMA: precio × ratio ÷ CCL
export function fromCedear(symbol, ccl, ratio) {
  const x = market.arRaw[symbol];
  if (!x || x.list !== 'arg_cedears' || !(ccl > 0) || !(ratio > 0)) return null;
  const p = lastPrice(x);
  return p ? { price: (p * ratio) / ccl, ccy: 'USD', pct: x.pct_change ?? null } : null;
}

// Margen del precio aproximado, en %: cuánto se apartan hoy (percentil 90) los CEDEARs que
// cotizan en los dos mercados. Con pocos casos para comparar, 1%.
export function cedearSpread(ccl) {
  const d = [];
  for (const [sym, ratio] of Object.entries(CEDEAR_RATIOS)) {
    const q = fromCedear(sym, ccl, ratio);
    const u = market.us[sym];
    if (q && u > 0 && market.arRaw[sym]?.v > 0) d.push(Math.abs(q.price / u - 1) * 100);
  }
  if (d.length < 5) return 1;
  d.sort((a, b) => a - b);
  return Math.max(0.1, Math.round(d[Math.floor(0.9 * (d.length - 1))] * 10) / 10);
}

export function cgId(inst) {
  return inst.cgId || CRYPTO_IDS[inst.symbol] || inst.symbol.toLowerCase();
}

// ── TC histórico ─────────────────────────────────────────────────────────
const HIST_KEY = 'investire:fxhist';
let hist = null;

function loadHist() {
  if (hist) return hist;
  try { hist = JSON.parse(localStorage.getItem(HIST_KEY)) || null; } catch { hist = null; }
  return hist;
}

export async function ensureFxHistory(force = false) {
  const h = loadHist();
  const todayStr = new Date().toISOString().slice(0, 10);
  if (h && h.fetched === todayStr && !force) return h;
  const [mep, ccl] = await Promise.all(SOURCES[5].urls.map((u) => getJSON(u, 30000)));
  hist = { fetched: todayStr, mep, ccl };
  try { localStorage.setItem(HIST_KEY, JSON.stringify(hist)); } catch { /* lleno: queda en memoria */ }
  return hist;
}

export function fxAt(date, side) {
  const h = loadHist();
  if (!h) return null;
  const mep = rateAt(h.mep, date, side);
  const ccl = rateAt(h.ccl, date, side);
  return mep && ccl ? { mep, ccl } : null;
}
