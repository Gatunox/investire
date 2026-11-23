// Vistas: cada pestaña es una función que devuelve HTML a partir del estado.
import { TYPES, CCYS, CCY_LABEL, FLOW_TYPES, PORTFOLIO_KINDS, goldFineOz, today, unitFactor } from '../core/model.js';
import { SOURCES, market } from '../core/quotes.js';
import { TX_KINDS, sortTxs } from '../core/ledger.js';
import { cedearRatio, estimateRatio } from '../core/valuation.js';
import { resolveCcy, ZERO, add } from '../core/fx.js';
import { expandFlows, optionExpiries } from '../core/flows.js';
import { buildReport } from '../core/report.js';
import { effectiveFeePct } from '../core/fees.js';
import { money, signed, pct, num, qty, cls, date, ago, esc } from './fmt.js';
import { VERSION, app as APP } from '../main.js';

const app_fx = () => APP.fx();

const TABS = [
  ['resumen', 'Resumen'], ['posiciones', 'Posiciones'], ['operaciones', 'Operaciones'],
  ['efectivo', 'Efectivo'], ['cobros', 'Cobros'], ['reporte', 'Reporte anual'],
  ['cotizaciones', 'Cotizaciones'], ['ajustes', 'Carteras y ajustes'],
];

const TYPE_COLOR = { CEDEAR: 1, STOCK_AR: 2, STOCK_US: 10, BOND: 4, ON: 9, LETRA: 6, CRYPTO: 5, GOLD: 3, OPTION: 7, OTHER: 8, CASH: 8 };
const color = (i) => `var(--c${((i - 1) % 10) + 1})`;

export function renderApp(app) {
  const s = app.state;
  const c = app.ctx();
  const tab = app.view.tab;
  const body = !s.portfolios.length && !['ajustes', 'cotizaciones'].includes(tab) ? welcome() : (VIEWS[tab] || VIEWS.resumen)(app, c);
  return `
  <header class="top"><div class="wrap">
    <div class="top-row">
      <span class="logo" data-act="theme" title="Cambiar tema claro/oscuro"><i></i>Investire</span>
      ${fxBar(c.fx)}
      <span class="spacer"></span>
      ${quoteStatus(app)}
    </div>
    <nav class="tabs">${TABS.map(([id, l]) => `<button class="${tab === id ? 'on' : ''}" data-act="tab" data-tab="${id}">${l}</button>`).join('')}</nav>
  </div></header>
  <div class="wrap">
    ${s.portfolios.length ? pfBar(app) : ''}
    <main>${body}</main>
    <footer class="foot">
      <span>Investire ${esc(VERSION)}</span>
      <span>Tus datos quedan sólo en este navegador.</span>
      <a href="https://github.com/Gatunox/investire" target="_blank" rel="noopener">Código fuente (AGPL-3.0)</a>
      <a href="https://gu2.dev" target="_blank" rel="noopener">gu2.dev</a>
    </footer>
  </div>`;
}

function fxBar(fx) {
  if (!fx) return `<span class="fxbar"><span class="warn">Sin tipo de cambio</span></span>`;
  const it = (l, v) => (v ? `<span>${l} <b>$ ${num(v, 2)}</b></span>` : '');
  return `<span class="fxbar">${it('MEP', fx.mep)}${it('CCL', fx.ccl)}${it('Oficial', fx.oficial)}${it('Blue', fx.blue)}</span>`;
}

function quoteStatus(app) {
  const s = app.state;
  const q = s.quotes;
  const mode = s.settings.refresh;
  const bad = (q.log || []).filter((l) => !l.ok).length;
  const dot = app.busy ? 'busy' : mode === 'manual' ? 'off' : bad ? 'err' : q.ts ? 'ok' : '';
  const modeTxt = mode === 'manual' ? 'Modo offline (precios a mano)' : mode === 'interval' ? `Cada ${s.settings.minutes} min` : 'Al abrir';
  return `<span class="qstatus" title="${esc(modeTxt)}">
    <span class="dot ${dot}"></span>
    <span>${app.busy ? 'Actualizando…' : `Cotizaciones ${ago(q.ts)}`} · <a href="#" data-act="tab" data-tab="cotizaciones">${esc(modeTxt)}</a></span>
    <button class="ghost" data-act="refresh" ${app.busy ? 'disabled' : ''} title="Traer cotizaciones ahora">⟳</button>
  </span>`;
}

function pfBar(app) {
  const s = app.state;
  const sel = new Set(s.selection);
  const all = !s.selection.length;
  return `<div class="pfbar">
    <button class="chip ${all ? 'on' : ''}" data-act="pf-all">Todas combinadas</button>
    ${s.portfolios.map((p, i) => `<button class="chip ${!all && sel.has(p.id) ? 'on' : ''}" data-act="pf-toggle" data-id="${p.id}" title="Click: sólo esta · ⌘/Ctrl+click: sumar a la selección"><span class="sw" style="background:${color(i + 1)}"></span>${esc(p.name)}</button>`).join('')}
    <button class="chip" data-act="pf-new">+ Cartera</button>
  </div>`;
}

function welcome() {
  return `<div class="card empty">
    <h2>Tu portafolio, en tu navegador</h2>
    <p>Investire guarda todo en este dispositivo: no hay cuentas, servidores ni seguimiento. Sólo se conecta a internet para traer cotizaciones públicas, y podés apagarlo.</p>
    <p>Empezá creando una cartera por broker, banco o billetera. Después cargás cada activo con su cantidad y precio promedio.</p>
    <div class="toolbar" style="justify-content:center">
      <button class="primary" data-act="pf-new">Crear mi primera cartera</button>
      <button data-act="demo">Ver con datos de ejemplo</button>
      <button data-act="import">Restaurar un respaldo</button>
    </div>
  </div>`;
}

// ── Resumen ───────────────────────────────────────────────────────────────
function kpiCard(c, ccy) {
  const t = c.totals;
  const p = t.cost[ccy] ? (t.pnl[ccy] / Math.abs(t.cost[ccy])) * 100 : null;
  const dayPct = t.invested[ccy] ? (t.day[ccy] / (t.invested[ccy] - t.day[ccy])) * 100 : null;
  return `<div class="card kpi">
    <div class="lbl">Total en ${CCY_LABEL[ccy]}</div>
    <div class="big">${money(t.total[ccy], ccy, ccy === 'ARS' ? 0 : 2)}</div>
    <dl>
      <dt>Inversiones</dt><dd>${money(t.invested[ccy], ccy)}</dd>
      <dt>Efectivo</dt><dd>${money(t.cash[ccy], ccy)}</dd>
      <dt>Costo</dt><dd>${money(t.cost[ccy], ccy)}</dd>
      <dt>Ganancia no realizada</dt><dd class="${cls(t.pnl[ccy])}">${signed(t.pnl[ccy], ccy)} <span class="small">${pct(p)}</span></dd>
      <dt>Hoy</dt><dd class="${cls(t.day[ccy])}">${signed(t.day[ccy], ccy)} <span class="small">${pct(dayPct)}</span></dd>
      <dt>Realizado + cobros</dt><dd class="${cls(t.realized[ccy])}">${signed(t.realized[ccy], ccy)}</dd>
    </dl>
  </div>`;
}

function stackBar(items, total) {
  if (!total) return '<p class="muted small">Sin valores todavía.</p>';
  const list = items.filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  return `<div class="stack">${list.map((x) => `<span style="width:${(x.v / total) * 100}%;background:${x.color}" title="${esc(x.label)} ${pct((x.v / total) * 100, 1).replace('+', '')}"></span>`).join('')}</div>
  <div class="legend">${list.map((x) => `<span><i style="background:${x.color}"></i>${esc(x.label)} <b>${num((x.v / total) * 100, 1)}%</b> <span class="muted">${money(x.v, 'MEP', 0)}</span></span>`).join('')}</div>`;
}

function basisSeg(app, act = 'pnl-basis') {
  const b = app.view.pnlBasis || app.state.settings.pnlBasis;
  return `<span class="seg">${CCYS.map((k) => `<button class="${b === k ? 'on' : ''}" data-act="${act}" data-ccy="${k}">${CCY_LABEL[k]}</button>`).join('')}</span>`;
}

function pnlChart(app, c) {
  const b = app.view.pnlBasis || app.state.settings.pnlBasis;
  const g = c.groups.filter((x) => x.hasValue).sort((x, y) => y.pnl[b] - x.pnl[b]);
  if (!g.length) return '<p class="muted small">Aparece cuando haya posiciones con precio.</p>';
  const max = Math.max(...g.map((x) => Math.abs(x.pnl[b]))) || 1;
  return `<div class="pnl-list">${g.map((x) => {
    const v = x.pnl[b];
    const w = (Math.abs(v) / max) * 50;
    return `<span class="sym" title="${esc(x.inst.name || '')}">${esc(label(x.inst))}</span>
      <span class="pnl-track"><span class="${v >= 0 ? 'pos' : 'neg'}" style="width:${w}%"></span></span>
      <span class="num ${cls(v)}">${signed(v, b)}</span>
      <span class="num ${cls(v)}">${pct(x.pct[b], 1)}</span>`;
  }).join('')}</div>`;
}

function tabResumen(app, c) {
  const s = app.state;
  if (!s.txs.length && !s.cash.length) {
    return `<div class="card empty"><h2>Cartera vacía</h2><p>Cargá tu primer activo con ticker, cantidad y precio promedio, o el efectivo que tenés en bancos y billeteras.</p>
      <div class="toolbar" style="justify-content:center"><button class="primary" data-act="tx-new">Agregar activo</button><button data-act="cash-new">Agregar efectivo</button></div></div>`;
  }
  const byType = {};
  for (const g of c.groups) if (g.hasValue) byType[g.inst.type] = (byType[g.inst.type] || 0) + g.value.MEP;
  const cashMEP = c.totals.cash.MEP;
  const typeItems = Object.entries(byType).map(([t, v]) => ({ label: TYPES[t].label, v, color: color(TYPE_COLOR[t]) }));
  if (cashMEP > 0) typeItems.push({ label: 'Efectivo', v: cashMEP, color: 'var(--faint)' });

  const byPf = {};
  for (const r of c.rows) if (r.value) byPf[r.pos.pid] = (byPf[r.pos.pid] || 0) + r.value.MEP;
  for (const x of c.cash) byPf[x.item.pid] = (byPf[x.item.pid] || 0) + (x.value.MEP || 0);
  const pfItems = s.portfolios.map((p, i) => ({ label: p.name, v: byPf[p.id] || 0, color: color(i + 1) }));

  const flows = expandFlows(s, c.pids).filter((f) => f.flow.status !== 'received' && f.flow.date >= today()).slice(0, 6);
  const exp = optionExpiries(s, c.positions).slice(0, 4);

  return `
  ${banners(c)}
  <div class="grid g3">${CCYS.map((k) => kpiCard(c, k)).join('')}</div>
  <div class="grid g2" style="margin-top:14px">
    <div class="card"><div class="card-head"><h2>Composición por tipo</h2></div>${stackBar(typeItems, c.totals.total.MEP)}
      <h3>Por cartera</h3>${stackBar(pfItems, c.totals.total.MEP)}</div>
    <div class="card"><div class="card-head"><h2>Próximos cobros y vencimientos</h2><span class="spacer"></span><a href="#" data-act="tab" data-tab="cobros">Ver agenda</a></div>
      ${flows.length || exp.length ? `<ul class="list-plain">
        ${flows.map((f) => `<li><span class="muted" style="width:80px">${date(f.flow.date)}</span><b>${esc(label(f.inst))}</b><span class="muted">${FLOW_TYPES[f.flow.type]}</span><span class="spacer"></span><span class="num">${f.amount ? money(f.amount, f.flow.ccy) : '<span class="faint">sin tenencia</span>'}</span></li>`).join('')}
        ${exp.map((e) => `<li><span class="muted" style="width:80px">${date(e.date)}</span><b>${esc(label(e.inst))}</b><span class="muted">vence opción · ${qty(e.pos.qty)} contr.</span></li>`).join('')}
      </ul>` : '<p class="muted small">No hay cobros cargados. En la pestaña Cobros podés agendar dividendos, cupones de ONs y vencimientos de letras.</p>'}
    </div>
  </div>
  <div class="card" style="margin-top:14px"><div class="card-head"><h2>Ganancia / pérdida por activo</h2><span class="spacer"></span>${basisSeg(app)}</div>
    ${pnlChart(app, c)}
    <p class="faint small" style="margin-top:10px">El costo de cada compra se convierte con el tipo de cambio del día en que se hizo, así que la ganancia en dólares no es la misma que en pesos.</p>
  </div>`;
}

function banners(c) {
  const out = [];
  if (!c.fx) out.push(`<div class="note w" style="margin-bottom:14px">No hay tipo de cambio: no se pueden mostrar las tres monedas. <a href="#" data-act="tab" data-tab="cotizaciones">Actualizá las cotizaciones o cargá el MEP y CCL a mano</a>.</div>`);
  const miss = c.totals.missing;
  if (miss.length) {
    const names = [...new Set(miss.map((r) => label(r.inst)))];
    out.push(`<div class="note w" style="margin-bottom:14px">${names.length} activo${names.length > 1 ? 's' : ''} sin precio (no suman al total): ${names.slice(0, 8).map(esc).join(', ')}${names.length > 8 ? '…' : ''}. <a href="#" data-act="tab" data-tab="cotizaciones">Cargar precio</a></div>`);
  }
  return out.join('');
}

export function label(inst) {
  if (inst.type === 'OPTION') {
    const o = inst.option;
    return `${o.underlying} ${o.right === 'C' ? 'Call' : 'Put'} ${num(Number(o.strike), Number(o.strike) % 1 ? 2 : 0)} ${date(o.expiry).slice(0, 5)}/${o.expiry.slice(2, 4)}`;
  }
  if (inst.type === 'GOLD') return inst.name || inst.symbol;
  return inst.symbol;
}

// moneda en la que se muestra el precio promedio: la de la cotización
function nativeCcy(inst, pf, quote) {
  return resolveCcy(quote?.ccy || inst.quoteCcy || TYPES[inst.type]?.quote || 'ARS', pf);
}

// ── Posiciones ────────────────────────────────────────────────────────────
function qtyCell(inst, q) {
  let sub = '';
  if (inst.type === 'CEDEAR') {
    let r = cedearRatio(inst);
    const est = r ? null : estimateRatio(inst.symbol, market.ar, market.us, app_fx());
    if (!r && est) r = Math.round(est);
    sub = est ? `≈ ${num(q / r, 2)} acc. ${esc(inst.symbol)} <span class="warn" title="Ratio estimado con precios de mercado: cargalo en el instrumento">(~${r}:1 estimado)</span>` : r ? `≈ ${num(q / r, 4).replace(/,?0+$/, "")} acc. ${esc(inst.symbol)} <span class="faint">(${num(r, r % 1 ? 2 : 0)}:1)</span>` : '<span class="warn">sin ratio</span>';
  } else if (inst.type === 'GOLD') sub = `${qty(q * goldFineOz(inst))} oz finas`;
  else if (inst.type === 'OPTION') sub = `${q < 0 ? 'vendida' : 'comprada'} · ×${inst.option.multiplier || 100}`;
  else if (TYPES[inst.type].basis === 100) sub = 'valor nominal';
  return `<td class="n">${qty(q)}<span class="sub">${sub}</span></td>`;
}

function priceCell(inst, q, pf) {
  if (!q) return `<td class="n"><span class="badge warn">sin precio</span></td>`;
  const ccy = resolveCcy(q.ccy, pf);
  const day = Number.isFinite(q.pct) ? `<span class="${cls(q.pct)}">${pct(q.pct)}</span>` : '';
  const per = TYPES[inst.type].basis === 100 ? ' c/100' : inst.type === 'GOLD' ? '/oz' : '';
  return `<td class="n" title="${esc(q.src || '')} · ${q.ts ? new Date(q.ts).toLocaleString('es-AR') : ''}">${money(q.price, ccy)}${per}<span class="sub">${day} ${q.src === 'manual' ? '<span class="badge">manual</span>' : ''}</span></td>`;
}

function pnlCell(pnl, p) {
  if (!pnl) return '<td class="n faint">—</td>';
  return `<td class="n stack3">${CCYS.map((k) => `<span class="${cls(pnl[k])}">${signed(pnl[k], k)} <span class="small">${pct(p[k], 1)}</span></span>`).join('')}</td>`;
}

function minibar(v, max) {
  if (!Number.isFinite(v)) return '<td class="bar-cell"></td>';
  const w = Math.min(50, (Math.abs(v) / (max || 1)) * 50);
  return `<td class="bar-cell"><div class="minibar"><span class="${v >= 0 ? 'pos' : 'neg'}" style="width:${w}%"></span></div></td>`;
}

function tabPosiciones(app, c) {
  const s = app.state;
  const b = app.view.pnlBasis || s.settings.pnlBasis;
  const combined = !c.pids || c.pids.size > 1;
  const split = app.view.split || !combined;
  const tf = app.view.typeFilter;

  // filas: agrupadas por instrumento o detalladas por cartera
  let items = split
    ? c.rows.map((r) => ({ inst: r.inst, pf: r.pf, pfs: [r.pf], qty: r.pos.qty, basis: r.pos.basis, value: r.value, pnl: r.pnl, pct: r.pct, quote: r.quote, key: r.pos.id }))
    : c.groups.map((g) => ({ inst: g.inst, pf: g.pfs[0], pfs: g.pfs, qty: g.qty, basis: g.basis, value: g.hasValue ? g.value : null, pnl: g.hasValue ? g.pnl : null, pct: g.pct, quote: g.quote, key: g.inst.key }));
  if (tf) items = items.filter((x) => x.inst.type === tf);
  const total = c.totals.invested.MEP || 1;
  const maxPct = Math.max(1, ...items.map((x) => Math.abs(x.pct?.[b] || 0)));

  const types = Object.keys(TYPES).filter((t) => items.some((x) => x.inst.type === t));
  const sections = types.map((t) => {
    const list = items.filter((x) => x.inst.type === t).sort((a, z) => (z.value?.MEP || 0) - (a.value?.MEP || 0));
    const sub = list.reduce((a, x) => (x.value ? { v: add(a.v, x.value), p: add(a.p, x.pnl), c: add(a.c, x.basis) } : a), { v: { ...ZERO }, p: { ...ZERO }, c: { ...ZERO } });
    const subPct = Object.fromEntries(CCYS.map((k) => [k, sub.c[k] ? (sub.p[k] / Math.abs(sub.c[k])) * 100 : null]));
    return `<tr><td colspan="11" style="padding-top:14px"><b>${TYPES[t].label}</b> <span class="muted small">${list.length}</span></td></tr>
      ${list.map((x) => {
        const nccy = nativeCcy(x.inst, x.pf, x.quote);
        const avg = x.qty ? x.basis[nccy] / x.qty / unitFactor(x.inst) : 0;
        return `<tr class="click" data-act="inst-open" data-key="${esc(x.inst.key)}">
          <td class="sym-cell"><b>${esc(label(x.inst))}</b>${x.inst.name && x.inst.type !== 'GOLD' ? `<span class="sub">${esc(x.inst.name)}</span>` : ''}${combined ? `<span class="sub">${x.pfs.map((p) => esc(p?.name)).join(' · ')}</span>` : ''}</td>
          ${qtyCell(x.inst, x.qty)}
          <td class="n">${money(avg, nccy)}${TYPES[x.inst.type].basis === 100 ? ' c/100' : ''}</td>
          ${priceCell(x.inst, x.quote, x.pf)}
          ${CCYS.map((k) => `<td class="n">${x.value ? money(x.value[k], k) : '—'}</td>`).join('')}
          ${pnlCell(x.pnl, x.pct || {})}
          ${minibar(x.pct?.[b], maxPct)}
          <td class="n">${x.value ? num((x.value.MEP / total) * 100, 1) + '%' : ''}</td>
        </tr>`;
      }).join('')}
      <tr class="muted"><td colspan="4" class="small">Subtotal ${TYPES[t].label}</td>${CCYS.map((k) => `<td class="n small">${money(sub.v[k], k)}</td>`).join('')}${pnlCell(sub.p, subPct)}<td></td><td class="n small">${num((sub.v.MEP / total) * 100, 1)}%</td></tr>`;
  }).join('');

  const t = c.totals;
  const tPct = Object.fromEntries(CCYS.map((k) => [k, t.cost[k] ? (t.pnl[k] / Math.abs(t.cost[k])) * 100 : null]));
  return `${banners(c)}<div class="card">
    <div class="card-head">
      <h2>Posiciones</h2>
      <span class="spacer"></span>
      <select data-change="type-filter" style="width:auto"><option value="">Todos los tipos</option>${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${tf === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
      ${combined ? `<label class="chk small"><input type="checkbox" data-change="split" ${app.view.split ? 'checked' : ''}> Detallar por cartera</label>` : ''}
      <span class="small muted">Barra:</span>${basisSeg(app)}
      <button class="primary" data-act="tx-new">+ Agregar</button>
    </div>
    ${items.length ? `<div class="tbl-wrap"><table>
      <thead><tr><th>Activo</th><th class="n">Cantidad</th><th class="n">Precio prom.</th><th class="n">Precio</th>
        <th class="n ccy-h">Valor ARS</th><th class="n ccy-h">Valor MEP</th><th class="n ccy-h">Valor CCL</th>
        <th class="n">Ganancia / pérdida</th><th></th><th class="n">Peso</th></tr></thead>
      <tbody>${sections}</tbody>
      <tfoot><tr><td colspan="4">Total inversiones</td>${CCYS.map((k) => `<td class="n">${money(t.invested[k], k)}</td>`).join('')}${pnlCell(t.pnl, tPct)}<td></td><td></td></tr></tfoot>
    </table></div>` : '<p class="muted">No hay posiciones abiertas.</p>'}
  </div>`;
}

// ── Operaciones ───────────────────────────────────────────────────────────
function tabOperaciones(app, c) {
  const s = app.state;
  const f = (app.view.txFilter || '').toUpperCase();
  const pfName = (id) => s.portfolios.find((p) => p.id === id)?.name || '?';
  const list = sortTxs(s.txs).reverse()
    .filter((t) => !c.pids || c.pids.has(t.pid))
    .filter((t) => !f || t.key.includes(f) || pfName(t.pid).toUpperCase().includes(f) || (t.note || '').toUpperCase().includes(f));
  const fees = effectiveFeePct(list, s.instruments, unitFactor);
  return `<div class="card">
    <div class="card-head"><h2>Operaciones</h2><span class="muted small">${list.length}</span><span class="spacer"></span>
      <input id="txfilter" placeholder="Filtrar por ticker, cartera o nota" value="${esc(app.view.txFilter || '')}" data-change="tx-filter" style="width:240px">
      <button data-act="export-csv" data-what="txs">Exportar CSV</button>
      <button class="primary" data-act="tx-new">+ Nueva operación</button></div>
    ${fees ? `<p class="small muted" style="margin-bottom:8px">Comisión efectiva promedio de estas operaciones: <b>${num(fees.pct, 3)}%</b> (${fees.n} operaciones con comisión).</p>` : ''}
    ${list.length ? `<div class="tbl-wrap"><table>
      <thead><tr><th>Fecha</th><th>Cartera</th><th>Tipo</th><th>Activo</th><th class="n">Cantidad</th><th class="n">Precio</th><th class="n">Comisión</th><th class="n">Total</th><th class="n">TC MEP / CCL</th><th>Nota</th><th></th></tr></thead>
      <tbody>${list.map((t) => {
        const inst = s.instruments[t.key];
        if (!inst) return '';
        const uf = unitFactor(inst);
        const kind = t.kind === 'INCOME' ? FLOW_TYPES[t.sub] || 'Cobro' : TX_KINDS[t.kind];
        const total = t.kind === 'INCOME' ? Number(t.amount) : t.qty * t.price * uf + (t.kind === 'BUY' ? 1 : -1) * (Number(t.fee) || 0);
        return `<tr>
          <td>${date(t.date)}</td><td>${esc(pfName(t.pid))}</td>
          <td><span class="badge ${t.kind === 'BUY' ? 'pos' : t.kind === 'SELL' ? 'neg' : ''}">${esc(kind)}</span></td>
          <td><b>${esc(label(inst))}</b></td>
          <td class="n">${t.kind === 'INCOME' ? '' : qty(t.qty)}</td>
          <td class="n">${t.kind === 'INCOME' ? '' : money(t.price, t.ccy)}</td>
          <td class="n">${t.fee ? money(t.fee, t.ccy) : ''}</td>
          <td class="n">${money(total, t.ccy)}</td>
          <td class="n small muted">${t.fx?.mep ? `${num(t.fx.mep, 0)} / ${num(t.fx.ccl, 0)}` : '<span class="warn" title="Se usa el TC actual">actual</span>'}</td>
          <td class="small muted">${esc(t.note || '')}</td>
          <td style="white-space:nowrap"><button class="ghost" data-act="tx-edit" data-id="${t.id}" title="Editar">✎</button><button class="ghost" data-act="tx-del" data-id="${t.id}" title="Borrar">✕</button></td>
        </tr>`;
      }).join('')}</tbody></table></div>` : '<p class="muted">Todavía no hay operaciones.</p>'}
  </div>`;
}

// ── Efectivo ──────────────────────────────────────────────────────────────
function tabEfectivo(app, c) {
  const s = app.state;
  const pfs = s.portfolios.filter((p) => !c.pids || c.pids.has(p.id));
  const tot = c.totals.cash;
  return `<div class="grid g3">${CCYS.map((k) => `<div class="card kpi"><div class="lbl">Efectivo en ${CCY_LABEL[k]}</div><div class="big">${money(tot[k], k)}</div></div>`).join('')}</div>
  <div class="card" style="margin-top:14px">
    <div class="card-head"><h2>Saldos</h2><span class="spacer"></span><button class="primary" data-act="cash-new">+ Agregar saldo</button></div>
    <p class="small muted" style="margin-bottom:10px">Cargá el saldo actual de cada cuenta, caja de ahorro o billetera (pesos o dólares). Las compras no descuentan del efectivo automáticamente: actualizá el saldo cuando cambie.</p>
    ${pfs.map((p) => {
      const items = c.cash.filter((x) => x.item.pid === p.id);
      return `<h3>${esc(p.name)} <span class="muted small">${PORTFOLIO_KINDS[p.kind] || ''}</span></h3>
      ${items.length ? `<div class="tbl-wrap"><table><thead><tr><th>Cuenta</th><th class="n">Saldo</th>${CCYS.map((k) => `<th class="n">${CCY_LABEL[k]}</th>`).join('')}<th>Actualizado</th><th></th></tr></thead><tbody>
        ${items.map((x) => `<tr class="click" data-act="cash-edit" data-id="${x.item.id}"><td><b>${esc(x.item.label || 'Saldo')}</b></td><td class="n">${money(x.item.amount, x.item.ccy)} <span class="badge">${CCY_LABEL[x.item.ccy]}</span></td>${CCYS.map((k) => `<td class="n">${money(x.value[k], k)}</td>`).join('')}<td class="small muted">${date(x.item.date)}</td><td><button class="ghost" data-act="cash-del" data-id="${x.item.id}">✕</button></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="faint small">Sin saldos.</p>'}`;
    }).join('')}
  </div>`;
}

// ── Cobros ────────────────────────────────────────────────────────────────
function tabCobros(app, c) {
  const s = app.state;
  const flows = expandFlows(s, c.pids);
  const t = today();
  const pending = flows.filter((f) => f.flow.status !== 'received');
  const done = flows.filter((f) => f.flow.status === 'received').reverse();
  const exp = optionExpiries(s, c.positions);
  const row = (f) => {
    const late = f.flow.date < t && f.flow.status !== 'received';
    return `<tr>
      <td>${date(f.flow.date)} ${late ? '<span class="badge warn">a cobrar</span>' : ''}</td>
      <td><b>${esc(label(f.inst))}</b></td><td>${FLOW_TYPES[f.flow.type]}</td>
      <td class="n">${money(Number(f.flow.perUnit), f.flow.ccy, 4)}<span class="sub">${TYPES[f.inst.type].basis === 100 ? 'cada 100 VN' : f.flow.perShare ? 'por acción subyacente' : 'por unidad'}</span></td>
      <td class="n">${f.parts.length ? f.parts.map((p) => qty(p.qty)).join(' + ') : '<span class="faint">0</span>'}</td>
      <td class="n"><b>${money(f.amount, f.flow.ccy)}</b></td>
      <td style="white-space:nowrap">${f.flow.status === 'received' ? '<span class="badge pos">cobrado</span>' : f.parts.length ? `<button data-act="flow-receive" data-id="${f.flow.id}">Marcar cobrado</button>` : ''}
        <button class="ghost" data-act="flow-edit" data-id="${f.flow.id}">✎</button><button class="ghost" data-act="flow-del" data-id="${f.flow.id}">✕</button></td></tr>`;
  };
  const head = '<thead><tr><th>Fecha</th><th>Activo</th><th>Tipo</th><th class="n">Monto</th><th class="n">Tenencia</th><th class="n">A cobrar</th><th></th></tr></thead>';
  return `<div class="card">
    <div class="card-head"><h2>Agenda de cobros</h2><span class="spacer"></span><button class="primary" data-act="flow-new">+ Agendar cobro</button></div>
    <p class="small muted" style="margin-bottom:10px">Dividendos, cupones y amortizaciones de bonos y ONs, vencimientos de letras. El importe se calcula con lo que tengas a esa fecha. Al marcarlo cobrado se registra en Operaciones (un vencimiento total cierra la posición).</p>
    ${pending.length ? `<div class="tbl-wrap"><table>${head}<tbody>${pending.map(row).join('')}</tbody></table></div>` : '<p class="faint">No hay cobros pendientes.</p>'}
  </div>
  ${exp.length ? `<div class="card"><h2>Vencimientos de opciones abiertas</h2><div class="tbl-wrap"><table><thead><tr><th>Vence</th><th>Opción</th><th class="n">Contratos</th><th>Cartera</th><th></th></tr></thead><tbody>
    ${exp.map((e) => `<tr><td>${date(e.date)} ${e.date < t ? '<span class="badge warn">vencida</span>' : ''}</td><td><b>${esc(label(e.inst))}</b></td><td class="n">${qty(e.pos.qty)}</td><td>${esc(s.portfolios.find((p) => p.id === e.pos.pid)?.name || '')}</td>
      <td>${e.date <= t ? `<button data-act="opt-expire" data-id="${esc(e.pos.id)}">Venció sin valor</button>` : ''}</td></tr>`).join('')}
  </tbody></table></div></div>` : ''}
  ${done.length ? `<div class="card"><h2>Cobrados</h2><div class="tbl-wrap"><table>${head}<tbody>${done.map(row).join('')}</tbody></table></div></div>` : ''}`;
}

// ── Reporte anual ─────────────────────────────────────────────────────────
export function defaultReportYear() {
  const d = new Date();
  return d.getMonth() < 3 ? d.getFullYear() - 1 : d.getFullYear();
}

function tabReporte(app, c) {
  const s = app.state;
  const year = app.view.reportYear || defaultReportYear();
  const years = new Set([defaultReportYear(), new Date().getFullYear()]);
  s.txs.forEach((t) => years.add(Number(t.date.slice(0, 4))));
  const r = buildReport(s, year, c.pids, { fx: c.fx, prices: s.quotes.prices });
  const T = r.totals;
  const srcTxt = {
    snapshot: `precios guardados del ${date(r.basis.date)}`,
    'snapshot+manual': `precios del ${date(r.basis.date)} con correcciones a mano`,
    manual: 'precios cargados a mano para el 31/12',
    current: 'cotizaciones ACTUALES (no hay precios guardados al 31/12)',
  }[r.basis.source];
  const pfName = (id) => s.portfolios.find((p) => p.id === id)?.name || '';
  const evRow = (e, withPnl) => `<tr><td>${date(e.tx.date)}</td><td>${esc(pfName(e.tx.pid))}</td><td><b>${esc(label(e.inst))}</b> <span class="faint small">${TYPES[e.inst.type].label}</span></td>
    <td class="n">${qty(e.tx.qty)}</td><td class="n">${money(e.tx.price, e.tx.ccy)}</td><td class="n">${e.tx.fee ? money(e.tx.fee, e.tx.ccy) : ''}</td>
    ${CCYS.map((k) => `<td class="n">${money(e.gross[k], k)}</td>`).join('')}
    ${withPnl ? CCYS.map((k) => `<td class="n ${cls(e.realized?.[k])}">${e.realized ? signed(e.realized[k], k) : ''}</td>`).join('') : ''}</tr>`;
  const ccyHead = CCYS.map((k) => `<th class="n">${CCY_LABEL[k]}</th>`).join('');
  const sumRow = (lbl, v, signedV) => `<tr><td>${lbl}</td>${CCYS.map((k) => `<td class="n ${signedV ? cls(v[k]) : ''}">${signedV ? signed(v[k], k) : money(v[k], k)}</td>`).join('')}</tr>`;
  const nameOf = (k) => (s.instruments[k] ? label(s.instruments[k]) : k);

  return `<div class="card">
    <div class="card-head no-print"><h2>Reporte anual</h2>
      <select data-change="report-year" style="width:auto">${[...years].sort((a, b) => b - a).map((y) => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select>
      <span class="spacer"></span>
      <button data-act="ye-edit" data-year="${year}">Precios y TC al 31/12</button>
      <button data-act="export-csv" data-what="report" data-year="${year}">Exportar CSV</button>
      <button data-act="print">Imprimir / PDF</button>
    </div>
    <h2>Ejercicio ${year} · ${c.pids ? [...c.pids].map(pfName).map(esc).join(', ') : 'todas las carteras'}</h2>
    <p class="small muted">Tenencia valuada al 31/12/${year} con ${srcTxt}. TC: MEP $ ${num(r.basis.fx?.mep, 2)} · CCL $ ${num(r.basis.fx?.ccl, 2)}. Costo promedio ponderado; cada operación convertida con el TC de su fecha.</p>
    ${r.basis.source === 'current' ? `<div class="note w" style="margin-top:8px">Para un reporte exacto cargá los precios y el tipo de cambio al 31/12 con el botón <b>Precios y TC al 31/12</b>. La app guarda una foto diaria de precios: si la abrís el 31/12, ya queda registrada.</div>` : ''}
    ${r.missing.length ? `<div class="note w" style="margin-top:8px">Sin precio al cierre: ${r.missing.map((x) => esc(label(x.inst))).join(', ')}.</div>` : ''}

    <h3>Resumen</h3>
    <div class="tbl-wrap"><table><thead><tr><th></th>${ccyHead}</tr></thead><tbody>
      ${sumRow('Valor de la tenencia al 31/12', T.value)}
      ${sumRow(`Efectivo ${r.cashFromSnapshot ? 'al 31/12' : '(saldo actual)'}`, T.cash)}
      ${sumRow('<b>Total al 31/12</b>', T.total)}
      ${sumRow('Costo de la tenencia', T.cost)}
      ${sumRow('Ganancia no realizada al 31/12', T.unrealized, true)}
      ${sumRow(`Ganancia realizada en ${year} (ventas)`, T.realized, true)}
      ${sumRow('Dividendos, cupones e intereses cobrados', T.income, true)}
      ${sumRow('Amortizaciones cobradas (devolución de capital)', T.amort)}
      ${sumRow('Comisiones pagadas', T.fees)}
    </tbody></table></div>

    <div class="grid g2" style="margin-top:6px">
      <div><h3>Altas (entraron al portafolio)</h3>${r.altas.length ? `<ul class="list-plain">${r.altas.map((k) => `<li>${esc(nameOf(k))}</li>`).join('')}</ul>` : '<p class="faint small">Ninguna.</p>'}</div>
      <div><h3>Bajas (salieron del portafolio)</h3>${r.bajas.length ? `<ul class="list-plain">${r.bajas.map((k) => `<li>${esc(nameOf(k))}</li>`).join('')}</ul>` : '<p class="faint small">Ninguna.</p>'}</div>
    </div>

    <h3>Compras (${r.buys.length})</h3>
    ${r.buys.length ? `<div class="tbl-wrap"><table><thead><tr><th>Fecha</th><th>Cartera</th><th>Activo</th><th class="n">Cant.</th><th class="n">Precio</th><th class="n">Comisión</th>${ccyHead}</tr></thead><tbody>${r.buys.map((e) => evRow(e, false)).join('')}</tbody></table></div>` : '<p class="faint small">Sin compras.</p>'}

    <h3>Ventas (${r.sells.length})</h3>
    ${r.sells.length ? `<div class="tbl-wrap"><table><thead><tr><th>Fecha</th><th>Cartera</th><th>Activo</th><th class="n">Cant.</th><th class="n">Precio</th><th class="n">Comisión</th>${ccyHead}${CCYS.map((k) => `<th class="n">Result. ${CCY_LABEL[k]}</th>`).join('')}</tr></thead><tbody>${r.sells.map((e) => evRow(e, true)).join('')}</tbody></table></div>` : '<p class="faint small">Sin ventas.</p>'}

    <h3>Cobros (${r.income.length})</h3>
    ${r.income.length ? `<div class="tbl-wrap"><table><thead><tr><th>Fecha</th><th>Cartera</th><th>Activo</th><th>Tipo</th><th class="n">Importe</th>${ccyHead}</tr></thead><tbody>
      ${r.income.map((e) => `<tr><td>${date(e.tx.date)}</td><td>${esc(pfName(e.tx.pid))}</td><td><b>${esc(label(e.inst))}</b></td><td>${FLOW_TYPES[e.tx.sub] || 'Cobro'}</td><td class="n">${money(e.tx.amount, e.tx.ccy)}</td>${CCYS.map((k) => `<td class="n">${money(e.cash[k], k)}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>` : '<p class="faint small">Sin cobros.</p>'}

    <h3>Tenencia al 31/12/${year}</h3>
    ${r.holdings.length ? `<div class="tbl-wrap"><table><thead><tr><th>Activo</th><th>Cartera</th><th class="n">Cantidad</th><th class="n">Precio</th>${ccyHead}${CCYS.map((k) => `<th class="n">No realiz. ${CCY_LABEL[k]}</th>`).join('')}</tr></thead><tbody>
      ${r.holdings.sort((a, b) => (b.value?.MEP || 0) - (a.value?.MEP || 0)).map((h) => `<tr><td><b>${esc(label(h.inst))}</b> <span class="faint small">${TYPES[h.inst.type].label}</span></td><td>${esc(h.pf?.name || '')}</td><td class="n">${qty(h.pos.qty)}</td>
        <td class="n">${h.quote ? money(h.quote.price, resolveCcy(h.quote.ccy, h.pf)) : '<span class="badge warn">sin precio</span>'}</td>
        ${CCYS.map((k) => `<td class="n">${h.value ? money(h.value[k], k) : '—'}</td>`).join('')}
        ${CCYS.map((k) => `<td class="n ${cls(h.pnl?.[k])}">${h.pnl ? signed(h.pnl[k], k) : '—'}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>` : '<p class="faint small">Sin tenencia al cierre.</p>'}
    ${r.cashItems.length ? `<h3>Efectivo</h3><ul class="list-plain">${r.cashItems.map((x) => `<li>${esc(pfName(x.pid))} · ${esc(x.label || '')}<span class="spacer"></span><span class="num">${money(x.amount, x.ccy)} ${CCY_LABEL[x.ccy]}</span></li>`).join('')}</ul>` : ''}
    <p class="faint small" style="margin-top:14px">Reporte informativo generado localmente. No reemplaza el asesoramiento de un contador para Ganancias o Bienes Personales.</p>
  </div>`;
}

// ── Cotizaciones ──────────────────────────────────────────────────────────
function tabCotizaciones(app, c) {
  const s = app.state;
  const st = s.settings;
  const fx = s.quotes.fx || {};
  const logBy = Object.fromEntries((s.quotes.log || []).map((l) => [l.src, l]));
  const srcLog = (src) => {
    const keys = { fx: ['DolarApi'], ar: ['Data912 BYMA'], us: ['Data912 USA'], crypto: ['CoinGecko'], gold: ['Gold-API'], fxHist: [] }[src.id];
    const l = keys.map((k) => logBy[k]).find(Boolean);
    if (!l) return '';
    return l.ok ? `<span class="badge pos">OK · ${l.n}</span>` : `<span class="badge neg" title="${esc(l.err)}">error</span>`;
  };
  const insts = Object.values(s.instruments).sort((a, b) => (a.type + a.key < b.type + b.key ? -1 : 1));
  return `<div class="grid g2">
    <div class="card">
      <h2>Actualización</h2>
      <div style="display:grid;gap:8px;margin:10px 0">
        <label class="chk"><input type="radio" name="refresh" value="start" data-change="refresh-mode" ${st.refresh === 'start' ? 'checked' : ''}> Una vez al abrir la página</label>
        <label class="chk"><input type="radio" name="refresh" value="interval" data-change="refresh-mode" ${st.refresh === 'interval' ? 'checked' : ''}> Al abrir y cada <input type="number" min="1" value="${st.minutes}" data-change="refresh-minutes" style="width:70px"> minutos</label>
        <label class="chk"><input type="radio" name="refresh" value="manual" data-change="refresh-mode" ${st.refresh === 'manual' ? 'checked' : ''}> <span><b>100% offline</b>: nunca se conecta; cargo los precios a mano (el botón ⟳ igual trae precios si lo apreto)</span></label>
      </div>
      <label class="f" style="max-width:260px">Cotización del dólar a usar
        <select data-change="fx-side"><option value="venta" ${st.fxSide === 'venta' ? 'selected' : ''}>Venta</option><option value="compra" ${st.fxSide === 'compra' ? 'selected' : ''}>Compra</option><option value="medio" ${st.fxSide === 'medio' ? 'selected' : ''}>Promedio compra/venta</option></select></label>
      <div class="toolbar" style="margin-top:12px"><button class="primary" data-act="refresh" ${app.busy ? 'disabled' : ''}>⟳ Actualizar ahora</button><span class="small muted">Última: ${s.quotes.ts ? new Date(s.quotes.ts).toLocaleString('es-AR') : 'nunca'}</span></div>
      <h3>Tipo de cambio</h3>
      <div class="form">
        <label class="f">Dólar MEP<input class="n" id="fx-mep" value="${fx.mep ? num(fx.mep, 2) : ''}" inputmode="decimal" data-change="fx-manual" data-k="mep"></label>
        <label class="f">Dólar CCL<input class="n" id="fx-ccl" value="${fx.ccl ? num(fx.ccl, 2) : ''}" inputmode="decimal" data-change="fx-manual" data-k="ccl"></label>
        <label class="f">Oficial<input class="n" value="${fx.oficial ? num(fx.oficial, 2) : ''}" inputmode="decimal" data-change="fx-manual" data-k="oficial"></label>
        <label class="f">Blue<input class="n" value="${fx.blue ? num(fx.blue, 2) : ''}" inputmode="decimal" data-change="fx-manual" data-k="blue"></label>
      </div>
      <p class="small faint" style="margin-top:6px">Fuente: ${esc(fx.src || '—')} ${fx.ts ? '· ' + new Date(fx.ts).toLocaleString('es-AR') : ''}</p>
    </div>
    <div class="card">
      <h2>De dónde salen los precios</h2>
      <p class="small muted">La app sólo <b>pide</b> listas públicas de precios: nunca envía tus tenencias ni datos. Además, la política de seguridad de la página bloquea cualquier conexión a otro sitio. Podés apagar cada fuente.</p>
      ${SOURCES.map((src) => `<div class="src-row">
        <input type="checkbox" data-change="src-toggle" data-id="${src.id}" ${st.sources[src.id] ? 'checked' : ''} title="Usar esta fuente">
        <div><b>${esc(src.name)}</b> — ${esc(src.gives)}<br>${src.urls.map((u) => `<code>${esc(u)}</code>`).join(' ')}</div>
        <div>${srcLog(src)}</div></div>`).join('')}
      <p class="small faint" style="margin-top:8px">Opciones: no hay fuente gratuita; cargá la prima a mano.</p>
    </div>
  </div>
  <div class="card">
    <div class="card-head"><h2>Precios por instrumento</h2><span class="spacer"></span><span class="small muted">Editá un precio para cargarlo a mano. "Fijar" evita que una actualización lo pise.</span></div>
    ${insts.length ? `<div class="tbl-wrap"><table><thead><tr><th>Instrumento</th><th>Tipo</th><th class="n">Precio</th><th>Moneda</th><th>Fuente</th><th>Hora</th><th>Fijar</th></tr></thead><tbody>
      ${insts.map((i) => {
        const q = s.quotes.prices[i.key];
        const def = TYPES[i.type].quote;
        return `<tr><td><b>${esc(label(i))}</b>${i.type === 'GOLD' ? `<span class="sub">por onza troy fina</span>` : TYPES[i.type].basis === 100 ? '<span class="sub">cada 100 VN</span>' : ''}</td><td class="small muted">${TYPES[i.type].label}</td>
          <td class="n"><input class="n" style="width:130px" inputmode="decimal" value="${q ? num(q.price, q.price < 10 ? 4 : 2) : ''}" data-change="price-manual" data-key="${esc(i.key)}"></td>
          <td><select style="width:auto" data-change="price-ccy" data-key="${esc(i.key)}">${['ARS', 'USD', 'MEP', 'CCL'].map((k) => `<option value="${k}" ${(q?.ccy || def) === k ? 'selected' : ''}>${k === 'USD' ? 'USD (de la cartera)' : CCY_LABEL[k]}</option>`).join('')}</select></td>
          <td class="small">${esc(q?.src || '—')}</td><td class="small muted">${q?.ts ? ago(q.ts) : ''}</td>
          <td><input type="checkbox" data-change="price-pin" data-key="${esc(i.key)}" ${i.pinManual ? 'checked' : ''}></td></tr>`;
      }).join('')}</tbody></table></div>` : '<p class="faint">Todavía no hay instrumentos.</p>'}
  </div>`;
}

// ── Carteras y ajustes ────────────────────────────────────────────────────
function tabAjustes(app) {
  const s = app.state;
  return `<div class="card">
    <div class="card-head"><h2>Carteras</h2><span class="spacer"></span><button class="primary" data-act="pf-new">+ Nueva cartera</button></div>
    ${s.portfolios.length ? `<div class="tbl-wrap"><table><thead><tr><th>Nombre</th><th>Tipo</th><th>Plaza</th><th>Dólares</th><th>Comisión configurada</th><th>Comisión efectiva</th><th></th></tr></thead><tbody>
      ${s.portfolios.map((p) => {
        const f = p.fees || {};
        const eff = effectiveFeePct(s.txs.filter((t) => t.pid === p.id), s.instruments, unitFactor);
        const parts = [f.pct ? `${num(f.pct, 3)}%` : '', f.min ? `mín ${num(f.min, 2)}` : '', f.perUnit ? `${num(f.perUnit, 2)} x unidad` : '', f.fixed ? `${num(f.fixed, 2)} fijo` : '', f.marketPct ? `der. merc. ${num(f.marketPct, 3)}%` : '', f.ivaPct ? `+IVA ${num(f.ivaPct, 0)}%` : ''].filter(Boolean);
        return `<tr class="click" data-act="pf-edit" data-id="${p.id}"><td><b>${esc(p.name)}</b></td><td>${PORTFOLIO_KINDS[p.kind] || ''}</td><td>${p.country === 'EXT' ? 'Exterior' : 'Argentina'}</td><td>${CCY_LABEL[p.usd]}</td>
          <td class="small">${parts.join(' · ') || '<span class="faint">sin comisión</span>'}</td>
          <td class="small">${eff ? `${num(eff.pct, 3)}% <span class="faint">(${eff.n} op.)</span>` : '<span class="faint">—</span>'}</td>
          <td><button class="ghost" data-act="pf-edit" data-id="${p.id}">✎</button></td></tr>`;
      }).join('')}</tbody></table></div>` : '<p class="faint">No hay carteras.</p>'}
  </div>
  <div class="grid g2">
    <div class="card">
      <h2>Respaldo</h2>
      <p class="small muted">Tus datos viven sólo en este navegador. Si borrás los datos del sitio o cambiás de computadora, los perdés: bajá un respaldo seguido. El archivo no está cifrado; guardalo en un lugar seguro.</p>
      <div class="toolbar" style="margin-top:10px"><button class="primary" data-act="export">Descargar respaldo (.json)</button><button data-act="import">Restaurar respaldo</button></div>
      <h3>Borrar</h3>
      <div class="toolbar"><button class="danger" data-act="reset">Borrar todos los datos</button></div>
    </div>
    <div class="card">
      <h2>Privacidad</h2>
      <ul class="list-plain txt small">
        <li>Sin cuentas, sin servidor, sin analítica ni cookies de terceros.</li>
        <li>Datos en <code>localStorage</code> de este navegador, en este dispositivo.</li>
        <li>Las únicas conexiones son a las fuentes de cotización (pestaña Cotizaciones), y la política de seguridad de la página impide conectarse a cualquier otro sitio.</li>
        <li>En modo 100% offline no hace ninguna conexión.</li>
        <li>El código es abierto: <a href="https://github.com/Gatunox/investire" target="_blank" rel="noopener">github.com/Gatunox/investire</a>.</li>
      </ul>
      <h3>Apariencia</h3>
      <div class="toolbar"><button data-act="theme">Cambiar tema claro/oscuro</button></div>
    </div>
  </div>`;
}

const VIEWS = {
  resumen: tabResumen, posiciones: tabPosiciones, operaciones: tabOperaciones, efectivo: tabEfectivo,
  cobros: tabCobros, reporte: tabReporte, cotizaciones: tabCotizaciones, ajustes: tabAjustes,
};
