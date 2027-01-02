// Vistas: cada pestaña es una función que devuelve HTML a partir del estado.
import { CASH_CCYS, pfCcys, isDeposit, depositMaturity, depositFactor, cryptoClass, CASH_CONCEPTS, txCashAmount, CRYPTO_CLASSES, TYPES, CCYS, CCY_LABEL, FLOW_TYPES, PORTFOLIO_KINDS, PANELS, POS_COLUMNS, goldFineOz, GRAMS_PER_OZ, visiblePfs, lastActivity, today, unitFactor, incomeAmount, backupDue, daysBetween, BACKUP_DAYS, BACKUP_SNOOZE } from '../core/model.js';
import { SOURCES, market } from '../core/quotes.js';
import { kindLabel, sortTxs } from '../core/ledger.js';
import { importedIds } from '../core/importer.js';
import { cedearRatio, estimateRatio } from '../core/valuation.js';
import { resolveCcy, ZERO, add } from '../core/fx.js';
import { expandFlows, optionExpiries, expiredOptions, depositMaturities } from '../core/flows.js';
import { buildReport } from '../core/report.js';
import { effectiveFeePct } from '../core/fees.js';
import { money, signed, pct, num, qty, cls, date, ago, esc, ratioText, hideValues } from './fmt.js';
import { VERSION, app as APP } from '../main.js';
import { hasPin } from '../core/store.js';
import { pfCcyName } from './forms.js';

const app_fx = () => APP.fx();

const TABS = [
  ['resumen', 'Resumen'], ['posiciones', 'Posiciones'], ['operaciones', 'Operaciones'],
  ['efectivo', 'Efectivo'], ['cobros', 'Cobros'], ['reporte', 'Reporte anual'],
];

const TYPE_COLOR = { CEDEAR: 1, STOCK_AR: 2, STOCK_US: 10, BOND: 4, ON: 9, LETRA: 6, CRYPTO: 5, GOLD: 3, OPTION: 7, OTHER: 8, CASH: 8, PF: 9, CAUCION: 6 };
const CRYPTO_COLOR = { BTC: '#f7931a', ALT: 'var(--c5)', STABLE: '#26a17b' };
const color = (i) => `var(--c${((i - 1) % 10) + 1})`;
// cada cartera conserva su color aunque se reordenen
const pfColor = (s, p) => color((p.ci ?? s.portfolios.indexOf(p)) + 1);

// Tipos que pueden pagar dividendos, cupones, amortizaciones o vencer
const PAYING = new Set(['CEDEAR', 'STOCK_AR', 'STOCK_US', 'BOND', 'ON', 'LETRA', 'OPTION', 'PF', 'CAUCION']);

// Secciones que aplican a las carteras elegidas: primero la cartera, después
// lo que tiene sentido mostrar para ella.
function availableTabs(app, c) {
  const s = app.state;
  const all = !c.pids;
  const pfs = s.portfolios.filter((p) => all || c.pids.has(p.id));
  const show = {
    efectivo: all || c.cash.length > 0 || pfs.some((p) => p.kind === 'bank' || p.kind === 'wallet' || p.kind === 'custody'),
    cobros: [...c.positions.values()].some((p) => Math.abs(p.qty) > 1e-9 && PAYING.has(s.instruments[p.key]?.type))
      || expandFlows(s, c.pids).some((f) => f.parts.length),
  };
  return TABS.filter(([id]) => show[id] ?? true);
}

// Pantalla de bloqueo: no hay datos en memoria hasta que se ingresa el PIN
function renderLock(app) {
  return `<div class="lock">
    <form class="lock-card" data-lock-form autocomplete="off">
      <span class="logo"><i></i>Investire</span>
      <p class="muted">Tus datos están cifrados en este navegador. Ingresá tu PIN para verlos.</p>
      <input id="pin" type="password" name="pin" inputmode="numeric" autocomplete="current-password" placeholder="PIN" aria-label="PIN" ${app.unlocking ? 'disabled' : ''}>
      <p class="lock-err" id="pin-err">${esc(app.lockError || '')}</p>
      <button class="primary" type="submit" ${app.unlocking ? 'disabled' : ''}>${app.unlocking ? 'Desbloqueando…' : 'Desbloquear'}</button>
      <a href="#" class="small faint" data-act="pin-forgot">Olvidé mi PIN</a>
    </form>
  </div>`;
}

// Monedas en que se muestran los montos: con sólo carteras del exterior, dólares (CCL);
// las otras se suman con el botón "Ver también en pesos y MEP"
let SHOW = CCYS;
const extOnly = (s, c) => { const pfs = s.portfolios.filter((p) => !c.pids || c.pids.has(p.id)); return pfs.length > 0 && pfs.every((p) => p.country === 'EXT'); };
const LBL = (k) => (SHOW.length === 1 && k === 'CCL' ? 'USD' : CCY_LABEL[k]);
// marca de moneda en cada línea de un monto apilado, para distinguir MEP de CCL
let TAGS = false;
const tag = (k) => (TAGS || SHOW.length > 1 ? `<span class="ct">${k}</span>` : '');

// Aviso de datos guardados que no se pudieron leer (store.load)
function corruptNote(app) {
  const c = app.corrupt;
  if (!c) return '';
  return `<div class="note w" style="margin-bottom:14px"><b>No se pudieron leer los datos guardados en este navegador</b> (están dañados), así que se abrió sin datos.
    ${c.backupKey ? 'Se guardó una copia aparte de lo dañado; nada se perdió todavía.' : '<b>No hubo lugar para guardar una copia: hasta que la descargues no se guarda ningún cambio.</b>'}
    Descargala y, si tenés un respaldo exportado, importalo desde Configuración.
    <a href="#" data-act="corrupt-download">Descargar los datos dañados</a>${c.backupKey ? ' · <a href="#" data-act="corrupt-dismiss">Ocultar aviso</a>' : ''}</div>`;
}

export function renderApp(app) {
  if (app.locked) return renderLock(app);
  const s = app.state;
  hideValues(s.settings.ui.hideValues);
  const c = app.ctx();
  SHOW = extOnly(s, c) && !s.settings.ui.extAllCcys ? ['CCL'] : CCYS;
  const tabs = availableTabs(app, c);
  if (!tabs.some(([id]) => id === app.view.tab)) app.view.tab = 'resumen';
  const tab = app.view.tab;
  const body = !s.portfolios.length ? welcome() : !visiblePfs(s).length ? allHidden() : (VIEWS[tab] || VIEWS.resumen)(app, c);
  return `
  <header class="top"><div class="wrap">
    <div class="top-row">
      <span class="logo" data-act="tab" data-tab="resumen"><i></i>Investire</span>
      ${fxBar(c.fx)}
      <span class="spacer"></span>
      ${quoteStatus(app)}
      <button class="gear eye${s.settings.ui.hideValues ? ' on' : ''}" data-act="values-toggle" title="${s.settings.ui.hideValues ? 'Mostrar los importes' : 'Ocultar los importes (los activos siguen a la vista)'}" aria-pressed="${!!s.settings.ui.hideValues}">${s.settings.ui.hideValues ? EYE_OFF : EYE}</button>
      ${hasPin() ? `<button class="gear" data-act="lock-now" title="Bloquear ahora" aria-label="Bloquear ahora">${LOCK}</button>` : ''}
      <button class="gear" data-act="settings-open" title="Configuración">⚙</button>
    </div>
    ${s.portfolios.length ? pfBar(app) : ''}
    <nav class="tabs">${tabs.map(([id, l]) => `<button class="${tab === id ? 'on' : ''}" data-act="tab" data-tab="${id}">${l}</button>`).join('')}</nav>
  </div></header>
  <div class="wrap">
    <main>${corruptNote(app)}${body}</main>
    <footer class="foot">
      <span>Investire ${esc(VERSION)}</span>
      <span>Tus datos quedan sólo en este navegador.</span>
      <a href="https://github.com/Gatunox/investire" target="_blank" rel="noopener">Código fuente (AGPL-3.0)</a>
      <a href="https://gu2.dev" target="_blank" rel="noopener">gu2.dev</a>
    </footer>
  </div>
  ${app.view.settings ? renderSettings(app, c) : ''}`;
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
    <span>${app.busy ? 'Actualizando…' : `Cotizaciones ${ago(q.ts)}`} · <a href="#" data-act="settings-open" data-sec="cotizaciones">${esc(modeTxt)}</a></span>
    <button class="ghost" data-act="refresh" ${app.busy ? 'disabled' : ''} title="Traer cotizaciones ahora">⟳</button>
  </span>`;
}

function pfBar(app) {
  const s = app.state;
  const sel = new Set(s.selection);
  const all = !s.selection.length;
  return `<div class="pfbar">
    <button class="chip pf ${all ? 'on' : ''}" data-act="pf-all"><span class="pf-txt"><span class="pf-name">Todas combinadas</span><span class="pf-last">${visiblePfs(s).length} cartera${visiblePfs(s).length === 1 ? '' : 's'}</span></span></button>
    ${visiblePfs(s).map((p) => {
      const last = lastActivity(s, p.id);
      return `<button class="chip pf ${!all && sel.has(p.id) ? 'on' : ''}" data-act="pf-toggle" data-id="${p.id}" draggable="true" title="Click: sólo esta · ⌘/Ctrl+click: sumar a la selección · arrastrá para reordenar"><span class="sw" style="background:${pfColor(s, p)}"></span><span class="pf-txt"><span class="pf-name">${esc(p.name)}<span class="plaza" title="${p.country === 'EXT' ? 'Broker del exterior' : 'Argentina'}">${p.country === 'EXT' ? 'Exterior' : 'Arg'}</span></span><span class="pf-last">${last ? `Últ. actividad ${date(last)}` : 'Sin actividad'}</span></span></button>`;
    }).join('')}
    <button class="chip add" data-act="pf-new">+ Cartera</button>
    ${extOnly(s, app.ctx()) ? `<span class="spacer"></span><label class="chk small"><input type="checkbox" data-change="ext-all-ccys" ${s.settings.ui.extAllCcys ? 'checked' : ''}> Ver también en pesos, USD MEP y USD CCL</label>` : ''}
  </div>`;
}

const LOCK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const EYE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7c2 0 3.8.7 5.2 1.6M22 12s-3.5 7-10 7c-2 0-3.8-.7-5.2-1.6"/><path d="M3 3l18 18"/></svg>';

function allHidden() {
  return `<div class="card empty">
    <h2>Todas las carteras están ocultas</h2>
    <p>Mostrá alguna desde Configuración → Carteras.</p>
    <div class="toolbar" style="justify-content:center"><button class="primary" data-act="settings-open" data-sec="carteras">Ir a Carteras</button><button data-act="pf-new">+ Cartera</button></div>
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
    <div class="lbl">Total en ${LBL(ccy)}</div>
    <div class="big">${money(t.total[ccy], ccy, ccy === 'ARS' ? 0 : 2)}</div>
    <dl>
      <dt>Inversiones</dt><dd>${money(t.invested[ccy], ccy)}</dd>
      <dt>Efectivo</dt><dd>${money(t.cash[ccy], ccy)}</dd>
      <dt>Costo</dt><dd>${money(t.cost[ccy], ccy)}</dd>
      <dt>Ganancia no realizada</dt>${c.rows.some((r) => r.pnl) || !t.noCost.length ? `<dd class="${cls(t.pnl[ccy])}">${signed(t.pnl[ccy], ccy)} <span class="small">${pct(p)}</span></dd>` : '<dd>—</dd>'}
      <dt>Hoy</dt><dd class="${cls(t.day[ccy])}">${signed(t.day[ccy], ccy)} <span class="small">${pct(dayPct)}</span></dd>
      <dt>Realizado + cobros</dt><dd class="${cls(t.realized[ccy])}">${signed(t.realized[ccy], ccy)}</dd>
    </dl>
  </div>`;
}

function stackBar(items, total, ccy) {
  if (!total) return '<p class="muted small">Sin valores todavía.</p>';
  const list = items.filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  return `<div class="stack">${list.map((x) => `<span style="width:${(x.v / total) * 100}%;background:${x.color}" title="${esc(x.label)} ${pct((x.v / total) * 100, 1).replace('+', '')}"></span>`).join('')}</div>
  <div class="legend">${list.map((x) => `<span><i style="background:${x.color}"></i>${esc(x.label)} <b>${num((x.v / total) * 100, 1)}%</b> <span class="muted">${money(x.v, ccy, 0)}</span></span>`).join('')}</div>`;
}

function basisSeg(app, act = 'pnl-basis') {
  const b = basis(app);
  if (SHOW.length === 1) return '';
  return `<span class="seg">${SHOW.map((k) => `<button class="${b === k ? 'on' : ''}" data-act="${act}" data-ccy="${k}">${CCY_LABEL[k]}</button>`).join('')}</span>`;
}

function basis(app) {
  const b = app.view.pnlBasis || app.state.settings.pnlBasis;
  return SHOW.includes(b) ? b : SHOW[0];
}

// mismo activo en distintos instrumentos (TSLA en CEDEAR y en el exterior) cuenta como uno
const assetOf = (i) => (['CEDEAR', 'STOCK_US', 'STOCK_AR'].includes(i.type) ? i.symbol.toUpperCase() : i.key);

function pnlChart(app, c) {
  const b = basis(app);
  const by = new Map();
  for (const x of c.groups.filter((y) => y.hasValue && y.pnl)) {
    const k = assetOf(x.inst);
    const a = by.get(k);
    by.set(k, a ? { ...a, n: a.n + 1, pnl: add(a.pnl, x.pnl), basis: add(a.basis, x.basis) } : { inst: x.inst, n: 1, pnl: x.pnl, basis: x.basis, pct: x.pct });
  }
  const g = [...by.values()].map((x) => (x.n > 1 ? { ...x, pct: Object.fromEntries(CCYS.map((k) => [k, x.basis[k] ? (x.pnl[k] / Math.abs(x.basis[k])) * 100 : null])) } : x))
    .sort((x, y) => y.pnl[b] - x.pnl[b]);
  if (!g.length) return '<p class="muted small">Aparece cuando haya posiciones con precio.</p>';
  const max = Math.max(...g.map((x) => Math.abs(x.pnl[b]))) || 1;
  return `<div class="pnl-list">${g.map((x) => {
    const v = x.pnl[b];
    const w = (Math.abs(v) / max) * 50;
    const k = assetOf(x.inst);
    return `<button type="button" class="pnl-row" data-act="pnl-mark" data-key="${esc(k)}" aria-pressed="${app.view.pnlMarks.has(k)}"><span class="sym" title="${esc(x.inst.name || '')}">${esc(label(x.inst))}</span>
      <span class="pnl-track"><span class="${v >= 0 ? 'pos' : 'neg'}" style="width:${w}%"></span></span>
      <span class="num ${cls(v)}">${signed(v, b)}</span>
      <span class="num ${cls(v)}">${pct(x.pct[b], 1)}</span></button>`;
  }).join('')}</div>`;
}

function tabResumen(app, c) {
  const s = app.state;
  if (!s.txs.length && !s.cash.length) {
    return `<div class="card empty"><h2>Cartera vacía</h2><p>Cargá tu primer activo con ticker, cantidad y precio promedio, o el efectivo que tenés en bancos y billeteras.</p>
      <div class="toolbar" style="justify-content:center"><button class="primary" data-act="tx-new">Agregar activo</button><button data-act="cash-new">Agregar efectivo</button><button data-act="broker-import">Importar del broker</button></div></div>`;
  }
  const K = SHOW.includes('MEP') ? 'MEP' : SHOW[0]; // moneda de los montos de la composición
  const byType = {};
  for (const g of c.groups) {
    if (!g.hasValue) continue;
    const k = g.inst.type === 'CRYPTO' ? 'CRYPTO:' + cryptoClass(g.inst) : g.inst.type;
    byType[k] = (byType[k] || 0) + g.value[K];
  }
  const cashMEP = c.totals.cash[K];
  const typeItems = Object.entries(byType).map(([t, v]) => {
    const [type, cls] = t.split(':');
    return cls ? { label: CRYPTO_CLASSES[cls], v, color: CRYPTO_COLOR[cls] } : { label: TYPES[type].label, v, color: color(TYPE_COLOR[type]) };
  });
  if (cashMEP > 0) typeItems.push({ label: 'Efectivo', v: cashMEP, color: 'var(--faint)' });

  const byPf = {};
  for (const r of c.rows) if (r.value) byPf[r.pos.pid] = (byPf[r.pos.pid] || 0) + r.value[K];
  for (const x of c.cash) byPf[x.item.pid] = (byPf[x.item.pid] || 0) + (x.value[K] || 0);
  const pfItems = visiblePfs(s).filter((p) => !c.pids || c.pids.has(p.id)).map((p) => ({ label: p.name, v: byPf[p.id] || 0, color: pfColor(s, p) }));

  const flows = expandFlows(s, c.pids).filter((f) => (!c.pids || f.parts.length) && f.flow.status !== 'received' && f.flow.date >= today()).slice(0, 6);
  const exp = optionExpiries(s, c.positions).slice(0, 4);
  const deps = depositMaturities(s, c.positions).slice(0, 4);

  const P = {
    totales: () => `<div class="grid ${SHOW.length > 1 ? 'g3' : 'g1'} span-all">${SHOW.map((k) => kpiCard(c, k)).join('')}</div>`,
    composicion: (wide) => `<div class="card${wide}"><div class="card-head"><h2>Composición por tipo</h2></div>${stackBar(typeItems, c.totals.total[K], K)}
      ${pfItems.filter((x) => x.v > 0).length > 1 ? `<h3>Por cartera</h3>${stackBar(pfItems, c.totals.total[K], K)}` : ''}</div>`,
    cobros: (wide) => `<div class="card${wide}"><div class="card-head"><h2>Próximos cobros y vencimientos</h2><span class="spacer"></span><a href="#" data-act="tab" data-tab="cobros">Ver agenda</a></div>
      ${flows.length || exp.length || deps.length ? `<ul class="list-plain">
        ${deps.map((d) => `<li><span class="muted" style="width:80px">${date(d.date)}</span><b>${esc(label(d.inst))}</b><span class="muted">${TYPES[d.inst.type].label}</span><span class="spacer"></span><span class="num">${money(d.amount, d.ccy)}</span></li>`).join('')}
        ${flows.map((f) => `<li><span class="muted" style="width:80px">${date(f.flow.date)}</span><b>${esc(label(f.inst))}</b><span class="muted">${FLOW_TYPES[f.flow.type]}</span><span class="spacer"></span><span class="num">${f.amount ? money(f.amount, f.flow.ccy) : '<span class="faint">sin tenencia</span>'}</span></li>`).join('')}
        ${exp.map((e) => `<li><span class="muted" style="width:80px">${date(e.date)}</span><b>${esc(label(e.inst))}</b><span class="muted">vence opción · ${qty(e.pos.qty)} contr.</span></li>`).join('')}
      </ul>` : '<p class="muted small">No hay cobros cargados. En la pestaña Cobros podés agendar dividendos, cupones de ONs y vencimientos de letras.</p>'}
    </div>`,
    pnl: () => `<div class="card span-all"><div class="card-head"><h2>Ganancia / pérdida por activo</h2><span class="spacer"></span>${basisSeg(app)}</div>
    ${pnlChart(app, c)}
    <p class="faint small" style="margin-top:10px">El costo de cada compra se convierte con el tipo de cambio del día en que se hizo, así que la ganancia en dólares no es la misma que en pesos.</p>
  </div>`,
  };
  const ui = s.settings.ui;
  const hasCobros = availableTabs(app, c).some(([id]) => id === 'cobros');
  const shown = ui.panels.filter((p) => p.on && P[p.id] && (p.id !== 'cobros' || hasCobros));
  if (!shown.length) return `${banners(c)}<div class="card empty"><p>Todos los paneles del Resumen están ocultos.</p><button data-act="settings-open" data-sec="distribucion">Elegir paneles</button></div>`;
  // En 2 columnas, un panel de media columna sin compañero ocupa todo el ancho
  const HALF = new Set(['composicion', 'cobros']);
  let run = 0;
  const html = shown.map((p, i) => {
    if (!HALF.has(p.id)) { run = 0; return P[p.id](); }
    run++;
    const alone = run % 2 === 1 && !HALF.has(shown[i + 1]?.id);
    return P[p.id](ui.cols === 2 && alone ? ' span-all' : '');
  }).join('');
  return `${banners(c)}<div class="grid ${ui.cols === 2 ? 'g2' : ''}">${html}</div>`;
}

// Botones para indicar cómo terminó una opción vencida que sigue abierta
const expiryButtons = (e) => `<button data-act="opt-otm" data-id="${esc(e.pos.id)}">Venció sin ejercer (OTM)</button> <button data-act="opt-exercise" data-id="${esc(e.pos.id)}">Se ejerció / asignó (ITM)</button>`;

function banners(c) {
  const out = [];
  for (const e of expiredOptions(APP.state, c.positions)) {
    out.push(`<div class="note w" style="margin-bottom:14px"><b>${esc(label(e.inst))}</b> venció el ${date(e.date)} y sigue abierta (${qty(e.pos.qty)} contr.). ¿Cómo terminó?
      <div class="toolbar" style="margin-top:8px">${expiryButtons(e)}</div></div>`);
  }
  if (!c.fx) out.push(`<div class="note w" style="margin-bottom:14px">No hay tipo de cambio: no se pueden mostrar las tres monedas. <a href="#" data-act="settings-open" data-sec="cotizaciones">Actualizá las cotizaciones o cargá el MEP y CCL a mano</a>.</div>`);
  const st = APP.state.settings;
  if (backupDue(APP.state)) {
    const last = st.lastBackup ? `Tu último respaldo es del ${date(st.lastBackup)} (hace ${daysBetween(st.lastBackup, today())} días).` : 'Todavía no descargaste un respaldo.';
    out.push(`<div class="note w" style="margin-bottom:14px">${last} Tus datos viven sólo en este navegador: si se borran los datos del sitio o cambiás de equipo, se pierden.
      <a href="#" data-act="export">Descargar respaldo</a> · <a href="#" data-act="backup-later">Recordarme en ${BACKUP_SNOOZE} días</a></div>`);
  }
  const nc = [...new Set(c.totals.noCost.map((r) => label(r.inst)))];
  if (nc.length) out.push(`<div class="note w" style="margin-bottom:14px">${nc.length} activo${nc.length > 1 ? 's' : ''} sin precio de compra (no suman al costo ni a la ganancia): ${nc.slice(0, 8).map(esc).join(', ')}${nc.length > 8 ? '…' : ''}. Escribí tu precio promedio de compra en <a href="#" data-act="tab" data-tab="posiciones">Posiciones</a>, columna Precio prom.</div>`);
  const miss = c.totals.missing;
  if (miss.length) {
    const names = [...new Set(miss.map((r) => label(r.inst)))];
    out.push(`<div class="note w" style="margin-bottom:14px">${names.length} activo${names.length > 1 ? 's' : ''} sin precio (no suman al total): ${names.slice(0, 8).map(esc).join(', ')}${names.length > 8 ? '…' : ''}. <a href="#" data-act="settings-open" data-sec="cotizaciones">Cargar precio</a></div>`);
  }
  return out.join('');
}

export function label(inst) {
  if (inst.type === 'OPTION') {
    const o = inst.option;
    return `${o.underlying} ${o.right === 'C' ? 'Call' : 'Put'} ${num(Number(o.strike), Number(o.strike) % 1 ? 2 : 0)} ${date(o.expiry).slice(0, 5)}/${o.expiry.slice(2, 4)}`;
  }
  if (inst.type === 'GOLD') return inst.name || inst.symbol;
  if (isDeposit(inst)) return `${inst.name || TYPES[inst.type].label}${inst.deposit?.start ? ' · vence ' + date(depositMaturity(inst.deposit)).slice(0, 5) : ''}`;
  return inst.symbol;
}

// moneda en la que se muestra el precio promedio: la de la cotización
export function nativeCcy(inst, pf, quote) {
  return resolveCcy(quote?.ccy || inst.quoteCcy || TYPES[inst.type]?.quote || 'ARS', pf);
}

// ── Posiciones ────────────────────────────────────────────────────────────
function qtyCell(inst, q) {
  let sub = '';
  if (inst.type === 'CEDEAR') {
    let r = cedearRatio(inst);
    const est = r ? null : estimateRatio(inst.symbol, market.ar, market.us, app_fx());
    if (!r && est) r = Math.round(est);
    sub = est ? `≈ ${num(q / r, 2)} acc. ${esc(inst.symbol)} <span class="warn" title="Ratio estimado con precios de mercado: cargalo en el instrumento">(~${r}:1 estimado)</span>` : r ? `≈ ${num(q / r, 4).replace(/,?0+$/, "")} acc. ${esc(inst.symbol)} <span class="faint">(${ratioText(r)})</span>` : '<span class="warn">sin ratio</span>';
  } else if (inst.type === 'GOLD') sub = `${qty(q * goldFineOz(inst))} oz finas`;
  else if (inst.type === 'OPTION') sub = `${q < 0 ? 'vendida' : 'comprada'} · ×${inst.option.multiplier || 100}`;
  else if (isDeposit(inst) && inst.deposit) sub = `TNA ${num(inst.deposit.tna, 2)}% · ${inst.deposit.days} días`;
  else if (TYPES[inst.type].basis === 100) sub = 'valor nominal';
  return `<td class="n">${qty(q)}<span class="sub">${sub}</span></td>`;
}

function priceCell(inst, q, pf, held) {
  if (isDeposit(inst) && q) {
    const due = depositMaturity(inst.deposit);
    return `<td class="n">${pct((q.price - 1) * 100, 2).replace('+', '')}<span class="sub">${q.src === 'vencido' ? '<span class="badge warn">vencido</span>' : `devengado a hoy</span><span class="sub">el ${date(due).slice(0, 5)} cobrás ${money(held * depositFactor(inst.deposit, due), inst.quoteCcy || 'ARS')}`}</span></td>`;
  }
  if (!q) return `<td class="n"><span class="badge warn">sin precio</span></td>`;
  if (APP.view.priceEdit === inst.key) return `<td class="n"><input id="pe-in" class="n pe-in" inputmode="decimal" data-act="pe-noop" data-key="${esc(inst.key)}" value="${String(q.price).replace('.', ',')}" aria-label="Precio"></td>`;
  const ccy = resolveCcy(q.ccy, pf);
  const day = Number.isFinite(q.pct) ? `<span class="${cls(q.pct)}">${pct(q.pct)}</span>` : '';
  const per = TYPES[inst.type].basis === 100 ? ' c/100' : inst.type === 'GOLD' ? '/oz' : '';
  const perGram = inst.type === 'GOLD' ? `<span class="faint" title="Oro spot por onza troy (31,10 g) de oro fino">${money(q.price / GRAMS_PER_OZ, ccy)}/g</span> ` : '';
  const approx = q.approx ? `<span class="badge" title="Aproximado: precio del CEDEAR × ratio ÷ CCL. Hoy los CEDEARs que cotizan en los dos mercados se apartan hasta ±${num(q.approx, 1)}%. Para el precio exacto cargá una clave de Finnhub en Configuración.">≈ ±${num(q.approx, 1)}%</span>` : '';
  return `<td class="n" title="${esc(q.src || '')} · ${q.ts ? new Date(q.ts).toLocaleString('es-AR') : ''}">${q.approx ? '≈ ' : ''}${money(q.price, ccy)}${per}<span class="sub">${perGram}${day} ${approx}${q.src === 'manual' ? `<span class="badge">manual</span><button class="ghost pe" data-act="price-edit" data-key="${esc(inst.key)}" title="Editar precio">✎</button>` : ''}</span></td>`;
}

function pnlCell(pnl, p) {
  if (!pnl) return '<td class="n faint">—</td>';
  return `<td class="n stack3">${SHOW.map((k) => `<span class="${cls(pnl[k])}">${signed(pnl[k], k)} <span class="small">${pct(p[k], 1)}</span>${tag(k)}</span>`).join('')}</td>`;
}

function valueCell(v, small = '') {
  if (!v) return '<td class="n faint">—</td>';
  return `<td class="n stack3 ${small}">${SHOW.map((k) => `<span>${money(v[k], k)}${tag(k)}</span>`).join('')}</td>`;
}

// una barra por moneda, a la altura de su línea en Ganancia / pérdida
function bars3(p, max) {
  if (!p) return '<td class="bar-cell"></td>';
  return `<td class="bar-cell stack3">${SHOW.map((k) => {
    const v = p[k];
    const w = Number.isFinite(v) ? Math.min(50, (Math.abs(v) / (max || 1)) * 50) : 0;
    return `<span title="${CCY_LABEL[k]}"><span class="minibar"><span class="${v >= 0 ? 'pos' : 'neg'}" style="width:${w}%"></span></span></span>`;
  }).join('')}</td>`;
}

// Posiciones muestra sólo las monedas elegidas con el selector (al menos una)
function tabPosiciones(app, c) {
  const all = SHOW;
  const pick = (app.state.settings.ui.posCcys || [basis(app)]).filter((k) => all.includes(k));
  SHOW = pick.length ? pick : [basis(app)];
  TAGS = all.length > 1;
  try { return posTable(app, c, all); } finally { SHOW = all; TAGS = false; }
}

function posCcySeg(all) {
  if (all.length === 1) return '';
  return `<span class="seg" title="Monedas a mostrar">${all.map((k) => `<button class="${SHOW.includes(k) ? 'on' : ''}" data-act="pos-ccy" data-ccy="${k}" aria-pressed="${SHOW.includes(k)}">${CCY_LABEL[k]}</button>`).join('')}</span>`;
}

// Carga inicial sin precio de compra: en la celda se escribe el promedio actual de toda la tenencia
function costCell(s, x, own, nccy) {
  if (x.noCost.length > 1) return '<td class="n"><span class="badge warn" title="Hay más de una carga sin precio de compra: tocá la fila para editarlas">falta</span></td>';
  const t = own || s.txs.find((y) => y.id === x.noCost[0]);
  const per = TYPES[x.inst.type].basis === 100 ? ' c/100' : '';
  const ccy = t.auto ? nccy : t.ccy;
  return `<td class="n"><input id="cost-${t.id}" class="n cost-in" inputmode="decimal" data-act="pe-noop" data-id="${t.id}" data-ccy="${ccy}" data-now="${x.quote?.price && resolveCcy(x.quote.ccy, x.pf) === ccy ? x.quote.price : ''}" placeholder="falta" value="${own ? num(x.basis[ccy] / x.qty / unitFactor(x.inst), 2) : ''}" title="Tu precio promedio de compra de toda la tenencia actual" aria-label="Precio promedio actual de ${esc(label(x.inst))}"><span class="sub">${CCY_LABEL[ccy]}${per}</span></td>`;
}

function posTable(app, c, all) {
  const s = app.state;
  const combined = !c.pids || c.pids.size > 1;
  const split = app.view.split || !combined;
  const tf = app.view.typeFilter;
  const col = s.settings.ui.columns;
  const lead = 2 + (col.avg ? 1 : 0) + (col.price ? 1 : 0);
  const ncols = lead + (col.value ? 1 : 0) + (col.pnl ? 1 : 0) + (col.bar ? 1 : 0) + (col.weight ? 1 : 0);

  // filas: agrupadas por instrumento o detalladas por cartera
  let items = split
    ? c.rows.map((r) => ({ inst: r.inst, pf: r.pf, pfs: [r.pf], qty: r.pos.qty, basis: r.pos.basis, noCost: r.pos.noCost, value: r.value, pnl: r.pnl, pct: r.pct, quote: r.quote, key: r.pos.id }))
    : c.groups.map((g) => ({ inst: g.inst, pf: g.pfs[0], pfs: g.pfs, qty: g.qty, basis: g.basis, noCost: g.noCost, value: g.hasValue ? g.value : null, pnl: g.hasValue ? g.pnl : null, pct: g.pct, quote: g.quote, key: g.inst.key }));
  if (tf) items = items.filter((x) => x.inst.type === tf);
  const t = c.totals;
  const byAsset = s.settings.ui.posGroup === 'asset';
  const pfName = (id) => s.portfolios.find((p) => p.id === id)?.name || '';
  const cashRows = tf ? [] : c.cash.filter((x) => x.balance)
    .sort((a, z) => (a.item.label || 'Saldo').localeCompare(z.item.label || 'Saldo', 'es') || pfName(a.item.pid).localeCompare(pfName(z.item.pid), 'es'));
  // el peso se calcula sobre inversiones + efectivo
  const total = (t.invested.MEP + (tf ? 0 : t.cash.MEP)) || 1;
  const w = (v, small = '') => `<td class="n ${small}">${num((v / total) * 100, 1)}%</td>`;
  const maxPct = Math.max(1, ...items.flatMap((x) => SHOW.map((k) => Math.abs(x.pct?.[k] || 0))));

  const row = (x) => {
    const nccy = nativeCcy(x.inst, x.pf, x.quote);
    const avg = x.qty ? x.basis[nccy] / x.qty / unitFactor(x.inst) : 0;
    // el promedio que escribió el usuario queda editable
    const own = x.pfs.length === 1 && !x.noCost.length && x.qty && s.txs.find((t) => t.avg && t.pid === x.pf?.id && t.key === x.inst.key);
    return `<tr class="click" data-act="inst-open" data-key="${esc(x.inst.key)}">
      <td class="sym-cell"><b>${esc(label(x.inst))}</b>${x.inst.name && x.inst.type !== 'GOLD' && !isDeposit(x.inst) ? `<span class="sub">${esc(x.inst.name)}</span>` : ''}${byAsset || combined ? `<span class="sub">${[...(byAsset ? [TYPES[x.inst.type].label] : []), ...(combined ? x.pfs.map((p) => p?.name) : [])].map(esc).join(' · ')}</span>` : ''}</td>
      ${qtyCell(x.inst, x.qty)}
      ${col.avg && isDeposit(x.inst) ? '<td class="n faint">—</td>' : ''}${col.avg && (x.noCost.length || own) ? costCell(s, x, own, nccy) : col.avg && !isDeposit(x.inst) ? `<td class="n">${money(avg, nccy)}${TYPES[x.inst.type].basis === 100 ? ' c/100' : ''}</td>` : ''}
      ${col.price ? priceCell(x.inst, x.quote, x.pf, x.qty) : ''}
      ${col.value ? valueCell(x.value) : ''}
      ${col.pnl ? pnlCell(x.pnl, x.pct || {}) : ''}
      ${col.bar ? bars3(x.pnl && x.pct, maxPct) : ''}
      ${col.weight ? (x.value ? w(x.value.MEP) : '<td></td>') : ''}
    </tr>`;
  };
  const sumOf = (list) => list.reduce((a, x) => (x.value ? { v: add(a.v, x.value), ...(x.pnl ? { p: add(a.p || ZERO, x.pnl), c: add(a.c, x.basis) } : { p: a.p, c: a.c }) } : a), { v: { ...ZERO }, p: null, c: { ...ZERO } });
  // orden alfabético por ticker; a igual ticker, por tipo y cartera
  const key = (x) => [label(x.inst), TYPES[x.inst.type].label, x.pfs.map((p) => p?.name || '').join()];
  const byName = (a, z) => { const ka = key(a), kz = key(z); for (let i = 0; i < ka.length; i++) { const d = ka[i].localeCompare(kz[i], 'es', { numeric: true }); if (d) return d; } return 0; };
  // sección: título, filas y subtotal (sin encabezado ni subtotal si es una sola fila y se agrupa por activo)
  const section = (title, list) => {
    list.sort(byName);
    if (byAsset && list.length === 1) return row(list[0]);
    const sub = sumOf(list);
    const subPct = Object.fromEntries(CCYS.map((k) => [k, sub.p && sub.c[k] ? (sub.p[k] / Math.abs(sub.c[k])) * 100 : null]));
    return `<tr><td colspan="${ncols}" style="padding-top:14px"><b>${esc(title)}</b> <span class="muted small">${list.length}</span></td></tr>
      ${list.map(row).join('')}
      <tr class="muted"><td colspan="${lead}" class="small">Subtotal ${esc(title)}</td>${col.value ? valueCell(sub.v, 'small') : ''}${col.pnl ? pnlCell(sub.p, subPct) : ''}${col.bar ? '<td></td>' : ''}${col.weight ? w(sub.v.MEP, 'small') : ''}</tr>`;
  };

  let sections;
  if (byAsset) {
    const groups = new Map();
    for (const x of items) { const k = assetOf(x.inst); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
    sections = [...groups.values()]
      .sort((a, z) => label(a[0].inst).localeCompare(label(z[0].inst), 'es', { numeric: true }))
      .map((list) => section(label(list[0].inst), list)).join('');
  } else {
    sections = Object.keys(TYPES).filter((ty) => items.some((x) => x.inst.type === ty))
      .map((ty) => section(TYPES[ty].label, items.filter((x) => x.inst.type === ty))).join('');
  }

  const cashSection = cashRows.length ? `<tr><td colspan="${ncols}" style="padding-top:14px"><b>Efectivo</b> <span class="muted small">${cashRows.length}</span></td></tr>
    ${cashRows.map((x) => `<tr class="click" data-act="cash-edit" data-id="${x.item.id}">
      <td class="sym-cell"><b>${esc(x.item.label || 'Saldo')}</b>${combined ? `<span class="sub">${esc(s.portfolios.find((p) => p.id === x.item.pid)?.name || '')}</span>` : ''}</td>
      <td class="n">${money(x.balance, x.item.ccy)}</td>
      ${col.avg ? '<td></td>' : ''}${col.price ? '<td></td>' : ''}
      ${col.value ? valueCell(x.value) : ''}${col.pnl ? '<td></td>' : ''}${col.bar ? '<td></td>' : ''}${col.weight ? w(x.value.MEP) : ''}
    </tr>`).join('')}
    <tr class="muted"><td colspan="${lead}" class="small">Subtotal Efectivo</td>${col.value ? valueCell(t.cash, 'small') : ''}${col.pnl ? '<td></td>' : ''}${col.bar ? '<td></td>' : ''}${col.weight ? w(t.cash.MEP, 'small') : ''}</tr>` : '';

  const tPct = Object.fromEntries(CCYS.map((k) => [k, t.cost[k] ? (t.pnl[k] / Math.abs(t.cost[k])) * 100 : null]));
  return `${banners(c)}<div class="card">
    <div class="card-head">
      <h2>Posiciones</h2>
      <span class="spacer"></span>
      <select data-change="pos-group" style="width:auto" aria-label="Agrupar"><option value="type">Agrupar por tipo</option><option value="asset" ${byAsset ? 'selected' : ''}>Agrupar por activo</option></select>
      <select data-change="type-filter" style="width:auto"><option value="">Todos los tipos</option>${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${tf === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
      ${posCcySeg(all)}
      ${combined ? `<label class="chk small"><input type="checkbox" data-change="split" ${app.view.split ? 'checked' : ''}> Detallar por cartera</label>` : ''}
      <button class="ghost" data-act="settings-open" data-sec="distribucion" title="Elegir columnas">Columnas</button>
      <button data-act="broker-import" title="Importar el estado de cuenta o los movimientos del broker">Importar</button>
      <button class="primary" data-act="tx-new">+ Agregar</button>
    </div>
    ${items.length || cashRows.length ? `<div class="tbl-wrap"><table>
      <thead><tr><th>Activo</th><th class="n">Cantidad</th>${col.avg ? '<th class="n">Precio prom.</th>' : ''}${col.price ? '<th class="n">Precio</th>' : ''}
        ${col.value ? '<th class="n">Valor</th>' : ''}
        ${col.pnl ? '<th class="n">Ganancia / pérdida</th>' : ''}${col.bar ? '<th></th>' : ''}${col.weight ? '<th class="n">Peso</th>' : ''}</tr></thead>
      <tbody>${sections}${cashSection}</tbody>
      <tfoot><tr><td colspan="${lead}">Total inversiones</td>${col.value ? valueCell(t.invested) : ''}${col.pnl ? pnlCell(c.rows.some((r) => r.pnl) ? t.pnl : null, tPct) : ''}${col.bar ? '<td></td>' : ''}${col.weight ? w(t.invested.MEP) : ''}</tr>
      ${cashRows.length ? `<tr><td colspan="${lead}">Total con efectivo</td>${col.value ? valueCell(add(t.invested, t.cash)) : ''}${col.pnl ? '<td></td>' : ''}${col.bar ? '<td></td>' : ''}${col.weight ? '<td class="n">100%</td>' : ''}</tr>` : ''}</tfoot>
    </table></div>` : '<p class="muted">No hay posiciones abiertas.</p>'}
  </div>`;
}

// Origen de una operación o movimiento: ícono antes de la fecha, con el detalle al pasar el mouse
const ORIGIN_SVG = { in: '<path d="M8 2v8M4.5 6.5 8 10l3.5-3.5M2.5 13.5h11"/>', hand: '<path d="M10.5 3 13 5.5 5.5 13H3v-2.5z"/>' };
export const origin = (imp, id) => {
  const b = imp.get(id);
  const tip = b ? `Importado de ${b.file} el ${date(b.date)}` : 'Manual';
  return `<span class="origin" role="img" title="${esc(tip)}" aria-label="${esc(tip)}"><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ORIGIN_SVG[b ? 'in' : 'hand']}</svg></span>`;
};

// ── Operaciones ───────────────────────────────────────────────────────────
const pfNameOf = (s) => (id) => s.portfolios.find((p) => p.id === id)?.name || '?';
// las operaciones a la vista: carteras elegidas y filtro
export function shownTxs(app) {
  const s = app.state, pids = app.pids(), pfName = pfNameOf(s);
  const f = (app.view.txFilter || '').toUpperCase();
  return sortTxs(s.txs).reverse()
    .filter((t) => s.instruments[t.key] && (!pids || pids.has(t.pid)))
    .filter((t) => !f || t.key.includes(f) || pfName(t.pid).toUpperCase().includes(f) || (t.note || '').toUpperCase().includes(f));
}

function tabOperaciones(app) {
  const s = app.state, pfName = pfNameOf(s);
  const list = shownTxs(app);
  const fees = effectiveFeePct(list, s.instruments, unitFactor);
  const imp = importedIds(s);
  return `<div class="card">
    <div class="card-head"><h2>Operaciones</h2><span class="muted small">${list.length}</span><span class="spacer"></span>
      <input id="txfilter" placeholder="Filtrar por ticker, cartera o nota" value="${esc(app.view.txFilter || '')}" data-change="tx-filter" style="width:240px">
      <button data-act="broker-import">Importar del broker</button>
      <button data-act="export-csv" data-what="txs">Exportar CSV</button>
      <button class="primary" data-act="tx-new">+ Nueva operación</button></div>
    ${fees ? `<p class="small muted" style="margin-bottom:8px">Comisión efectiva promedio de estas operaciones: <b>${num(fees.pct, 3)}%</b> (${fees.n} operaciones con comisión).</p>` : ''}
    ${list.length ? `<div class="tbl-wrap"><table>
      <thead><tr><th>Fecha</th><th>Cartera</th><th>Operación</th><th>Activo</th><th>Tipo de activo</th><th class="n">Cantidad</th><th class="n">Precio</th><th class="n">Comisión</th><th class="n">Total</th><th class="n">TC MEP / CCL</th><th>Nota</th><th class="n"><button class="ghost" data-act="tx-del-all" title="Borrar todas las operaciones de esta lista">✕ Todo</button></th></tr></thead>
      <tbody>${list.map((t) => {
        const inst = s.instruments[t.key];
        const uf = unitFactor(inst);
        const kind = t.kind === 'INCOME' ? FLOW_TYPES[t.sub] || 'Cobro' : kindLabel(t);
        const total = t.kind === 'INCOME' ? incomeAmount(t) : t.qty * t.price * uf + (t.kind === 'BUY' ? 1 : -1) * (Number(t.fee) || 0);
        return `<tr>
          <td style="white-space:nowrap">${origin(imp, t.id)}${date(t.date)}</td><td>${esc(pfName(t.pid))}</td>
          <td><span class="badge ${t.kind === 'BUY' ? 'pos' : t.kind === 'SELL' ? 'neg' : ''}">${esc(kind)}</span></td>
          <td><b>${esc(label(inst))}</b></td>
          <td class="small muted">${esc(TYPES[inst.type].label)}</td>
          <td class="n">${t.kind === 'INCOME' ? '' : qty(t.qty)}</td>
          <td class="n">${t.kind === 'INCOME' ? '' : t.price === null ? '<span class="badge warn">falta</span>' : money(t.price, t.ccy)}</td>
          <td class="n">${t.fee ? money(t.fee, t.ccy) : ''}</td>
          <td class="n">${money(t.price === null ? null : total, t.ccy)}</td>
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
  // cada moneda con su propio saldo: no se convierten entre sí
  const byCcy = CASH_CCYS.map((k) => [k, c.cash.filter((x) => x.item.ccy === k)]).filter(([, l]) => l.length)
    .map(([k, l]) => [k, l.reduce((a, x) => a + x.balance, 0)]);
  return `${byCcy.length ? `<div class="grid ${byCcy.length >= 3 ? 'g3' : byCcy.length === 2 ? 'g2' : 'g1'}">${byCcy.map(([k, v]) => `<div class="card kpi"><div class="lbl">Efectivo en ${CCY_LABEL[k]}</div><div class="big">${money(v, k)}</div></div>`).join('')}</div>` : ''}
  <div class="card" style="margin-top:14px">
    <div class="card-head"><h2>Saldos</h2><span class="spacer"></span><button data-act="cash-new">+ Cuenta</button><button class="primary" data-act="cash-move-new">+ Ingreso / egreso</button></div>
    <p class="small muted" style="margin-bottom:10px">Cada cuenta, caja de ahorro, billetera o caja fuerte tiene un saldo inicial; los ingresos (salario, transferencias), egresos (gastos, retiros), compras (descuentan) y ventas o cobros (suman) lo actualizan. Cada operación elige su cuenta en el campo Efectivo; las cargadas antes de esto no mueven el saldo.</p>
    ${pfs.map((p) => {
      const items = c.cash.filter((x) => x.item.pid === p.id);
      return `<h3>${esc(p.name)} <span class="muted small">${PORTFOLIO_KINDS[p.kind] || ''}</span></h3>
      ${items.length ? `<div class="tbl-wrap"><table><thead><tr><th>Cuenta</th><th class="n">Saldo</th><th>Actualizado</th><th></th></tr></thead><tbody>
        ${items.map((x) => `<tr class="click" data-act="cash-edit" data-id="${x.item.id}"><td><b>${esc(x.item.label || 'Saldo')}</b></td><td class="n">${money(x.balance, x.item.ccy)} <span class="badge">${CCY_LABEL[x.item.ccy]}</span></td><td class="small muted">${date(x.item.date)}</td><td><button class="ghost" data-act="cash-del" data-id="${x.item.id}">✕</button></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="faint small">Sin saldos.</p>'}`;
    }).join('')}
  </div>
  ${cashMovesCard(s, c)}`;
}

function cashMovesCard(s, c) {
  const accs = new Map(c.cash.map((x) => [x.item.id, x.item]));
  // movimientos manuales + operaciones ligadas a una cuenta (compras, ventas, cobros)
  const moves = [
    ...(s.cashMoves || []).filter((m) => accs.has(m.cashId)).map((m) => ({ ...m, v: (m.kind === 'OUT' ? -1 : 1) * m.amount, what: CASH_CONCEPTS[m.sub] || '', act: 'cash-move-edit' })),
    ...s.txs.filter((t) => accs.has(t.cashId) && s.instruments[t.key]).map((t) => ({
      id: t.id, cashId: t.cashId, date: t.date, note: t.note, v: txCashAmount(s, t), act: 'tx-edit',
      what: `${t.kind === 'INCOME' ? FLOW_TYPES[t.sub] || 'Cobro' : kindLabel(t)} · ${label(s.instruments[t.key])}`,
    })),
  ].filter((m) => m.v).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  if (!moves.length) return '';
  const imp = importedIds(s);
  return `<div class="card"><h2>Movimientos</h2><div class="tbl-wrap"><table><thead><tr><th>Fecha</th><th>Cuenta</th><th>Concepto</th><th class="n">Importe</th><th>Nota</th></tr></thead><tbody>
    ${moves.map((m) => {
      const a = accs.get(m.cashId);
      const pf = s.portfolios.find((p) => p.id === a.pid)?.name || '';
      const v = m.v;
      return `<tr class="click" data-act="${m.act}" data-id="${m.id}"><td style="white-space:nowrap">${origin(imp, m.id)}${date(m.date)}</td><td>${esc(pf)} · ${esc(a.label || 'Saldo')}</td><td>${esc(m.what)}</td>
        <td class="n ${v < 0 ? 'neg' : 'pos'}">${v < 0 ? '−' : '+'}${money(Math.abs(v), a.ccy)}</td><td class="small muted">${esc(m.note || '')}</td></tr>`;
    }).join('')}
  </tbody></table></div></div>`;
}

// ── Cobros ────────────────────────────────────────────────────────────────
function tabCobros(app, c) {
  const s = app.state;
  const flows = expandFlows(s, c.pids).filter((f) => !c.pids || f.parts.length);
  const t = today();
  const pending = flows.filter((f) => f.flow.status !== 'received');
  const done = flows.filter((f) => f.flow.status === 'received').reverse();
  const exp = optionExpiries(s, c.positions);
  const deps = depositMaturities(s, c.positions);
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
  ${deps.length ? `<div class="card"><h2>Plazos fijos y cauciones</h2><div class="tbl-wrap"><table><thead><tr><th>Vence</th><th>Colocación</th><th>Cartera</th><th class="n">Capital</th><th class="n">TNA</th><th class="n">A cobrar</th><th></th></tr></thead><tbody>
    ${deps.map((d) => `<tr><td>${date(d.date)} ${d.date <= t ? '<span class="badge warn">vencido</span>' : ''}</td><td><b>${esc(label(d.inst))}</b><span class="sub">${TYPES[d.inst.type].label}</span></td>
      <td>${esc(s.portfolios.find((p) => p.id === d.pos.pid)?.name || '')}</td><td class="n">${money(d.pos.qty, d.ccy)}</td><td class="n">${num(d.inst.deposit.tna, 2)}%</td><td class="n"><b>${money(d.amount, d.ccy)}</b></td>
      <td style="white-space:nowrap">${d.date <= t ? `<button data-act="dep-collect" data-id="${esc(d.pos.id)}">Registrar cobro</button> <button data-act="dep-collect" data-renew="1" data-id="${esc(d.pos.id)}">Cobrar y renovar</button>` : ''}</td></tr>`).join('')}
  </tbody></table></div></div>` : ''}
  ${exp.length ? `<div class="card"><h2>Vencimientos de opciones abiertas</h2><div class="tbl-wrap"><table><thead><tr><th>Vence</th><th>Opción</th><th class="n">Contratos</th><th>Cartera</th><th></th></tr></thead><tbody>
    ${exp.map((e) => `<tr><td>${date(e.date)} ${e.date === t ? '<span class="badge warn">vence hoy</span>' : e.date < t ? '<span class="badge warn">vencida</span>' : ''}</td><td><b>${esc(label(e.inst))}</b></td><td class="n">${qty(e.pos.qty)}</td><td>${esc(s.portfolios.find((p) => p.id === e.pos.pid)?.name || '')}</td>
      <td style="white-space:nowrap">${e.date < t ? expiryButtons(e) : ''}</td></tr>`).join('')}
  </tbody></table></div><p class="faint small" style="margin-top:10px">Si la cerrás o la rolleás, cargá la compra o venta. Si llega abierta al vencimiento, desde el día siguiente la app pregunta cómo terminó: OTM vence sin ejercer; ITM se ejerce o asigna al strike (compra con call comprado o put lanzado, venta con put comprado o call lanzado).</p></div>` : ''}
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
    ${CCYS.map((k) => `<td class="n">${money(e.gross?.[k], k)}</td>`).join('')}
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
    <h2>Ejercicio ${year} · ${c.pids && c.pids.size < visiblePfs(s).length ? [...c.pids].map(pfName).map(esc).join(', ') : 'todas las carteras'}</h2>
    <p class="small muted">Tenencia valuada al 31/12/${year} con ${srcTxt}. TC: MEP $ ${num(r.basis.fx?.mep, 2)} · CCL $ ${num(r.basis.fx?.ccl, 2)}. Costo promedio ponderado; cada operación convertida con el TC de su fecha.</p>
    ${r.basis.source === 'current' ? `<div class="note w" style="margin-top:8px">Para un reporte exacto cargá los precios y el tipo de cambio al 31/12 con el botón <b>Precios y TC al 31/12</b>. La app guarda una foto diaria de precios: si la abrís el 31/12, ya queda registrada.</div>` : ''}
    ${r.missing.length ? `<div class="note w" style="margin-top:8px">Sin precio al cierre: ${r.missing.map((x) => esc(label(x.inst))).join(', ')}.</div>` : ''}
    ${r.noCost.length ? `<div class="note w" style="margin-top:8px">Sin precio de compra (no suman al costo ni a la ganancia): ${r.noCost.map((x) => esc(label(x.inst))).join(', ')}.</div>` : ''}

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
      ${r.income.map((e) => `<tr><td>${date(e.tx.date)}</td><td>${esc(pfName(e.tx.pid))}</td><td><b>${esc(label(e.inst))}</b></td><td>${FLOW_TYPES[e.tx.sub] || 'Cobro'}</td><td class="n">${money(incomeAmount(e.tx), e.tx.ccy)}</td>${CCYS.map((k) => `<td class="n">${money(e.cash[k], k)}</td>`).join('')}</tr>`).join('')}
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

// ── Configuración (panel lateral ⚙, como ddl-parser) ─────────────────────
const sseg = (k, cur, opts) => `<span class="seg">${opts.map(([v, l]) => `<button class="${String(cur) === String(v) ? 'on' : ''}" data-act="ui-set" data-k="${k}" data-v="${v}">${l}</button>`).join('')}</span>`;
// secciones colapsables de Configuración (se recuerda cuáles están cerradas)
const isClosed = (id) => (APP.state.settings.ui.collapsed || []).includes(id);
const secCls = (id) => (isClosed(id) ? ' closed' : '');
const secSign = (id) => (isClosed(id) ? '+' : '−');
const srow = (lbl, ctl, hint = '') => `<div class="s-row"><span class="s-lbl">${lbl}${hint ? `<small>${hint}</small>` : ''}</span>${ctl}</div>`;

function renderSettings(app, c) {
  const s = app.state;
  const st = s.settings;
  const ui = st.ui;
  const fx = s.quotes.fx || {};
  const logBy = Object.fromEntries((s.quotes.log || []).map((l) => [l.src, l]));
  const srcLog = (src) => {
    const keys = { fx: ['DolarApi'], ar: ['Data912 BYMA'], us: ['Data912 USA'], crypto: ['CoinGecko'], gold: ['Gold-API'], fxHist: [], finnhub: ['Finnhub'] }[src.id];
    const l = keys.map((k) => logBy[k]).find(Boolean);
    if (!l) return '';
    return l.ok ? `<span class="badge pos">OK · ${l.n}</span>` : `<span class="badge neg" title="${esc(l.err)}">error</span>`;
  };
  const fxIn = (k, l) => `<label class="f">${l}<input class="n" value="${fx[k] ? num(fx[k], 2) : ''}" inputmode="decimal" data-change="fx-manual" data-k="${k}"></label>`;

  return `<div class="drawer" role="dialog" aria-modal="true" aria-label="Configuración">
  <div class="drawer-scrim" data-act="settings-close"></div>
  <div class="drawer-panel">
    <div class="drawer-head"><h2>⚙ Configuración</h2><button class="ghost" data-act="settings-close" title="Cerrar (Esc)">✕</button></div>
    <div class="drawer-body">

      <section class="s-sec${secCls('apariencia')}" id="sec-apariencia">
        <div class="s-title">Apariencia<button class="s-toggle" data-act="sec-toggle" data-sec="apariencia" aria-label="Mostrar u ocultar Apariencia">${secSign('apariencia')}</button></div>
        <div class="s-body">
        ${srow('Tema', sseg('theme', ui.theme, [['dark', 'Oscuro'], ['light', 'Claro'], ['system', 'Sistema']]))}
        ${srow('Tamaño de letra', sseg('font', ui.font, [['small', 'Chica'], ['medium', 'Mediana'], ['large', 'Grande']]))}
        ${srow('Densidad', sseg('density', ui.density, [['comfortable', 'Cómoda'], ['compact', 'Compacta']]), 'Compacta: más filas por pantalla')}
      </div></section>

      <section class="s-sec${secCls('distribucion')}" id="sec-distribucion">
        <div class="s-title">Distribución<button class="s-toggle" data-act="sec-toggle" data-sec="distribucion" aria-label="Mostrar u ocultar Distribución">${secSign('distribucion')}</button></div>
        <div class="s-body">
        ${srow('Ancho de página', sseg('width', ui.width, [['full', 'Completo'], ['center', 'Centrado']]))}
        ${srow('Columnas del Resumen', sseg('cols', ui.cols, [[1, '1'], [2, '2']]), 'Paneles debajo de los totales')}
        <div class="s-col"><div class="s-lbl small" style="margin-bottom:6px">Paneles del Resumen <span class="faint">— mostrar, ocultar y ordenar</span></div>
          <ul class="s-list">${ui.panels.map((p, i) => `<li class="${p.on ? '' : 'off'}">
            <input type="checkbox" data-change="panel-toggle" data-id="${p.id}" ${p.on ? 'checked' : ''} aria-label="Mostrar ${esc(PANELS[p.id])}">
            <span class="grow">${esc(PANELS[p.id])}</span>
            <button class="ghost" data-act="panel-move" data-id="${p.id}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="Subir">↑</button>
            <button class="ghost" data-act="panel-move" data-id="${p.id}" data-dir="1" ${i === ui.panels.length - 1 ? 'disabled' : ''} title="Bajar">↓</button>
          </li>`).join('')}</ul></div>
        <div class="s-col"><div class="s-lbl small" style="margin-bottom:6px">Columnas de Posiciones</div>
          <div class="s-chk-grid">${Object.entries(POS_COLUMNS).map(([k, l]) => `<label class="chk"><input type="checkbox" data-change="col-toggle" data-k="${k}" ${ui.columns[k] ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div></div>
        ${srow('Restablecer', '<button data-act="ui-reset">↺ Apariencia y distribución</button>')}
      </div></section>

      <section class="s-sec${secCls('cotizaciones')}" id="sec-cotizaciones">
        <div class="s-title">Cotizaciones<button class="s-toggle" data-act="sec-toggle" data-sec="cotizaciones" aria-label="Mostrar u ocultar Cotizaciones">${secSign('cotizaciones')}</button></div>
        <div class="s-body">
        <div class="s-col" style="display:grid;gap:8px">
          <label class="chk"><input type="radio" name="refresh" value="start" data-change="refresh-mode" ${st.refresh === 'start' ? 'checked' : ''}> Una vez al abrir la página</label>
          <label class="chk"><input type="radio" name="refresh" value="interval" data-change="refresh-mode" ${st.refresh === 'interval' ? 'checked' : ''}> Al abrir y cada <input type="number" min="1" value="${st.minutes}" data-change="refresh-minutes" style="width:64px"> minutos</label>
          <label class="chk"><input type="radio" name="refresh" value="manual" data-change="refresh-mode" ${st.refresh === 'manual' ? 'checked' : ''}> <span><b>100% offline</b>: nunca se conecta, los precios se cargan a mano</span></label>
        </div>
        ${srow('Dólar a usar', `<select data-change="fx-side" style="width:auto"><option value="venta" ${st.fxSide === 'venta' ? 'selected' : ''}>Venta</option><option value="compra" ${st.fxSide === 'compra' ? 'selected' : ''}>Compra</option><option value="medio" ${st.fxSide === 'medio' ? 'selected' : ''}>Promedio</option></select>`)}
        ${srow('Actualizar', `<button class="primary" data-act="refresh" ${app.busy ? 'disabled' : ''}>⟳ Ahora</button>`, `Última: ${s.quotes.ts ? new Date(s.quotes.ts).toLocaleString('es-AR') : 'nunca'}`)}
        <div class="s-col"><div class="s-lbl small" style="margin-bottom:6px">Tipo de cambio <span class="faint">— ${esc(fx.src || 'sin datos')}${fx.ts ? ' · ' + ago(fx.ts) : ''}</span></div>
          <div class="form">${fxIn('mep', 'MEP')}${fxIn('ccl', 'CCL')}${fxIn('oficial', 'Oficial')}${fxIn('blue', 'Blue')}${fxIn('eur', 'Euro oficial')}</div></div>
        ${srow('Dólares billete', `<select data-change="cash-usd" style="width:auto">${[['blue', 'Blue'], ['oficial', 'Oficial'], ['mep', 'MEP']].map(([k, l]) => `<option value="${k}" ${st.cashUsd === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`, 'Cotización para el efectivo en USD billete. El euro se cruza al blue (EUR/USD oficial × blue).')}
        ${srow('Precios por instrumento', '<button data-act="prices-open">Ver / cargar a mano…</button>', 'Para opciones, activos sin cotización o modo offline')}
        <div class="s-col"><div class="s-lbl small" style="margin-bottom:4px">Fuentes <span class="faint">— sólo se piden listas públicas, nunca se envían tus datos</span></div>
          ${SOURCES.map((src) => `<div class="src-row">
            <input type="checkbox" data-change="src-toggle" data-id="${src.id}" ${st.sources[src.id] ? 'checked' : ''} aria-label="Usar ${esc(src.name)}">
            <div class="small"><b>${esc(src.name)}</b> — ${esc(src.gives)}<br>${src.urls.map((u) => `<code>${esc(u)}</code>`).join(' ')}
              ${src.key ? `<label class="f" style="margin-top:6px">Clave (API key) <input name="finnhub-key" data-change="finnhub-key" value="${esc(st.finnhubKey || '')}" placeholder="pegá tu clave" autocomplete="off" spellcheck="false"><span class="hint">Gratis en <a href="https://finnhub.io/register" target="_blank" rel="noopener">finnhub.io/register</a>. Queda sólo en este navegador; se envía únicamente a Finnhub.</span></label>` : ''}</div>
            <div>${srcLog(src)}</div></div>`).join('')}
        </div>
      </div></section>

      <section class="s-sec${secCls('carteras')}" id="sec-carteras">
        <div class="s-title">Carteras<button class="s-toggle" data-act="sec-toggle" data-sec="carteras" aria-label="Mostrar u ocultar Carteras">${secSign('carteras')}</button></div>
        <div class="s-body">
        ${s.portfolios.length ? `<ul class="s-list">${s.portfolios.map((p, i) => {
          const eff = effectiveFeePct(s.txs.filter((t) => t.pid === p.id), s.instruments, unitFactor);
          return `<li${p.hidden ? ' class="pf-hidden"' : ''}><span class="sw" style="width:9px;height:9px;border-radius:50%;background:${pfColor(s, p)}"></span>
            <span class="grow"><b>${esc(p.name)}</b>${p.hidden ? ' <span class="badge">oculta</span>' : ''}<span class="faint small"> · ${p.country === 'EXT' ? 'Exterior' : 'Argentina'} · ${pfCcys(s, p).map((k) => pfCcyName(p, k)).join(', ')}${eff ? ` · comisión efectiva ${num(eff.pct, 3)}%` : ''}</span></span>
            <button class="ghost" data-act="pf-move" data-id="${p.id}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="Subir">↑</button>
            <button class="ghost" data-act="pf-move" data-id="${p.id}" data-dir="1" ${i === s.portfolios.length - 1 ? 'disabled' : ''} title="Bajar">↓</button>
            <label class="chk small" title="Una cartera oculta no se muestra ni se suma en ningún lado hasta que la vuelvas a mostrar"><input type="checkbox" data-change="pf-visible" data-id="${p.id}" ${p.hidden ? '' : 'checked'}> Visible</label>
            <button class="ghost" data-act="pf-edit" data-id="${p.id}" title="Editar cartera y comisiones">✎</button></li>`;
        }).join('')}</ul>` : '<p class="faint small">No hay carteras.</p>'}
        ${srow('', '<button data-act="pf-new">+ Nueva cartera</button>')}
      </div></section>

      <section class="s-sec${secCls('seguridad')}" id="sec-seguridad">
        <div class="s-title">Seguridad<button class="s-toggle" data-act="sec-toggle" data-sec="seguridad" aria-label="Mostrar u ocultar Seguridad">${secSign('seguridad')}</button></div>
        <div class="s-body">
        ${hasPin() ? `
          <p class="small muted">Los datos están <b>cifrados con tu PIN</b>. Sin él no se pueden ver, ni entrando a la página ni mirando el almacenamiento del navegador.</p>
          ${srow('Bloquear tras', `<select data-change="lock-minutes" style="width:auto">${[1, 2, 5, 10, 15, 30, 60].map((m) => `<option value="${m}" ${Number(st.lockMinutes || 5) === m ? 'selected' : ''}>${m} min sin actividad</option>`).join('')}</select>`)}
          ${srow('PIN', '<span class="toolbar"><button data-act="pin-change">Cambiar PIN</button><button data-act="pin-remove">Quitar PIN</button></span>')}
          ${srow('', `<button data-act="lock-now" class="ico">${LOCK} Bloquear ahora</button>`)}`
        : `<p class="small muted">Hoy cualquiera que abra esta página en este navegador ve tus datos. Con un PIN se guardan cifrados y se piden al entrar y después de un rato sin uso.</p>
          ${srow('PIN', '<button class="primary" data-act="pin-set">Configurar PIN…</button>')}`}
      </div></section>

      <section class="s-sec${secCls('datos')}" id="sec-datos">
        <div class="s-title">Datos locales<button class="s-toggle" data-act="sec-toggle" data-sec="datos" aria-label="Mostrar u ocultar Datos locales">${secSign('datos')}</button></div>
        <div class="s-body">
        <p class="small muted">Todo vive sólo en este navegador. Si borrás los datos del sitio o cambiás de equipo, se pierden: bajá un respaldo seguido (no está cifrado, guardalo en un lugar seguro).</p>
        ${srow('Respaldo', '<span class="toolbar"><button data-act="export">Descargar .json</button><button data-act="import">Restaurar</button></span>',
          `${st.lastBackup ? `Último: ${date(st.lastBackup)}` : 'Todavía no descargaste ninguno'} · recordatorio cada ${BACKUP_DAYS} días`)}
        ${srow('Borrar', '<button class="danger" data-act="reset">⚠ Borrar todos los datos</button>')}
      </div></section>

      <section class="s-sec${secCls('privacidad')}" id="sec-privacidad">
        <div class="s-title">Privacidad<button class="s-toggle" data-act="sec-toggle" data-sec="privacidad" aria-label="Mostrar u ocultar Privacidad">${secSign('privacidad')}</button></div>
        <div class="s-body">
        <ul class="list-plain txt small">
          <li>Sin cuentas, sin servidor, sin analítica ni cookies de terceros.</li>
          <li>La política de seguridad de la página sólo permite conectarse a las fuentes de cotización de arriba.</li>
          <li>En modo 100% offline no se hace ninguna conexión.</li>
          <li>Código abierto: <a href="https://github.com/Gatunox/investire" target="_blank" rel="noopener">github.com/Gatunox/investire</a></li>
        </ul>
      </div></section>
    </div>
  </div></div>`;
}

// Tabla de precios (se abre como diálogo desde Configuración)
export function pricesTable(app) {
  const s = app.state;
  const insts = Object.values(s.instruments).sort((a, b) => (a.type + a.key < b.type + b.key ? -1 : 1));
  if (!insts.length) return '<p class="faint">Todavía no hay instrumentos.</p>';
  return `<p class="small muted" style="margin-bottom:10px">Editá un precio para cargarlo a mano. "Fijar" evita que una actualización lo pise. La moneda elegida queda para las próximas actualizaciones.</p>
  <div class="tbl-wrap"><table><thead><tr><th>Instrumento</th><th>Tipo</th><th class="n">Precio</th><th>Moneda</th><th>Fuente</th><th>Fijar</th></tr></thead><tbody>
    ${insts.map((i) => {
      const q = s.quotes.prices[i.key];
      const def = i.quoteCcy || TYPES[i.type].quote;
      return `<tr><td><b>${esc(label(i))}</b>${i.type === 'GOLD' ? '<span class="sub">por onza troy fina</span>' : TYPES[i.type].basis === 100 ? '<span class="sub">cada 100 VN</span>' : ''}</td><td class="small muted">${TYPES[i.type].label}</td>
        <td class="n"><input class="n" style="width:120px" inputmode="decimal" value="${q ? num(q.price, q.price < 10 ? 4 : 2) : ''}" data-change="price-manual" data-key="${esc(i.key)}"></td>
        <td><select style="width:auto" data-change="price-ccy" data-key="${esc(i.key)}">${['ARS', 'USD', 'MEP', 'CCL'].map((k) => `<option value="${k}" ${(q?.ccy || def) === k ? 'selected' : ''}>${k === 'USD' ? 'USD (de la cartera)' : CCY_LABEL[k]}</option>`).join('')}</select></td>
        <td class="small">${esc(q?.src || '—')}${q?.approx ? ` <span class="badge">≈ ±${num(q.approx, 1)}%</span>` : ''}${q?.ts ? `<span class="sub">${ago(q.ts)}</span>` : ''}</td>
        <td><input type="checkbox" data-change="price-pin" data-key="${esc(i.key)}" ${i.pinManual ? 'checked' : ''} aria-label="Fijar precio"></td></tr>`;
    }).join('')}</tbody></table></div>`;
}

const VIEWS = {
  resumen: tabResumen, posiciones: tabPosiciones, operaciones: tabOperaciones, efectivo: tabEfectivo,
  cobros: tabCobros, reporte: tabReporte,
};
