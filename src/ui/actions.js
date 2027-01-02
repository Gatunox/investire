// Acciones de la UI (data-act para clicks, data-change para cambios).
import { app, toast, refreshQuotes, schedule, clearThemeOverride, lockNow } from '../main.js';
import { wipe } from '../core/store.js';
import { isDeposit, depositMaturity, depositFactor, emptyState, uid, cashAccountFor, today, instrumentKey, defaultUI, TYPES, CCY_LABEL, CCYS, FLOW_TYPES, incomeAmount, addDays, BACKUP_DAYS, BACKUP_SNOOZE } from '../core/model.js';
import { exportJSON, importJSON } from '../core/store.js';
import { buildReport } from '../core/report.js';
import { sortTxs, kindLabel, runLedger } from '../core/ledger.js';
import { exerciseTrade } from '../core/flows.js';
import { fxAt } from '../core/quotes.js';
import { parse, money } from './fmt.js';
import { txForm, instForm, pfForm, cashForm, cashMoveForm, flowForm, receiveForm, yearEndForm, openModal, confirmDialog, pinForm } from './forms.js';
import { importForm } from './import.js';
import { removeTxs, setAverage } from '../core/importer.js';
import { label, shownTxs, defaultReportYear, pricesTable } from './views.js';

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const csvCell = (v) => {
  const s = v == null ? '' : typeof v === 'number' ? String(Math.round(v * 1e6) / 1e6).replace('.', ',') : String(v);
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\n');

export const actions = {
  tab(el) { app.view.tab = el.dataset.tab; app.render(); window.scrollTo(0, 0); },

  // ── panel de configuración ──
  'settings-open'(el) {
    app.view.settings = true;
    const ui = app.state.settings.ui;
    if (el.dataset.sec && ui.collapsed?.includes(el.dataset.sec)) { ui.collapsed = ui.collapsed.filter((x) => x !== el.dataset.sec); app.commit(); }
    app.render();
    const sec = el.dataset.sec && document.getElementById('sec-' + el.dataset.sec);
    if (sec) sec.scrollIntoView({ block: 'start' });
  },
  'sec-toggle'(el) {
    const ui = app.state.settings.ui;
    const id = el.dataset.sec;
    const set = new Set(ui.collapsed || []);
    if (set.has(id)) set.delete(id); else set.add(id);
    ui.collapsed = [...set];
    app.commit();
  },
  'settings-close'() { app.view.settings = false; app.render(); },
  'ui-set'(el) {
    const ui = app.state.settings.ui;
    const k = el.dataset.k;
    ui[k] = k === 'cols' ? Number(el.dataset.v) : el.dataset.v;
    if (k === 'theme') clearThemeOverride();
    app.commit();
  },
  'panel-toggle'(el) {
    const p = app.state.settings.ui.panels.find((x) => x.id === el.dataset.id);
    if (p) { p.on = el.checked; app.commit(); }
  },
  'pf-move'(el) {
    const list = app.state.portfolios;
    const i = list.findIndex((x) => x.id === el.dataset.id);
    movePf(i, i + Number(el.dataset.dir));
  },
  'panel-move'(el) {
    const list = app.state.settings.ui.panels;
    const i = list.findIndex((x) => x.id === el.dataset.id);
    const j = i + Number(el.dataset.dir);
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    app.commit();
  },
  'col-toggle'(el) { app.state.settings.ui.columns[el.dataset.k] = el.checked; app.commit(); },
  'ui-reset'() { app.state.settings.ui = defaultUI(); clearThemeOverride(); app.commit(); },
  'prices-open'() { openModal({ title: 'Precios por instrumento', body: pricesTable(app), wide: true }); },

  refresh() { refreshQuotes({ manualClick: true }); },

  // selección de carteras: click = sólo esa; ⌘/Ctrl+click = agregar/quitar
  'pf-all'() { app.state.selection = []; app.commit(); },
  'pf-visible'(el) {
    const p = app.state.portfolios.find((x) => x.id === el.dataset.id);
    if (!p) return;
    if (el.checked) delete p.hidden; else p.hidden = true;
    app.state.selection = app.state.selection.filter((id) => id !== p.id);
    app.commit();
  },
  'values-toggle'() { app.state.settings.ui.hideValues = !app.state.settings.ui.hideValues; app.commit(); },
  'pf-toggle'(el, e) {
    const id = el.dataset.id;
    const sel = app.state.selection;
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      app.state.selection = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id];
    } else {
      app.state.selection = sel.length === 1 && sel[0] === id ? [] : [id];
    }
    app.commit();
  },
  'pf-new'() { pfForm(null); },
  'pf-edit'(el) { pfForm(app.state.portfolios.find((p) => p.id === el.dataset.id)); },

  'tx-new'() {
    if (!app.state.portfolios.length) return pfForm(null);
    txForm(null);
  },
  'broker-import'() {
    if (!app.state.portfolios.length) return pfForm(null);
    importForm();
  },
  'tx-edit'(el) { txForm(app.state.txs.find((t) => t.id === el.dataset.id)); },
  async 'tx-del'(el) {
    const t = app.state.txs.find((x) => x.id === el.dataset.id);
    if (!t || !await confirmDialog({ title: 'Borrar operación', message: `¿Borrar la operación de ${t.key} del ${t.date}?` })) return;
    removeTxs(app.state, new Set([t.id]));
    app.commit();
  },
  async 'tx-del-all'() {
    const list = shownTxs(app);
    const names = app.state.portfolios.filter((p) => list.some((t) => t.pid === p.id)).map((p) => p.name).join(', ');
    const f = app.view.txFilter;
    const n = list.length === 1 ? 'la única operación' : `las ${list.length} operaciones`;
    if (!await confirmDialog({
      title: 'Borrar todo',
      message: `${list.length === 1 ? 'Se borra' : 'Se borran'} ${n} de la lista${f ? ` (filtro: "${f}")` : ''}. Carteras: ${names}. Cambian las posiciones y el saldo de las cuentas que movieron; los ingresos y egresos de Efectivo no se borran. No se puede deshacer: si tenés dudas, descargá antes un respaldo desde Configuración.`,
      ok: `Borrar ${list.length}`,
    })) return;
    removeTxs(app.state, new Set(list.map((t) => t.id)));
    app.commit();
    toast('Operaciones borradas');
  },
  'inst-open'(el) { instForm(el.dataset.key); },

  'cash-new'() {
    if (!app.state.portfolios.length) return pfForm(null);
    cashForm(null);
  },
  'cash-edit'(el, e) {
    if (e.target.closest('[data-act="cash-del"]')) return;
    cashForm(app.state.cash.find((c) => c.id === el.dataset.id));
  },
  'cash-move-new'() {
    if (!app.state.portfolios.length) return pfForm(null);
    cashMoveForm(null, { pid: app.state.selection.length === 1 ? app.state.selection[0] : undefined });
  },
  'cash-move-edit'(el) { cashMoveForm(app.state.cashMoves.find((m) => m.id === el.dataset.id)); },
  async 'cash-del'(el, e) {
    e.stopPropagation();
    const n = app.state.cashMoves.filter((m) => m.cashId === el.dataset.id).length;
    if (!await confirmDialog({ title: 'Borrar cuenta', message: `¿Borrar esta cuenta${n ? ` y sus ${n} movimientos` : ''}?` })) return;
    app.state.cash = app.state.cash.filter((c) => c.id !== el.dataset.id);
    app.state.cashMoves = app.state.cashMoves.filter((m) => m.cashId !== el.dataset.id);
    for (const t of app.state.txs) if (t.cashId === el.dataset.id) delete t.cashId;
    app.commit();
  },

  'flow-new'() { flowForm(null); },
  'flow-edit'(el) { flowForm(app.state.flows.find((f) => f.id === el.dataset.id)); },
  async 'flow-del'(el) {
    if (!await confirmDialog({ title: 'Borrar cobro', message: '¿Borrar este cobro agendado? Las operaciones ya registradas no se borran.' })) return;
    app.state.flows = app.state.flows.filter((f) => f.id !== el.dataset.id);
    app.commit();
  },
  'flow-receive'(el) { receiveForm(el.dataset.id); },
  // Plazo fijo / caución vencidos: se registra el cobro como venta del capital a 1 + interés
  'pin-set'() { pinForm('set'); },
  'pin-change'() { pinForm('change'); },
  'pin-remove'() { pinForm('remove'); },
  'lock-now'() { lockNow(); },
  'lock-minutes'(el) { app.state.settings.lockMinutes = Number(el.value); app.commit(); },
  async 'pin-forgot'() {
    if (!await confirmDialog({ title: 'Olvidé mi PIN', message: 'Sin el PIN no hay forma de descifrar los datos. Si seguís, se borran todos los datos de Investire de este navegador y empezás de cero (después podés restaurar un respaldo).', ok: 'Borrar y empezar de cero' })) return;
    wipe();
    location.reload();
  },
  async 'dep-collect'(el) {
    const s = app.state;
    const id = el.dataset.id;
    const pid = id.slice(0, id.indexOf('|')), key = id.slice(id.indexOf('|') + 1);
    const inst = s.instruments[key];
    const pos = runLedger(s, { pids: new Set([pid]) }).positions.get(id);
    if (!isDeposit(inst) || !pos || pos.qty <= 0) return;
    const due = depositMaturity(inst.deposit);
    const factor = depositFactor(inst.deposit, due);
    const ccy = inst.quoteCcy || 'ARS';
    const amount = pos.qty * factor;
    const renew = !!el.dataset.renew;
    if (!await confirmDialog({ title: renew ? 'Cobrar y renovar' : 'Registrar cobro', message: `Se registra el cobro de ${label(inst)}: ${money(amount, ccy)} (capital + intereses) el ${due.split('-').reverse().join('/')}.${renew ? ' Después se abre una nueva colocación por ese monto.' : ''}`, ok: 'Registrar', danger: false })) return;
    const cur = app.fx();
    const fx = fxAt(due, s.settings.fxSide) || (cur ? { mep: cur.mep, ccl: cur.ccl } : null);
    s.txs.push({ id: uid(), pid, kind: 'SELL', key, date: due, qty: pos.qty, price: factor, fee: 0, ccy, fx, note: 'Vencimiento', cashId: cashAccountFor(s, pid, ccy, due) });
    app.commit();
    if (renew) txForm(null, { pid, type: inst.type, qty: Math.round(amount * 100) / 100, name: inst.name, date: due, deposit: { tna: inst.deposit.tna, days: inst.deposit.days } });
    else toast('Cobro registrado');
  },

  // Opción vencida abierta: OTM se cierra a 0; ITM además se carga la operación con el subyacente al strike
  async 'opt-otm'(el) {
    const x = expiredPos(el.dataset.id);
    if (!x) return;
    const msg = x.pos.qty > 0 ? 'Se pierde la prima pagada.' : 'La prima cobrada queda como ganancia.';
    if (!await confirmDialog({ title: 'Venció sin ejercer', message: `${label(x.inst)} terminó OTM. ${msg}`, ok: 'Registrar', danger: false })) return;
    app.state.txs.push(closeOption(x, false));
    app.commit();
    toast('Vencimiento registrado');
  },
  'opt-exercise'(el) {
    const x = expiredPos(el.dataset.id);
    if (!x) return;
    const tr = exerciseTrade(x.pos, x.inst);
    const s = app.state;
    const und = Object.values(s.instruments).find((i) => i.symbol === tr.symbol && ['STOCK_US', 'STOCK_AR', 'CEDEAR'].includes(i.type));
    const ccy = sortTxs(s.txs).reverse().find((t) => t.key === x.inst.key && t.pid === x.pos.pid)?.ccy || s.portfolios.find((p) => p.id === x.pos.pid)?.usd || 'CCL';
    txForm(null, {
      ...tr, pid: x.pos.pid, key: und?.key, type: und?.type || (ccy === 'ARS' ? 'STOCK_AR' : 'STOCK_US'), ccy,
      title: `${x.pos.qty > 0 ? 'Ejercicio' : 'Asignación'}: ${label(x.inst)}`,
      note: `${x.pos.qty > 0 ? 'Ejercicio' : 'Asignación'} de ${label(x.inst)}`,
      after: () => s.txs.push(closeOption(x, true)),
    });
  },

  'pnl-mark'(el) {
    const on = !app.view.pnlMarks.delete(el.dataset.key);
    if (on) app.view.pnlMarks.add(el.dataset.key);
    el.setAttribute('aria-pressed', on);
  },
  'pnl-basis'(el) { app.view.pnlBasis = el.dataset.ccy; app.state.settings.pnlBasis = el.dataset.ccy; app.commit(); },
  'type-filter'(el) { app.view.typeFilter = el.value; app.render(); },
  split(el) { app.view.split = el.checked; app.render(); },
  'pos-group'(el) { app.state.settings.ui.posGroup = el.value; app.commit(); },
  'pos-ccy'(el) {
    const ui = app.state.settings.ui;
    const on = el.closest('.seg').querySelectorAll('button.on');
    const cur = [...on].map((b) => b.dataset.ccy);
    const k = el.dataset.ccy;
    if (cur.includes(k) && cur.length === 1) return; // siempre al menos una
    const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
    ui.posCcys = CCYS.filter((x) => next.includes(x));
    app.commit();
  },
  'ext-all-ccys'(el) { app.state.settings.ui.extAllCcys = el.checked; app.commit(); },
  'tx-filter'(el) { app.view.txFilter = el.value; app.render(); },
  'report-year'(el) { app.view.reportYear = Number(el.value); app.render(); },
  'ye-edit'(el) { yearEndForm(Number(el.dataset.year)); },
  print() { window.print(); },

  'refresh-mode'(el) {
    app.state.settings.refresh = el.value;
    schedule();
    app.commit();
    toast(el.value === 'manual' ? 'Modo 100% offline: no se hará ninguna conexión automática' : 'Actualización automática activada');
  },
  'refresh-minutes'(el) { app.state.settings.minutes = Math.max(1, parseInt(el.value, 10) || 15); schedule(); app.commit(); },
  'cash-usd'(el) { app.state.settings.cashUsd = el.value; app.commit(); },
  'fx-side'(el) { app.state.settings.fxSide = el.value; app.commit(); toast('Se aplica en la próxima actualización'); },
  'fx-manual'(el) {
    const v = parse(el.value);
    const fx = (app.state.quotes.fx ||= {});
    fx[el.dataset.k] = v > 0 ? v : null;
    fx.src = 'manual';
    fx.ts = new Date().toISOString();
    app.commit();
  },
  'finnhub-key'(el) { app.state.settings.finnhubKey = el.value.trim(); app.commit(); refreshQuotes({ manualClick: true }); },
  'src-toggle'(el) { app.state.settings.sources[el.dataset.id] = el.checked; app.commit(); },
  'price-manual'(el) { setManualPrice(el.dataset.key, el.value); },
  // precio manual: el lápiz de Posiciones abre la edición en la misma celda
  'price-edit'(el) {
    app.view.priceEdit = el.dataset.key;
    app.render();
    const inp = document.querySelector('input.pe-in');
    inp?.focus(); inp?.select();
  },
  'pe-noop'() {}, // un clic en la casilla no abre el instrumento
  'price-ccy'(el) {
    // queda en el instrumento: las próximas actualizaciones respetan la moneda elegida
    app.state.instruments[el.dataset.key].quoteCcy = el.value;
    const q = app.state.quotes.prices[el.dataset.key];
    if (q) q.ccy = el.value;
    app.commit();
  },
  'price-pin'(el) { app.state.instruments[el.dataset.key].pinManual = el.checked; app.commit(); },

  'corrupt-download'() {
    download(`investire-datos-danados-${today()}.txt`, app.corrupt.raw, 'text/plain');
    if (!app.corrupt.backupKey) { app.corrupt = null; app.commit(); }
  },
  'corrupt-dismiss'() { app.corrupt = null; app.render(); },
  export() {
    download(`investire-respaldo-${today()}.json`, exportJSON(app.state), 'application/json');
    app.state.settings.lastBackup = today();
    app.state.settings.backupDue = addDays(today(), BACKUP_DAYS);
    app.commit();
    toast('Respaldo descargado');
  },
  'backup-later'() { app.state.settings.backupDue = addDays(today(), BACKUP_SNOOZE); app.commit(); },
  import() {
    const inp = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
    inp.onchange = async () => {
      const file = inp.files[0];
      if (!file) return;
      if (app.corrupt && !app.corrupt.backupKey) { toast('Primero descargá los datos dañados (aviso de arriba)'); return; }
      try {
        const st = importJSON(await file.text());
        if (app.state.txs.length && !await confirmDialog({ title: 'Restaurar respaldo', message: 'Esto reemplaza todos los datos actuales por los del respaldo.', ok: 'Reemplazar' })) return;
        app.state = st;
        schedule();
        app.commit();
        toast('Respaldo restaurado');
      } catch (e) { toast('No se pudo restaurar: ' + e.message); }
    };
    inp.click();
  },
  async reset() {
    if (!await confirmDialog({ title: 'Borrar todos los datos', message: 'Se borran todas las carteras, operaciones, saldos y cobros de este navegador. No se puede deshacer: si querés conservarlos, exportá un respaldo antes.', ok: 'Borrar todo' })) return;
    const settings = app.state.settings;
    app.state = emptyState();
    app.state.settings = settings;
    app.commit();
  },

  'export-csv'(el) {
    const s = app.state;
    const pfName = (id) => s.portfolios.find((p) => p.id === id)?.name || '';
    if (el.dataset.what === 'txs') {
      const rows = [['Fecha', 'Cartera', 'Operación', 'Concepto', 'Activo', 'Tipo', 'Cantidad', 'Precio', 'Importe', 'Moneda', 'Comisión', 'TC MEP', 'TC CCL', 'Nota']];
      const hidden = new Set(s.portfolios.filter((p) => p.hidden).map((p) => p.id));
      for (const t of sortTxs(s.txs)) {
        const i = s.instruments[t.key];
        if (!i || hidden.has(t.pid)) continue;
        rows.push([t.date, pfName(t.pid), kindLabel(t), t.kind === 'INCOME' ? FLOW_TYPES[t.sub] || '' : '', label(i), TYPES[i.type].label, t.qty, t.price, t.kind === 'INCOME' ? incomeAmount(t) : t.amount, t.ccy, t.fee, t.fx?.mep, t.fx?.ccl, t.note]);
      }
      download(`investire-operaciones-${today()}.csv`, csv(rows), 'text/csv');
      return;
    }
    const year = Number(el.dataset.year) || defaultReportYear();
    const r = buildReport(s, year, app.pids(), { fx: app.fx(), prices: s.quotes.prices });
    const C = CCYS;
    const rows = [[`Investire — reporte ${year}`], []];
    rows.push(['Resumen', ...C.map((k) => CCY_LABEL[k])]);
    for (const [l, v] of [['Valor tenencia al 31/12', r.totals.value], ['Efectivo', r.totals.cash], ['Total', r.totals.total], ['Costo tenencia', r.totals.cost],
      ['No realizado', r.totals.unrealized], ['Realizado (ventas)', r.totals.realized], ['Dividendos/cupones', r.totals.income], ['Amortizaciones', r.totals.amort], ['Comisiones', r.totals.fees]]) {
      rows.push([l, ...C.map((k) => v[k])]);
    }
    const ev = (title, list, pnl) => {
      rows.push([], [title]);
      rows.push(['Fecha', 'Cartera', 'Activo', 'Cantidad', 'Precio', 'Moneda', 'Comisión', ...C.map((k) => 'Monto ' + CCY_LABEL[k]), ...(pnl ? C.map((k) => 'Resultado ' + CCY_LABEL[k]) : [])]);
      for (const e of list) rows.push([e.tx.date, pfName(e.tx.pid), label(e.inst), e.tx.qty, e.tx.price, e.tx.ccy, e.tx.fee, ...C.map((k) => e.gross?.[k]), ...(pnl ? C.map((k) => e.realized?.[k]) : [])]);
    };
    ev('Compras', r.buys, false);
    ev('Ventas', r.sells, true);
    rows.push([], ['Cobros'], ['Fecha', 'Cartera', 'Activo', 'Concepto', 'Importe', 'Moneda', ...C.map((k) => CCY_LABEL[k])]);
    for (const e of r.income) rows.push([e.tx.date, pfName(e.tx.pid), label(e.inst), FLOW_TYPES[e.tx.sub], incomeAmount(e.tx), e.tx.ccy, ...C.map((k) => e.cash[k])]);
    rows.push([], [`Tenencia al 31/12/${year}`], ['Activo', 'Tipo', 'Cartera', 'Cantidad', 'Precio', 'Moneda precio', ...C.map((k) => 'Valor ' + CCY_LABEL[k]), ...C.map((k) => 'Costo ' + CCY_LABEL[k]), ...C.map((k) => 'No realizado ' + CCY_LABEL[k])]);
    for (const h of r.holdings) rows.push([label(h.inst), TYPES[h.inst.type].label, h.pf?.name, h.pos.qty, h.quote?.price, h.quote?.ccy, ...C.map((k) => h.value?.[k]), ...C.map((k) => (h.pos.noCost.length ? null : h.pos.basis[k])), ...C.map((k) => h.pnl?.[k])]);
    rows.push([], ['Altas', ...r.altas.map((k) => label(s.instruments[k]))], ['Bajas', ...r.bajas.map((k) => label(s.instruments[k]))]);
    download(`investire-reporte-${year}.csv`, csv(rows), 'text/csv');
  },

  async demo() {
    if (app.state.txs.length && !await confirmDialog({ title: 'Cargar datos de ejemplo', message: 'Esto reemplaza tus datos por datos de ejemplo.', ok: 'Reemplazar' })) return;
    const settings = app.state.settings;
    const quotes = app.state.quotes;
    app.state = demoState();
    app.state.settings = settings;
    if (quotes.fx) app.state.quotes = { ...quotes, prices: { ...quotes.prices, ...app.state.quotes.prices } };
    app.commit();
    refreshQuotes({ manualClick: settings.refresh !== 'manual' });
    toast('Datos de ejemplo cargados. Borralos desde Carteras y ajustes.');
  },
};

function demoState() {
  const s = emptyState();
  const P = (name, kind, country, usd, fees, ccys) => { const id = uid(); s.portfolios.push({ id, name, kind, country, usd, fees, ccys }); return id; };
  const ar = P('Broker AR (ejemplo)', 'broker', 'AR', 'MEP', { pct: 0.5, min: 0, perUnit: 0, fixed: 0, marketPct: 0.08, ivaPct: 21 }, ['ARS', 'MEP', 'CCL']);
  const ib = P('Broker exterior (ejemplo)', 'broker', 'EXT', 'CCL', { pct: 0, min: 1, perUnit: 0.65, fixed: 0, marketPct: 0, ivaPct: 0 }, ['CCL']);
  const wal = P('Billetera cripto', 'wallet', 'EXT', 'CCL', { pct: 0.1, min: 0, perUnit: 0, fixed: 0, marketPct: 0, ivaPct: 0 }, ['CCL', 'CRYPTO']);
  const caja = P('Caja fuerte', 'custody', 'AR', 'MEP', { pct: 0, min: 0, perUnit: 0, fixed: 0, marketPct: 0, ivaPct: 0 }, ['USDB', 'EUR']);
  const I = (type, symbol, extra = {}) => {
    const key = instrumentKey(type, symbol, extra.option);
    s.instruments[key] = { key, type, symbol, basis: TYPES[type].basis, name: '', ...extra };
    return key;
  };
  const fx25a = { mep: 1180, ccl: 1200 }, fx25b = { mep: 1290, ccl: 1310 }, fx26 = { mep: 1450, ccl: 1480 };
  const T = (pid, date, kind, key, qty, price, ccy, fee, fx, more = {}) => s.txs.push({ id: uid(), pid, date, kind, key, qty, price, ccy, fee, fx, note: '', ...more });

  const aapl = I('CEDEAR', 'AAPL', { name: 'Apple' });
  const meli = I('CEDEAR', 'MELI', { name: 'MercadoLibre' });
  const spyC = I('CEDEAR', 'SPY', { name: 'S&P 500 ETF' });
  const ggal = I('STOCK_AR', 'GGAL', { name: 'Grupo Galicia' });
  const al30 = I('BOND', 'AL30', { name: 'Bonar 2030' });
  const on = I('ON', 'YMCXD', { name: 'ON YPF (USD)' });
  const lecap = I('LETRA', 'S30N6', { name: 'LECAP nov-26' });
  const ko = I('STOCK_US', 'KO', { name: 'Coca-Cola' });
  const nvda = I('STOCK_US', 'NVDA', { name: 'NVIDIA' });
  const put = I('OPTION', 'KO', { option: { underlying: 'KO', right: 'P', strike: 90, expiry: '2026-12-18', multiplier: 100 } });
  const btc = I('CRYPTO', 'BTC', { name: 'Bitcoin' });
  const eth = I('CRYPTO', 'ETH', { name: 'Ethereum' });
  const krug = I('GOLD', 'KRUGERRAND 1 OZ', { name: 'Krugerrand 1 oz', gold: { weight: 33.93, unit: 'g', fineness: 0.9167 } });
  const bar = I('GOLD', 'LINGOTE 50 G', { name: 'Lingote 50 g', gold: { weight: 50, unit: 'g', fineness: 0.9999 } });

  T(ar, '2025-03-10', 'BUY', aapl, 100, 13500, 'ARS', 81.8, fx25a);
  T(ar, '2025-03-10', 'BUY', meli, 20, 23000, 'ARS', 278.3, fx25a);
  T(ar, '2025-06-02', 'BUY', spyC, 60, 17800, 'ARS', 646.2, fx25b);
  T(ar, '2025-06-02', 'BUY', ggal, 300, 6100, 'ARS', 1107.2, fx25b);
  T(ar, '2025-09-15', 'SELL', ggal, 100, 5200, 'ARS', 314.6, fx25b);
  T(ar, '2025-04-20', 'BUY', al30, 2000, 72000, 'ARS', 871.2, fx25a);
  T(ar, '2025-07-09', 'INCOME', al30, 0, 0, 'MEP', 0, fx25b, { sub: 'AMORT', amount: 80 });
  T(ar, '2025-07-09', 'INCOME', al30, 0, 0, 'MEP', 0, fx25b, { sub: 'COUPON', amount: 7.5 });
  T(ar, '2025-10-01', 'BUY', on, 5000, 101.5, 'MEP', 30.7, fx25b);
  T(ar, '2026-08-05', 'BUY', lecap, 1000000, 118.4, 'ARS', 0, fx26);
  T(ib, '2025-02-01', 'BUY', ko, 30, 62.4, 'CCL', 1, fx25a);
  T(ib, '2025-05-12', 'BUY', nvda, 15, 118, 'CCL', 1, fx25a);
  T(ib, '2025-11-20', 'SELL', nvda, 5, 182, 'CCL', 1, fx25b);
  T(ib, '2025-12-01', 'INCOME', ko, 0, 0, 'CCL', 0, fx25b, { sub: 'DIV', amount: 15.3 });
  T(ib, '2026-10-20', 'SELL', put, 2, 1.85, 'CCL', 1.3, fx26, { note: 'Put vendida (cash secured)' });
  T(wal, '2024-12-15', 'BUY', btc, 0.05, 98000, 'CCL', 4.9, { mep: 1100, ccl: 1120 });
  T(wal, '2025-08-01', 'BUY', eth, 1.2, 3600, 'CCL', 4.3, fx25b);
  T(caja, '2024-06-01', 'BUY', krug, 2, 2350, 'MEP', 0, { mep: 1350, ccl: 1300 });
  T(caja, '2025-09-01', 'BUY', bar, 1, 5600, 'MEP', 0, fx25b);

  // las opciones no tienen fuente gratuita: precio cargado a mano
  s.quotes.prices[put] = { price: 1.2, ccy: 'USD', ts: new Date().toISOString(), src: 'manual' };

  s.cash.push(
    { id: uid(), pid: ar, label: 'Pesos', ccy: 'ARS', amount: 850000, date: today() },
    { id: uid(), pid: ar, label: 'Dólares MEP', ccy: 'MEP', amount: 1200, date: today() },
    { id: uid(), pid: ar, label: 'Dólares CCL', ccy: 'CCL', amount: 0, date: today() },
    { id: uid(), pid: ib, label: 'Dólares', ccy: 'CCL', amount: 3400, date: today() },
    { id: uid(), pid: wal, label: 'Dólares', ccy: 'CCL', amount: 250, date: today() },
    { id: uid(), pid: caja, label: 'Dólares', ccy: 'USDB', amount: 5000, date: today() },
    { id: uid(), pid: caja, label: 'Euros', ccy: 'EUR', amount: 800, date: today() },
  );
  s.flows.push(
    { id: uid(), key: lecap, date: '2026-11-30', type: 'MATURITY', perUnit: 131.32, ccy: 'ARS', status: 'pending' },
    { id: uid(), key: on, date: '2026-12-15', type: 'COUPON', perUnit: 4.25, ccy: 'MEP', status: 'pending' },
    { id: uid(), key: on, date: '2027-06-15', type: 'COUPON', perUnit: 4.25, ccy: 'MEP', status: 'pending' },
    { id: uid(), key: al30, date: '2027-01-09', type: 'AMORT', perUnit: 8, ccy: 'MEP', status: 'pending' },
    { id: uid(), key: al30, date: '2027-01-09', type: 'COUPON', perUnit: 0.6, ccy: 'MEP', status: 'pending' },
    { id: uid(), key: ko, date: '2026-12-15', type: 'DIV', perUnit: 0.51, ccy: 'CCL', status: 'pending' },
    { id: uid(), key: aapl, date: '2027-02-13', type: 'DIV', perUnit: 0.26, perShare: true, ccy: 'MEP', status: 'pending' },
  );
  return s;
}

function expiredPos(id) {
  const pos = runLedger(app.state, {}).positions.get(id);
  const inst = pos && app.state.instruments[pos.key];
  return pos && inst?.type === 'OPTION' && Math.abs(pos.qty) > 1e-9 ? { pos, inst } : null;
}

function closeOption({ pos, inst }, exercised) {
  return {
    id: uid(), pid: pos.pid, kind: 'EXPIRE', key: pos.key, date: inst.option.expiry, qty: 0, price: 0, fee: 0,
    ccy: app.state.portfolios.find((p) => p.id === pos.pid)?.usd || 'CCL', fx: null,
    ...(exercised ? { sub: 'EXERCISE', note: 'Ejercida / asignada' } : { note: 'Venció sin ejercer (OTM)' }),
  };
}

function setManualPrice(k, text) {
  const v = parse(text);
  const prev = app.state.quotes.prices[k];
  if (!(v > 0)) { delete app.state.quotes.prices[k]; app.commit(); return; }
  app.state.quotes.prices[k] = { price: v, ccy: prev?.ccy || app.state.instruments[k].quoteCcy || TYPES[app.state.instruments[k].type].quote, ts: new Date().toISOString(), src: 'manual' };
  app.commit();
}

// Enter o salir de la casilla guarda; Escape cancela
function endPriceEdit(inp, save) {
  if (app.rendering || app.view.priceEdit !== inp.dataset.key) return; // un redibujo no termina la edición
  app.view.priceEdit = null;
  if (save && inp.value !== inp.defaultValue) setManualPrice(inp.dataset.key, inp.value);
  else app.render();
}
document.addEventListener('keydown', (e) => {
  if (!e.target.matches?.('input.pe-in')) return;
  if (e.key === 'Enter') endPriceEdit(e.target, true);
  if (e.key === 'Escape') endPriceEdit(e.target, false);
});
document.addEventListener('focusout', (e) => { if (e.target.matches?.('input.pe-in')) endPriceEdit(e.target, true); });

// Precio de compra que faltaba (Posiciones): se guarda al salir de la casilla; Enter pasa a la siguiente
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.matches?.('input.cost-in')) return;
  const all = [...document.querySelectorAll('input.cost-in')];
  const next = all[all.indexOf(e.target) + 1];
  if (next) next.focus(); else e.target.blur();
});
document.addEventListener('focusout', (e) => {
  if (app.rendering || !e.target.matches?.('input.cost-in')) return;
  const v = parse(e.target.value), t = app.state.txs.find((x) => x.id === e.target.dataset.id);
  if (!t || e.target.value === e.target.defaultValue) return;
  if (!(v > 0)) { if (e.target.value.trim()) toast('No entiendo ese precio: escribilo así, 32.389,66', 5000); return; }
  // v es el promedio de toda la tenencia: la carga inicial lleva el que lo hace dar, con lo comprado después
  if (!setAverage(app.state, t, v, e.target.dataset.ccy)) { toast('Con ese promedio no cierran las otras compras cargadas: revisalo o editá la carga inicial en Operaciones', 5000); return; }
  const now = Number(e.target.dataset.now);
  if (now && (v > now * 20 || v < now / 20)) toast(`Guardado, pero revisalo: es muy distinto del precio actual (${money(now, e.target.dataset.ccy)})`, 7000);
  setTimeout(() => app.commit()); // después de que el foco llegó a la casilla siguiente
});

// Reordenar carteras: el color de cada una queda fijo (ci) para que no cambie al moverla
function movePf(i, j) {
  const list = app.state.portfolios;
  if (i < 0 || j < 0 || i >= list.length || j >= list.length || i === j) return;
  list.forEach((p, k) => { p.ci ??= k; });
  list.splice(j, 0, ...list.splice(i, 1));
  app.commit();
}
// arrastrar los botones de cartera de la barra superior
let dragPf = null;
document.addEventListener('dragstart', (e) => {
  const b = e.target.closest?.('.pfbar [data-act="pf-toggle"]');
  if (!b) return;
  dragPf = b.dataset.id;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragPf);
});
document.addEventListener('dragover', (e) => {
  if (dragPf && e.target.closest?.('.pfbar [data-act="pf-toggle"]')) e.preventDefault();
});
document.addEventListener('drop', (e) => {
  const b = e.target.closest?.('.pfbar [data-act="pf-toggle"]');
  if (!dragPf || !b) return;
  e.preventDefault();
  const list = app.state.portfolios;
  movePf(list.findIndex((p) => p.id === dragPf), list.findIndex((p) => p.id === b.dataset.id));
});
document.addEventListener('dragend', () => { dragPf = null; });
