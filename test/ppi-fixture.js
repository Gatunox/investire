// Arma un .xlsx mínimo y los datos ficticios de PPI que usan los tests.
import { deflateRawSync, crc32 } from 'node:zlib';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const col = (i) => String.fromCharCode(65 + i);

// { hoja: [[celda, …], …] } → ArrayBuffer de un .xlsx (textos en sharedStrings, como Excel)
export function xlsx(sheets) {
  const shared = [];
  const str = (v) => { let i = shared.indexOf(v); if (i < 0) i = shared.push(v) - 1; return i; };
  const names = Object.keys(sheets);
  const files = {};
  names.forEach((n, k) => {
    files[`xl/worksheets/sheet${k + 1}.xml`] = `<worksheet><sheetData>${sheets[n].map((r, y) => `<row r="${y + 1}">${r.map((v, x) => (v == null ? `<c r="${col(x)}${y + 1}" s="1"/>`
      : typeof v === 'number' ? `<c r="${col(x)}${y + 1}" s="2"><v>${v}</v></c>` : `<c r="${col(x)}${y + 1}" t="s"><v>${str(v)}</v></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  });
  files['xl/workbook.xml'] = `<workbook><sheets>${names.map((n, k) => `<sheet name="${esc(n)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets></workbook>`;
  files['xl/_rels/workbook.xml.rels'] = `<Relationships>${names.map((_, k) => `<Relationship Id="rId${k + 1}" Target="worksheets/sheet${k + 1}.xml"/>`).join('')}</Relationships>`;
  files['xl/sharedStrings.xml'] = `<sst>${shared.map((t) => `<si><t xml:space="preserve">${esc(t)}</t></si>`).join('')}</sst>`;
  const parts = [], dir = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), raw = Buffer.from(text), data = deflateRawSync(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, data); dir.push(c, n);
    at += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
  const all = Buffer.concat([...parts, cd, end]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
}

const H = ['Fecha', 'Descripción', 'Cantidad', 'Precio', 'Importe', 'Saldo', 'Moneda'];
// la primera fila y la primera columna van vacías, como en el archivo real
const sheet = (ccy, rows) => [[null], [null, ...H], ...rows.map(([f, d, q, p, i, s]) => [null, f, d, q, p, i, s, ccy])];
export const MOVES = {
  'Dolar MEP': sheet('Dolar MEP', [
    ['24/12/2026', 'Dividendo en efectivo / NVDA', 0, 0, -0.02, 4.82],
    ['11/12/2026', 'COMPRA AL30', 1936, 51.37, -1000, 4.84],
    ['11/12/2026', 'Ingreso de Fondos', 0, 0, 1000, 1004.84],
    ['11/11/2026', 'COMPRA YMCJD', 405, 103, -419.25, 4.84],
    ['11/11/2026', 'Movimiento Manual / Canje de monedas USD7000/USD BOL 2018654', 0, 0, 401.42, 424.09],
  ]),
  'DolarCV7000 Ext.': sheet('DolarCV7000 Ext.', [
    ['24/12/2026', 'Dividendo en efectivo / NVDA', 0, 0, 1.57, 60.99],
    ['11/11/2026', 'Movimiento Manual / Canje de monedas USD7000/USD BOL 2018654', 0, 0, -401.42, 59.42],
    ['22/10/2026', 'Movimiento Manual / Vencimiento Plazo Comunicación A 8042', 0, 0, 399.11, 460.84],
  ]),
  Pesos: sheet('Pesos', [
    ['24/12/2026', 'Dividendo en efectivo / NVDA', 0, 0, -17.84, 3177.46],
    ['18/12/2026', 'COMPRA GOOGL', 28, 8555, -241423.98, 3195.3],
    ['18/12/2026', 'Algo raro', 0, 0, -10, 244619.28],
    ['11/12/2026', 'VENTA AL30', -1936, 89200, 1718000, 244629.28],
    ['03/12/2026', 'Retiro de Fondos', 0, 0, -6333452.69, 5],
    ['30/11/2026', 'Caución colocadora', 0, 0, -6325985, 5.22],
    ['30/11/2026', 'Liquidación caución colocadora 1 día', 0, 0, 6329964.35, 6329969.57],
    ['30/11/2026', 'VENTA NFLX', -259, 2210.05, 567900.06, 6325990.22],
    ['30/11/2026', 'Final maturity (REDM) - REOR / S30N6', 0, 0, 1313.2, 5758090.16],
  ]),
  'DolarCV7000-Op.': sheet('DolarCV7000-Op.', [
    ['11/12/2026', 'Interest payment (INTR) - DISN / VSCVD', 0, 0, 42.5, 42.5],
    ['22/10/2026', 'Movimiento Manual / Vencimiento Plazo Comunicación A 8042', 0, 0, -399.11, 0],
  ]),
  Instrumentos: [[null], [null, 'Fecha', 'Descripción', 'Especie', 'Cantidad', 'Precio', 'Moneda'],
    [null, '18/12/2026', 'COMPRA GOOGL', 'Alphabet', 28, 0, ''], [null, '11/11/2026', 'COMPRA YMCJD', 'ON YPF S.A. REGS 1,5% V.30/09/2033', 405, 0, '']],
};

const POS = ['ESPECIE', 'DESCRIPCIÓN', 'CANT. DISPONIBLE', 'CANT. GARANTÍA', 'PRECIO', 'VALOR MONEDA\nCOTIZACIÓN', 'VALOR CORRIENTE', '% CARTERA'];
export const STATEMENT = {
  Hoja: [
    ['ESTADO DE CUENTA'], ['Fecha: 16/12/2026'], [null], ['POR TIPO DE ACTIVO'], [null],
    ['MONEDAS'], ['MONEDA', 'DESCRIPCIÓN', 'CANT. DISPONIBLE', 'PRECIO', 'VALOR CORRIENTE', '% CARTERA'],
    ['USD', 'CV7000 - DIVISA OPERABLES', 42.5, 1662.32, 70648.53, 0.06], ['$', 'Peso', 3177.46, 1, 3177.46, 0],
    ['USD', 'CV7000 - DIVISA - Caja Valores', 60.99, 1662.32, 101384.79, 0.09], ['USD', 'U$D 10000 MEP', 4.82, 1662.32, 8012.37, 0.01], ['SUBTOTAL', null, null, null, 183223.16, 0.16], [null],
    ['ACCIONES'], POS, ['PAMP', 'PAMPA ENERGIA S.A. ESCRIT.  1 VOTO', 164, 0, 4975, 815900, 815900, 0.71], ['SUBTOTAL', null, null, null, null, null, 815900, 0.71], [null],
    ['CEDEARS'], POS, ['NVDA', 'Nvidia Corporation', 50, 0, 12000, 600000, 600000, 2.03], ['SUBTOTAL'], [null],
    ['ONS'], POS, ['YMCJD', 'ON YPF S.A. REGS 1,5% V.30/09/2033', 405, 0, 103, 417.15, 693436.79, 10.01], ['SUBTOTAL'],
  ],
};
