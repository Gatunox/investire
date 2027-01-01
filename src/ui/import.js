// Importar el estado de cuenta o los movimientos de un broker: elegir archivo, revisar y confirmar.
import { TYPES, CCY_LABEL, FLOW_TYPES, CASH_CONCEPTS, today, unitFactor } from '../core/model.js';
import { readXlsx } from '../core/xlsx.js';
import { parsePPI } from '../core/ppi.js';
import { parseBalanz } from '../core/balanz.js';
import { AR_TYPES, planMoves, historyGaps, planCosts, applyCosts, planStatement, applyMoves, applyStatement, undoImport, importedIds, reportedBalances, appBalance, squareCash, oversold, addOpenings, setAverage, leftovers, closeRest } from '../core/importer.js';
import { market, loadArLists, ensureFxHistory } from '../core/quotes.js';
import { kindLabel, runLedger } from '../core/ledger.js';
import { qty, money, esc, parse, date } from './fmt.js';
import { label, origin, nativeCcy } from './views.js';
import { openModal, confirmDialog, fxFor, defaultPid, opt, pfOptions } from './forms.js';
import { app, toast, refreshQuotes } from '../main.js';

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const monthName = (m) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const summary = (b) => [b.n || !(b.costs?.length || b.rests) ? plural(b.n, 'movimiento importado', 'movimientos importados') : '', b.costs?.length ? plural(b.costs.length, 'precio de compra completado', 'precios de compra completados') : '', b.rests && b.kind === 'moves' ? plural(b.rests, 'posición cerrada', 'posiciones cerradas') : ''].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' y $1');

export function importForm() {
  let parsed = null, file = '', error = '';
  let ui = null; // lo que va eligiendo el usuario
  let plan = null;
  let imported = new Map();

  const form = openModal({
    title: 'Importar del broker',
    wide: true,
    saveLabel: 'Importar',
    body: `<div class="form">
      <label class="f s2">Cartera<select name="pid">${pfOptions(defaultPid())}</select></label>
      <label class="f s2">Archivo de Excel (.xlsx)<input type="file" name="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>
    </div>
    <div id="imp"></div>`,
    onSave: () => {
      const r = !plan ? null : parsed.kind === 'moves' ? saveMoves() : saveStatement();
      if (!r) throw new Error(parsed ? 'No hay nada marcado para importar' : 'Elegí el archivo del broker');
      // los que siguen en cartera sin precio de compra: los completa el usuario
      const miss = [...runLedger(app.state, { pids: new Set([r.pid]) }).positions.values()].filter((p) => p.noCost.length && p.qty > 1e-9).map((p) => label(app.state.instruments[p.key]));
      toast(`${summary(r)}. ${miss.length ? `Falta el precio promedio de ${miss.slice(0, 5).join(', ')}${miss.length > 5 ? ` y ${miss.length - 5} más` : ''}: completalo en Posiciones` : 'Se puede deshacer desde Importar'}`, miss.length ? 8000 : 4000);
      setTimeout(() => refreshQuotes({ force: true }));
    },
  });
  const box = form.querySelector('#imp');
  const pid = () => form.querySelector('[name="pid"]').value;
  const fxOf = (d) => fxFor(d).fx;

  const reset = () => { ui = { types: {}, months: null, off: new Set(), on: new Set(), choice: {}, square: false, given: {}, date: parsed?.date || today(), cost: {} }; };

  form.querySelector('[name="file"]').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    parsed = null; error = ''; file = f.name;
    box.innerHTML = '<p class="muted">Leyendo…</p>';
    try {
      const sheets = await readXlsx(await f.arrayBuffer());
      parsed = parsePPI(sheets) || parseBalanz(sheets);
      if (!parsed) throw new Error('No reconozco el formato. Por ahora se pueden importar los Excel de PPI (movimientos y estado de cuenta) y de Balanz (movimientos, órdenes y Mis Instrumentos)');
      const src = app.state.settings.sources;
      if (app.state.settings.refresh !== 'manual') {
        // sin red también se puede importar: el tipo de activo y el TC se completan a mano o después
        await Promise.all([!market.ts && src.ar && loadArLists().catch(() => {}), src.fxHist && ensureFxHistory().catch(() => {})]);
      }
    } catch (err) { parsed = null; error = err.message; }
    reset();
    draw();
  });

  box.addEventListener('change', (e) => {
    const el = e.target, d = el.dataset;
    if (d.type) ui.types[d.type] = el.value;
    else if (d.month === 'all') ui.months = null;
    else if (d.month) {
      const all = months();
      const set = new Set(ui.months || all);
      el.checked ? set.add(d.month) : set.delete(d.month);
      ui.months = set.size === all.length ? null : set;
    } else if (d.pick) {
      (el.checked ? ui.on : ui.off).add(d.pick);
      (el.checked ? ui.off : ui.on).delete(d.pick);
    } else if (d.choice) ui.choice[d.choice] = el.value;
    else if (el.name === 'allconf') for (const x of shown('conflict')) ui.choice[x.n] = el.value;
    else if (el.name === 'square') ui.square = el.checked;
    else if (el.name === 'stdate') ui.date = el.value || today();
    else if (d.given) {
      ui.given[d.given] = parse(el.value);
      // se recalcula cuando el foco ya llegó a la casilla siguiente
      setTimeout(() => {
        const to = document.activeElement?.dataset?.given;
        draw();
        if (to) box.querySelector(`[data-given="${to}"]`)?.focus();
      });
      return;
    } else if (d.cost) { ui.cost[d.cost] = parse(el.value); return; }
    else return;
    draw();
  });
  form.querySelector('[name="pid"]').addEventListener('change', () => { if (parsed) reset(); draw(); });
  box.addEventListener('click', async (e) => {
    const id = e.target.closest('[data-undo]')?.dataset.undo;
    const b = id && app.state.imports.find((x) => x.id === id);
    if (!b || !await confirmDialog({ title: 'Deshacer importación', message: `Se borra lo que agregó ${b.file} y vuelve a quedar lo que reemplazó.`, ok: 'Deshacer' })) return;
    undoImport(app.state, id);
    app.commit();
    toast('Importación deshecha');
    draw();
  });

  // ── movimientos ──
  const months = () => [...new Set(parsed.items.map((x) => x.date.slice(0, 7)))].sort();
  const inMonth = (d) => !ui.months || ui.months.has(d.slice(0, 7));
  const shown = (status) => plan.items.filter((x) => x.status === status && inMonth(x.date));
  const picked = (x) => (x.status === 'new' ? !ui.off.has(String(x.n)) : x.status === 'review' && ui.on.has(String(x.n)));
  const chosen = () => plan.items.filter((x) => inMonth(x.date)).flatMap((x) => {
    const c = x.status === 'conflict' && !(x.op === 'CAUC' && ui.choice[x.n] === 'replace') && ui.choice[x.n];
    return picked(x) || c === 'replace' || c === 'both' ? [{ item: x, replace: c === 'replace' }] : [];
  });
  // hasta dónde llega lo elegido: la última fila del archivo dentro de los meses marcados
  const until = () => parsed.balances.flat().map((r) => r.date).filter(inMonth).sort().at(-1);

  // Importa sobre una copia, para mostrar cómo quedaría
  function simulate() {
    const s = structuredClone({ ...app.state, snapshots: {} });
    const list = chosen();
    const ids = new Set(applyMoves(s, pid(), parsed, list, { fxOf }).ids);
    const loose = s.cashMoves.filter((m) => ids.has(m.id));
    const to = until();
    const rep = to ? reportedBalances(parsed, to) : {};
    const sold = [...new Set(list.filter(({ item: x }) => x.op === 'SELL').map(({ item: x }) => x.inst.key))];
    const short = oversold(s, pid(), sold);
    const bal = Object.entries(rep).map(([ccy, v]) => ({ ccy, v, app: appBalance(s, pid(), ccy, to) }));
    // al archivo le faltan compras de estos activos: su promedio se pregunta
    addOpenings(s, { pid: pid(), ids: [], replaced: [] }, short.filter((o) => !o.loaded), { fxOf });
    const { positions } = runLedger(s, { pids: new Set([pid()]) });
    const asks = s.txs.filter((t) => t.auto && positions.get(`${pid()}|${t.key}`)?.noCost.includes(t.id))
      .map((t) => ({ id: t.key, key: t.key, inst: s.instruments[t.key], ccy: nativeCcy(s.instruments[t.key], s.portfolios.find((p) => p.id === pid()), s.quotes.prices[t.key]), qty: positions.get(`${pid()}|${t.key}`).qty, open: t.qty, status: 'ask', price: ui.given[t.key] }));
    return {
      n: list.length, to, rep, asks, short, bal, rests: leftovers(s, pid()).map((r) => ({ ...r, inst: s.instruments[r.key] })),
      // vencimientos sin la tenencia cargada: entran sólo como efectivo
      cashOnly: new Set(list.filter(({ item: x }) => x.op === 'MAT' && loose.some((m) => m.note === x.desc && m.date === x.date)).map(({ item: x }) => x)),
    };
  }

  const restOn = (r) => ui.on.has('r' + r.key);

  function saveMoves() {
    const list = chosen();
    const missing = shown('type');
    if (missing.length) throw new Error(`Elegí el tipo de activo de ${missing[0].sym}`);
    const sim = simulate();
    const bad = sim.short.find((o) => o.loaded);
    if (bad) throw new Error(`Hay ventas de ${label(app.state.instruments[bad.key])} que superan tu carga inicial: mirá el aviso`);
    const off = sim.bal.some((b) => Math.abs(b.v - b.app) >= 0.005);
    const costs = planCosts(app.state, pid(), parsed, plan.items, { fxOf, given: ui.given }).filter((r) => r.price > 0);
    const asked = sim.asks.filter((r) => r.price > 0), rests = sim.rests.filter(restOn);
    if (!list.length && !costs.length && !asked.length && !rests.length && !(ui.square && off)) return null;
    const b = applyMoves(app.state, pid(), parsed, list, { file, fxOf });
    addOpenings(app.state, b, sim.short, { fxOf });
    applyCosts(app.state, b, costs);
    for (const r of asked) {
      const t = app.state.txs.find((x) => x.auto && x.pid === b.pid && x.key === r.key);
      if (!b.ids.includes(t.id) && !b.replaced.some((x) => x.rec.id === t.id)) b.replaced.push({ list: 'txs', rec: { ...t } });
      setAverage(app.state, t, r.price, r.ccy);
    }
    for (const r of rests) closeRest(app.state, b, r.key);
    if (ui.square) squareCash(app.state, b, sim.rep, sim.to);
    return b;
  }

  const describe = (x) => ({
    BUY: 'Compra', SELL: 'Venta', MAT: 'Vencimiento', CAUC: x.close ? 'Cobro de caución' : 'Caución colocadora',
    INC: FLOW_TYPES[x.sub === 'COUPON' && x.inst?.type && TYPES[x.inst.type].basis !== 100 ? 'INTEREST' : x.sub],
    CASH: `${x.cash < 0 ? 'Egreso' : 'Ingreso'} · ${CASH_CONCEPTS[x.sub]}`,
  })[x.op];
  const fileRow = (x, lead, hint = x.why, tone = 'warn') => {
    const uf = x.inst?.type ? unitFactor({ type: x.inst.type, basis: TYPES[x.inst.type].basis }) : 1;
    return `<tr><td>${lead}</td><td>${date(x.close ? x.end : x.date)}</td><td>${esc(describe(x))}</td>
      <td>${x.sym ? `<b>${esc(x.inst.symbol)}</b><span class="sub">${esc([x.inst.type && TYPES[x.inst.type].label, x.sym !== x.inst.symbol && `en ${parsed.broker} ${x.sym}`].filter(Boolean).join(' · '))}</span>` : `<span class="small muted">${esc(x.desc + (x.open ? ` · vence ${date(x.end)}` : ''))}</span>`}${hint ? `<span class="sub ${tone}">${esc(hint)}</span>` : ''}</td>
      <td class="n">${x.qty ? qty(x.qty) : ''}</td><td class="n">${x.unit ? money(x.unit / uf, x.ccy, 2) : ''}</td><td class="n">${x.fee ? (x.feeMode ? '≈ ' : '') + money(x.fee, x.ccy, 2) : ''}</td>
      <td class="n">${money(x.cash, x.ccy, 2)}<span class="sub">${CCY_LABEL[x.ccy]}</span></td></tr>`;
  };
  // lo que ya está en la app; los datos que difieren del archivo (x) van resaltados
  const appRow = (p, x, lead = '') => {
    const t = p.ref, tx = p.list === 'txs';
    const diff = (v, bad) => (x && bad ? `<b class="warn">${v}</b>` : v);
    const uf = tx ? unitFactor(app.state.instruments[t.key]) : 1;
    const what = !tx ? `${t.kind === 'OUT' ? 'Egreso' : 'Ingreso'} · ${CASH_CONCEPTS[t.sub] || ''}` : t.kind === 'INCOME' ? FLOW_TYPES[t.sub] : kindLabel(t);
    return `<tr class="imp-mine"><td>${lead}</td><td style="white-space:nowrap">${origin(imported, t.id)}${diff(date(p.date), x?.date !== p.date)}</td><td>${esc(what)}</td>
      <td>${tx ? `<b>${esc(label(app.state.instruments[t.key]))}</b>` : `<span class="small muted">${esc(t.note || '')}</span>`}</td>
      <td class="n">${t.qty ? diff(qty(t.qty), x?.qty && Math.abs(x.qty - t.qty) > 1e-6) : ''}</td>
      <td class="n">${t.qty ? diff(money(t.price, t.ccy, 2), x?.unit && Math.abs(x.unit / uf - t.price) > 0.005) : ''}</td>
      <td class="n">${t.qty ? diff(money(Number(t.fee) || 0, t.ccy, 2), x && !x.feeMode && Math.abs((x.fee || 0) - (Number(t.fee) || 0)) > 0.005) : ''}</td>
      <td class="n">${diff(money(p.cash, p.ccy, 2), x && !x.feeMode && x.op !== 'CAUC' && Math.abs(x.cash - p.cash) >= 0.005)}<span class="sub">${diff(CCY_LABEL[p.ccy], x?.ccy !== p.ccy)}</span></td></tr>`;
  };
  const table = (rows) => `<div class="tbl-wrap"><table><thead><tr><th></th><th>Fecha</th><th>Movimiento</th><th>Activo / detalle</th><th class="n">Cantidad</th><th class="n">Precio</th><th class="n">Comisión</th><th class="n">Importe</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const fold = (title, n, body) => (n ? `<details class="imp-fold"><summary>${title} <span class="muted">${n}</span></summary>${body}</details>` : '');
  const pickBox = (x) => `<input type="checkbox" data-pick="${x.n}" ${picked(x) ? 'checked' : ''} aria-label="Importar">`;
  const typePickers = (syms) => (syms.length ? `<h3>¿Qué tipo de activo es?</h3><div class="toolbar">${syms.map(([sym, name]) => `<label class="chk small"><b>${esc(sym)}</b> ${esc(name || '')}<select data-type="${esc(sym)}"><option value="">Elegir…</option>${AR_TYPES.map((t) => opt(t, TYPES[t].label, ui.types[sym])).join('')}</select></label>`).join('')}</div>` : '');

  // cargas iniciales sin precio de compra: lo que se pudo calcular y lo que falta
  function costTable(rows) {
    if (!rows.length) return '';
    const done = rows.filter((r) => r.price > 0).length;
    const note = (r) => ({
      ask: `Al archivo le falta la compra de ${qty(r.open)}: no se calcula`,
      full: 'Están todas las compras en el archivo',
      partial: r.open < r.qty ? `El archivo sólo explica ${qty(r.qty - r.open)} de ${qty(r.qty)}: no se puede calcular` : 'El archivo no tiene sus compras',
      mismatch: 'Las operaciones del archivo no cierran con tu tenencia: no se puede calcular',
      nofx: 'Falta el tipo de cambio de esas fechas: no se puede calcular',
    })[r.status];
    return `<h3>Precio promedio de compra <span class="muted">${done} de ${rows.length}</span></h3>
      <p class="small muted">Activos a los que les falta el precio de alguna compra. Los que se pudieron calcular con el archivo ya están completos. En los demás, escribí <b>tu precio promedio de compra</b> para toda la tenencia actual. Si no lo sabés, dejalo en blanco: queda marcado como "falta" y lo completás cuando quieras en Posiciones.</p>
      <div class="tbl-wrap"><table><thead><tr><th>Activo</th><th class="n">Tenencia</th><th></th><th class="n">Precio promedio actual</th></tr></thead><tbody>
      ${[...rows].sort((a, b) => (a.status === 'full') - (b.status === 'full') || a.inst.symbol.localeCompare(b.inst.symbol)).map((r) => {
        const unit = `<span class="sub">${CCY_LABEL[r.ccy]}${TYPES[r.inst.type].basis === 100 ? ' · cada 100' : ''}</span>`;
        const v = ui.given[r.id];
        return `<tr><td><b>${esc(label(r.inst))}</b></td><td class="n">${qty(r.qty)}</td><td class="small ${r.status === 'full' ? 'muted' : 'warn'}">${note(r)}</td>
          <td class="n">${r.status === 'full' ? money(r.price, r.ccy, 2) : `<input class="n" data-given="${r.id}" inputmode="decimal" placeholder="falta" value="${v > 0 ? esc(String(v).replace('.', ',')) : ''}" aria-label="Precio promedio actual de ${esc(label(r.inst))}">`}${unit}</td></tr>`;
      }).join('')}</tbody></table></div>`;
  }

  function drawMoves() {
    plan = planMoves(app.state, pid(), parsed, ui.types);
    imported = importedIds(app.state);
    const ms = months();
    const conf = shown('conflict'), news = shown('new'), review = shown('review'), same = shown('same'), before = shown('before');
    // los ya elegidos siguen a la vista, para poder corregirlos
    const type = plan.items.filter((x) => inMonth(x.date) && (x.status === 'type' || ui.types[x.sym]));
    const only = plan.appOnly.filter((p) => inMonth(p.date));
    const costs = planCosts(app.state, pid(), parsed, plan.items, { fxOf, given: ui.given });
    const gaps = historyGaps(app.state, pid(), parsed, plan.items);
    // operaciones que entraron antes por el archivo de órdenes
    const estimated = parsed.fees && plan.items.some(({ match }) => match && imported.has(match.ref.id) && !['manual', undefined].includes(match.ref.feeMode));
    const sim = simulate();
    const off = sim.bal.filter((b) => Math.abs(b.v - b.app) >= 0.005);
    const early = sim.short.filter((o) => !o.loaded), over = sim.short.filter((o) => o.loaded);
    const sel = (x) => `<select data-choice="${x.n}" aria-label="Qué hacer">${opt('keep', 'Dejar el mío', ui.choice[x.n])}${x.op === 'CAUC' ? '' : opt('replace', 'Usar el del archivo', ui.choice[x.n])}${opt('both', 'Son dos distintos', ui.choice[x.n])}</select>`;
    box.innerHTML = `<p class="imp-sum"><b>Movimientos de ${parsed.broker}</b> · ${date(parsed.items.at(-1)?.date)} al ${date(parsed.items[0]?.date)}</p>
      ${estimated ? '<p class="note w"><b>Ya importaste las órdenes de estas fechas</b>, con la comisión estimada. Los movimientos traen los importes reales: cancelá, deshacé esa importación desde esta misma pantalla y volvé a elegir este archivo.</p>' : ''}
      ${parsed.broker === 'Balanz' && !parsed.fees ? '<p class="note">Las órdenes de Balanz no traen comisiones, cobros (dividendos, cupones) ni saldos. La comisión de cada compra o venta (≈) se estima con la que configuraste en la cartera, y las cauciones entran con el interés sin descontar el arancel: el saldo en efectivo puede quedar distinto del real.</p>' : ''}
      ${ms.length > 1 ? `<div class="toolbar"><span class="small muted">Qué meses importar:</span><label class="chk small"><input type="checkbox" data-month="all" ${ui.months ? '' : 'checked disabled'}> Todos</label>${ms.map((m) => `<label class="chk small"><input type="checkbox" data-month="${m}" ${inMonth(m) ? 'checked' : ''}> ${monthName(m)}</label>`).join('')}</div>` : ''}
      ${typePickers([...new Set(type.map((x) => x.sym))].map((s) => [s, parsed.names[s]]))}
      ${gaps ? `<p class="note w"><b>Este archivo no empieza desde el inicio de la cuenta</b>: ${[
        Object.keys(gaps.balances).length && `antes del primer movimiento ya había saldo (${Object.entries(gaps.balances).map(([ccy, v]) => `${money(v, ccy, 2)} ${CCY_LABEL[ccy]}`).join(', ')})`,
        gaps.syms.length && `hay cobros de activos sin su compra (${gaps.syms.map(esc).join(', ')})`].filter(Boolean).join(' y ')}. Las cantidades y los promedios van a quedar incompletos: importá también el estado de cuenta, antes o después.</p>` : ''}
      ${early.length ? `<p class="note">Vendiste más de lo que el archivo muestra comprado: ${early.map((o) => `<b>${esc(o.key.split(':')[1])}</b> (${qty(o.qty)})`).join(', ')}. Quiere decir que ya las tenías de antes o que las transferiste desde otro broker, así que se agregan como carga inicial anterior a tu primera operación, <b>sin precio de compra</b>. Hasta que lo completes, no se informa su ganancia.</p>` : ''}
      ${over.length ? `<p class="note w">Estas ventas superan tu carga inicial: ${over.map((o) => `<b>${esc(o.key.split(':')[1])}</b> (faltan ${qty(o.qty)} desde el ${date(o.date)})`).join(', ')}. Corregí la cantidad de la carga inicial o cargá la compra que falta.</p>` : ''}
      ${sim.rests.length ? `<h3>¿Cerrar estas posiciones? <span class="muted">${sim.rests.length}</span></h3>
        <p class="small muted">Vendiste todo y queda una fracción por redondeo del broker. Marcá las que quieras cerrar: no se agregan movimientos ni se toca el efectivo.</p>
        <ul class="list-plain">${sim.rests.map((r) => `<li><label class="chk"><input type="checkbox" data-pick="r${esc(r.key)}" ${restOn(r) ? 'checked' : ''}> <b>${esc(label(r.inst))}</b> <span class="small muted">vendiste ${qty(r.tx.qty)} el ${date(r.tx.date)} y quedan ${qty(r.qty)}</span></label></li>`).join('')}</ul>` : ''}
      ${costTable([...costs, ...sim.asks])}
      ${conf.length ? `<h3>Parecidos a algo que ya cargaste <span class="muted">${conf.length}</span></h3>
        <div class="toolbar"><span class="small muted">En cada par, arriba lo del archivo y abajo lo tuyo; lo que difiere va resaltado.</span><select name="allconf" aria-label="Para todos"><option value="">Para todos…</option>${opt('keep', 'Dejar los míos')}${opt('replace', 'Usar los del archivo')}</select></div>
        ${table(conf.map((x) => fileRow(x, sel(x)) + appRow(x.match, x, '<span class="small muted">ya cargado</span>')).join(''))}` : ''}
      ${review.length ? `<h3>Para revisar <span class="muted">${review.length}</span></h3><p class="small muted">Si los marcás, entran sólo como ingreso o egreso de efectivo.</p>${table(review.map((x) => fileRow(x, pickBox(x))).join(''))}` : ''}
      ${news.length ? `<h3>Nuevos <span class="muted">${news.length}</span></h3>${table(news.map((x) => fileRow(x, pickBox(x), sim.cashOnly.has(x) ? 'No está cargada la tenencia: entra sólo el efectivo' : x.hintText || '')).join(''))}` : ''}
      ${fold('Ya cargados: no se importan', same.length, table(same.map((x) => fileRow(x, '✓')).join('')))}
      ${fold('Anteriores a los registros de carga inicial, se asumen incluidos en dicha carga', before.length, `<p class="small muted">En la carga inicial pusiste cuánto tenías de cada activo a una fecha. Estos movimientos son de esa fecha o anteriores, así que esa cantidad ya los incluye: importarlos sería contarlos dos veces. Su precio sí se usa si a esa carga le falta el precio de compra.</p>${table(before.map((x) => fileRow(x, '', x.by ? `Ya incluido en tu carga inicial del ${date(x.by.date)}: ${qty(x.by.qty)}` : `Ya incluido en el estado de cuenta del ${date(x.cut)}`, 'muted')).join(''))}`)}
      ${fold('Están en la app y no en el archivo', only.length, table(only.map((p) => appRow(p)).join('')))}
      ${fold(parsed.fees ? 'Movimientos que no se importan' : 'Órdenes que no se importan', parsed.skipped?.filter((x) => inMonth(x.date)).length, `<ul class="list-plain">${(parsed.skipped || []).filter((x) => inMonth(x.date)).map((x) => `<li>${date(x.date)} · ${esc(x.desc)} <b>${esc(x.sym)}</b> <span class="muted small">${esc(x.skip)}</span></li>`).join('')}</ul>`)}
      ${parsed.internal ? `<p class="small muted">Se omiten ${parsed.internal} movimientos que son pases entre cuentas de PPI de la misma moneda: en la app son una sola (las CV7000 van a USD CCL; Dolar MEP, CV10000 y COM 7340, a USD MEP).</p>` : ''}
      ${sim.bal.length ? `<h3>Control de saldos al ${date(sim.to)}</h3>
        <div class="tbl-wrap"><table><thead><tr><th>Cuenta</th><th class="n">Según ${parsed.broker}</th><th class="n">En la app al importar</th><th class="n">Diferencia</th></tr></thead><tbody>
        ${sim.bal.map((b) => { const d = b.v - b.app; return `<tr><td>${CCY_LABEL[b.ccy]}</td><td class="n">${money(b.v, b.ccy, 2)}</td><td class="n">${money(b.app, b.ccy, 2)}</td><td class="n">${Math.abs(d) < 0.005 ? '<span class="pos">✓ coincide</span>' : `<b class="warn">${money(d, b.ccy, 2)}</b>`}</td></tr>`; }).join('')}</tbody></table></div>
        ${off.length ? `<label class="chk small"><input type="checkbox" name="square" ${ui.square ? 'checked' : ''}> Corregir el saldo inicial de esas cuentas para que coincidan con ${parsed.broker}</label>` : ''}` : ''}`;
    setSave(sim.n ? `Importar ${sim.n}` : [...costs, ...sim.asks].some((r) => r.price > 0) ? 'Completar precios' : sim.rests.some(restOn) ? 'Cerrar posiciones' : 'Importar');
  }

  // ── estado de cuenta ──
  // el precio de compra: el que escribió el usuario o el promedio del archivo
  const cost = (r) => { const v = ui.cost[r.n] ?? r.avg; return v > 0 ? v : 0; };
  const adds = (r) => r.status === 'new' || r.status === 'short';
  const stOn = (id, status) => (status === 'new' || status === 'short' ? !ui.off.has(id) : status === 'diff' && ui.on.has(id));
  // lo que ya se cobró viene marcado; el resto lo decide el usuario
  const goneOn = (p) => p.qty > 0 && (p.paid ? !ui.off.has('g' + p.key) : ui.on.has('g' + p.key));
  function drawStatement() {
    plan = planStatement(app.state, pid(), parsed, ui.date, ui.types);
    const mark = (id, status) => (status === 'same' ? '✓' : status === 'type' ? '' : `<input type="checkbox" data-pick="${id}" ${stOn(id, status) ? 'checked' : ''} aria-label="Importar">`);
    const type = plan.rows.filter((r) => r.status === 'type' || ui.types[r.sym]);
    const diff = plan.rows.filter((r) => r.status === 'diff');
    const n = plan.rows.filter((r) => adds(r) && stOn('p' + r.n, r.status)).length + plan.cash.filter((c) => stOn('c' + c.ccy, c.status)).length + plan.appOnly.filter(goneOn).length;
    box.innerHTML = `<p class="imp-sum"><b>Estado de cuenta de ${parsed.broker}</b></p>
      <div class="form"><label class="f">Fecha del informe<input type="date" name="stdate" value="${ui.date}">${parsed.date ? '' : '<span class="hint warn">No la encontré en el archivo: revisala</span>'}</label>
      <p class="small muted s3">${parsed.broker === 'Balanz' ? 'Carga las tenencias a esa fecha, con tu precio promedio de compra. El archivo no trae el efectivo ni las cauciones: cargá el saldo de cada cuenta en Efectivo. Los fondos entran como "Otro", con precio manual.' : 'Carga las tenencias y los saldos a esa fecha. El informe no dice a cuánto compraste: podés completar tu precio promedio de compra acá o después en Posiciones. Se puede importar con el precio en blanco; mientras tanto no se calcula la ganancia de ese activo.'}</p></div>
      ${typePickers(type.map((r) => [r.sym, r.name]))}
      <h3>Tenencias</h3>
      <div class="tbl-wrap"><table><thead><tr><th></th><th>Activo</th><th class="n">Según ${parsed.broker}</th><th class="n">En la app</th><th class="n">Precio del informe</th><th class="n">Precio promedio de compra</th></tr></thead><tbody>
      ${plan.rows.map((r) => `<tr><td>${r.status === 'diff' ? '≠' : mark('p' + r.n, r.status)}</td><td><b>${esc(r.inst.symbol)}</b><span class="sub">${esc([r.inst.type && TYPES[r.inst.type].label, r.sym !== r.inst.symbol && `en ${parsed.broker} ${r.sym}`, r.name].filter(Boolean).join(' · '))}</span></td>
        <td class="n">${qty(r.qty)}</td><td class="n">${r.status === 'diff' ? `<b class="warn">${qty(r.held)}</b>` : r.status === 'short' ? `${qty(r.held)}<span class="sub warn">se suman ${qty(r.add)}</span>` : r.held ? qty(r.held) : '—'}</td>
        <td class="n">${money(r.price, r.ccy, 2)}<span class="sub">${CCY_LABEL[r.ccy]}${r.inst.type && TYPES[r.inst.type].basis === 100 ? ' · cada 100' : ''}</span></td>
        <td class="n">${adds(r) ? `<input class="n" data-cost="${r.n}" inputmode="decimal" placeholder="en blanco" value="${cost(r) ? esc(String(cost(r)).replace('.', ',')) : ''}" aria-label="Precio de compra">` : ''}</td></tr>`).join('')}</tbody></table></div>
      ${plan.rows.some((r) => r.status === 'short') ? '<p class="note">Donde dice "se suman", tus movimientos no explican toda la tenencia: lo que falta entra como carga inicial anterior al primero de ellos. Escribí tu precio promedio de compra para <b>toda</b> la tenencia actual, o dejalo en blanco y completalo en Posiciones.</p>' : ''}
      ${diff.length ? `<p class="note w">Las marcadas con ≠ ya están en la cartera con otra cantidad y no se tocan: falta o sobra alguna operación.</p>` : ''}
      ${plan.appOnly.length ? `<h3>Están en la app y no en el informe</h3>
      <p class="small muted">Ya no las tenés según ${parsed.broker}. Las marcadas se dan de baja sin mover el efectivo. Si la app no registra cómo salieron, la baja va al costo, sin ganancia ni pérdida.</p>
      <ul class="list-plain">${plan.appOnly.map((p) => `<li><label class="chk">${p.qty > 0 ? `<input type="checkbox" data-pick="g${esc(p.key)}" ${goneOn(p) ? 'checked' : ''}> ` : ''}<b>${esc(label(app.state.instruments[p.key]))}</b> ${qty(p.qty)} <span class="small muted">${p.paid ? 'vencida o amortizada: el cobro ya está en la app' : 'sin venta ni vencimiento en la app'}</span></label></li>`).join('')}</ul>` : ''}
      ${plan.cash.length ? `<h3>Efectivo</h3>
      <div class="tbl-wrap"><table><thead><tr><th></th><th>Cuenta</th><th class="n">Según ${parsed.broker}</th><th class="n">En la app</th></tr></thead><tbody>
      ${plan.cash.map((c) => `<tr><td>${mark('c' + c.ccy, c.status)}</td><td>${CCY_LABEL[c.ccy]}</td><td class="n">${money(c.amount, c.ccy, 2)}</td><td class="n">${c.status === 'diff' ? `<b class="warn">${money(c.now, c.ccy, 2)}</b>` : money(c.now, c.ccy, 2)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${plan.cash.some((c) => c.status === 'diff') ? '<p class="small muted">Si marcás una cuenta con otro saldo, se corrige su saldo inicial para que coincida con el informe.</p>' : ''}`;
    setSave(n ? `Importar ${n}` : 'Importar');
  }

  function saveStatement() {
    const missing = plan.rows.find((r) => r.status === 'type');
    if (missing) throw new Error(`Elegí el tipo de activo de ${missing.sym}`);
    const rows = plan.rows.filter((r) => adds(r) && stOn('p' + r.n, r.status)).map((r) => ({ ...r, cost: cost(r) }));
    const ccys = plan.cash.filter((c) => stOn('c' + c.ccy, c.status)).map((c) => c.ccy);
    const gone = plan.appOnly.filter(goneOn);
    if (!rows.length && !ccys.length && !gone.length) {
      const diff = plan.rows.filter((r) => r.status === 'diff').map((r) => r.inst.symbol);
      if (plan.rows.some(adds) || plan.appOnly.length || plan.cash.some((c) => c.status !== 'same')) return null;
      throw new Error(diff.length ? `No hay nada para sumar: ${diff.slice(0, 5).join(', ')}${diff.length > 5 ? ` y ${diff.length - 5} más` : ''} ya está${diff.length > 1 ? 'n' : ''} en la app con otra cantidad` : 'No hay nada para importar: todo coincide con el informe');
    }
    return applyStatement(app.state, pid(), parsed, rows, ccys, { date: ui.date, file, fxOf, gone });
  }

  // ── pantalla inicial ──
  function drawStart() {
    plan = null;
    const list = app.state.imports.filter((b) => b.pid === pid()).reverse();
    box.innerHTML = `${error ? `<p class="note w">${esc(error)}</p>` : ''}
      <p class="small muted">Lee los Excel de PPI (<b>estado de cuenta</b> y <b>movimientos</b>) y de Balanz (<b>Mis Instrumentos</b> y <b>movimientos</b>): el primero es para la carga inicial y el segundo para las novedades. De Balanz también lee las <b>órdenes</b>, pero no traen comisiones ni cobros: conviene usar los movimientos. El archivo se lee en este navegador y no se envía a ningún lado. Antes de guardar vas a ver qué entra, qué ya estaba y qué difiere.</p>
      ${list.length ? `<h3>Importaciones de esta cartera</h3><ul class="list-plain">${list.map((b) => `<li><span>${date(b.date)}</span><span>${esc(b.file)} <span class="muted small">${summary(b)}</span></span><button type="button" data-undo="${b.id}" style="margin-left:auto">Deshacer</button></li>`).join('')}</ul>` : ''}`;
    setSave('Importar');
  }

  const setSave = (t) => { form.querySelector('[type="submit"]').textContent = t; };
  function draw() {
    const top = form.parentElement.scrollTop;
    const open = [...box.querySelectorAll('details')].map((d) => d.open && d.querySelector('summary').textContent.replace(/\d+$/, ''));
    if (!parsed) drawStart();
    else if (parsed.kind === 'moves') drawMoves();
    else drawStatement();
    box.querySelectorAll('details').forEach((d) => { if (open.includes(d.querySelector('summary').textContent.replace(/\d+$/, ''))) d.open = true; });
    form.parentElement.scrollTop = top;
  }
  reset();
  draw();
}
