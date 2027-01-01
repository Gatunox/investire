// Diálogos: alta/edición de operaciones, instrumentos, carteras, efectivo, cobros.
import { isDeposit, depositMaturity, depositFactor, TYPES, CCY_LABEL, FLOW_TYPES, PORTFOLIO_KINDS, FEE_PRESETS, CEDEAR_RATIOS, CRYPTO_IDS,
  instrumentKey, unitFactor, uid, today, goldFineOz, CASH_CCYS, CASH_MOVE_KINDS, CASH_CONCEPTS, cashBalance, cashAccountFor,
  ccyFamily, PF_CCYS, pfCcys, pfCcyChoices, defaultPfCcys, pfTradeCcys, pfTypes, incomeAmount, visiblePids } from '../core/model.js';
import { calcFee, inferFee, effectiveFeePct, feeModes } from '../core/fees.js';
import { market, fxAt, ensureFxHistory, arQuote, arBase, cgId } from '../core/quotes.js';
import { runLedger, sortTxs, leftover, TX_KINDS, kindLabel } from '../core/ledger.js';
import { estimateRatio, cedearRatio } from '../core/valuation.js';
import { yearEndBasis } from '../core/report.js';
import { expandFlows } from '../core/flows.js';
import { num, qty, money, esc, parse, date, ratioText } from './fmt.js';
import { label } from './views.js';
import { app, toast, refreshQuotes } from '../main.js';
import { checkPin, setPin, removePin } from '../core/store.js';

const $ = (root, sel) => root.querySelector(sel);
const val = (root, name) => root.querySelector(`[name="${name}"]`)?.value ?? '';
const nval = (root, name) => parse(val(root, name));
// valor para un input: sin separador de miles; con más de 2 decimales se recortan los ceros sobrantes
const fmtIn = (x, d = 2) => {
  if (!Number.isFinite(x) || x === 0) return '';
  const s = num(x, d).replace(/\./g, '');
  return d > 2 ? s.replace(/(,\d*?)0+$/, '$1').replace(/,$/, '') : s;
};

// ── infraestructura ───────────────────────────────────────────────────────
// Ícono ⓘ junto a un título: al tocarlo muestra la explicación en un globo
const info = (text) => `<button type="button" class="info" data-info="${esc(text)}" aria-label="Qué es esto">i</button>`;
document.addEventListener('click', (e) => {
  const b = e.target.closest('button.info');
  const open = document.querySelector('.info-pop');
  open?.remove();
  if (!b || open?.dataset.for === b.dataset.info) return;
  e.preventDefault();
  const pop = Object.assign(document.createElement('div'), { className: 'info-pop', textContent: b.dataset.info });
  pop.dataset.for = b.dataset.info;
  (b.closest('dialog') || document.body).appendChild(pop);
  const r = b.getBoundingClientRect();
  const w = Math.min(300, window.innerWidth - 16);
  pop.style.width = w + 'px';
  pop.style.left = Math.max(8, Math.min(r.left - 12, window.innerWidth - w - 8)) + 'px';
  pop.style.top = r.bottom + 6 + 'px';
});
export function openModal({ title, body, onSave, saveLabel = 'Guardar', left = '', wide = false }) {
  const dlg = document.getElementById('modal');
  dlg.style.width = wide ? 'min(1000px, calc(100vw - 24px))' : '';
  dlg.innerHTML = `<form method="dialog" novalidate>
    <div class="m-head"><h2>${title}</h2><button type="button" class="ghost" data-close>✕</button></div>
    <div class="m-body">${body}</div>
    <div class="m-foot"><span class="left">${left}</span><button type="button" data-close>${onSave ? 'Cancelar' : 'Cerrar'}</button>${onSave ? `<button type="submit" class="primary">${saveLabel}</button>` : ''}</div>
  </form>`;
  const form = dlg.querySelector('form');
  dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dlg.close()));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!onSave) return dlg.close();
    try {
      if (onSave(form) !== false) { dlg.close(); app.commit(); }
    } catch (err) {
      toast(err.message);
    }
  });
  dlg.showModal();
  return form;
}

// Confirmación con el estilo de la app (reemplaza al confirm() del sistema).
// Usa su propio <dialog> para poder abrirse encima de un formulario.
export function confirmDialog({ title = 'Confirmar', message, ok = 'Borrar', danger = true }) {
  let dlg = document.getElementById('confirm');
  if (!dlg) {
    dlg = Object.assign(document.createElement('dialog'), { id: 'confirm' });
    document.body.appendChild(dlg);
  }
  dlg.innerHTML = `<form method="dialog">
    <div class="m-head"><h2>${esc(title)}</h2></div>
    <div class="m-body"><p>${esc(message)}</p></div>
    <div class="m-foot"><button value="no">Cancelar</button><button value="yes" class="${danger ? 'danger' : 'primary'}">${esc(ok)}</button></div>
  </form>`;
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'yes'), { once: true });
    dlg.returnValue = '';
    dlg.showModal();
    dlg.querySelector('[value="no"]').focus();
  });
}

export const opt = (v, l, sel) => `<option value="${esc(v)}" ${String(sel) === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
export const pfOptions = (sel) => app.state.portfolios.filter((p) => !p.hidden || p.id === sel).map((p) => opt(p.id, p.name, sel)).join('');
const ccyOptions = (sel) => ['ARS', 'MEP', 'CCL'].map((k) => opt(k, CCY_LABEL[k], sel)).join('');
// Una cuenta agregada desde Efectivo suma su moneda a las de la cartera
function addPfCcy(pid, ccy) {
  const pf = app.state.portfolios.find((p) => p.id === pid);
  if (pf) pf.ccys = PF_CCYS.filter((k) => k === ccy || pfCcys(app.state, pf).includes(k));
}

// Nombre de una moneda al elegir las cuentas de una cartera (y nombre de la cuenta que se crea)
export const pfCcyName = (pf, k) => ({ ARS: 'Pesos', MEP: pf.kind === 'wallet' ? 'USD' : 'USD MEP', CCL: pf.country === 'EXT' ? 'USD' : 'USD CCL',
  USDB: 'USD billete', EUR: 'Euros', CRYPTO: 'Cripto' })[k];

// Nombre de una moneda en una cartera: si opera un solo tipo de dólar (exterior, billeteras, custodia) es "USD"
const ccyLabel = (pf, k) => {
  if (k === 'CRYPTO') return 'Cripto';
  if (k === 'ARS' || k === 'EUR' || k === 'USDB') return CCY_LABEL[k];
  const usd = pfCcys(app.state, pf).filter((c) => c === 'MEP' || c === 'CCL');
  return usd.length > 1 ? CCY_LABEL[k] : 'USD';
};
const cashCcyOptions = (sel) => CASH_CCYS.map((k) => opt(k, CCY_LABEL[k], sel)).join('');

export function defaultPid() {
  const sel = app.pids();
  if (sel && sel.size === 1) return [...sel][0];
  return app.state.portfolios.find((p) => !p.hidden)?.id;
}

export function fxFor(d) {
  const cur = app.fx();
  if (d === today() && cur) return { fx: { mep: cur.mep, ccl: cur.ccl }, src: 'TC actual' };
  const h = fxAt(d, app.state.settings.fxSide);
  if (h) return { fx: h, src: `TC histórico del ${date(d)} (ArgentinaDatos)` };
  return { fx: null, src: '' };
}

// ── Operación / alta de posición ──────────────────────────────────────────
const LIST_BY_TYPE = { CEDEAR: ['arg_cedears'], STOCK_AR: ['arg_stocks'], BOND: ['arg_bonds'], ON: ['arg_corp'], LETRA: ['arg_notes', 'arg_bonds'] };

function symbolOptions(type) {
  const own = Object.values(app.state.instruments).filter((i) => i.type === type).map((i) => i.symbol);
  let mk = [];
  if (LIST_BY_TYPE[type]) mk = Object.values(market.arRaw).filter((x) => LIST_BY_TYPE[type].includes(x.list)).map((x) => x.symbol);
  else if (type === 'STOCK_US') mk = Object.keys(market.us || {});
  else if (type === 'CRYPTO') mk = Object.keys(CRYPTO_IDS);
  return [...new Set([...own, ...mk])].slice(0, 3000).map((s) => `<option value="${esc(s)}">`).join('');
}

export function txForm(existing, preset = {}) {
  const s = app.state;
  const t = existing || {};
  const inst0 = existing ? s.instruments[t.key] : preset.key ? s.instruments[preset.key] : null;
  const type0 = inst0?.type || preset.type || 'CEDEAR';
  const pid0 = t.pid || preset.pid || defaultPid();
  const kind0 = t.initial ? 'INIT' : t.kind || preset.kind || 'BUY';
  const d0 = t.date || preset.date || today();
  const fx0 = t.fx || fxFor(d0).fx || {};
  const o = inst0?.option || {};
  const g = inst0?.gold || {};
  const dep = inst0?.deposit || preset.deposit || {};
  const lock = !!inst0; // tipo, ticker y contrato identifican al activo: no se cambian al editar
  const others = inst0 ? s.txs.filter((x) => x.key === inst0.key && x.id !== existing?.id).length : 0;

  const body = `<div class="form" id="txf">
    <label class="f s2">Cartera<select name="pid">${pfOptions(pid0)}</select></label>
    <label class="f">Operación<select name="kind">${opt('INIT', 'Carga inicial (ya la tenía)', kind0)}${Object.entries(TX_KINDS).filter(([k]) => k !== 'EXPIRE' || kind0 === 'EXPIRE').map(([k, l]) => opt(k, l, kind0)).join('')}</select></label>
    <label class="f">Fecha<input type="date" name="date" value="${d0}"></label>

    <label class="f">Tipo de activo<select name="type" ${lock ? 'disabled' : ''}>${Object.entries(TYPES).map(([k, v]) => opt(k, v.label, type0)).join('')}${existing ? '' : '<option value="CASH">Efectivo (ingreso / egreso)</option>'}</select></label>
    <label class="f s2" data-show="!OPTION,!GOLD,!PF,!CAUCION">Ticker<input name="symbol" list="symlist" autocomplete="off" value="${esc(inst0?.symbol || preset.symbol || '')}" ${lock ? 'disabled' : ''} placeholder="AAPL, AL30, YMCXD, BTC…" style="text-transform:uppercase"><span class="hint" id="symhint"></span></label>
    <datalist id="symlist">${lock ? '' : symbolOptions(type0)}</datalist>
    <label class="f" data-show="!OPTION,!GOLD,!PF,!CAUCION">Nombre (opcional)<input name="name" value="${esc(inst0?.name || '')}"></label>

    <fieldset data-show="OPTION"><legend>Contrato</legend>
      <label class="f">Subyacente<input name="o_under" value="${esc(o.underlying || '')}" ${lock ? 'disabled' : ''} style="text-transform:uppercase" placeholder="SPY"></label>
      <label class="f">Tipo<select name="o_right" ${lock ? 'disabled' : ''}>${opt('C', 'Call', o.right)}${opt('P', 'Put', o.right)}</select></label>
      <label class="f">Strike<input class="n" name="o_strike" value="${fmtIn(Number(o.strike))}" ${lock ? 'disabled' : ''} inputmode="decimal"></label>
      <label class="f">Vencimiento<input type="date" name="o_expiry" value="${o.expiry || ''}" ${lock ? 'disabled' : ''}></label>
      <label class="f">Multiplicador<input class="n" name="o_mult" value="${o.multiplier || 100}" ${lock ? 'disabled' : ''}><span class="hint">acciones por contrato</span></label>
      <p class="small muted s3" style="align-self:end">Vender para abrir = operación <b>Venta</b> sin tener la opción (queda en negativo). Para cerrar, una Compra. El precio es la prima por acción.</p>
    </fieldset>

    <fieldset data-show="GOLD"><legend>Pieza de oro${others ? ` <span class="faint small">· el cambio vale también para sus otras ${others} operación${others > 1 ? 'es' : ''}</span>` : ''}</legend>
      <label class="f s2">Descripción<input name="g_desc" value="${esc(inst0?.name || '')}" placeholder="Krugerrand 1 oz, lingote 100 g…"></label>
      <label class="f">Peso por pieza<input class="n" name="g_weight" value="${fmtIn(Number(g.weight), 4)}" inputmode="decimal"></label>
      <label class="f">Unidad<select name="g_unit">${opt('g', 'gramos', g.unit || 'g')}${opt('oz', 'onzas troy', g.unit)}</select></label>
      <label class="f s2">Ley (pureza)<select name="g_fine">
        ${[[0.9999, '24k · 999,9 (lingotes)'], [0.999, '24k · 999'], [0.9167, '22k · 916,7 (Krugerrand, Eagle)'], [0.9, '21,6k · 900 (Centenario, monedas antiguas)'], [0.75, '18k · 750']].map(([v, l]) => opt(v, l, g.fineness ?? 0.999)).join('')}
      </select></label>
      <p class="small muted s2" style="align-self:end" id="goldhint"></p>
    </fieldset>

    <fieldset data-show="PF,CAUCION"><legend>Colocación</legend>
      <label class="f s2"><span id="d_name_l">Banco / detalle</span><input name="d_name" value="${esc(inst0?.name || preset.name || '')}" placeholder="opcional"></label>
      <label class="f">TNA %<input class="n" name="d_tna" value="${fmtIn(Number(dep.tna), 4)}" inputmode="decimal" placeholder="35"></label>
      <label class="f">Plazo (días)<input class="n" name="d_days" value="${dep.days || ''}" inputmode="numeric" placeholder="30"><span class="hint" id="dephint"></span></label>
    </fieldset>

    <label class="f" data-show="CRYPTO">ID CoinGecko<input name="cg" value="${esc(inst0?.cgId || '')}" placeholder="automático"><span class="hint">sólo si no la encuentra</span></label>
    <label class="f" data-show="CEDEAR">Ratio CEDEAR<input class="n" name="ratio" value="${inst0?.ratio || ''}" inputmode="decimal" placeholder="auto"><span class="hint" id="ratiohint"></span></label>

    <label class="f" data-show="!INCOME">Cantidad<input class="n" name="qty" value="${fmtIn(t.qty ?? preset.qty, 8)}" inputmode="decimal" required><span class="hint" id="qtyhint"></span><button type="button" id="sellall" hidden></button></label>
    <label class="f" data-show="!INCOME,!EXPIRE,!PF,!CAUCION">Precio<input class="n" name="price" value="${fmtIn(t.price ?? preset.price, 6)}" inputmode="decimal"><span class="hint" id="pricehint"></span></label>
    <label class="f" data-show="!INCOME,!EXPIRE,!PF,!CAUCION">o monto total<input class="n" name="gross" inputmode="decimal" placeholder="opcional"><span class="hint">cantidad × precio, sin comisión</span></label>
    <label class="f" data-show="INCOME">Concepto<select name="sub">${['DIV', 'INTEREST', 'COUPON', 'AMORT', 'FEE', 'OTHER'].map((k) => opt(k, FLOW_TYPES[k], t.sub || 'DIV')).join('')}</select></label>
    <label class="f" data-show="INCOME"><span id="amtlbl">Importe cobrado</span><input class="n" name="amount" value="${fmtIn(t.amount)}" inputmode="decimal"></label>
    <label class="f">Moneda<select name="ccy">${ccyOptions(t.ccy || preset.ccy || '')}</select></label>
    <label class="f s2" data-show="!EXPIRE,!INIT">Efectivo<select name="cashId"></select><span class="hint" id="cashhint">compras descuentan; ventas y cobros suman</span></label>

    <fieldset data-show="!INCOME,!EXPIRE,!PF,!INIT"><legend>Comisión <button type="button" class="ghost lg-edit" data-unlock="fee" title="Cargar otro importe">✎ Editar</button></legend>
      <label class="f s2">Forma de comisión<select name="feemode"></select><span class="hint" id="modehint"></span></label>
      <label class="f">Comisión total<input class="n" name="fee" value="${fmtIn(t.fee)}" inputmode="decimal" readonly><span class="hint" id="feehint"></span></label>
      <label class="f">o neto del boleto<input class="n" name="net" inputmode="decimal" placeholder="opcional" readonly><span class="hint">total debitado / acreditado</span></label>
    </fieldset>

    <fieldset><legend>Tipo de cambio de la operación <button type="button" class="ghost lg-edit" data-unlock="fx" title="Cargar otro tipo de cambio">✎ Editar</button></legend>
      <label class="f">MEP<input class="n" name="fx_mep" value="${fmtIn(fx0.mep)}" inputmode="decimal" readonly></label>
      <label class="f">CCL<input class="n" name="fx_ccl" value="${fmtIn(fx0.ccl)}" inputmode="decimal" readonly></label>
      <p class="small muted s2" style="align-self:end" id="fxhint">${existing ? 'Guardado con la operación.' : esc(fxFor(d0).src)}</p>
    </fieldset>

    <label class="f s4">Nota<input name="note" value="${esc(t.note || preset.note || '')}"></label>
    <div class="calc" id="txcalc"></div>
  </div>`;

  const form = openModal({
    title: existing ? 'Editar operación' : preset.title || 'Nueva operación',
    body,
    wide: true,
    onSave: (f) => { saveTx(f, existing, inst0); preset.after?.(); },
    left: existing ? '' : '<span class="small muted">Para una posición que ya tenés: Carga inicial con la cantidad y el precio promedio (no descuenta efectivo).</span>',
  });
  bindTxForm(form, existing, inst0, preset);
}

function bindTxForm(f, existing, inst0, preset = {}) {
  const s = app.state;
  let feeMode = existing ? existing.feeMode || 'manual' : null; // null = la que corresponda a la cartera
  let ccyTouched = !!existing || !!preset.ccy;
  let fxTouched = !!existing;
  let grossTouched = false; // el precio se calcula desde el monto total
  let cashSel = existing ? existing.cashId || '' : null; // null = automático (la cuenta de la moneda)

  // Cuentas de efectivo de la cartera en la moneda de la operación
  function cashOptions() {
    const pid = val(f, 'pid'), ccy = val(f, 'ccy');
    // la de esa moneda primero; los dólares (MEP, CCL, billete) se mueven entre sí uno a uno
    const accs = s.cash.filter((c) => c.pid === pid && ccyFamily(c.ccy) === ccyFamily(ccy))
      .sort((a, b) => (b.ccy === ccy) - (a.ccy === ccy));
    // sin cuenta en esa moneda: no se mueve el efectivo
    let sel = cashSel ?? (accs[0]?.id || '');
    if (sel && !accs.some((c) => c.id === sel)) sel = accs[0]?.id || '';
    $(f, '[name="cashId"]').innerHTML = accs.map((c) => opt(c.id, `${c.label || 'Saldo'} (${money(cashBalance(s, c), c.ccy)})`, sel)).join('')
      + opt('', 'No mover efectivo', sel);
    const hint = $(f, '#cashhint');
    hint.textContent = accs.length ? 'compras descuentan; ventas y cobros suman' : `La cartera no tiene cuenta en ${ccyLabel(curPf(), ccy)}: agregala en Editar cartera.`;
    hint.classList.toggle('warn', !accs.length);
  }

  // Tipos de activo y monedas según lo que se eligió al dar de alta la cartera
  function scopeOptions() {
    const pf = curPf();
    if (!inst0) {
      const types = pfTypes(s, pf);
      const cur = val(f, 'type');
      const sel = types.includes(cur) ? cur : types[0];
      $(f, '[name="type"]').innerHTML = types.map((k) => opt(k, TYPES[k].label, sel)).join('')
        + (existing ? '' : '<option value="CASH">Efectivo (ingreso / egreso)</option>');
      if (sel !== cur) $(f, '#symlist').innerHTML = symbolOptions(sel);
    }
    const cur = val(f, 'ccy');
    const ccys = [...pfTradeCcys(s, pf)];
    if (existing && !ccys.includes(existing.ccy)) ccys.unshift(existing.ccy); // operación vieja en otra moneda: se conserva
    $(f, '[name="ccy"]').innerHTML = ccys.map((k) => opt(k, ccyLabel(pf, k), cur)).join('');
  }

  // Formas de comisión de la cartera: si hay una sola se usa esa; si hay varias, el usuario elige
  function feeOptions() {
    const cfg = curPf()?.fees || {};
    const modes = feeModes(cfg);
    const n = (x) => qty(Number(x) || 0);
    const labels = {
      pct: `${n(cfg.pct)}%`,
      unit: `${n(cfg.perUnit)} por unidad`,
      fixed: `${n(cfg.fixed)} fijo por orden`,
    };
    let sel = feeMode ?? (modes.length === 1 ? modes[0] : modes.length ? '' : 'none');
    if (!['none', 'manual'].includes(sel) && sel && !modes.includes(sel)) sel = modes.length === 1 ? modes[0] : '';
    $(f, '[name="feemode"]').innerHTML = (sel === '' ? '<option value="">Elegí cuál aplica…</option>' : '')
      + modes.map((m) => opt(m, labels[m], sel)).join('') + opt('none', 'Sin comisión', sel) + opt('manual', 'Otro importe (a mano)', sel);
    const extra = [Number(cfg.min) > 0 ? `mínimo ${n(cfg.min)} por orden` : '', Number(cfg.marketPct) > 0 ? `derechos ${n(cfg.marketPct)}%` : '', Number(cfg.ivaPct) > 0 ? `IVA ${n(cfg.ivaPct)}%` : ''].filter(Boolean);
    $(f, '#modehint').textContent = sel === 'manual' ? 'cargá la comisión o el neto del boleto'
      : modes.length ? (extra.length ? extra.join(' · ') : 'según la configuración de la cartera') : 'la cartera no tiene comisiones configuradas';
    feeLock();
  }
  function feeLock() {
    const manual = val(f, 'feemode') === 'manual';
    for (const n of ['fee', 'net']) $(f, `[name="${n}"]`).readOnly = !manual;
  }

  const curType = () => inst0?.type || val(f, 'type');
  const curPf = () => s.portfolios.find((p) => p.id === val(f, 'pid'));
  const tmpInst = () => {
    const type = curType();
    if (inst0) return inst0;
    return { type, symbol: val(f, 'symbol').toUpperCase(), option: { multiplier: nval(f, 'o_mult') || 100 },
      gold: { weight: nval(f, 'g_weight'), unit: val(f, 'g_unit'), fineness: Number(val(f, 'g_fine')) } };
  };

  function visibility() {
    const type = curType();
    const kind = val(f, 'kind');
    // data-show="A,!B": visible si coincide alguna condición positiva (si hay) y ninguna negada
    const hit = (k) => k === type || k === kind;
    f.querySelectorAll('[data-show]').forEach((el) => {
      const conds = el.dataset.show.split(',');
      const pos = conds.filter((c) => !c.startsWith('!'));
      const negs = conds.filter((c) => c.startsWith('!')).map((c) => c.slice(1));
      const show = (!pos.length || pos.some(hit)) && !negs.some(hit);
      el.style.display = show ? '' : 'none';
    });
    const T = TYPES[type];
    $(f, '[name="price"]').closest('label').firstChild.textContent =
      type === 'OPTION' ? 'Prima por acción' : T.basis === 100 ? 'Precio cada 100 VN' : type === 'GOLD' ? 'Precio por pieza' : 'Precio (o promedio)';
    $(f, '[name="qty"]').closest('label').firstChild.textContent = isDeposit({ type }) ? 'Capital' : `Cantidad (${T.qty})`;
    $(f, '#d_name_l').textContent = type === 'CAUCION' ? 'Detalle' : 'Banco / detalle';
  }

  function defaultCcy() {
    if (ccyTouched) return;
    const type = curType();
    const pf = curPf();
    let c = TYPES[type].quote === 'USD' ? pf?.usd || 'CCL' : 'ARS';
    const sym = val(f, 'symbol').toUpperCase();
    const q = sym && arQuote(sym);
    if (q) c = q.ccy;
    const tc = pfTradeCcys(s, pf);
    if (!tc.includes(c)) c = (c === 'ARS' ? tc[0] : tc.find((k) => k !== 'ARS')) || tc[0];
    if (val(f, 'ccy') === c) return;
    $(f, '[name="ccy"]').value = c;
    cashOptions(); // la cuenta de efectivo sigue a la moneda
  }

  function hints() {
    const type = curType();
    const sym = (inst0?.symbol || val(f, 'symbol')).toUpperCase();
    let h = '';
    if (TYPES[type].src === 'ar' && sym) {
      const q = arQuote(sym);
      h = q ? `Último ${money(q.price, q.ccy)}` : market.ts ? '<span class="warn">no figura en BYMA (precio manual)</span>' : '';
    } else if (type === 'STOCK_US' && sym && market.us?.[sym]) h = `Último US$ ${num(market.us[sym])}`;
    else if (type === 'CRYPTO' && sym) h = `CoinGecko: ${esc(cgId({ symbol: sym, cgId: val(f, 'cg') }))}`;
    $(f, '#symhint').innerHTML = h;
    if (type === 'CEDEAR' && sym) {
      const ref = CEDEAR_RATIOS[sym];
      const est = estimateRatio(sym, market.ar, market.us, app.fx());
      const off = ref && est && Math.abs(est / ref - 1) > 0.1;
      $(f, '#ratiohint').innerHTML = [ref ? `referencia ${ratioText(ref)}` : '', est ? `mercado ≈ ${num(est, 1)}:1` : ''].filter(Boolean).join(' · ')
        + (off ? ' <span class="warn">no coinciden: verificá en tu broker</span>' : '') || 'cargalo si lo sabés';
    }
    if (type === 'GOLD') {
      const oz = goldFineOz(tmpInst());
      $(f, '#goldhint').textContent = oz ? `${num(oz, 4)} oz troy finas por pieza (${num(oz * 31.1034768, 2)} g)` : '';
    }
  }

  // lo que hay para vender en esa cartera y a esa fecha, sin contar la operación que se edita
  function available() {
    const type = curType(), sym = val(f, 'symbol').trim().toUpperCase();
    if (val(f, 'kind') !== 'SELL' || isDeposit({ type })) return 0;
    const key = inst0?.key || (sym && instrumentKey(type, TYPES[type].src === 'ar' ? arBase(sym) : sym));
    const pid = val(f, 'pid');
    return runLedger({ ...s, txs: s.txs.filter((x) => x.id !== existing?.id) }, { pids: new Set([pid]), to: val(f, 'date') || today() }).positions.get(`${pid}|${key}`)?.qty || 0;
  }

  function calc() {
    const inst = tmpInst();
    const kind = val(f, 'kind');
    const all = available();
    const btn = $(f, '#sellall');
    btn.hidden = !(all > 1e-9);
    btn.textContent = `Vender todo: ${qty(all)}`;
    btn.dataset.qty = fmtIn(all, 12);
    const ccy = val(f, 'ccy');
    const out = $(f, '#txcalc');
    if (kind === 'INCOME') {
      const fee = val(f, 'sub') === 'FEE';
      $(f, '#amtlbl').textContent = fee ? 'Importe descontado' : 'Importe cobrado';
      out.innerHTML = fee ? `<span>Gastos del cobro: <b>−${money(nval(f, 'amount'), ccy)}</b> (restan de lo cobrado y del efectivo)</span>` : `<span>Cobro: <b>${money(nval(f, 'amount'), ccy)}</b></span>`;
      return;
    }
    const q = nval(f, 'qty');
    if (isDeposit(inst)) {
      const d = { tna: nval(f, 'd_tna'), days: nval(f, 'd_days'), start: val(f, 'date') || today() };
      const fee = inst.type === 'CAUCION' ? nval(f, 'fee') || 0 : 0;
      const interest = (q || 0) * (depositFactor(d, depositMaturity(d)) - 1);
      $(f, '#dephint').textContent = d.days > 0 ? `vence ${date(depositMaturity(d))}` : '';
      out.innerHTML = `<span>Capital: <b>${money(q || 0, ccy)}</b></span><span>Intereses: <b>${money(interest, ccy)}</b></span>
        ${fee ? `<span>Arancel: <b>${money(fee, ccy)}</b></span>` : ''}<span>Cobrás al vencimiento: <b>${money((q || 0) + interest - fee, ccy)}</b></span>`;
      return;
    }
    const p = kind === 'EXPIRE' ? 0 : nval(f, 'price');
    const gross = (q || 0) * (p || 0) * unitFactor(inst);
    if (!grossTouched) $(f, '[name="gross"]').value = fmtIn(gross);
    if (kind === 'INIT') {
      out.innerHTML = `<span>Costo de la tenencia: <b>${money(gross, ccy)}</b></span><span class="muted">no mueve el efectivo</span>`;
      return;
    }
    const pf = curPf();
    const mode = val(f, 'feemode');
    if (mode !== 'manual' && kind !== 'EXPIRE') {
      $(f, '[name="fee"]').value = mode ? fmtIn(calcFee(pf?.fees, gross, q, mode)) : '';
      $(f, '[name="net"]').value = '';
    }
    const net = nval(f, 'net');
    if (mode === 'manual' && Number.isFinite(net) && net > 0) {
      const inf = inferFee(kind, gross, net);
      if (inf) $(f, '[name="fee"]').value = fmtIn(inf.fee);
    }
    const fee = nval(f, 'fee') || 0;
    const total = kind === 'SELL' ? gross - fee : gross + fee;
    $(f, '#feehint').textContent = gross ? `${num((fee / gross) * 100, 3)}% del bruto` : '';
    const qh = $(f, '#qtyhint');
    if (inst.type === 'CEDEAR' && q) {
      const r = nval(f, 'ratio') || cedearRatio(inst);
      qh.textContent = r ? `≈ ${qty(q / r)} acciones subyacentes` : '';
    } else if (inst.type === 'OPTION' && q) qh.textContent = `${qty(q * (inst.option.multiplier || 100))} acciones`;
    else qh.textContent = '';
    out.innerHTML = `<span>Bruto: <b>${money(gross, ccy)}</b></span><span>Comisión: <b>${money(fee, ccy)}</b></span>
      <span>${kind === 'SELL' ? 'Neto a cobrar' : 'Total a pagar'}: <b>${money(total, ccy)}</b></span>`;
  }

  async function onDate() {
    if (fxTouched) return;
    const d = val(f, 'date');
    let r = fxFor(d);
    if (!r.fx && d !== today() && s.settings.sources.fxHist && s.settings.refresh !== 'manual') {
      $(f, '#fxhint').textContent = 'Buscando TC histórico…';
      try { await ensureFxHistory(); r = fxFor(d); } catch { /* sin red */ }
    }
    if (r.fx) {
      $(f, '[name="fx_mep"]').value = fmtIn(r.fx.mep);
      $(f, '[name="fx_ccl"]').value = fmtIn(r.fx.ccl);
    }
    $(f, '#fxhint').textContent = r.fx ? r.src : 'Sin TC para esa fecha: tocá ✎ Editar para cargarlo (si no, se usa el actual).';
  }

  f.addEventListener('input', (e) => {
    const n = e.target.name;
    if (n === 'ccy') ccyTouched = true;
    if (n === 'fx_mep' || n === 'fx_ccl') fxTouched = true;
    if (n === 'symbol') { defaultCcy(); hints(); }
    if (n === 'g_weight') hints();
    // monto total: calcula el precio (y lo sigue haciendo si cambia la cantidad)
    if (n === 'price') grossTouched = false;
    if (n === 'gross') grossTouched = !!val(f, 'gross').trim();
    if (grossTouched && (n === 'gross' || n === 'qty')) {
      const q = nval(f, 'qty'), g = nval(f, 'gross');
      if (q > 0 && g > 0) $(f, '[name="price"]').value = fmtIn(g / (q * unitFactor(tmpInst())), 8);
    }
    calc();
  });
  f.addEventListener('change', (e) => {
    const n = e.target.name;
    if (n === 'type' && val(f, 'type') === 'CASH') {
      document.getElementById('modal').close();
      cashMoveForm(null, { pid: val(f, 'pid'), date: val(f, 'date') });
      return;
    }
    if (n === 'type') {
      $(f, '#symlist').innerHTML = symbolOptions(val(f, 'type'));
      visibility(); defaultCcy(); hints();
    }
    if (n === 'kind') visibility();
    if (n === 'pid') {
      if (!existing) { $(f, '[name="ccy"]').value = ''; ccyTouched = false; } // la moneda vuelve a sugerirse para la nueva cartera
      scopeOptions(); visibility(); defaultCcy(); hints();
    }
    if (n === 'cashId') cashSel = val(f, 'cashId');
    if (n === 'pid' || n === 'ccy' || n === 'type') cashOptions();
    if (n === 'feemode') { feeMode = val(f, 'feemode'); feeOptions(); }
    if (n === 'pid') feeOptions();
    if (n === 'date') onDate();
    if (n === 'g_unit' || n === 'g_fine') hints();
    calc();
  });
  $(f, '#sellall').addEventListener('click', (e) => {
    const inp = $(f, '[name="qty"]');
    inp.value = e.currentTarget.dataset.qty;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  });
  f.querySelectorAll('[data-unlock]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.unlock === 'fee') { feeMode = 'manual'; feeOptions(); $(f, '[name="fee"]').focus(); }
    else { for (const n of ['fx_mep', 'fx_ccl']) $(f, `[name="${n}"]`).readOnly = false; $(f, '[name="fx_mep"]').focus(); }
    b.hidden = true;
  }));
  scopeOptions(); visibility(); defaultCcy(); hints(); cashOptions(); feeOptions(); calc();
  if (!existing && val(f, 'date') !== today()) onDate();
}

function saveTx(f, existing, inst0) {
  const s = app.state;
  let kind = val(f, 'kind');
  const initial = kind === 'INIT'; // tenencia previa: es una compra que no toca el efectivo
  if (initial) kind = 'BUY';
  const pid = val(f, 'pid');
  if (!pid) throw new Error('Primero creá una cartera');
  let inst = inst0;
  let created = null;
  if (!inst) {
    const type = val(f, 'type');
    let symbol = val(f, 'symbol').trim().toUpperCase();
    let option, gold, name = val(f, 'name').trim();
    if (type === 'OPTION') {
      symbol = val(f, 'o_under').trim().toUpperCase();
      option = { underlying: symbol, right: val(f, 'o_right'), strike: nval(f, 'o_strike'), expiry: val(f, 'o_expiry'), multiplier: nval(f, 'o_mult') || 100 };
      if (!symbol || !Number.isFinite(option.strike) || !option.expiry) throw new Error('Completá subyacente, strike y vencimiento');
    }
    if (type === 'GOLD') {
      name = val(f, 'g_desc').trim();
      symbol = name.toUpperCase();
      gold = { weight: nval(f, 'g_weight'), unit: val(f, 'g_unit'), fineness: Number(val(f, 'g_fine')) };
      if (!name || !(gold.weight > 0)) throw new Error('Completá descripción y peso de la pieza');
    }
    let deposit;
    if (type === 'PF' || type === 'CAUCION') {
      symbol = uid().toUpperCase();
      name = val(f, 'd_name').trim() || TYPES[type].label;
      deposit = {};
    }
    if (!symbol) throw new Error('Falta el ticker');
    if (TYPES[type].src === 'ar') symbol = arBase(symbol); // AL30D → AL30, en la moneda elegida
    const key = instrumentKey(type, symbol, option);
    inst = s.instruments[key];
    if (!inst) {
      created = key;
      inst = { key, type, symbol, name, basis: TYPES[type].basis };
      if (option) inst.option = option;
      if (gold) inst.gold = gold;
      if (deposit) inst.deposit = deposit;
      s.instruments[key] = inst;
    }
  }
  if (inst.type === 'CEDEAR') { const r = nval(f, 'ratio'); if (r > 0) inst.ratio = r; }
  if (isDeposit(inst) && kind === 'BUY') {
    const tna = nval(f, 'd_tna'), days = Math.round(nval(f, 'd_days'));
    if (!(tna > 0) || !(days > 0)) throw new Error('Completá TNA y plazo en días');
    inst.deposit = { tna, days, start: val(f, 'date') || today() };
    inst.quoteCcy = val(f, 'ccy');
    if (inst0 && val(f, 'd_name').trim()) inst.name = val(f, 'd_name').trim();
  }
  if (inst.type === 'CRYPTO' && val(f, 'cg').trim()) inst.cgId = val(f, 'cg').trim().toLowerCase();
  if (!inst0 && val(f, 'name').trim() && inst.type !== 'GOLD') inst.name = val(f, 'name').trim();
  // al editar se pueden corregir los datos descriptivos del activo (valen para todas sus operaciones)
  if (inst0 && inst.type === 'GOLD') {
    const name = val(f, 'g_desc').trim();
    const gold = { weight: nval(f, 'g_weight'), unit: val(f, 'g_unit'), fineness: Number(val(f, 'g_fine')) };
    if (!name || !(gold.weight > 0)) throw new Error('Completá descripción y peso de la pieza');
    inst.name = name;
    inst.gold = gold;
  } else if (inst0 && !isDeposit(inst) && inst.type !== 'OPTION') {
    inst.name = val(f, 'name').trim() || undefined;
  }

  const mep = nval(f, 'fx_mep'), ccl = nval(f, 'fx_ccl');
  const tx = {
    id: existing?.id || uid(), pid, kind, key: inst.key, date: val(f, 'date') || today(),
    ccy: val(f, 'ccy'), fx: mep > 0 && ccl > 0 ? { mep, ccl } : null, note: val(f, 'note').trim(),
  };
  if (kind === 'INCOME') {
    tx.sub = val(f, 'sub');
    tx.amount = nval(f, 'amount');
    if (!(tx.amount > 0)) throw new Error('Falta el importe');
  } else {
    tx.qty = Math.abs(nval(f, 'qty'));
    tx.price = kind === 'EXPIRE' ? 0 : isDeposit(inst) && kind === 'BUY' ? 1 : nval(f, 'price');
    tx.fee = kind === 'EXPIRE' || inst.type === 'PF' ? 0 : nval(f, 'fee') || 0;
    if (kind !== 'EXPIRE' && inst.type !== 'PF' && !initial) {
      tx.feeMode = val(f, 'feemode');
      if (!tx.feeMode) throw new Error('Elegí qué comisión aplica a esta operación');
    }
    if (!(tx.qty > 0)) throw new Error('Falta la cantidad');
    if (initial && val(f, 'price').trim() === '') tx.price = null; // no se sabe a cuánto se compró
    if (kind !== 'EXPIRE' && tx.price !== null && !Number.isFinite(tx.price)) throw new Error('Falta el precio');
    if (kind === 'EXPIRE' && existing?.sub) tx.sub = existing.sub;
  }
  if (initial) { tx.initial = true; tx.fee = 0; }
  if (initial && existing?.auto) { tx.auto = true; if (tx.price === null && existing.avg) tx.avg = existing.avg; }
  const cid = val(f, 'cashId');
  if (kind !== 'EXPIRE' && !initial && cid) tx.cashId = cid;
  // no se puede vender lo que no está en la cartera (las opciones sí se lanzan en descubierto)
  if (kind === 'SELL' && inst.type !== 'OPTION') {
    const others = { ...s, txs: s.txs.filter((x) => x.id !== existing?.id) };
    const held = runLedger(others, { pids: new Set([pid]) }).positions.get(`${pid}|${inst.key}`)?.qty || 0;
    if (tx.qty > held + 1e-9) {
      if (created) delete s.instruments[created];
      const pf = s.portfolios.find((p) => p.id === pid);
      throw new Error(held > 0 ? `En ${pf?.name} tenés ${qty(held)} de ${label(inst)}: no podés vender ${qty(tx.qty)}` : `${label(inst)} no está en ${pf?.name}: no se puede vender`);
    }
  }
  if (existing) s.txs[s.txs.findIndex((x) => x.id === existing.id)] = tx;
  else s.txs.push(tx);
  // precio inicial: el de mercado si ya está descargado; si no, el de la operación
  const src = TYPES[inst.type].src;
  const live = src === 'ar' ? arQuote(inst.symbol)
    : src === 'us' && market.us?.[inst.symbol] ? { price: market.us[inst.symbol], ccy: 'USD' } : null;
  if (live && !inst.pinManual && !s.quotes.prices[inst.key]) {
    s.quotes.prices[inst.key] = { ...live, ccy: inst.quoteCcy || live.ccy, ts: market.ts, src: 'Data912' };
  } else if (!isDeposit(inst) && !s.quotes.prices[inst.key] && kind !== 'INCOME' && tx.price > 0) {
    const tccy = inst.type === 'GOLD' ? null : tx.ccy;
    if (tccy) s.quotes.prices[inst.key] = { price: tx.price, ccy: tccy, ts: new Date().toISOString(), src: 'manual' };
  }
  // oro: el precio es el de la onza, el mismo para todas las piezas; si ya está descargado, se usa ya
  if (inst.type === 'GOLD' && !s.quotes.prices[inst.key]) {
    const oz = Object.values(s.quotes.prices).find((q) => q.src === 'Gold-API');
    if (oz) s.quotes.prices[inst.key] = { ...oz };
  }
  // sin precio de mercado todavía (p. ej. primer activo de BYMA, o primera pieza de oro): traerlo ahora; reemplaza al de la operación
  const missing = src === 'ar' || src === 'us' ? !live : (src === 'gold' || src === 'crypto') && !s.quotes.prices[inst.key];
  if (missing && !inst.pinManual) setTimeout(() => refreshQuotes({ force: true }));
  toast(existing ? 'Operación actualizada' : 'Operación agregada');
}

// ── Instrumento ───────────────────────────────────────────────────────────
export function instForm(key) {
  const s = app.state;
  const inst = s.instruments[key];
  if (!inst) return;
  const txs = sortTxs(s.txs.filter((t) => t.key === key)).reverse();
  const est = inst.type === 'CEDEAR' ? estimateRatio(inst.symbol, market.ar, market.us, app.fx()) : null;
  const g = inst.gold || {};
  const rests = s.portfolios.map((p) => ({ p, ...leftover(s, p.id, key) })).filter((r) => r.tx);
  const body = `<div class="form">
    <label class="f">Nombre<input name="name" value="${esc(inst.name || '')}" placeholder="opcional"></label>
    <div class="f">Tipo<span class="ro">${esc(TYPES[inst.type].label)}</span></div>
    <div class="f">Clave<span class="ro">${esc(inst.key)}</span></div>
    ${inst.type === 'CEDEAR' ? `<label class="f">Ratio (CEDEARs por acción)<input class="n" name="ratio" value="${inst.ratio || ''}" placeholder="${CEDEAR_RATIOS[inst.symbol] ? fmtIn(CEDEAR_RATIOS[inst.symbol], 4) : ''}"><span class="hint">${CEDEAR_RATIOS[inst.symbol] ? `referencia ${ratioText(CEDEAR_RATIOS[inst.symbol])}` : 'sin referencia'}${est ? ` · mercado ≈ ${num(est, 1)}:1` : ''}</span></label>` : ''}
    ${inst.type === 'CRYPTO' ? `<label class="f">ID CoinGecko<input name="cg" value="${esc(inst.cgId || '')}" placeholder="${esc(cgId(inst))}"></label>` : ''}
    ${inst.type === 'GOLD' ? `<label class="f">Peso por pieza<input class="n" name="g_weight" value="${fmtIn(Number(g.weight), 4)}"></label>
      <label class="f">Unidad<select name="g_unit">${opt('g', 'gramos', g.unit)}${opt('oz', 'onzas troy', g.unit)}</select></label>
      <label class="f">Ley<input class="n" name="g_fine" value="${g.fineness ?? 0.999}"></label>
      <p class="small muted" style="align-self:end">${num(goldFineOz(inst), 4)} oz finas por pieza</p>` : ''}
    ${inst.type === 'OPTION' ? `<p class="s4 small muted">${inst.option.right === 'C' ? 'Call' : 'Put'} sobre ${esc(inst.option.underlying)}, strike ${num(Number(inst.option.strike))}, vence ${date(inst.option.expiry)}, ×${inst.option.multiplier}.</p>` : ''}
  </div>
  ${rests.map((r) => `<p class="note">En ${esc(r.p.name)} vendiste todo y quedó un resto de ${qty(r.qty)} por redondeo. Descartarlo no agrega ningún movimiento ni cambia el efectivo. <button type="button" data-rest="${r.tx.id}">Descartar resto</button></p>`).join('')}
  <h3>Operaciones (${txs.length})</h3>
  ${txs.length ? `<div class="tbl-wrap"><table><thead><tr><th>Fecha</th><th>Cartera</th><th>Tipo</th><th class="n">Cant.</th><th class="n">Precio / importe</th><th></th></tr></thead><tbody>
    ${txs.map((t) => `<tr><td>${date(t.date)}</td><td>${esc(s.portfolios.find((p) => p.id === t.pid)?.name || '')}</td><td>${t.kind === 'INCOME' ? FLOW_TYPES[t.sub] : kindLabel(t)}</td><td class="n">${t.kind === 'INCOME' ? '' : qty(t.qty)}</td><td class="n">${money(t.kind === 'INCOME' ? incomeAmount(t) : t.price, t.ccy)}</td><td style="width:1%"><button type="button" class="ghost" data-edit="${t.id}" title="Editar operación">✎</button></td></tr>`).join('')}
  </tbody></table></div>` : ''}`;
  const form = openModal({
    title: esc(label(inst)),
    body,
    wide: true,
    left: `<button type="button" data-x="buy">+ Operación</button> <button type="button" data-x="flow">+ Agendar cobro</button> ${txs.length ? '' : '<button type="button" class="danger" data-x="del">Borrar</button>'}`,
    onSave: (f) => {
      inst.name = val(f, 'name').trim();
      if (inst.type === 'CEDEAR') { const r = nval(f, 'ratio'); inst.ratio = r > 0 ? r : undefined; }
      if (inst.type === 'CRYPTO') inst.cgId = val(f, 'cg').trim().toLowerCase() || undefined;
      if (inst.type === 'GOLD') inst.gold = { weight: nval(f, 'g_weight'), unit: val(f, 'g_unit'), fineness: nval(f, 'g_fine') };
    },
  });
  form.querySelector('[data-x="buy"]').addEventListener('click', () => txForm(null, { key }));
  form.querySelector('[data-x="flow"]').addEventListener('click', () => flowForm(null, key));
  form.querySelectorAll('[data-rest]').forEach((b) => b.addEventListener('click', () => {
    s.txs.find((t) => t.id === b.dataset.rest).closes = true;
    document.getElementById('modal').close(); app.commit();
    toast('Resto descartado. Para recuperarlo, editá y guardá esa venta en Operaciones', 6000);
  }));
  form.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => txForm(s.txs.find((t) => t.id === b.dataset.edit))));
  form.querySelector('[data-x="del"]')?.addEventListener('click', () => {
    delete s.instruments[key]; delete s.quotes.prices[key];
    s.flows = s.flows.filter((x) => x.key !== key);
    document.getElementById('modal').close(); app.commit();
  });
}

// ── Cartera ───────────────────────────────────────────────────────────────
export function pfForm(existing) {
  const s = app.state;
  const p = existing || { country: 'AR', usd: 'MEP', kind: 'broker', fees: { ...FEE_PRESETS.AR } };
  const f0 = p.fees || {};
  const eff = existing ? effectiveFeePct(s.txs.filter((t) => t.pid === p.id), s.instruments, unitFactor) : null;
  let picked = new Set(existing ? pfCcys(s, existing) : defaultPfCcys(p.kind, p.country));
  const body = `<div class="form">
    <label class="f s2">Nombre<input name="name" value="${esc(p.name || '')}" placeholder="Balanz, IOL, Interactive Brokers, Galicia, Binance…" required></label>
    <label class="f">Tipo<select name="kind">${Object.entries(PORTFOLIO_KINDS).map(([k, l]) => opt(k, l, p.kind)).join('')}</select></label>
    <label class="f">Plaza<select name="country">${opt('AR', 'Argentina', p.country)}${opt('EXT', 'Exterior', p.country)}</select></label>
    <fieldset><legend>Cuentas y monedas ${info('Elegí en qué monedas opera esta cartera. Cada moneda es una cuenta de efectivo (empieza en 0): las compras la descuentan y las ventas y cobros la suman. Las operaciones sólo ofrecen estas monedas. Cripto habilita cargar criptomonedas (BTC, ETH, USDT…) en esta cartera.')}</legend>
      <div class="s4 toolbar" id="pfccys"></div>
    </fieldset>
    <fieldset><legend>Comisiones por operación ${info('Cargá sólo las que cobra tu broker; el resto dejalo en 0. Si hay más de una forma cargada (%, por unidad, fijo), al cargar cada operación elegís cuál aplica.')}</legend>
      <label class="f"><span>Comisión % ${info('Porcentaje sobre el monto de la operación. Ej.: 0,5% de una compra de $100.000 = $500.')}</span><input class="n" name="pct" value="${f0.pct ?? 0}" inputmode="decimal"></label>
      <label class="f"><span>Mínimo por orden ${info('Lo menos que cobra el broker por operación. Si la comisión calculada da menos, se cobra este mínimo. Ej.: 0,65 por acción × 1 acción = 0,65; con mínimo 1 se cobra 1.')}</span><input class="n" name="min" value="${f0.min ?? 0}" inputmode="decimal"></label>
      <label class="f"><span>Por unidad / contrato ${info('Importe por cada acción o contrato operado. Es lo habitual en opciones: ej. US$ 0,65 por contrato.')}</span><input class="n" name="perUnit" value="${f0.perUnit ?? 0}" inputmode="decimal"></label>
      <label class="f"><span>Fijo por orden ${info('Importe fijo por cada operación, sin importar el monto. Ej.: US$ 5 por orden.')}</span><input class="n" name="fixed" value="${f0.fixed ?? 0}" inputmode="decimal"></label>
      <label class="f" data-ar><span>Derechos % ${info('Derechos de mercado: lo que cobra el mercado (BYMA) sobre el monto de la operación. Sólo en Argentina; se suma a la comisión que se elija.')}</span><input class="n" name="marketPct" value="${f0.marketPct ?? 0}" inputmode="decimal"></label>
      <label class="f" data-ar><span>IVA % ${info('IVA sobre la comisión y los derechos de mercado. Sólo en Argentina.')}</span><input class="n" name="ivaPct" value="${f0.ivaPct ?? 0}" inputmode="decimal"></label>
      <div class="s4 toolbar presets"><span class="small muted">Valores típicos:</span><button type="button" data-preset="AR">Argentina</button><button type="button" data-preset="EXT">Exterior</button><button type="button" data-preset="NONE">Sin comisión</button></div>
      ${eff ? `<p class="s4 small">Según tus operaciones, esta cartera cobró en promedio <b>${num(eff.pct, 3)}%</b> (${eff.n} operaciones). <button type="button" data-useeff="${eff.pct}">Usar como comisión %</button></p>` : ''}
    </fieldset>
  </div>`;
  const form = openModal({
    title: existing ? 'Editar cartera' : 'Nueva cartera',
    body,
    left: existing ? '<button type="button" class="danger" data-x="del">Borrar cartera</button>' : '',
    onSave: (f) => {
      const name = val(f, 'name').trim();
      if (!name) throw new Error('Poné un nombre');
      const fees = Object.fromEntries(['pct', 'min', 'perUnit', 'fixed', 'marketPct', 'ivaPct'].map((k) => [k, nval(f, k) || 0]));
      const ext = val(f, 'country') === 'EXT';
      if (ext) { fees.marketPct = 0; fees.ivaPct = 0; } // sólo aplican en Argentina
      const choices = pfCcyChoices({ kind: val(f, 'kind'), country: val(f, 'country') });
      const ccys = PF_CCYS.filter((k) => picked.has(k) && choices.includes(k));
      if (!ccys.length) throw new Error('Elegí al menos una moneda');
      // dólar para valuar lo que cotiza en USD: afuera cable (CCL); en Argentina el que se eligió, o MEP si están ambos o ninguno
      const usds = ccys.filter((k) => k === 'MEP' || k === 'CCL');
      const sameAr = existing?.country === 'AR';
      const changed = !sameAr || pfCcys(s, existing).join() !== ccys.join();
      const usd = ext ? 'CCL' : changed && usds.length === 1 ? usds[0] : sameAr ? existing.usd : 'MEP';
      const data = { name, kind: val(f, 'kind'), country: val(f, 'country'), usd, fees, ccys };
      const pid = existing?.id || uid();
      // cuentas de efectivo: una por moneda elegida; las que se quitan sólo si no tienen saldo ni movimientos
      const fiat = ccys.filter((k) => k !== 'CRYPTO');
      const drop = s.cash.filter((c) => c.pid === pid && !fiat.includes(c.ccy));
      const used = drop.find((c) => cashBalance(s, c) !== 0 || s.cashMoves.some((m) => m.cashId === c.id) || s.txs.some((t) => t.cashId === c.id));
      if (used) throw new Error(`La cuenta "${used.label || CCY_LABEL[used.ccy]}" tiene saldo o movimientos: no se puede quitar ${CCY_LABEL[used.ccy]}`);
      s.cash = s.cash.filter((c) => !drop.includes(c));
      for (const k of fiat) {
        if (!s.cash.some((c) => c.pid === pid && c.ccy === k)) s.cash.push({ id: uid(), pid, label: pfCcyName(data, k), ccy: k, amount: 0, date: today() });
      }
      if (existing) Object.assign(existing, data);
      else { s.portfolios.push({ id: pid, ...data, ci: Math.max(-1, ...s.portfolios.map((x, k) => x.ci ?? k)) + 1 }); }
      toast(existing ? 'Cartera actualizada' : 'Cartera creada');
    },
  });
  const setFees = (fees) => Object.entries(fees).forEach(([k, v]) => { const el = form.querySelector(`[name="${k}"]`); if (el) el.value = v; });
  form.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => setFees(FEE_PRESETS[b.dataset.preset])));
  form.querySelector('[data-useeff]')?.addEventListener('click', (e) => setFees({ pct: num(Number(e.target.dataset.useeff), 3).replace(',', '.'), marketPct: 0, ivaPct: 0, min: 0, fixed: 0 }));
  const arOnly = () => form.querySelectorAll('[data-ar]').forEach((el) => { el.style.display = val(form, 'country') === 'EXT' ? 'none' : ''; });
  // monedas: casillas según tipo y plaza; al crear se sugieren las habituales
  const renderCcys = () => {
    const shape = { kind: val(form, 'kind'), country: val(form, 'country') };
    $(form, '#pfccys').innerHTML = pfCcyChoices(shape).map((k) => `<label class="chk"><input type="checkbox" data-ccy="${k}" ${picked.has(k) ? 'checked' : ''}> ${pfCcyName(shape, k)}</label>`).join('')
      + (shape.kind === 'wallet' || shape.kind === 'custody' ? '<span class="small muted">elegí las que vas a usar</span>' : '');
  };
  $(form, '#pfccys').addEventListener('change', (e) => { const k = e.target.dataset.ccy; if (k) e.target.checked ? picked.add(k) : picked.delete(k); });
  const reshape = () => { if (!existing) picked = new Set(defaultPfCcys(val(form, 'kind'), val(form, 'country'))); renderCcys(); };
  form.querySelector('[name="kind"]').addEventListener('change', reshape);
  form.querySelector('[name="country"]').addEventListener('change', (e) => {
    if (!existing) setFees(FEE_PRESETS[e.target.value]);
    arOnly(); reshape();
  });
  arOnly(); renderCcys();
  form.querySelector('[data-x="del"]')?.addEventListener('click', async () => {
    const n = s.txs.filter((t) => t.pid === existing.id).length + s.cash.filter((c) => c.pid === existing.id).length;
    if (!await confirmDialog({ title: 'Borrar cartera', message: `¿Borrar "${existing.name}"${n ? ` y sus ${n} operaciones/saldos` : ''}? No se puede deshacer.` })) return;
    s.portfolios = s.portfolios.filter((x) => x.id !== existing.id);
    s.txs = s.txs.filter((t) => t.pid !== existing.id);
    const gone = new Set(s.cash.filter((c) => c.pid === existing.id).map((c) => c.id));
    s.cashMoves = s.cashMoves.filter((m) => !gone.has(m.cashId));
    s.cash = s.cash.filter((c) => c.pid !== existing.id);
    s.selection = s.selection.filter((x) => x !== existing.id);
    document.getElementById('modal').close(); app.commit();
  });
}

// ── Efectivo ──────────────────────────────────────────────────────────────
export function cashForm(existing) {
  const s = app.state;
  const c = existing || { pid: defaultPid(), ccy: 'ARS', date: today() };
  const moves = existing ? s.cashMoves.filter((m) => m.cashId === existing.id).length : 0;
  openModal({
    title: existing ? 'Editar saldo' : 'Agregar saldo',
    body: `<div class="form">
      <label class="f s2">Cartera / entidad<select name="pid">${pfOptions(c.pid)}</select></label>
      <label class="f s2">Cuenta<input name="label" value="${esc(c.label || '')}" placeholder="Caja de ahorro USD, saldo disponible, billetera…"></label>
      <label class="f">Moneda<select name="ccy">${cashCcyOptions(c.ccy)}</select></label>
      <label class="f">${moves ? 'Saldo inicial' : 'Saldo'}<input class="n" name="amount" value="${fmtIn(c.amount)}" inputmode="decimal" required>${moves ? `<span class="hint">más ${moves} movimiento${moves > 1 ? 's' : ''}: saldo actual ${money(cashBalance(s, c), c.ccy)}</span>` : ''}</label>
      <label class="f">Al día<input type="date" name="date" value="${c.date || today()}"></label>
      <p class="small muted s4">Dólares en un banco o broker argentino: USD MEP. Dólares afuera (broker del exterior, cuenta en EE.UU.) o stablecoins: USD CCL. Dólares físicos (caja fuerte, colchón): USD billete. Euros: EUR.</p>
    </div>`,
    onSave: (f) => {
      const amount = nval(f, 'amount');
      if (!Number.isFinite(amount)) throw new Error('Falta el saldo');
      const data = { pid: val(f, 'pid'), label: val(f, 'label').trim(), ccy: val(f, 'ccy'), amount, date: val(f, 'date') || today() };
      if (existing) Object.assign(existing, data);
      else s.cash.push({ id: uid(), ...data });
      addPfCcy(data.pid, data.ccy);
    },
  });
}

// Ingreso o egreso de una cuenta de efectivo (salario, transferencia, gasto…)
export function cashMoveForm(existing, preset = {}) {
  const s = app.state;
  const acc0 = existing ? s.cash.find((c) => c.id === existing.cashId) : s.cash.find((c) => c.id === preset.cashId);
  const m = existing || { kind: 'IN', sub: 'SALARY', date: preset.date || today() };
  const pid0 = acc0?.pid || preset.pid || defaultPid();
  const accOptions = (pid, sel) => s.cash.filter((c) => c.pid === pid)
    .map((c) => opt(c.id, `${c.label || 'Saldo'} · ${CCY_LABEL[c.ccy]}`, sel)).join('') + opt('__new', '+ Cuenta nueva', sel);
  const firstAcc = (pid) => s.cash.find((c) => c.pid === pid)?.id || '__new';
  const body = `<div class="form">
    <label class="f s2">Cartera / entidad<select name="pid" ${existing ? 'disabled' : ''}>${pfOptions(pid0)}</select></label>
    <label class="f s2">Cuenta<select name="cashId" ${existing ? 'disabled' : ''}>${accOptions(pid0, acc0?.id || firstAcc(pid0))}</select></label>
    <label class="f s2" data-new>Nombre de la cuenta<input name="label" placeholder="Caja de ahorro, efectivo en pesos, USDT…"></label>
    <label class="f s2" data-new>Moneda<select name="ccy">${cashCcyOptions('ARS')}</select></label>
    <label class="f">Movimiento<select name="kind">${Object.entries(CASH_MOVE_KINDS).map(([k, l]) => opt(k, l, m.kind)).join('')}</select></label>
    <label class="f">Concepto<select name="sub">${Object.entries(CASH_CONCEPTS).map(([k, l]) => opt(k, l, m.sub)).join('')}</select></label>
    <label class="f">Fecha<input type="date" name="date" value="${m.date}"></label>
    <label class="f">Importe<input class="n" name="amount" value="${fmtIn(m.amount)}" inputmode="decimal" required><span class="hint" id="cmccy"></span></label>
    <label class="f s4">Nota<input name="note" value="${esc(m.note || '')}"></label>
  </div>`;
  const form = openModal({
    title: existing ? 'Editar movimiento de efectivo' : 'Movimiento de efectivo',
    body,
    left: existing ? '<button type="button" class="danger" data-x="del">Borrar</button>' : '',
    onSave: (f) => {
      const amount = Math.abs(nval(f, 'amount'));
      if (!(amount > 0)) throw new Error('Falta el importe');
      let cashId = existing?.cashId || val(f, 'cashId');
      if (cashId === '__new') {
        const pid = val(f, 'pid');
        if (!pid) throw new Error('Primero creá una cartera');
        const acc = { id: uid(), pid, label: val(f, 'label').trim(), ccy: val(f, 'ccy'), amount: 0, date: val(f, 'date') || today() };
        s.cash.push(acc);
        addPfCcy(pid, acc.ccy);
        cashId = acc.id;
      }
      const data = { cashId, kind: val(f, 'kind'), sub: val(f, 'sub'), date: val(f, 'date') || today(), amount, note: val(f, 'note').trim() };
      if (existing) Object.assign(existing, data);
      else s.cashMoves.push({ id: uid(), ...data });
      toast(existing ? 'Movimiento actualizado' : 'Movimiento agregado (pestaña Efectivo)');
    },
  });
  const sync = () => {
    const id = existing?.cashId || val(form, 'cashId');
    form.querySelectorAll('[data-new]').forEach((el) => { el.style.display = id === '__new' ? '' : 'none'; });
    const acc = s.cash.find((c) => c.id === id);
    $(form, '#cmccy').textContent = CCY_LABEL[acc ? acc.ccy : val(form, 'ccy')];
  };
  form.addEventListener('change', (e) => {
    if (e.target.name === 'pid') $(form, '[name="cashId"]').innerHTML = accOptions(val(form, 'pid'), firstAcc(val(form, 'pid')));
    if (e.target.name === 'kind') $(form, '[name="sub"]').value = val(form, 'kind') === 'IN' ? 'SALARY' : 'EXPENSE';
    sync();
  });
  form.querySelector('[data-x="del"]')?.addEventListener('click', async () => {
    if (!await confirmDialog({ title: 'Borrar movimiento', message: '¿Borrar este movimiento de efectivo?' })) return;
    s.cashMoves = s.cashMoves.filter((x) => x.id !== existing.id);
    document.getElementById('modal').close(); app.commit();
  });
  sync();
}

// ── Cobros ────────────────────────────────────────────────────────────────
export function flowForm(existing, key0) {
  const s = app.state;
  const fl = existing || { key: key0, date: today(), type: 'DIV', ccy: 'MEP' };
  const insts = Object.values(s.instruments).filter((i) => i.type !== 'OPTION');
  const body = `<div class="form" id="flf">
    <label class="f s2">Activo<select name="key">${insts.map((i) => opt(i.key, `${label(i)} · ${TYPES[i.type].label}`, fl.key)).join('')}</select></label>
    <label class="f">Tipo<select name="type">${Object.entries(FLOW_TYPES).filter(([k]) => k !== 'FEE').map(([k, l]) => opt(k, l, fl.type)).join('')}</select></label>
    <label class="f">Fecha<input type="date" name="date" value="${fl.date}"></label>
    <label class="f"><span id="pulbl">Monto por unidad</span><input class="n" name="perUnit" value="${fmtIn(Number(fl.perUnit), 6)}" inputmode="decimal" required><span class="hint" id="puhint"></span></label>
    <label class="f">Moneda<select name="ccy">${ccyOptions(fl.ccy)}</select></label>
    <label class="chk small s2" id="pershare" style="align-self:center"><input type="checkbox" name="perShare" ${fl.perShare ? 'checked' : ''}> El monto es por acción subyacente (se divide por el ratio)</label>
    ${existing ? '' : `<fieldset><legend>Repetir (cupones, dividendos trimestrales)</legend>
      <label class="f">Cantidad de pagos<input class="n" name="rep" value="1" inputmode="numeric"></label>
      <label class="f">Cada (meses)<input class="n" name="every" value="6" inputmode="numeric"></label>
      <p class="small muted s2" style="align-self:end">Para una ON con cupón semestral por 3 años: 6 pagos cada 6 meses.</p></fieldset>`}
    <label class="f s4">Nota<input name="note" value="${esc(fl.note || '')}"></label>
  </div>`;
  const form = openModal({
    title: existing ? 'Editar cobro' : 'Agendar cobro',
    body,
    onSave: (f) => {
      const base = { key: val(f, 'key'), type: val(f, 'type'), perUnit: nval(f, 'perUnit'), ccy: val(f, 'ccy'), perShare: $(f, '[name="perShare"]').checked, note: val(f, 'note').trim() };
      if (!(base.perUnit > 0)) throw new Error('Falta el monto');
      if (!base.key) throw new Error('Elegí un activo');
      if (existing) { Object.assign(existing, base, { date: val(f, 'date') }); return; }
      const rep = Math.max(1, Math.min(120, parseInt(val(f, 'rep'), 10) || 1));
      const every = Math.max(1, parseInt(val(f, 'every'), 10) || 6);
      const d0 = val(f, 'date');
      for (let i = 0; i < rep; i++) s.flows.push({ id: uid(), ...base, date: addMonths(d0, i * every), status: 'pending' });
      toast(rep > 1 ? `${rep} cobros agendados` : 'Cobro agendado');
    },
  });
  const upd = () => {
    const inst = s.instruments[val(form, 'key')];
    if (!inst) return;
    const b = TYPES[inst.type].basis === 100;
    $(form, '#pulbl').textContent = b ? 'Monto cada 100 VN' : 'Monto por unidad';
    $(form, '#puhint').textContent = b ? 'ej. cupón 4,5 = US$ 4,50 cada 100 nominales' : val(form, 'type') === 'MATURITY' ? 'precio de rescate' : '';
    $(form, '#pershare').style.display = inst.type === 'CEDEAR' ? '' : 'none';
  };
  form.addEventListener('change', upd);
  upd();
}

function addMonths(d, n) {
  const [y, m, dd] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(dd, last));
  return t.toISOString().slice(0, 10);
}

export function receiveForm(flowId) {
  const s = app.state;
  const f = expandFlows(s, visiblePids(s)).find((x) => x.flow.id === flowId);
  if (!f) return;
  const isMat = f.flow.type === 'MATURITY';
  const body = `<p class="small muted" style="margin-bottom:10px">${esc(label(f.inst))} · ${FLOW_TYPES[f.flow.type]} del ${date(f.flow.date)}. Corregí el importe si lo cobrado fue distinto (retenciones, redondeos).</p>
    <div class="form">
      <label class="f">Fecha de cobro<input type="date" name="date" value="${f.flow.date}"></label>
      <div class="s3"></div>
      ${f.parts.map((p, i) => `<label class="f s2">${esc(s.portfolios.find((x) => x.id === p.pid)?.name || '')} · ${qty(p.qty)}<input class="n" name="amt${i}" value="${fmtIn(p.amount)}" inputmode="decimal"><span class="hint">${CCY_LABEL[f.flow.ccy]}${isMat ? ' · cierra la posición' : ''}</span></label>`).join('')}
    </div>`;
  openModal({
    title: 'Registrar cobro',
    body,
    saveLabel: 'Registrar',
    onSave: (form) => {
      const d = val(form, 'date');
      const fxr = fxFor(d).fx || (app.fx() ? { mep: app.fx().mep, ccl: app.fx().ccl } : null);
      const ids = [];
      f.parts.forEach((p, i) => {
        const amount = nval(form, 'amt' + i);
        if (!(amount > 0)) return;
        const id = uid();
        ids.push(id);
        if (isMat) {
          const price = amount / (p.qty * unitFactor(f.inst));
          s.txs.push({ id, pid: p.pid, kind: 'SELL', key: f.inst.key, date: d, qty: p.qty, price, fee: 0, ccy: f.flow.ccy, fx: fxr, note: 'Vencimiento', cashId: cashAccountFor(s, p.pid, f.flow.ccy, d) });
        } else {
          s.txs.push({ id, pid: p.pid, kind: 'INCOME', sub: f.flow.type === 'OTHER' ? 'OTHER' : f.flow.type, key: f.inst.key, date: d, amount, ccy: f.flow.ccy, fx: fxr, note: '', cashId: cashAccountFor(s, p.pid, f.flow.ccy, d) });
        }
      });
      f.flow.status = 'received';
      f.flow.txIds = ids;
      toast('Cobro registrado en Operaciones');
    },
  });
}

// ── Precios al 31/12 ──────────────────────────────────────────────────────
export function yearEndForm(year) {
  const s = app.state;
  const end = `${year}-12-31`;
  const cur = { fx: app.fx(), prices: s.quotes.prices };
  const basis = yearEndBasis(s, year, cur);
  const man = s.yearEnd[year] || {};
  const hist = fxAt(end, s.settings.fxSide);
  const fx = man.fx || hist || basis.fx || {};
  const { positions } = runLedger(s, { pids: visiblePids(s), to: end, fxFallback: cur.fx });
  const keys = [...new Set([...positions.values()].filter((p) => Math.abs(p.qty) > 1e-9).map((p) => p.key))];
  const body = `<p class="small muted" style="margin-bottom:10px">Valores para valuar la tenencia al 31/12/${year}. Se completan con la foto guardada más cercana${hist ? ' y el TC histórico' : ''}; corregí lo que haga falta.</p>
    <div class="form">
      <label class="f">MEP al 31/12<input class="n" name="mep" value="${fmtIn(fx.mep)}"></label>
      <label class="f">CCL al 31/12<input class="n" name="ccl" value="${fmtIn(fx.ccl)}"></label>
      <div class="s2" style="align-self:end"><button type="button" data-x="hist">Traer TC histórico</button></div>
    </div>
    <h3>Precios</h3>
    <div class="tbl-wrap"><table><thead><tr><th>Activo</th><th class="n">Precio al 31/12</th><th>Moneda</th></tr></thead><tbody>
      ${keys.map((k, i) => {
        const inst = s.instruments[k];
        const q = basis.prices[k];
        return `<tr><td><b>${esc(label(inst))}</b> <span class="small faint">${TYPES[inst.type].label}</span><input type="hidden" name="k${i}" value="${esc(k)}"></td>
          <td class="n"><input class="n" name="p${i}" value="${q ? fmtIn(q.price, 4) : ''}" style="width:140px"></td>
          <td><select name="c${i}" style="width:auto">${['ARS', 'USD', 'MEP', 'CCL'].map((c) => opt(c, c === 'USD' ? 'USD (de la cartera)' : CCY_LABEL[c], q?.ccy || TYPES[inst.type].quote)).join('')}</select></td></tr>`;
      }).join('')}
    </tbody></table></div>`;
  const form = openModal({
    title: `Precios y TC al 31/12/${year}`,
    body,
    wide: true,
    onSave: (f) => {
      const prices = {};
      keys.forEach((k, i) => {
        const p = nval(f, 'p' + i);
        if (p > 0) prices[k] = { price: p, ccy: val(f, 'c' + i) };
      });
      const mep = nval(f, 'mep'), ccl = nval(f, 'ccl');
      s.yearEnd[year] = { fx: mep > 0 && ccl > 0 ? { mep, ccl } : null, prices };
      toast('Valores al 31/12 guardados');
    },
  });
  form.querySelector('[data-x="hist"]').addEventListener('click', async () => {
    try {
      await ensureFxHistory();
      const h = fxAt(end, s.settings.fxSide);
      if (h) { form.querySelector('[name="mep"]').value = fmtIn(h.mep); form.querySelector('[name="ccl"]').value = fmtIn(h.ccl); }
      else toast('No hay TC para esa fecha');
    } catch (e) { toast('No se pudo traer: ' + e.message); }
  });
}

// ── PIN ───────────────────────────────────────────────────────────────────
// mode: 'set' (configurar), 'change' (cambiar), 'remove' (quitar)
export function pinForm(mode) {
  const titles = { set: 'Configurar PIN', change: 'Cambiar PIN', remove: 'Quitar PIN' };
  const pinIn = (name, label, ac) => `<label class="f s2">${label}<input type="password" name="${name}" inputmode="numeric" autocomplete="${ac}"></label>`;
  const body = `<div class="form">
    ${mode !== 'set' ? pinIn('cur', 'PIN actual', 'current-password') : ''}
    ${mode !== 'remove' ? pinIn('pin1', mode === 'change' ? 'PIN nuevo' : 'PIN', 'new-password') + pinIn('pin2', 'Repetir PIN', 'new-password') : ''}
    <p class="small muted s4">${mode === 'remove'
      ? 'Los datos vuelven a guardarse sin cifrar: cualquiera que abra la página en este navegador los va a ver.'
      : 'Mínimo 4 caracteres; puede tener números y letras (más largo = más seguro). <b>Si lo olvidás, los datos no se pueden recuperar</b>: bajá un respaldo desde Datos locales y guardalo en un lugar seguro.'}</p>
    <p class="small neg s4" id="pinerr"></p>
  </div>`;
  const form = openModal({
    title: titles[mode],
    body,
    saveLabel: mode === 'remove' ? 'Quitar PIN' : 'Guardar',
    onSave: (f) => {
      const err = (m) => { f.querySelector('#pinerr').textContent = m; return false; };
      const p1 = f.pin1?.value || '', p2 = f.pin2?.value || '';
      if (mode !== 'remove') {
        if (p1.length < 4) return err('El PIN tiene que tener al menos 4 caracteres.');
        if (p1 !== p2) return err('Los dos PIN no coinciden.');
      }
      const btn = f.querySelector('button[type="submit"]');
      btn.disabled = true;
      (async () => {
        try {
          if (mode !== 'set') await checkPin(f.cur.value);
          if (mode === 'remove') await removePin(app.state);
          else await setPin(app.state, p1);
          document.getElementById('modal').close();
          app.render();
          toast(mode === 'remove' ? 'PIN quitado: los datos ya no están cifrados' : 'PIN guardado: tus datos están cifrados');
        } catch (e) {
          btn.disabled = false;
          err(e.message === 'PIN incorrecto' ? 'El PIN actual no es correcto.' : e.message);
        }
      })();
      return false;
    },
  });
  form.querySelector('input')?.focus();
}
