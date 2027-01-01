// Formato de números y fechas (es-AR) y escape de HTML.
const cache = {};
function nf(min, max) {
  const k = min + ':' + max;
  return (cache[k] ||= new Intl.NumberFormat('es-AR', { minimumFractionDigits: min, maximumFractionDigits: max }));
}

export function num(x, dec = 2) {
  if (x == null || !Number.isFinite(x)) return '—';
  return nf(dec, dec).format(x);
}

// cantidades: hasta 8 decimales, sin ceros de más
export function qty(x) {
  if (x == null || !Number.isFinite(x)) return '—';
  return nf(0, Math.abs(x) < 1 ? 8 : 4).format(x);
}

export const SYM = { ARS: '$', MEP: 'US$', CCL: 'US$', USDB: 'US$', EUR: '€' };

// Ojo de la barra superior: oculta los importes (no los activos ni los porcentajes)
let hidden = false;
export const hideValues = (on) => { hidden = !!on; };
export const valuesHidden = () => hidden;

export function money(x, ccy, dec) {
  if (x == null || !Number.isFinite(x)) return '—';
  if (hidden) return `${SYM[ccy] || ''} •••••`;
  const d = dec ?? (ccy === 'ARS' && Math.abs(x) >= 1000 ? 0 : 2);
  return `${SYM[ccy] || ''} ${num(x, d)}`;
}

export function signed(x, ccy, dec) {
  if (x == null || !Number.isFinite(x)) return '—';
  if (hidden) return money(x, ccy, dec);
  return (x > 0 ? '+' : x < 0 ? '−' : '') + money(Math.abs(x), ccy, dec);
}

export function pct(x, dec = 2) {
  if (x == null || !Number.isFinite(x)) return '—';
  return (x > 0 ? '+' : x < 0 ? '−' : '') + num(Math.abs(x), dec) + '%';
}

export function cls(x) {
  return !Number.isFinite(x) || Math.abs(x) < 1e-9 ? '' : x > 0 ? 'pos' : 'neg';
}

export function date(d) {
  if (!d) return '—';
  const [y, m, dd] = d.slice(0, 10).split('-');
  return `${dd}/${m}/${y}`;
}

export function ago(iso) {
  if (!iso) return 'nunca';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'recién';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return `hace ${Math.round(s / 86400)} d`;
}

// ratio de un CEDEAR: 24:1, o 1:3 si cada CEDEAR son varias acciones
export const ratioText = (r) => (r < 1 ? `1:${num(1 / r, 2).replace(/,00$/, '')}` : `${num(r, 2).replace(/,00$/, '')}:1`);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// número desde un input (acepta coma decimal). Con los dos separadores o varios puntos, el último es el
// decimal: 32.389,66 · 32,389.66 · 32.389.66; salvo 1.234.567, que son miles
export function parse(v) {
  if (v == null || v === '') return NaN;
  let s = String(v).trim().replace(/\s/g, '');
  const dot = s.lastIndexOf('.'), comma = s.lastIndexOf(',');
  if (comma >= 0 && dot > comma) s = s.replace(/,/g, '');
  else if (comma >= 0) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.indexOf('.') !== dot) s = s.slice(0, dot).replace(/\./g, '') + (s.length - dot === 4 ? '' : '.') + s.slice(dot + 1);
  return Number(s);
}
