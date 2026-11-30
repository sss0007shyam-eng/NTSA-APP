// Users: every shopper, what they ordered, what reached them, what they sent
// back or cancelled, and whether the pattern looks like abuse (ordering and
// returning most of it, refused COD parcels, returns rejected after checking,
// one phone behind several accounts). Click a user for their full record and
// every product they ever ordered. A customer's own details are theirs to edit
// in the app; the admin can only block or unblock them.
//
// The warning signs are worked out by the backend (services/buyers.js).
import React, { useEffect, useMemo, useState } from 'react';
import { Search, ArrowLeft, ShieldAlert, ShieldCheck, Package, PackageCheck, Undo2, XCircle, Ban, Wallet, MapPin, Star, LifeBuoy, Users as UsersIcon, Phone, Mail, CalendarDays, AlertTriangle, Repeat } from 'lucide-react';
import { api, money } from '../api';
import { Badge, Empty, Stat, ProductImage, Button } from '../ui';

export const RISK = {
  HIGH: { label: 'High risk', tone: 'red', note: 'Check before sending COD or approving a return' },
  MEDIUM: { label: 'Watch', tone: 'amber', note: 'Something worth a second look' },
  LOW: { label: 'Good buyer', tone: 'green', note: 'Keeps what they order' },
  NEW: { label: 'New', tone: '', note: 'Nothing delivered yet' },
};
export const OUTCOME = {
  KEPT: { label: 'Delivered · kept', tone: 'green' },
  RETURNED: { label: 'Returned', tone: 'red' },
  EXCHANGED: { label: 'Exchanged', tone: 'amber' },
  CANCELLED: { label: 'Cancelled', tone: 'grey' },
  ON_THE_WAY: { label: 'On the way', tone: '' },
};
const date = d => d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const shortId = id => `#${id.slice(0, 10).toUpperCase()}`;
const initials = name => (name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
export const RiskBadge = ({ level }) => <span className={`risk-badge ${RISK[level]?.tone || ''}`}>{level === 'HIGH' ? <ShieldAlert size={12}/> : level === 'LOW' ? <ShieldCheck size={12}/> : null}{RISK[level]?.label || level}</span>;
export const OutcomeBadge = ({ outcome }) => <span className={`risk-badge ${OUTCOME[outcome]?.tone || ''}`}>{OUTCOME[outcome]?.label || outcome}</span>;
const FILTERS = [['all', 'All'], ['buyers', 'Have ordered'], ['risky', 'Watch list'], ['returns', 'Returned items'], ['blocked', 'Blocked']];

// `profileBase` is where one user's record is read from: the admin's own
// route, or the read-only shared route when the admin gave this page to staff.
export function CustomersPage({ customers, query, setQuery, busy, onBlock, readOnly = false, profileBase = '/admin/customers' }) {
  const [open, setOpen] = useState(null);
  const [filter, setFilter] = useState('all');
  const counts = useMemo(() => ({
    buyers: customers.filter(c => c.ordersPlaced > 0).length,
    risky: customers.filter(c => c.risk === 'HIGH' || c.risk === 'MEDIUM').length,
    high: customers.filter(c => c.risk === 'HIGH').length,
    returns: customers.filter(c => c.itemsReturned + c.itemsExchanged > 0).length,
    blocked: customers.filter(c => c.blocked).length,
    newThisWeek: customers.filter(c => Date.now() - new Date(c.createdAt).getTime() < 7 * 86400000).length,
  }), [customers]);
  if (open) return <UserProfile id={open} back={() => setOpen(null)} busy={busy} readOnly={readOnly} profileBase={profileBase} onBlock={onBlock} openOther={setOpen}/>;
  const q = query.toLowerCase();
  const shown = customers
    .filter(c => `${c.name} ${c.phone || ''} ${c.email || ''} ${c.city || ''}`.toLowerCase().includes(q))
    .filter(c => filter === 'all' || (filter === 'buyers' && c.ordersPlaced > 0) || (filter === 'risky' && (c.risk === 'HIGH' || c.risk === 'MEDIUM'))
      || (filter === 'returns' && c.itemsReturned + c.itemsExchanged > 0) || (filter === 'blocked' && c.blocked))
    // The watch list reads worst first.
    .sort((a, b) => filter === 'risky' || filter === 'returns' ? (a.risk === 'HIGH' ? 0 : 1) - (b.risk === 'HIGH' ? 0 : 1) || b.returnRate - a.returnRate : 0);
  return <>
    <div className="stats">
      <Stat icon={UsersIcon} label="Users" value={customers.length} note={`${counts.newThisWeek} joined in the last 7 days`}/>
      <Stat icon={Package} label="Have ordered" value={counts.buyers} note="Placed at least one order"/>
      <Stat icon={ShieldAlert} label="Watch list" value={counts.risky} note={counts.high ? `${counts.high} high risk` : 'No high-risk users'}/>
      <Stat icon={Ban} label="Blocked" value={counts.blocked} note="Can't sign in or order"/>
    </div>
    <section className="panel">
      <div className="panel-heading">
        <div><h2>Users <span className="count">{customers.length}</span></h2><p>Click a user to see everything they ordered, delivered, returned or cancelled.</p></div>
        <div className="search"><Search size={17}/><input aria-label="Search users" placeholder="Search by name, phone, email or city…" value={query} onChange={e => setQuery(e.target.value)}/></div>
      </div>
      <div className="order-filters"><div className="tabs" style={{ margin: 0, width: 'auto' }}>{FILTERS.map(([v, label]) => <button key={v} type="button" className={filter === v ? 'selected' : ''} onClick={() => setFilter(v)}>{label}{v !== 'all' && counts[v] ? ` (${counts[v]})` : ''}</button>)}</div></div>
      <div className="table-scroll"><table className="users-table">
        <thead><tr><th>User</th><th>Contact</th><th>Ordered</th><th>Delivered</th><th>Returned</th><th>Cancelled</th><th>Spent</th><th>Risk</th><th>Joined</th><th/></tr></thead>
        <tbody>{shown.map(c => <tr key={c.id} className="clickable" onClick={() => setOpen(c.id)}>
          <td><div className="user-cell"><Avatar user={c}/><div><strong>{c.name || 'Unnamed'}</strong>{c.city && <small className="muted">{c.city}</small>}{c.blocked && <span className="badge red">Blocked</span>}</div></div></td>
          <td>{c.phone && <small>{c.phone}</small>}{c.email && <small>{c.email}</small>}{!c.phone && !c.email && <small className="muted">Not on file</small>}</td>
          <td><strong>{c.itemsOrdered} item{c.itemsOrdered === 1 ? '' : 's'}</strong><small className="muted">{c.ordersPlaced} order{c.ordersPlaced === 1 ? '' : 's'}</small></td>
          <td>{c.itemsDelivered || <span className="muted">0</span>}</td>
          <td>{c.itemsReturned + c.itemsExchanged ? <><strong className="danger-text">{c.itemsReturned + c.itemsExchanged}</strong> <small className="muted">({c.returnRate}%)</small></> : <span className="muted">0</span>}</td>
          <td>{c.ordersCancelled || <span className="muted">0</span>}</td>
          <td>{money(c.spentPaise)}</td>
          <td><RiskBadge level={c.risk}/>{c.flags?.[0] && <small className="muted user-flag">{c.flags[0].text}</small>}</td>
          <td><small>{date(c.createdAt)}</small></td>
          <td onClick={e => e.stopPropagation()}><div className="row-actions">
            <button onClick={() => setOpen(c.id)}>View</button>
            {!readOnly && <button className={c.blocked ? '' : 'danger-text'} disabled={busy} onClick={() => onBlock(c, !c.blocked)}>{c.blocked ? 'Unblock' : 'Block'}</button>}
          </div></td>
        </tr>)}</tbody>
      </table></div>
      {!shown.length && <Empty text={customers.length ? 'No users match' : 'Your first user will show up here'}/>}
    </section>
  </>;
}

function Avatar({ user, big }) {
  const [broken, setBroken] = useState(false);
  return <span className={`user-avatar${big ? ' big' : ''}`}>{user.photoUrl && !broken ? <img src={user.photoUrl} alt="" onError={() => setBroken(true)}/> : initials(user.name)}</span>;
}

const TABS = [['products', 'Products'], ['orders', 'Orders'], ['addresses', 'Addresses'], ['reviews', 'Reviews'], ['support', 'Support'], ['wallet', 'Wallet'], ['linked', 'Same phone']];

function UserProfile({ id, back, busy, readOnly, profileBase, onBlock, openOther }) {
  const [view, setView] = useState(null), [error, setError] = useState(''), [tab, setTab] = useState('products'), [reload, setReload] = useState(0);
  useEffect(() => { setView(null); setError(''); setTab('products'); api(`${profileBase}/${id}`).then(setView).catch(e => setError(e.message)); }, [id, reload]);
  if (error) return <section className="panel"><div className="payout-head"><button className="text-button" onClick={back}><ArrowLeft size={16}/>All users</button></div><p className="danger-text" style={{ padding: 24 }}>{error}</p></section>;
  if (!view) return <section className="panel"><p className="muted" style={{ padding: 24 }}>Loading the user's record…</p></section>;
  const s = view.stats, r = view.risk;
  const back2 = s.itemsReturned + s.itemsExchanged;
  const block = async () => { await onBlock(view, !view.blocked); setReload(n => n + 1); };
  const count = { products: view.items.length, orders: view.orders.length, addresses: view.addresses.length, reviews: view.reviews.length, support: view.tickets.length, wallet: view.wallet?.transactions?.length || 0, linked: view.linkedAccounts.length };
  return <>
    <div className="payout-head">
      <button className="text-button" onClick={back}><ArrowLeft size={16}/>All users</button>
    </div>
    <section className="panel user-hero">
      <Avatar user={view} big/>
      <div className="user-hero-main">
        <h2>{view.name || 'Unnamed'} {view.blocked && <span className="badge red">Blocked</span>} {view.deletedAt && <span className="badge red">Account deleted</span>}</h2>
        <div className="user-facts">
          {view.phone && <span><Phone size={13}/>{view.phone}</span>}
          {view.email && <span><Mail size={13}/>{view.email}</span>}
          <span><CalendarDays size={13}/>Joined {date(view.createdAt)}</span>
          {s.lastOrderAt && <span><Package size={13}/>Last order {date(s.lastOrderAt)}</span>}
          {view.addresses[0] && <span><MapPin size={13}/>{view.addresses[0].city}, {view.addresses[0].state}</span>}
        </div>
        <small className="muted">Wishlist {view.wishlistCount} · Cart {view.cartCount} · Wallet {money(view.wallet?.balancePaise)}</small>
      </div>
      {!readOnly && <Button secondary disabled={busy} onClick={block}>{view.blocked ? 'Unblock user' : <><Ban size={15}/>Block user</>}</Button>}
    </section>

    <section className={`panel user-risk ${RISK[r.level]?.tone || ''}`}>
      <div className="user-risk-head">{r.level === 'HIGH' || r.level === 'MEDIUM' ? <AlertTriangle size={22}/> : <ShieldCheck size={22}/>}
        <div><strong>{RISK[r.level]?.label}</strong><small>{RISK[r.level]?.note}</small></div>
        <div className="user-rates"><span><b>{r.returnRate}%</b> sent back</span><span><b>{r.cancelRate}%</b> cancelled by them</span></div>
      </div>
      {r.flags.length ? <ul>{r.flags.map(f => <li key={f.code} className={f.level === 'HIGH' ? 'high' : ''}>{f.text}</li>)}</ul>
        : <p className="muted">{s.itemsDelivered ? 'No warning signs. Keeps what they order.' : 'Nothing delivered to this user yet, so there is nothing to judge.'}</p>}
    </section>

    <div className="stats user-stats">
      <Stat icon={Package} label="Ordered" value={s.itemsOrdered} note={`${s.ordersPlaced} order${s.ordersPlaced === 1 ? '' : 's'} · ${money(s.spentPaise)}`}/>
      <Stat icon={PackageCheck} label="Delivered" value={s.itemsDelivered} note={`${s.itemsOnTheWay} on the way · ${money(s.keptPaise)} kept`}/>
      <Stat icon={Undo2} label="Returned / exchanged" value={back2} note={`${s.itemsReturned} returned · ${s.itemsExchanged} exchanged${s.openReturns ? ` · ${s.openReturns} open` : ''}${s.rejectedClaims ? ` · ${s.rejectedClaims} rejected` : ''}`}/>
      <Stat icon={XCircle} label="Cancelled / refused" value={s.ordersCancelled + s.refusedDeliveries} note={`${s.ordersCancelled} cancelled (${s.cancelledByCustomer} by them) · ${s.refusedDeliveries} refused`}/>
    </div>

    <section className="panel">
      <div className="order-filters"><div className="tabs" style={{ margin: 0, width: 'auto', overflowX: 'auto' }}>{TABS.filter(([k]) => k !== 'linked' || count.linked).map(([k, label]) => <button key={k} type="button" className={tab === k ? 'selected' : ''} onClick={() => setTab(k)}>{label} ({count[k]})</button>)}</div></div>
      {tab === 'products' && <ProductLines items={view.items}/>}
      {tab === 'orders' && <Orders orders={view.orders}/>}
      {tab === 'addresses' && (view.addresses.length ? <div className="user-cards">{view.addresses.map(a => <div className="user-card" key={a.id}><strong>{a.name}</strong><span>{a.line1}</span><span>{a.city}, {a.state} {a.postalCode}</span><small className="muted"><Phone size={12}/> {a.phone}</small></div>)}</div> : <Empty text="No saved addresses"/>)}
      {tab === 'reviews' && (view.reviews.length ? <div className="table-scroll"><table><thead><tr><th>Product</th><th>Rating</th><th>Review</th><th>Date</th></tr></thead><tbody>{view.reviews.map(rv => <tr key={rv.id}>
        <td><div className="product-cell"><ProductImage product={rv.product}/><strong>{rv.product.name}</strong></div></td>
        <td><span className="user-stars"><Star size={13}/>{rv.rating}</span></td><td><small>{rv.comment}</small></td><td><small>{date(rv.createdAt)}</small></td></tr>)}</tbody></table></div> : <Empty text="No reviews written"/>)}
      {tab === 'support' && (view.tickets.length ? <div className="table-scroll"><table><thead><tr><th>Subject</th><th>Type</th><th>Order</th><th>Status</th><th>Opened</th></tr></thead><tbody>{view.tickets.map(t => <tr key={t.id}>
        <td><strong>{t.subject}</strong></td><td><small>{t.kind.replaceAll('_', ' ').toLowerCase()}</small></td><td><small>{t.orderId ? shortId(t.orderId) : '—'}</small></td><td><Badge>{t.status === 'RESOLVED' ? 'COMPLETED' : t.status}</Badge></td><td><small>{date(t.createdAt)}</small></td></tr>)}</tbody></table></div> : <Empty text="No support tickets"/>)}
      {tab === 'wallet' && <><p className="payout-intro">Balance <strong>{money(view.wallet?.balancePaise)}</strong>. Refunds for returned items land here.</p>
        {count.wallet ? <div className="table-scroll"><table><thead><tr><th>Date</th><th>What</th><th>Amount</th></tr></thead><tbody>{view.wallet.transactions.map(t => <tr key={t.id}>
          <td><small>{date(t.createdAt)}</small></td><td><small>{t.kind.replaceAll('_', ' ').toLowerCase()}</small></td><td className={t.amountPaise < 0 ? 'danger-text' : 'payout-due'}>{t.amountPaise < 0 ? '−' : '+'} {money(Math.abs(t.amountPaise))}</td></tr>)}</tbody></table></div> : <Empty text="No wallet activity"/>}</>}
      {tab === 'linked' && <><p className="payout-intro">These accounts use the same phone number, as their sign-in number or on a delivery address. It can be family ordering for each other, or one person with several accounts.</p>
        <div className="table-scroll"><table><thead><tr><th>User</th><th>Phone</th><th>Joined</th><th/></tr></thead><tbody>{view.linkedAccounts.map(u => <tr key={u.id}>
          <td><strong>{u.name || 'Unnamed'}</strong> {u.blocked && <span className="badge red">Blocked</span>}</td><td><small>{u.phone || '—'}</small></td><td><small>{date(u.createdAt)}</small></td>
          <td><div className="row-actions"><button onClick={() => openOther(u.id)}>Open</button></div></td></tr>)}</tbody></table></div></>}
    </section>
  </>;
}

// Every product the user ever ordered, one row per order line.
export function ProductLines({ items, hideShop = false }) {
  const [only, setOnly] = useState('ALL');
  const tally = items.reduce((m, i) => (m[i.outcome] = (m[i.outcome] || 0) + 1, m), {});
  const shown = only === 'ALL' ? items : items.filter(i => i.outcome === only);
  if (!items.length) return <Empty text="Nothing ordered yet"/>;
  return <>
    <div className="user-outcomes">{[['ALL', 'All', items.length], ...Object.keys(OUTCOME).filter(k => tally[k]).map(k => [k, OUTCOME[k].label, tally[k]])].map(([k, label, n]) =>
      <button key={k} type="button" className={only === k ? 'on' : ''} onClick={() => setOnly(k)}>{label} <b>{n}</b></button>)}</div>
    <div className="table-scroll"><table className="user-lines">
      <thead><tr><th>Product</th>{!hideShop && <th>Shop</th>}<th>Qty</th><th>Price</th><th>Ordered</th><th>What happened</th></tr></thead>
      <tbody>{shown.map(i => <tr key={i.id}>
        <td><div className="product-cell"><ProductImage product={{ images: [i.image], name: i.name }}/><div><strong>{i.name}</strong><small className="muted">{[i.size && `Size ${i.size}`, i.color, i.grade].filter(Boolean).join(' · ') || ' '}</small><small className="muted">Order {shortId(i.orderId)}</small></div></div></td>
        {!hideShop && <td><small>{i.shopName}</small></td>}
        <td>{i.quantity}</td>
        <td>{money(i.unitPaise * i.quantity)}</td>
        <td><small>{date(i.placedAt)}</small></td>
        <td><OutcomeBadge outcome={i.outcome}/>
          {i.refused && <small className="danger-text user-line-note">Parcel refused / came back</small>}
          {i.refund && <small className="user-line-note"><Repeat size={11}/> {i.refund.kind === 'EXCHANGE' ? 'Exchange' : 'Return'} {i.refund.status.replaceAll('_', ' ').toLowerCase()}: “{i.refund.reason}”{i.refund.exchangeNote ? ` · wants ${i.refund.exchangeNote}` : ''}</small>}
          {i.outcome === 'CANCELLED' && i.cancelledBy && <small className="muted user-line-note">Cancelled by {i.cancelledBy.toLowerCase()}</small>}
          {i.outcome === 'KEPT' && i.deliveredAt && <small className="muted user-line-note">Delivered {date(i.deliveredAt)}</small>}
        </td>
      </tr>)}</tbody>
    </table></div>
  </>;
}

function Orders({ orders }) {
  if (!orders.length) return <Empty text="No orders yet"/>;
  return <div className="table-scroll"><table>
    <thead><tr><th>Order</th><th>Placed</th><th>Items</th><th>Total</th><th>Payment</th><th>Deliver to</th><th>Status</th></tr></thead>
    <tbody>{orders.map(o => <tr key={o.id}>
      <td><strong>{shortId(o.id)}</strong>{o.couponCode && <small className="muted">Coupon {o.couponCode}</small>}</td>
      <td><small>{date(o.createdAt)}</small></td>
      <td>{o.itemCount}</td>
      <td>{money(o.totalPaise)}</td>
      <td><small>{o.paymentMethod}</small></td>
      <td><small>{o.address ? `${o.address.name} · ${o.address.city} ${o.address.postalCode}` : '—'}</small></td>
      <td><Badge>{o.status}</Badge>
        {o.status === 'CANCELLED' && <small className="muted user-line-note">By {(o.cancelledBy || 'unknown').toLowerCase()}{o.cancelReason ? `: ${o.cancelReason}` : ''}</small>}
        {o.status === 'DELIVERED' && o.deliveredAt && <small className="muted user-line-note">{date(o.deliveredAt)}</small>}
        {o.problems.map((p, n) => <small key={n} className="danger-text user-line-note">{p.title}</small>)}
      </td>
    </tr>)}</tbody>
  </table></div>;
}
