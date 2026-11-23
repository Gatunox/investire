// Conversión de monedas con ARS como pivote.
// fx = { mep: pesos por USD MEP, ccl: pesos por USD CCL }

export const ZERO = Object.freeze({ ARS: 0, MEP: 0, CCL: 0 });

export function conv(amount, ccy, fx) {
  const a = Number(amount) || 0;
  if (!fx || !fx.mep || !fx.ccl) {
    // sin tipo de cambio sólo se puede expresar la moneda original
    return { ARS: ccy === 'ARS' ? a : NaN, MEP: ccy === 'MEP' ? a : NaN, CCL: ccy === 'CCL' ? a : NaN };
  }
  const ars = ccy === 'ARS' ? a : ccy === 'MEP' ? a * fx.mep : a * fx.ccl;
  return { ARS: ars, MEP: ars / fx.mep, CCL: ars / fx.ccl };
}

export const add = (a, b) => ({ ARS: a.ARS + b.ARS, MEP: a.MEP + b.MEP, CCL: a.CCL + b.CCL });
export const sub = (a, b) => ({ ARS: a.ARS - b.ARS, MEP: a.MEP - b.MEP, CCL: a.CCL - b.CCL });
export const scale = (a, k) => ({ ARS: a.ARS * k, MEP: a.MEP * k, CCL: a.CCL * k });
export const neg = (a) => scale(a, -1);

// 'USD' en una cotización significa "el dólar de la cartera" (MEP o CCL)
export function resolveCcy(ccy, portfolio) {
  if (ccy === 'USD') return portfolio?.usd === 'MEP' ? 'MEP' : 'CCL';
  return ccy;
}

export function pickRate(row, side) {
  if (!row) return 0;
  if (side === 'compra') return Number(row.compra) || 0;
  if (side === 'medio') return ((Number(row.compra) || 0) + (Number(row.venta) || 0)) / 2;
  return Number(row.venta) || 0;
}

// Busca en una serie ordenada [{fecha, compra, venta}] el último valor <= date
export function rateAt(series, date, side) {
  if (!series?.length) return 0;
  let lo = 0, hi = series.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].fecha <= date) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans < 0 ? 0 : pickRate(series[ans], side);
}
