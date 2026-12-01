// Comisiones: cálculo a partir de la configuración de la cartera e inferencia
// a partir de lo que realmente cobró el broker.

// Formas de cobrar la comisión que puede tener una cartera (las de valor distinto de cero).
// El mínimo, los derechos de mercado y el IVA no son una forma: se aplican sobre la que se elija.
export const FEE_MODES = { pct: 'Porcentaje', unit: 'Por unidad', fixed: 'Fijo por orden' };
export function feeModes(cfg) {
  if (!cfg) return [];
  const m = [];
  if (Number(cfg.pct) > 0) m.push('pct');
  if (Number(cfg.perUnit) > 0) m.push('unit');
  if (Number(cfg.fixed) > 0) m.push('fixed');
  return m;
}

// gross: monto bruto de la operación (cantidad × precio × factor), en su moneda
// qty:   unidades (contratos en opciones)
// mode:  'pct' | 'unit' | 'fixed' aplica sólo esa forma; 'none' = sin comisión; sin indicar = todas
export function calcFee(cfg, gross, qty, mode) {
  if (!cfg || mode === 'none') return 0;
  const g = Math.abs(Number(gross) || 0);
  const pct = (Number(cfg.pct) || 0) / 100;
  const min = Number(cfg.min) || 0;
  const byPct = g * pct, byUnit = Math.abs(Number(qty) || 0) * (Number(cfg.perUnit) || 0), fixed = Number(cfg.fixed) || 0;
  const commission = !mode ? Math.max(min, byPct) + byUnit + fixed // todas juntas (operaciones viejas)
    : Math.max(min, { pct: byPct, unit: byUnit, fixed }[mode] || 0);
  const market = g * ((Number(cfg.marketPct) || 0) / 100);
  const iva = (commission + market) * ((Number(cfg.ivaPct) || 0) / 100);
  const total = commission + market + iva;
  return round2(total);
}

// net: importe total del boleto (lo que se debitó en una compra o se acreditó en una venta)
// Devuelve la comisión implícita y el % efectivo sobre el bruto.
export function inferFee(side, gross, net) {
  const g = Math.abs(Number(gross) || 0);
  const n = Math.abs(Number(net) || 0);
  if (!g || !n) return null;
  const fee = side === 'SELL' ? g - n : n - g;
  return { fee: round2(fee), pct: g ? (fee / g) * 100 : 0 };
}

// % efectivo promedio que cobró una cartera, mirando sus operaciones con comisión
export function effectiveFeePct(txs, instruments, unitFactor) {
  // promedio simple de % por operación: las operaciones pueden estar en monedas distintas
  let sum = 0, n = 0;
  for (const t of txs) {
    if (t.kind !== 'BUY' && t.kind !== 'SELL') continue;
    const inst = instruments[t.key];
    if (!inst || !t.fee) continue;
    const gross = Math.abs(t.qty * t.price * unitFactor(inst));
    if (!gross) continue;
    sum += (Number(t.fee) / gross) * 100;
    n++;
  }
  return n ? { pct: sum / n, n } : null;
}

const round2 = (x) => Math.round(x * 100) / 100;
