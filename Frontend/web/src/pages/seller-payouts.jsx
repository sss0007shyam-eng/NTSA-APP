// Seller payouts: what every seller earns on each product, every deduction on
// the way (GST, commission, GST on commission, delivery, fees, TCS/TDS), and
// paying them. All charges are the admin's to set at three levels -- the
// whole store, one seller, one product -- each overriding the one above it.
//
// breakdown() here is a copy of Backend/src/lib/payout.js, used only for the
// live preview while the admin types. What is saved and paid is always worked
// out by the backend.
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Search, Pencil, IndianRupee, Wallet, Clock, Truck, CheckCircle2, Landmark, Info, ExternalLink, Undo2, Zap } from 'lucide-react';
import { api, money } from '../api';
import { Button, Field, Badge, Empty, Modal, Stat, ProductImage } from '../ui';

// Every charge the admin can set, in the order a seller reads them.
const CHARGES = [
  { key: 'commissionPercent', label: 'NTSA commission', unit: '%', hint: 'Of the selling price' },
  { key: 'gstPercent', label: 'Product GST', unit: '%', hint: 'Inside the selling price; NTSA files it' },
  { key: 'commissionGstPercent', label: 'GST on commission', unit: '%', hint: 'Charged on the commission' },
  { key: 'deliveryPaise', label: 'Delivery charge', unit: '₹', hint: 'Per piece sold' },
  { key: 'fixedFeePaise', label: 'Fixed / platform fee', unit: '₹', hint: 'Per piece sold' },
  { key: 'tcsPercent', label: 'TCS', unit: '%', hint: 'On the price before GST' },
  { key: 'tdsPercent', label: 'TDS', unit: '%', hint: 'On the price before GST' },
];
const STORE_CHARGES = CHARGES.filter(c => c.key !== 'commissionPercent');
const DEFAULTS = { commissionPercent: 10, gstPercent: 18, commissionGstPercent: 18, deliveryPaise: 0, fixedFeePaise: 0, tcsPercent: 0, tdsPercent: 0 };
const SOURCE_LABEL = { DEFAULT: 'Default', STORE: 'Store', SELLER: 'Seller', PRODUCT: 'This product' };
const STATE = {
  DUE: { label: 'Due now', tone: 'green' },
  RETURN_WINDOW: { label: 'Return window', tone: 'amber' },
  RETURN_OPEN: { label: 'Return requested', tone: 'red' },
  ON_THE_WAY: { label: 'On the way', tone: '' },
  PAID: { label: 'Paid', tone: 'blue' },
  RETURNED: { label: 'Returned', tone: 'grey' },
  CANCELLED: { label: 'Cancelled', tone: 'grey' },
};

export function breakdown(unitPaise, quantity, terms) {
  const t = { ...DEFAULTS, ...terms };
  const grossPaise = unitPaise * quantity;
  const gstPaise = Math.round(grossPaise * t.gstPercent / (100 + t.gstPercent));
  const taxablePaise = grossPaise - gstPaise;
  const commissionPaise = Math.round(grossPaise * t.commissionPercent / 100);
  const commissionGstPaise = Math.round(commissionPaise * t.commissionGstPercent / 100);
  const deliveryPaise = Math.round(t.deliveryPaise) * quantity;
  const fixedFeePaise = Math.round(t.fixedFeePaise) * quantity;
  const tcsPaise = Math.round(taxablePaise * t.tcsPercent / 100);
  const tdsPaise = Math.round(taxablePaise * t.tdsPercent / 100);
  const deductionsPaise = gstPaise + commissionPaise + commissionGstPaise + deliveryPaise + fixedFeePaise + tcsPaise + tdsPaise;
  return { grossPaise, gstPaise, taxablePaise, commissionPaise, commissionGstPaise, deliveryPaise, fixedFeePaise, tcsPaise, tdsPaise, deductionsPaise, payoutPaise: grossPaise - deductionsPaise };
}
const pct = v => `${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
const showCharge = (c, v) => c.unit === '%' ? pct(v) : money(v);
const share = (part, whole) => whole > 0 ? Math.round(part / whole * 100) : 0;
const shortId = id => `#${id.slice(0, 10).toUpperCase()}`;

// The receipt: selling price down to what the seller gets, line by line.
function Breakdown({ b, terms, perPiece }) {
  const rows = [
    ['Product GST', terms.gstPercent, b.gstPaise, '%'],
    ['NTSA commission', terms.commissionPercent, b.commissionPaise, '%'],
    ['GST on commission', terms.commissionGstPercent, b.commissionGstPaise, '%'],
    ['Delivery charge', null, b.deliveryPaise],
    ['Fixed / platform fee', null, b.fixedFeePaise],
    ['TCS', terms.tcsPercent, b.tcsPaise, '%'],
    ['TDS', terms.tdsPercent, b.tdsPaise, '%'],
  ].filter(([, , amount]) => amount !== 0);
  return <div className="payout-receipt">
    <div className="settle-row"><span>Selling price{perPiece ? ' (1 piece)' : ''}</span><strong>{money(b.grossPaise)}</strong></div>
    {rows.map(([label, rate, amount, unit]) => <div className="settle-row" key={label}><span>{label}{rate != null && unit ? ` (${pct(rate)})` : ''}</span><span className="danger-text">− {money(amount)}</span></div>)}
    <div className={`settle-row payout-total${b.payoutPaise < 0 ? ' negative' : ''}`}><strong>Seller gets</strong><strong>{money(b.payoutPaise)}</strong></div>
    <p className="muted payout-foot">{b.payoutPaise < 0 ? 'The charges are more than the price. The seller would owe money on every sale; lower a charge.' : `${share(b.payoutPaise, b.grossPaise)}% of the price goes to the seller · NTSA keeps ${money(b.deductionsPaise - b.gstPaise)} + ${money(b.gstPaise)} GST`}</p>
  </div>;
}

// Inputs for a set of charges. Blank means "inherit": the placeholder shows
// what the level above would give, so the admin sees what blank means.
function ChargeInputs({ charges, values, inherited, onChange }) {
  return <div className="payout-charge-grid">{charges.map(c => <Field key={c.key} label={`${c.label} (${c.unit})`}>
    <input type="number" min="0" step="0.01" max={c.unit === '%' ? 100 : undefined} inputMode="decimal"
      value={values[c.key] ?? ''} placeholder={inherited ? `${c.unit === '₹' ? (inherited[c.key] / 100).toFixed(2) : inherited[c.key]} (inherited)` : ''}
      onChange={e => onChange({ ...values, [c.key]: e.target.value })}/>
    <small className="muted">{c.hint}</small>
  </Field>)}</div>;
}
// Text boxes -> the API's shape: blanks dropped, rupees turned into paise.
function toTerms(values, charges) {
  const out = {};
  for (const c of charges) {
    const raw = values[c.key];
    if (raw === '' || raw == null) continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${c.label}: enter a number of 0 or more`);
    if (c.unit === '%' && n > 100) throw new Error(`${c.label} can't be more than 100%`);
    out[c.key] = c.unit === '₹' ? Math.round(n * 100) : Math.round(n * 100) / 100;
  }
  return out;
}
const fromTerms = (terms, charges) => Object.fromEntries(charges.filter(c => terms?.[c.key] != null).map(c => [c.key, c.unit === '₹' ? String(terms[c.key] / 100) : String(terms[c.key])]));

export function SellerPayoutsPage({ openSellerDashboard, onError, onToast }) {
  const [overview, setOverview] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [view, setView] = useState(null);
  const [tab, setTab] = useState('products');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState(null);

  const loadOverview = () => api('/admin/payouts').then(setOverview).catch(e => onError(e.message));
  const loadSeller = id => api(`/admin/payouts/sellers/${id}`).then(setView).catch(e => onError(e.message));
  useEffect(() => { loadOverview(); }, []);
  useEffect(() => { setView(null); if (openId) loadSeller(openId); }, [openId]);
  async function run(fn, message) {
    if (busy) return false;
    setBusy(true); onError('');
    try { const r = await fn(); if (message) onToast(typeof message === 'function' ? message(r) : message); loadOverview(); return true; }
    catch (e) { onError(e.message); return false; }
    finally { setBusy(false); }
  }

  if (!overview) return <section className="panel"><Empty text="Loading seller payouts…"/></section>;
  const all = overview.sellers.reduce((t, s) => ({ due: t.due + s.totals.DUE, paid: t.paid + s.totals.PAID, window: t.window + s.totals.RETURN_WINDOW + s.totals.RETURN_OPEN, way: t.way + s.totals.ON_THE_WAY }), { due: 0, paid: 0, window: 0, way: 0 });
  const storeValues = overview.resolved;

  return <>
    {!overview.routeEnabled && <div className="payout-note"><Info size={18}/><div><strong>Razorpay split payments are off.</strong> Pay sellers by bank transfer or UPI and record the UTR here. Once the client's Razorpay account has <em>Route</em> activated, add each seller's linked account ID and set <code>RAZORPAY_ROUTE_ENABLED=true</code> on the server. Then "Pay via Razorpay" sends the money directly.</div></div>}

    {!openId && <>
      <div className="stats">
        <Stat icon={Wallet} label="Due to sellers now" value={money(all.due)} note="Delivered, return window over: ready to pay"/>
        <Stat icon={Clock} label="In return window" value={money(all.window)} note="Payable once the customer can no longer return"/>
        <Stat icon={Truck} label="On the way" value={money(all.way)} note="Not delivered yet"/>
        <Stat icon={CheckCircle2} label="Paid out" value={money(all.paid)} note="Everything already paid to sellers"/>
      </div>

      <section className="panel" style={{ marginBottom: 22 }}>
        <div className="panel-heading"><div><h2>Store-wide charges</h2><p>These apply to every seller unless you set something different on that seller or on one product.</p></div>
          <Button secondary onClick={() => setModal({ type: 'store' })}><Pencil size={15}/>Edit charges</Button></div>
        <div className="payout-chips">{STORE_CHARGES.map(c => <div className="payout-chip" key={c.key}><span>{c.label}</span><strong>{showCharge(c, storeValues[c.key])}</strong><small>{c.hint}</small></div>)}
          <div className="payout-chip"><span>NTSA commission</span><strong>Per seller</strong><small>Set on each seller (default 10%)</small></div></div>
      </section>

      <section className="panel">
        <div className="panel-heading"><div><h2>Sellers <span className="count">{overview.sellers.length}</span></h2><p>Open a seller to see what each product earns them, change their charges, and pay them.</p></div>
          <div className="search"><Search size={17}/><input aria-label="Search sellers" placeholder="Search by shop or owner…" value={query} onChange={e => setQuery(e.target.value)}/></div></div>
        <div className="table-scroll"><table><thead><tr><th>Shop</th><th>Commission</th><th>Products</th><th>Due now</th><th>Pending</th><th>Paid out</th><th>Pays to</th><th/></tr></thead><tbody>
          {overview.sellers.filter(s => `${s.shopName} ${s.ownerName}`.toLowerCase().includes(query.toLowerCase())).map(s => <tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => { setOpenId(s.id); setTab('products'); }}>
            <td><strong>{s.shopName}</strong><small>{s.ownerName}{!s.enabled && ' · frozen'}</small></td>
            <td>{pct(s.commissionPercent)}{s.payoutTerms && Object.keys(s.payoutTerms).length > 0 && <small className="payout-custom">Custom charges</small>}</td>
            <td>{s.products}</td>
            <td>{s.totals.DUE ? <strong className="payout-due">{money(s.totals.DUE)}</strong> : <small className="muted">—</small>}{s.totals.dueLines > 0 && <small>{s.totals.dueLines} line(s)</small>}</td>
            <td>{money(s.totals.RETURN_WINDOW + s.totals.RETURN_OPEN + s.totals.ON_THE_WAY)}</td>
            <td>{money(s.totals.PAID)}</td>
            <td>{s.razorpayAccountId ? <small className="payout-ok"><Zap size={12}/> Razorpay</small> : s.hasBank ? <small className="payout-ok"><Landmark size={12}/> {s.upiId ? 'UPI' : 'Bank'}</small> : <small className="danger-text">No bank details</small>}</td>
            <td><div className="row-actions"><button>Open</button></div></td>
          </tr>)}
        </tbody></table></div>
        {!overview.sellers.length && <Empty text="No sellers yet. Add one from the Sellers page"/>}
      </section>
    </>}

    {openId && !view && <section className="panel"><Empty text="Loading seller…"/></section>}
    {openId && view && <SellerDetail view={view} tab={tab} setTab={setTab} busy={busy} routeEnabled={overview.routeEnabled}
      back={() => { setOpenId(null); setView(null); }} openSellerDashboard={openSellerDashboard}
      editProduct={p => setModal({ type: 'product', product: p })}
      razorpay={kind => run(async () => { const r = await api(`/admin/payouts/sellers/${view.seller.id}/razorpay-${kind}`, { method: 'POST' }); setView(r.view); return r; }, r => `Razorpay: ${ROUTE_STATUS[r.status]?.[0] || r.status}`)}
      saveSeller={body => run(async () => setView(await api(`/admin/payouts/sellers/${view.seller.id}`, { method: 'PATCH', body })), 'Seller charges and bank details saved')}
      pay={(ids, how) => setModal({ type: 'pay', ids, how })}
      unpay={line => run(async () => setView(await api(`/admin/payouts/items/${line.id}/unpay`, { method: 'POST' })), 'Marked as not paid')}/>}

    {modal?.type === 'store' && <Modal title="Store-wide charges" close={() => !busy && setModal(null)}><StoreTermsForm overview={overview} busy={busy}
      onSave={terms => run(async () => { await api('/admin/payouts/terms', { method: 'PUT', body: terms }); setModal(null); if (openId) loadSeller(openId); }, 'Store-wide charges saved. New orders use them')}/></Modal>}
    {modal?.type === 'product' && <Modal title={`Charges · ${modal.product.name}`} close={() => !busy && setModal(null)} wide><ProductTermsForm product={modal.product} view={view} busy={busy}
      onSave={terms => run(async () => { setView(await api(`/admin/payouts/products/${modal.product.id}`, { method: 'PUT', body: { terms } })); setModal(null); }, terms ? 'Product charges saved' : "Product now uses the seller's charges")}/></Modal>}
    {modal?.type === 'pay' && <Modal title={modal.how === 'razorpay' ? 'Pay via Razorpay' : 'Record a payment'} close={() => !busy && setModal(null)}><PayForm view={view} ids={modal.ids} how={modal.how} busy={busy}
      onPay={reference => run(async () => {
        const r = await api(`/admin/payouts/sellers/${view.seller.id}/${modal.how === 'razorpay' ? 'razorpay' : 'mark-paid'}`, { method: 'POST', body: { itemIds: modal.ids, ...(reference ? { reference } : {}) } });
        setView(r.view); setModal(null);
        if (r.failed?.length) onError(`${r.failed.length} line(s) could not be paid: ${r.failed[0].error}`);
        return r;
      }, r => `${r.paid} line(s) paid to ${view.seller.shopName}`)}/></Modal>}
  </>;
}

// Where Razorpay's check of a seller's linked account has got to.
const ROUTE_STATUS = {
  requested: ['Sent to Razorpay', 'Razorpay is checking the bank account (about 15 minutes). Press Check status later.'],
  needs_clarification: ['Razorpay needs more details', 'Fix the details below on the seller (Sellers → Edit), then press Connect to Razorpay again.'],
  under_review: ['Razorpay is reviewing', 'Usually done within a working day. Press Check status to see if it is ready.'],
  activated: ['Ready for payouts', 'Payouts to this seller can now be sent with one click (Payouts tab → Pay via Razorpay).'],
  suspended: ['Suspended by Razorpay', 'Payouts to this account are blocked. Check the Razorpay dashboard (Route → Accounts) for the reason.'],
};
function RazorpayBox({ seller, busy, razorpay }) {
  const [label, help] = ROUTE_STATUS[seller.razorpayStatus] || (seller.razorpayAccountId ? ['Linked account saved', 'Press Check status to read it from Razorpay.'] : ['Not connected to Razorpay', "Opens this seller's Razorpay linked account from their GST, PAN, address and bank details, so payouts can be sent with one click."]);
  const ok = seller.razorpayStatus === 'activated';
  return <div className="payout-note" style={{ alignItems: 'center', marginBottom: 18 }}>
    <Zap size={18}/>
    <div style={{ flex: 1 }}><strong>{label}</strong>{seller.razorpayAccountId && <small> · {seller.razorpayAccountId}</small>}<p className="muted" style={{ margin: '4px 0 0' }}>{help}</p></div>
    {!ok && <Button disabled={busy} onClick={() => razorpay('connect')}>{seller.razorpayAccountId ? 'Connect to Razorpay again' : 'Connect to Razorpay'}</Button>}
    {seller.razorpayProductId && <Button secondary disabled={busy} onClick={() => razorpay('refresh')}>Check status</Button>}
  </div>;
}

function SellerDetail({ view, tab, setTab, busy, routeEnabled, back, openSellerDashboard, editProduct, saveSeller, pay, unpay, razorpay }) {
  const { seller, totals } = view;
  return <>
    <div className="payout-head">
      <button className="text-button" onClick={back}><ArrowLeft size={16}/>All sellers</button>
      <div><h2>{seller.shopName}</h2><p className="muted">{seller.ownerName} · {seller.phone}{seller.gstNumber ? ` · GST ${seller.gstNumber}` : ''}</p></div>
      {openSellerDashboard && <Button secondary onClick={() => openSellerDashboard(seller)}><ExternalLink size={15}/>Open seller panel</Button>}
    </div>
    <div className="stats">
      <Stat icon={Wallet} label="Due now" value={money(totals.DUE)} note={`${totals.dueLines} order line(s) ready to pay`}/>
      <Stat icon={Clock} label="In return window" value={money(totals.RETURN_WINDOW + totals.RETURN_OPEN)} note="Payable after the return window"/>
      <Stat icon={Truck} label="On the way" value={money(totals.ON_THE_WAY)} note="Not delivered yet"/>
      <Stat icon={CheckCircle2} label="Paid out" value={money(totals.PAID)} note={seller.penaltyPaise ? `${money(seller.penaltyPaise)} in penalties on record` : 'Paid so far'}/>
    </div>
    <RazorpayBox seller={seller} busy={busy} razorpay={razorpay}/>
    <section className="panel">
      <div className="order-filters"><div className="tabs" style={{ margin: 0, width: 'auto' }}>{[['products', 'Product earnings'], ['payouts', `Payouts${totals.dueLines ? ` (${totals.dueLines} due)` : ''}`], ['settings', 'Charges & bank']].map(([v, label]) => <button key={v} type="button" className={tab === v ? 'selected' : ''} onClick={() => setTab(v)}>{label}</button>)}</div></div>
      {tab === 'products' && <ProductEarnings view={view} editProduct={editProduct}/>}
      {tab === 'payouts' && <PayoutLines view={view} busy={busy} routeEnabled={routeEnabled} pay={pay} unpay={unpay}/>}
      {tab === 'settings' && <SellerSettings key={seller.id} view={view} busy={busy} onSave={saveSeller}/>}
    </section>
  </>;
}

function ProductEarnings({ view, editProduct }) {
  if (!view.products.length) return <Empty text="This seller has not listed any products yet"/>;
  return <><p className="muted payout-intro">What one piece of each product earns this seller at its listed price. Click <strong>Edit</strong> to give one product its own commission, GST or delivery charge. Orders already placed keep the charges they were placed with.</p>
    <div className="table-scroll"><table><thead><tr><th>Product</th><th>Price</th><th>GST</th><th>Commission</th><th>GST on comm.</th><th>Delivery + fees</th><th>TCS / TDS</th><th>Seller gets</th><th/></tr></thead><tbody>
      {view.products.map(p => { const b = p.perPiece, t = p.terms; return <tr key={p.id}>
        <td><div className="product-cell"><ProductImage product={p}/><div><strong>{p.name}</strong>{!p.active && <small className="muted">Hidden from shop</small>}{p.overrides && <small className="payout-custom">Own charges</small>}{p.hasVariantPrices && <small className="muted">Some options cost more; shown at base price</small>}</div></div></td>
        <td><strong>{money(p.pricePaise)}</strong></td>
        <td>{money(b.gstPaise)}<small>{pct(t.gstPercent)}</small></td>
        <td>{money(b.commissionPaise)}<small>{pct(t.commissionPercent)} · {SOURCE_LABEL[p.source.commissionPercent]}</small></td>
        <td>{money(b.commissionGstPaise)}<small>{pct(t.commissionGstPercent)}</small></td>
        <td>{money(b.deliveryPaise + b.fixedFeePaise)}</td>
        <td>{money(b.tcsPaise + b.tdsPaise)}</td>
        <td><strong className={b.payoutPaise < 0 ? 'danger-text' : 'payout-due'}>{money(b.payoutPaise)}</strong><small>{share(b.payoutPaise, b.grossPaise)}% of price</small></td>
        <td><div className="row-actions"><button onClick={() => editProduct(p)}><Pencil size={13}/> Edit</button></div></td>
      </tr>; })}
    </tbody></table></div></>;
}

function PayoutLines({ view, busy, routeEnabled, pay, unpay }) {
  const [filter, setFilter] = useState('DUE');
  const [picked, setPicked] = useState([]);
  const lines = view.lines.filter(l => filter === 'ALL' || l.state === filter || (filter === 'PENDING' && ['RETURN_WINDOW', 'RETURN_OPEN', 'ON_THE_WAY'].includes(l.state)));
  const due = view.lines.filter(l => l.state === 'DUE');
  const chosen = picked.filter(id => due.some(l => l.id === id));
  const chosenTotal = due.filter(l => chosen.includes(l.id)).reduce((t, l) => t + l.payoutPaise, 0);
  const canRazorpay = routeEnabled && !!view.seller.razorpayAccountId;
  return <>
    <div className="order-filters"><div className="range-tabs">{[['DUE', 'Due now'], ['PENDING', 'Pending'], ['PAID', 'Paid'], ['ALL', 'All']].map(([v, label]) => <button key={v} className={filter === v ? 'selected' : ''} onClick={() => setFilter(v)}>{label}</button>)}</div>
      {filter === 'DUE' && due.length > 0 && <div className="row-actions payout-actions">
        <button onClick={() => setPicked(chosen.length === due.length ? [] : due.map(l => l.id))}>{chosen.length === due.length ? 'Clear' : 'Select all'}</button>
        <Button disabled={busy || !chosen.length} onClick={() => pay(chosen, 'manual')}><Landmark size={15}/>Mark paid · {money(chosenTotal)}</Button>
        <Button secondary disabled={busy || !chosen.length || !canRazorpay} title={canRazorpay ? '' : routeEnabled ? "Add the seller's Razorpay account ID on Charges & bank" : 'Razorpay Route is not switched on'} onClick={() => pay(chosen, 'razorpay')}><Zap size={15}/>Pay via Razorpay</Button>
      </div>}
    </div>
    <div className="table-scroll"><table><thead><tr>{filter === 'DUE' && <th/>}<th>Order</th><th>Qty</th><th>Sale</th><th>Deductions</th><th>Seller gets</th><th>Status</th><th/></tr></thead><tbody>
      {lines.map(l => <tr key={l.id}>
        {filter === 'DUE' && <td><input type="checkbox" aria-label={`Pay ${l.name}`} checked={chosen.includes(l.id)} onChange={e => setPicked(e.target.checked ? [...picked, l.id] : picked.filter(id => id !== l.id))}/></td>}
        <td><div className="product-cell"><ProductImage product={{ images: l.image ? [l.image] : [], name: l.name }} zoom={false}/><div><strong>{l.name}</strong><small>{shortId(l.orderId)} · {new Date(l.placedAt).toLocaleDateString('en-IN')} · {l.paymentMethod}{[l.size, l.color, l.grade].filter(Boolean).length ? ` · ${[l.size, l.color, l.grade].filter(Boolean).join(' / ')}` : ''}</small></div></div></td>
        <td>{l.quantity}</td>
        <td>{money(l.grossPaise)}</td>
        <td><span className="danger-text">− {money(l.deductionsPaise)}</span><small>GST {money(l.gstPaise)} · Comm. {money(l.commissionPaise + l.commissionGstPaise)}{l.deliveryPaise + l.fixedFeePaise ? ` · Fees ${money(l.deliveryPaise + l.fixedFeePaise)}` : ''}{l.tcsPaise + l.tdsPaise ? ` · TCS/TDS ${money(l.tcsPaise + l.tdsPaise)}` : ''}</small>{l.legacy && <small className="muted">Older order: commission only</small>}</td>
        <td><strong className={['RETURNED', 'CANCELLED'].includes(l.state) ? 'muted' : 'payout-due'}>{['RETURNED', 'CANCELLED'].includes(l.state) ? '—' : money(l.payoutPaise)}</strong></td>
        <td><span className={`payout-state ${STATE[l.state].tone}`}>{STATE[l.state].label}</span>{l.state === 'RETURN_WINDOW' && l.returnUntil && <small>Payable after {new Date(l.returnUntil).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>}{l.state === 'PAID' && <small>{new Date(l.paidOutAt).toLocaleDateString('en-IN')} · {l.paidOutVia === 'RAZORPAY' ? 'Razorpay' : 'UTR'} {l.paidOutRef}</small>}</td>
        <td>{l.state === 'PAID' && l.paidOutVia === 'MANUAL' && <div className="row-actions"><button disabled={busy} title="Undo a payment recorded by mistake" onClick={() => window.confirm('Mark this line as not paid?') && unpay(l)}><Undo2 size={13}/></button></div>}</td>
      </tr>)}
    </tbody></table></div>
    {!lines.length && <Empty text={filter === 'DUE' ? 'Nothing is due to this seller right now' : 'No order lines here'}/>}
  </>;
}

function SellerSettings({ view, busy, onSave }) {
  const { seller } = view;
  const charges = useMemo(() => fromTerms(seller.payoutTerms, STORE_CHARGES), [seller.payoutTerms]);
  const [values, setValues] = useState({ ...charges, commissionPercent: String(seller.commissionPercent) });
  const [bank, setBank] = useState({ bankHolder: seller.bankHolder || '', bankAccount: seller.bankAccount || '', bankIfsc: seller.bankIfsc || '', upiId: seller.upiId || '', razorpayAccountId: seller.razorpayAccountId || '' });
  const [error, setError] = useState('');
  let preview = null;
  try {
    const terms = { ...view.store.resolved, ...toTerms(values, CHARGES) };
    preview = { terms, b: breakdown(100000, 1, terms) };
  } catch { /* shown on save */ }
  function submit(e) {
    e.preventDefault(); setError('');
    try {
      const { commissionPercent, ...payoutTerms } = toTerms(values, CHARGES);
      if (commissionPercent == null) throw new Error('Enter the commission for this seller');
      onSave({ commissionPercent, payoutTerms, ...bank });
    } catch (err) { setError(err.message); }
  }
  return <form className="payout-settings" onSubmit={submit}>
    <div>
      <h3>Charges for {seller.shopName}</h3>
      <p className="muted">Leave a box blank to use the store-wide charge (shown in grey). Changes apply to new orders only.</p>
      <ChargeInputs charges={CHARGES} values={values} inherited={{ ...view.store.resolved, commissionPercent: 10 }} onChange={setValues}/>
      <h3 style={{ marginTop: 18 }}>Where we pay this seller</h3>
      <div className="form-grid">
        <Field label="Account holder name" value={bank.bankHolder} maxLength={100} onChange={e => setBank({ ...bank, bankHolder: e.target.value })}/>
        <Field label="Bank account number" value={bank.bankAccount} inputMode="numeric" pattern="[0-9]{6,20}" title="6-20 digits" onChange={e => setBank({ ...bank, bankAccount: e.target.value.replace(/\D/g, '') })}/>
        <Field label="IFSC" value={bank.bankIfsc} placeholder="SBIN0001234" pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" title="e.g. SBIN0001234" onChange={e => setBank({ ...bank, bankIfsc: e.target.value.toUpperCase() })}/>
        <Field label="UPI ID (optional)" value={bank.upiId} placeholder="shop@okaxis" onChange={e => setBank({ ...bank, upiId: e.target.value.trim() })}/>
      </div>
      <Field label="Razorpay linked account ID (for split payments)" value={bank.razorpayAccountId} placeholder="acc_XXXXXXXXXXXXXX" pattern="acc_[A-Za-z0-9]{14}" title="Looks like acc_ followed by 14 letters/numbers" onChange={e => setBank({ ...bank, razorpayAccountId: e.target.value.trim() })}/>
      <p className="muted">Filled in by <strong>Connect to Razorpay</strong> above. Only paste an ID here if the account was made by hand in the Razorpay dashboard. If you change the bank account after connecting, update it in Razorpay too (Route → Accounts).</p>
      {error && <div className="alert">{error}</div>}
      <Button disabled={busy}>{busy ? 'Saving…' : 'Save seller charges & bank'}</Button>
    </div>
    {preview && <aside className="payout-preview"><h3>Example: a ₹1,000 sale</h3><Breakdown b={preview.b} terms={preview.terms}/></aside>}
  </form>;
}

function StoreTermsForm({ overview, busy, onSave }) {
  const [values, setValues] = useState(fromTerms(overview.resolved, STORE_CHARGES));
  const [error, setError] = useState('');
  let preview = null;
  try { const terms = { ...DEFAULTS, ...toTerms(values, STORE_CHARGES) }; preview = { terms, b: breakdown(100000, 1, terms) }; } catch {}
  return <form className="editor" onSubmit={e => { e.preventDefault(); setError(''); try { onSave(toTerms(values, STORE_CHARGES)); } catch (err) { setError(err.message); } }}>
    <p className="muted">These apply to every seller and product unless you set something different on them. Commission is set per seller. Orders already placed keep the charges they were placed with.</p>
    <ChargeInputs charges={STORE_CHARGES} values={values} inherited={overview.defaults} onChange={setValues}/>
    {preview && <div className="payout-preview inline"><h3>A ₹1,000 sale at 10% commission</h3><Breakdown b={preview.b} terms={preview.terms}/></div>}
    {error && <div className="alert">{error}</div>}
    <Button disabled={busy}>{busy ? 'Saving…' : 'Save store-wide charges'}</Button>
  </form>;
}

function ProductTermsForm({ product, view, busy, onSave }) {
  const [values, setValues] = useState(fromTerms(product.overrides, CHARGES));
  const [error, setError] = useState('');
  // What this product would use with no overrides of its own.
  const sellerTerms = view.sellerTerms.terms;
  let preview = null;
  try { const terms = { ...sellerTerms, ...toTerms(values, CHARGES) }; preview = { terms, b: breakdown(product.pricePaise, 1, terms) }; } catch {}
  return <form className="payout-settings" onSubmit={e => { e.preventDefault(); setError(''); try { const t = toTerms(values, CHARGES); onSave(Object.keys(t).length ? t : null); } catch (err) { setError(err.message); } }}>
    <div>
      <p className="muted">Blank boxes use {view.seller.shopName}'s charges (shown in grey). Fill only what is different for this product, e.g. 5% GST on clothing.</p>
      <ChargeInputs charges={CHARGES} values={values} inherited={sellerTerms} onChange={setValues}/>
      {error && <div className="alert">{error}</div>}
      <div className="row-actions" style={{ gap: 10 }}>
        <Button disabled={busy}>{busy ? 'Saving…' : 'Save product charges'}</Button>
        {product.overrides && <Button type="button" secondary disabled={busy} onClick={() => onSave(null)}>Use seller's charges</Button>}
      </div>
    </div>
    {preview && <aside className="payout-preview"><h3>{product.name}</h3><Breakdown b={preview.b} terms={preview.terms} perPiece/></aside>}
  </form>;
}

function PayForm({ view, ids, how, busy, onPay }) {
  const lines = view.lines.filter(l => ids.includes(l.id));
  const total = lines.reduce((t, l) => t + l.payoutPaise, 0);
  const [ref, setRef] = useState('');
  const { seller } = view;
  const payTo = seller.upiId ? `UPI ${seller.upiId}` : seller.bankAccount ? `A/C ${seller.bankAccount} · ${seller.bankIfsc || 'IFSC missing'}${seller.bankHolder ? ` · ${seller.bankHolder}` : ''}` : null;
  return <form className="editor" onSubmit={e => { e.preventDefault(); onPay(how === 'razorpay' ? null : ref.trim()); }}>
    <div className="payout-pay-total"><IndianRupee size={20}/><div><strong>{money(total)}</strong><small>{lines.length} order line(s) to {seller.shopName}</small></div></div>
    {how === 'razorpay' ? <p>NTSA will send this to the seller's Razorpay linked account <strong>{seller.razorpayAccountId}</strong>. Online orders are split from their own payment; COD orders are paid from NTSA's Razorpay balance, so keep enough balance there.</p>
      : <>
        <p>First send {money(total)} to the seller yourself, then enter the bank/UPI reference so it is recorded here and the seller is told.</p>
        {payTo ? <p className="muted">Pay to: <strong>{payTo}</strong></p> : <p className="danger-text">No bank or UPI details on file. Add them on the Charges & bank tab.</p>}
        <Field label="UTR / transaction reference" value={ref} onChange={e => setRef(e.target.value)} required minLength={3} maxLength={100} autoFocus placeholder="e.g. 432198765432"/>
      </>}
    <Button disabled={busy || (how !== 'razorpay' && ref.trim().length < 3)}>{busy ? 'Paying…' : how === 'razorpay' ? `Send ${money(total)} via Razorpay` : 'Record payment'}</Button>
  </form>;
}
