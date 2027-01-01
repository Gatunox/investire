// Datos ficticios con el formato de los Excel de Balanz.
const OH = ['Operacion', 'Estado', 'id Orden', 'Ticker', 'Moneda', 'Fecha', 'Hora', 'Cantidad', 'Precio', 'Monto', 'Precio Operado', 'Cantidad Operada'];
export const ORDERS = {
  ordenes: [OH,
    ['Compra 24hs', 'Rechazada', 20, 'YM44O', 'US Dollar (Cable)', '2026-12-30', '13:22:16', 900, 1.06, 954, -1, -1],
    ['Caución Colocadora 5 días', 'Ejecutada', 19, 'PESOS', 'Pesos', '2026-12-23', '15:05:51', 500000, 24, 501643.835616, 24, 500000],
    ['Compra 24hs', 'Ejecutada', 18, 'XLU', 'Pesos', '2026-12-23', '12:45:46', 10, 5080, 50800, 5085.123456, 10],
    ['Compra Pack', 'Ejecutada', 17, 'SyP500-EW | Pesos CEDEAR', 'Pesos', '2026-12-23', '12:45:46', 1, 1213850, 1213850, -1, -1],
    ['Caución Colocadora 24hs', 'Ejecutada', 16, 'PESOS', 'Pesos', '2026-12-22', '11:43:30', 500000, 22, 500301.369863, 22, 500000],
    ['Rescate a Cuenta Balanz', 'Ejecutada', 15, 'BCAHA', 'Pesos', '2026-11-25', '10:11:54', 1000.539416, 258.789658, 258929.25, 258.963413, 1000.539416],
    ['Transferencia', 'Ejecutada', 14, null, 'Pesos', '2026-10-27', '11:45:38', 7000, -1, 7000, -1, -1],
    ['Suscripción Desde Cuenta Balanz', 'Ejecutada', 13, 'BCAHA', 'Pesos', '2026-10-23', '09:24:33', -1, -1, 255573.57, 255.435783, 1000.539416],
    ['Compra CI', 'Ejecutada', 12, 'TZXD8', 'Pesos', '2026-10-16', '12:08:42', 7000, 0.89, 6230, 0.89, 7000],
    ['Venta CI', 'Ejecutada', 11, 'QQQ', 'Pesos', '2026-10-14', '14:00:13', 4, 59000, 236000, 59000, 4]],
};

const HH = ['Ticker', 'Tipo de Instrumento', 'Descripcion', 'Nominales', 'Garantías', 'Precio', 'Fecha', 'Porcentaje de tenencia', 'Precio promedio de compra', 'Valor actual', 'Valor inicial', 'Rendimiento', 'Variación (%)', 'Porcentaje de rendimiento', 'Días promedio de tenencia', 'TNA', 'Moneda'];
const row = (t, k, d, q, p, pct, avg, days, m) => [t, k, d, q, 0, p, '30/12/2026', pct, avg, q * p, q * avg, 0, '=0.00 (0.00%)', 0, days, '1%', m];
export const HOLDINGS = {
  'Mis Instrumentos': [HH,
    row('TZXD8', 'Bonos', 'BONO TESORO NACIONAL CERO CUPON AJUSTABLE CER 15/12/28 $', 7000, 0.918, 0.64, 0.89, 76, 'Pesos'),
    row('YM44O', 'Corporativos', 'ON YPF SOCIEDAD ANONIMA 7.55% VTO.18/06/35', 200, 1670, 33.4, 1540.4, 83, 'US Dollar (Cable)'),
    row('NVDA', 'Cedears', 'CEDEAR NVIDIA CORPORATION', 50, 9965, 49.83, 13805.00829168, 221.02, 'Pesos'),
    row('XLU', 'Cedears', 'CEDEAR UTILITIES SELECT SECTOR SPDR FUND', 20, 5000, 10, 4566.40741564, 278.67, 'Dólares'),
    row('ESTRA3A', 'Fondos', 'Latam Clase A', 37.123456, 1.072273, 6.61, 1.078502, 112, 'Dólares')],
};

// "Movimientos": el primer encabezado puede venir con otro nombre
const MH = ['Descripcion', 'Ticker', 'Tipo de Instrumento', 'Concertacion', 'Cantidad', 'Precio', 'Liquidacion', 'Moneda', 'Importe'];
const mv = (desc, date, cash, { t = null, k = null, q = 0, p = -1, end = date, m = 'Pesos' } = {}) => [desc, t, k, date, q, p, end, m, cash];
export const MOVES = {
  movimientos: [MH,
    mv('Recibo de Cobro / 3461600', '2026-12-30', 250000),
    mv('Dividendo en efectivo / NVDA', '2026-12-24', 1.25, { t: 'NVDA', k: 'Cedears', m: 'Dólares C.V. 7000' }),
    mv('Dividendo en efectivo / NVDA', '2026-12-24', -35.5, { t: 'NVDA', k: 'Cedears' }),
    mv('Boleto / 103 / APCOLCON / 0 / $', '2026-12-23', -500000),
    mv('Boleto / 104 / APCOLFUT / 5 / $', '2026-12-23', 501500.25, { end: '2026-12-28' }),
    mv('Boleto / 105 / COMPRA / 1 / XLU / $', '2026-12-23', -51208.13, { t: 'XLU', k: 'Cedears', q: 10, p: 5085.123456, end: '2026-12-28' }),
    mv('Boleto / 101 / APCOLCON / 0 / $', '2026-12-22', -500000),
    mv('Boleto / 102 / APCOLFUT / 1 / $', '2026-12-22', 500250, { end: '2026-12-23' }),
    mv('Comprobante de Pago / 55', '2026-12-10', -7000),
    mv('Cargo raro / 9', '2026-12-09', -10),
    mv('Boleto / 90 / COMPRA / 0 / TZXD8 / $', '2026-10-16', -6261.15, { t: 'TZXD8', k: 'Bonos', q: 7000, p: 89 }),
    mv('Boleto / 89 / VENTA / 0 / QQQ / $', '2026-10-14', 234820, { t: 'QQQ', k: 'Cedears', q: 4, p: 59000 })],
};

const usd = { m: 'Dólares' };
export const MOVES2 = {
  movimientos: [MH,
    mv('Boleto / 201 / APCOLCON / 0 / $', '2026-12-04', -300000),
    mv('Boleto / 202 / APCOLFUT / 5 / $', '2026-12-04', 100273.97, { end: '2026-12-09' }), // 20 %
    mv('Boleto / 203 / APCOLFUT / 31 / $', '2026-12-04', 203397.26, { end: '2027-01-04' }),
    mv('Liquidación de Rescate / 24 / BALANZ CAPITAL AHORRO A', '2026-11-25', 260000, { t: 'BCAHA', k: 'Fondos', q: 1000.5, p: 259.87 }),
    mv('Rescate a Balanz', '2026-11-25', -260000, { t: 'BCAHA', k: 'Fondos' }),
    mv('Recibo de Cobro / 77', '2026-11-25', 260000),
    mv('Liquidación de Suscripción / 22 / BALANZ CAPITAL AHORRO A', '2026-10-23', -255000),
    mv('Suscripción desde Balanz', '2026-10-23', 255000, { t: 'BCAHA', k: 'Fondos', q: 1000.5, p: 254.87 }),
    mv('Boleto / 180 / COMPRA / 1 / TLCPO / usd', '2026-09-09', -1030, { ...usd, t: 'TLCPO', k: 'Corporativos', q: 1000, p: 1.03 }),
    mv('Boleto / 180 / COMPRA / 1 / TLCPO / usd', '2026-09-09', -7500, { t: 'TLCPO', k: 'Corporativos', q: 1000, p: 1.03 }),
    mv('Boleto / 170 / LICITACION / 1 / YM41O / usd', '2026-09-01', -500, { ...usd, t: 'YM41O', k: 'Corporativos', q: 500, p: 100 }),
    mv('Movimiento Manual / Renta CV 7.000 a Cable', '2026-07-30', 26.02, { m: 'US Dollar (Cable)' }),
    mv('Movimiento Manual / Renta CV 7.000 a Cable', '2026-07-30', -26.02, { m: 'Dólares C.V. 7000' }),
    mv('Liquidación de Suscripción / 11 / Balanz Otro', '2026-08-31', -100, usd)],
};
