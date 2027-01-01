// Lector mínimo de .xlsx (un zip con XML adentro): devuelve las celdas de cada hoja.
// Sin dependencias ni red: el archivo se lee en el navegador.

const decoder = new TextDecoder();

async function inflate(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const w = ds.writable.getWriter();
  const fed = w.write(bytes).then(() => w.close());
  fed.catch(() => {}); // el error sale por la lectura
  const r = ds.readable.getReader();
  const parts = [];
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    parts.push(value);
  }
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// Archivos del zip: nombre -> función que devuelve su texto
function unzip(buf) {
  const v = new DataView(buf);
  let end = buf.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('El archivo está incompleto o dañado');
  const files = new Map();
  let p = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true), local = v.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(buf, p + 46, nameLen));
    files.set(name.replace(/\\/g, '/').replace(/^\//, ''), async () => {
      const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const data = new Uint8Array(buf, start, size);
      return decoder.decode(method === 0 ? data : await inflate(data));
    });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return files;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unesc = (s) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (m, h, d, n) => (h ? String.fromCodePoint(parseInt(h, 16)) : d ? String.fromCodePoint(Number(d)) : ENT[n] ?? m));
const attr = (tag, name) => { const m = tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`)); return m ? unesc(m[1]) : null; };
// elementos <nombre …>…</nombre>, con o sin prefijo (<x:row>): [atributos, contenido]
const els = (xml, name) => [...xml.matchAll(new RegExp(`<(?:\\w+:)?${name}((?:\\s[^>]*?)?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, 'g'))].map((m) => [m[1], m[2] || '']);
const text = (xml) => els(xml, 't').map(([, t]) => unesc(t)).join('');
const colIndex = (ref) => [...ref.replace(/\d+/g, '')].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;

// [{ name, rows: [[celda, …], …] }] — celdas: número, texto o null
export async function readXlsx(buf) {
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  if (head[0] === 0xd0 && head[1] === 0xcf) throw new Error('Es un Excel viejo (.xls). Abrilo y guardalo como .xlsx para importarlo');
  if (head[0] !== 0x50 || head[1] !== 0x4b) throw new Error('No es un archivo de Excel (.xlsx)');
  const files = unzip(buf);
  const read = async (name) => (files.has(name) ? files.get(name)() : '');
  const book = await read('xl/workbook.xml');
  if (!book) throw new Error('No es un archivo de Excel (.xlsx)');
  const rels = Object.fromEntries(els(await read('xl/_rels/workbook.xml.rels'), 'Relationship').map(([a]) => [attr(a, 'Id'), attr(a, 'Target')]));
  const shared = els(await read('xl/sharedStrings.xml'), 'si').map(([, x]) => text(x));
  const out = [];
  for (const [a] of els(book, 'sheet')) {
    const target = rels[attr(a, '\\w+:id')] || '';
    const xml = await read(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
    const rows = els(xml, 'row').map(([, r]) => {
      const cells = [];
      for (const [ca, body] of els(r, 'c')) {
        const ref = attr(ca, 'r');
        const t = attr(ca, 't');
        const raw = els(body, 'v')[0]?.[1];
        let val = null;
        if (t === 'inlineStr') val = text(body);
        else if (raw != null && raw !== '') val = t === 's' ? shared[Number(raw)] : !t || t === 'n' ? Number(raw) : unesc(raw);
        cells[ref ? colIndex(ref) : cells.length] = val;
      }
      return Array.from(cells, (x) => x ?? null);
    });
    out.push({ name: attr(a, 'name') || '', rows });
  }
  return out;
}
