// Buyers: the people who bought from this shop, counted on this shop's items
// only: what they ordered, what reached them, what they sent back or
// cancelled. Click a buyer to see every product of yours they ordered.
//
// Like My orders, a buyer is shown by the name and area on the parcel, never
// their phone number or street. "NTSA rating" is the overall level NTSA has
// for this customer across every shop; what they bought elsewhere stays private.
import React, { useEffect, useMemo, useState } from 'react';
import { Search, ArrowLeft, ShieldAlert, ShieldCheck, Package, PackageCheck, Undo2, XCircle, Users, AlertTriangle, MapPin, Repeat } from 'lucide-react';
import { api, money } from './api';
import { Empty, Stat, ProductImage, Badge } from './ui';

const RISK = {
  HIGH: { label: 'High risk', tone: 'red', note: 'Sends back or refuses a lot of what they order on NTSA' },
  MEDIUM: { label: 'Watch', tone: 'amber', note: 'Something on NTSA worth a second look' },
  LOW: { label: 'Good buyer', tone: 'green', note: 'Keeps what they order' },
  NEW: { label: 'New', tone: '', note: 'Nothing delivered yet' },
};
const OUTCOME = {
  KEPT: { label: 'Delivered · kept', tone: 'green' },
  RETURNED: { label: 'Returned', tone: 'red' },
  EXCHANGED: { label: 'Exchanged', tone: 'amber' },
  CANCELLED: { label: 'Cancelled', tone: 'grey' },
  ON_THE_WAY: { label: 'On the way', tone: '' },
};
const date = d => d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const shortId = id => `#${id.slice(0, 10).toUpperCase()}`;
const initials = name => (name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
const RiskBadge = ({ level }) => <span className={`risk-badge ${RISK[level]?.tone || ''}`}>{level === 'HIGH' ? <ShieldAlert size={12}/> : level === 'LOW' ? <ShieldCheck size={12}/> : null}{RISK[level]?.label || level}</span>;
const FILTERS = [['all', 'All'], ['returns', 'Sent items back'], ['risky', 'NTSA watch list'], ['repeat', 'Repeat buyers']];

export function SellerBuyersPage() {
  const [buyers, setBuyers] = useState(null), [error, setError] = useState('');
  const [query, setQuery] = useState(''), [filter, setFilter] = useState('all'), [open, setOpen] = useState(null);
  useEffect(() => { api('/seller/buyers').then(setBuyers).catch(e => setError(e.message)); }, []);
  const counts = useMemo(() => buyers ? {
    returns: buyers.filter(b => b.itemsReturned + b.itemsExchanged > 0).length,
    risky: buyers.filter(b => b.ntsaRisk === 'HIGH' || b.ntsaRisk === 'MEDIUM').length,
    repeat: buyers.filter(b => b.ordersPlaced > 1).length,
    items: buyers.reduce((n, b) => n + b.itemsOrdered, 0),
    back: buyers.reduce((n, b) => n + b.itemsReturned + b.itemsExchanged, 0),
    delivered: buyers.reduce((n, b) => n + b.itemsDelivered, 0),
  } : {}, [buyers]);
  if (error) return <section className="panel"><p className="danger-text" style={{ padding: 24 }}>{error}</p></section>;
  if (!buyers) return <section className="panel"><p className="muted" style={{ padding: 24 }}>Loading your buyers…</p></section>;
  if (open) return <BuyerProfile id={open} back={() => setOpen(null)}/>;
  const q = query.toLowerCase();
  const shown = buyers
    .filter(b => `${b.name} ${b.city || ''} ${b.postalCode || ''}`.toLowerCase().includes(q))
    .filter(b => filter === 'all' || (filter === 'returns' && b.itemsReturned + b.itemsExchanged > 0) || (filter === 'risky' && (b.ntsaRisk === 'HIGH' || b.ntsaRisk === 'MEDIUM')) || (filter === 'repeat' && b.ordersPlaced > 1));
  return <>
    <div className="stats">
      <Stat icon={Users} label="Buyers" value={buyers.length} note={`${counts.repeat} came back to order again`}/>
      <Stat icon={Package} label="Items sold" value={counts.items} note={`${counts.delivered} delivered`}/>
      <Stat icon={Undo2} label="Sent back" value={counts.back} note={counts.delivered ? `${Math.round(counts.back / counts.delivered * 100)}% of delivered items` : 'Nothing delivered yet'}/>
      <Stat icon={ShieldAlert} label="NTSA watch list" value={counts.risky} note="Buyers NTSA flags across all shops"/>
    </div>
    <section className="panel">
      <div className="panel-heading">
        <div><h2>Buyers <span className="count">{buyers.length}</span></h2><p>Everyone who bought from your shop. Click a buyer to see what they ordered from you.</p></div>
        <div className="search buy-search"><Search size={17}/><input aria-label="Search buyers" placeholder="Search by name, city or pincode…" value={query} onChange={e => setQuery(e.target.value)}/></div>
      </div>
      <div className="buy-bar"><div className="earn-tabs">{FILTERS.map(([v, label]) => <button key={v} type="button" className={filter === v ? 'selected' : ''} onClick={() => setFilter(v)}>{label}{v !== 'all' && counts[v] ? ` (${counts[v]})` : ''}</button>)}</div></div>
      <div className="table-scroll"><table className="users-table">
        <thead><tr><th>Buyer</th><th>Ordered</th><th>Delivered</th><th>Returned</th><th>Cancelled</th><th>Spent with you</th><th>NTSA rating</th><th>Last order</th><th/></tr></thead>
        <tbody>{shown.map(b => <tr key={b.id} className="clickable" onClick={() => setOpen(b.id)}>
          <td><div className="user-cell"><span className="user-avatar">{initials(b.name)}</span><div><strong>{b.name}</strong>{b.city && <small className="buy-sub"><MapPin size={11}/>{b.city}{b.postalCode ? ` ${b.postalCode}` : ''}</small>}</div></div></td>
          <td><strong>{b.itemsOrdered}</strong> <small className="buy-sub-inline">item{b.itemsOrdered === 1 ? '' : 's'}</small><small className="buy-sub">{b.ordersPlaced} order{b.ordersPlaced === 1 ? '' : 's'}</small></td>
          <td>{b.itemsDelivered}</td>
          <td>{b.itemsReturned + b.itemsExchanged ? <><strong className="danger-text">{b.itemsReturned + b.itemsExchanged}</strong> <small className="buy-sub-inline">({b.returnRate}%)</small></> : '0'}</td>
          <td>{b.ordersCancelled}</td>
          <td>{money(b.spentPaise)}</td>
          <td><RiskBadge level={b.ntsaRisk}/></td>
          <td><small>{date(b.lastOrderAt)}</small></td>
          <td><div className="row-actions"><button>View</button></div></td>
        </tr>)}</tbody>
      </table></div>
      {!shown.length && <Empty text={buyers.length ? 'No buyers match' : 'Your first buyer will show up here'}/>}
    </section>
  </>;
}

function BuyerProfile({ id, back }) {
  const [view, setView] = useState(null), [error, setError] = useState(''), [only, setOnly] = useState('ALL');
  useEffect(() => { api(`/seller/buyers/${id}`).then(setView).catch(e => setError(e.message)); }, [id]);
  const head = <div className="buy-head"><button className="text-button" onClick={back}><ArrowLeft size={16}/>All buyers</button></div>;
  if (error) return <>{head}<section className="panel"><p className="danger-text" style={{ padding: 24 }}>{error}</p></section></>;
  if (!view) return <>{head}<section className="panel"><p className="muted" style={{ padding: 24 }}>Loading…</p></section></>;
  const s = view.stats, back2 = s.itemsReturned + s.itemsExchanged;
  const r = RISK[view.ntsaRisk] || RISK.NEW;
  const tally = view.items.reduce((m, i) => (m[i.outcome] = (m[i.outcome] || 0) + 1, m), {});
  const items = only === 'ALL' ? view.items : view.items.filter(i => i.outcome === only);
  return <>
    {head}
    <section className="panel user-hero">
      <span className="user-avatar big">{initials(view.name)}</span>
      <div className="user-hero-main">
        <h2>{view.name}</h2>
        <div className="user-facts">{view.city && <span><MapPin size={13}/>{view.city}, {view.state} {view.postalCode}</span>}<span><Package size={13}/>First order {date(s.firstOrderAt)} · last {date(s.lastOrderAt)}</span></div>
      </div>
    </section>
    <section className={`panel user-risk ${r.tone}`}>
      <div className="user-risk-head">{view.ntsaRisk === 'HIGH' || view.ntsaRisk === 'MEDIUM' ? <AlertTriangle size={22}/> : <ShieldCheck size={22}/>}
        <div><strong>NTSA rating: {r.label}</strong><small>{r.note}</small></div>
        <div className="user-rates"><span><b>{view.returnRate}%</b> of your items sent back</span></div>
      </div>
      {view.shopFlags.length > 0 && <ul>{view.shopFlags.map(f => <li key={f.code} className={f.level === 'HIGH' ? 'high' : ''}>{f.text} (your shop)</li>)}</ul>}
      {view.ntsaRisk === 'HIGH' && <p className="buy-tip">If this buyer asks to return something, tell NTSA support what condition it came back in. NTSA checks every return before refunding.</p>}
    </section>
    <div className="stats">
      <Stat icon={Package} label="Ordered from you" value={s.itemsOrdered} note={`${s.ordersPlaced} order${s.ordersPlaced === 1 ? '' : 's'} · ${money(s.spentPaise)}`}/>
      <Stat icon={PackageCheck} label="Delivered" value={s.itemsDelivered} note={`${s.itemsOnTheWay} on the way`}/>
      <Stat icon={Undo2} label="Returned / exchanged" value={back2} note={`${s.itemsReturned} returned · ${s.itemsExchanged} exchanged${s.openReturns ? ` · ${s.openReturns} open` : ''}`}/>
      <Stat icon={XCircle} label="Cancelled / refused" value={s.ordersCancelled + s.refusedDeliveries} note={`${s.cancelledByCustomer} cancelled by them · ${s.refusedDeliveries} refused`}/>
    </div>
    <section className="panel">
      <div className="panel-heading"><div><h2>Products ordered <span className="count">{view.items.length}</span></h2><p>Every item of yours this buyer ordered, and what happened to it.</p></div></div>
      <div className="user-outcomes">{[['ALL', 'All', view.items.length], ...Object.keys(OUTCOME).filter(k => tally[k]).map(k => [k, OUTCOME[k].label, tally[k]])].map(([k, label, n]) =>
        <button key={k} type="button" className={only === k ? 'on' : ''} onClick={() => setOnly(k)}>{label} <b>{n}</b></button>)}</div>
      <div className="table-scroll"><table className="user-lines">
        <thead><tr><th>Product</th><th>Qty</th><th>Price</th><th>Ordered</th><th>Status</th><th>What happened</th></tr></thead>
        <tbody>{items.map(i => <tr key={i.id}>
          <td><div className="product-cell"><ProductImage product={{ images: [i.image], name: i.name }}/><div><strong>{i.name}</strong><small className="buy-sub">{[i.size && `Size ${i.size}`, i.color, i.grade].filter(Boolean).join(' · ')}</small><small className="buy-sub">Order {shortId(i.orderId)}</small></div></div></td>
          <td>{i.quantity}</td>
          <td>{money(i.unitPaise * i.quantity)}</td>
          <td><small>{date(i.placedAt)}</small></td>
          <td><Badge>{i.orderStatus}</Badge></td>
          <td><span className={`risk-badge ${OUTCOME[i.outcome]?.tone || ''}`}>{OUTCOME[i.outcome]?.label}</span>
            {i.refused && <small className="danger-text user-line-note">Parcel refused / came back</small>}
            {i.refund && <small className="user-line-note"><Repeat size={11}/> {i.refund.kind === 'EXCHANGE' ? 'Exchange' : 'Return'} {i.refund.status.replaceAll('_', ' ').toLowerCase()}: “{i.refund.reason}”</small>}
            {i.outcome === 'CANCELLED' && i.cancelledBy && <small className="user-line-note buy-sub-inline">Cancelled by {i.cancelledBy.toLowerCase()}</small>}
          </td>
        </tr>)}</tbody>
      </table></div>
    </section>
  </>;
}
