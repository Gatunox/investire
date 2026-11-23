// Comisiones: cálculo a partir de la configuración de la cartera e inferencia
// a partir de lo que realmente cobró el broker.

// gross: monto bruto de la operación (cantidad × precio × factor), en su moneda
// qty:   unidades (contratos en opciones)
export function calcFee(cfg, gross, qty) {
  if (!cfg) return 0;
  const g = Math.abs(Number(gross) || 0);
  const pct = (Number(cfg.pct) || 0) / 100;
  const commission = Math.max(Number(cfg.min) || 0, g * pct)
    + Math.abs(Number(qty) || 0) * (Number(cfg.perUnit) || 0)
    + (Number(cfg.fixed) || 0);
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
