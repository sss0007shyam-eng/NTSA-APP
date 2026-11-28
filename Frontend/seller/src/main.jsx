import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LayoutDashboard, Package, ShoppingBag, LogOut, Plus, ArrowUpRight, ChevronRight, Check, Menu, ShieldCheck, Wallet, Store, Search, BadgeCheck, Truck, Image, X, Percent, PackageCheck, BarChart3, PieChart, LifeBuoy, Settings as SettingsIcon, Eye, EyeOff, TrendingUp, Bell, AlertTriangle, Smartphone, Laptop, RotateCcw, IndianRupee } from 'lucide-react';
import { api, money, paise, suggestCategory, deviceToken, rememberDevice } from './api';
import { Button, Field, PasswordField, Badge, Empty, Modal, Stat, ProductImage, CONDITION_LABEL } from './ui';
import { SellerEarningsPage } from './earnings';
import './style.css';

// The refurbished/used grades a shopper can be offered, cheapest intent first.
const GRADES = ['Fair', 'Good', 'Superb'];
const DAY = 86400000;
const fmtDay = d => new Date(d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
// From a seller's holiday start, the date they've said they'll be back, and
// the date their products drop off if they're not (a fixed 3-day grace).
function holidayDates(me) {
  if (!me?.holidayStart) return null;
  const start = new Date(me.holidayStart).getTime();
  return { backBy: fmtDay(start + (me.holidayDays || 0) * DAY), hideOn: fmtDay(start + 3 * DAY) };
}

/// The seller panel: its own site, signed into with the username and
/// password the NTSA admin hands out. A shop only ever sees its own stock
/// and its own sales here.
function App() {
  // An admin's "View dashboard" opens this site with ?token=... -- a real
  // seller-role token, so this just signs the browser in with it like any
  // other session, then drops it from the address bar.
  const [session, setSession] = useState(() => {
    const url = new URL(window.location.href);
    const fromAdmin = url.searchParams.get('token');
    if (fromAdmin) {
      sessionStorage.setItem('ntsa-token', fromAdmin);
      url.searchParams.delete('token');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
      return fromAdmin;
    }
    return sessionStorage.getItem('ntsa-token');
  });
  const [me, setMe] = useState(null), [page, setPage] = useState(() => { try { return sessionStorage.getItem('ntsa-page') || 'Overview'; } catch { return 'Overview'; } }), [penalties, setPenalties] = useState([]), [tickets, setTickets] = useState([]);
  const [products, setProducts] = useState([]), [orders, setOrders] = useState([]), [summary, setSummary] = useState(null), [categories, setCategories] = useState([]), [refunds, setRefunds] = useState([]);
  const [error, setError] = useState(''), [toast, setToast] = useState(''), [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false), [modal, setModal] = useState(null), [query, setQuery] = useState(''), [mobileNav, setMobileNav] = useState(false);
  const [cancelOrderId, setCancelOrderId] = useState(null);
  const [holidayOpen, setHolidayOpen] = useState(false), [holidayDays, setHolidayDays] = useState(2);
  const [orderView, setOrderView] = useState(null), [hiddenPages, setHiddenPages] = useState([]);
  const [notifs, setNotifs] = useState([]), [notifOpen, setNotifOpen] = useState(false), [problemsOnly, setProblemsOnly] = useState(false);
  // Courier alerts (out for delivery, failed, returning, customer problem).
  // Polled gently every minute; a missed poll is simply retried next time.
  useEffect(() => {
    if (!session) return;
    const pull = () => { if (!document.hidden) api('/seller/notifications').then(setNotifs).catch(() => {}); };
    pull();
    const id = setInterval(pull, 60000);
    return () => clearInterval(id);
  }, [session]);
  async function markNotifsRead() {
    try { await api('/seller/notifications/read', { method: 'POST' }); setNotifs(list => list.map(n => n.readAt ? n : { ...n, readAt: new Date().toISOString() })); } catch (e) { setError(e.message); }
  }

  function logout() { sessionStorage.removeItem('ntsa-token'); sessionStorage.removeItem('ntsa-page'); setSession(null); setMe(null); setModal(null); setError(''); }
  async function load() {
    setLoading(true);
    try {
      const [account, p, o, s, c, pen, tks, pg, rf] = await Promise.all([api('/me'), api('/seller/products'), api('/seller/orders'), api('/seller/summary'), api('/categories'), api('/seller/penalties'), api('/seller/support'), api('/panel/pages'), api('/seller/refunds')]);
      setMe(account); setProducts(p); setOrders(o); setSummary(s); setCategories(c); setPenalties(pen); setTickets(tks); setHiddenPages(pg.hidden || []); setRefunds(rf);
    } catch (e) { setError(e.message); } finally { setLoading(false); }
  }
  useEffect(() => { if (session) load(); }, [session]);
  useEffect(() => { if (toast) { const timer = setTimeout(() => setToast(''), 4500); return () => clearTimeout(timer); } }, [toast]);
  // Keeps every page live without a manual refresh -- orders and the summary
  // are what change under a seller, and only in the tab that's on screen (the
  // API rate-limits per IP). Paused while a modal is open so a reload never
  // yanks a form out from under someone mid-edit.
  async function refresh() {
    const [o, s, rf] = await Promise.all([api('/seller/orders'), api('/seller/summary'), api('/seller/refunds')]);
    setOrders(o); setSummary(s); setRefunds(rf);
  }
  const pollingRef = useRef(false);
  useEffect(() => {
    if (!session) return;
    const busyNow = () => pollingRef.current || modal || cancelOrderId || document.hidden;
    const tick = async () => {
      if (busyNow()) return;
      pollingRef.current = true;
      // A missed background poll isn't worth an error banner; the next one retries.
      try { await refresh(); } catch {} finally { pollingRef.current = false; }
    };
    const id = setInterval(tick, 10000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, [session, modal, cancelOrderId]);
  async function action(fn, message = 'Changes saved') {
    if (busy) return; setBusy(true); setError('');
    try { await fn(); setToast(message); await load(); setModal(null); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  // A line needs packing once it's PLACED and this shop hasn't ticked it off
  // yet -- NTSA's own stock never shows up here, only ever the seller's own.
  const toPack = orders.filter(o => o.status === 'PLACED' && !o.packedAt);
  // Overview is always on; the admin can hide any of the rest from the Pages screen.
  const allNav = [['Overview', LayoutDashboard, 'overview'], ['My products', Package, 'products'], ['My orders', ShoppingBag, 'orders'], ['Earnings', IndianRupee, 'earnings'], ['Returns', RotateCcw, 'returns'], ['To pack', PackageCheck, 'topack'], ['Support', LifeBuoy, 'support'], ['Settings', SettingsIcon, 'settings']];
  const nav = allNav.filter(([, , key]) => key === 'overview' || !hiddenPages.includes(key));
  const unreadCount = notifs.filter(n => !n.readAt).length;
  // Jump to the order a notification is about, if it's one of this shop's lines.
  function openNotif(n) {
    setNotifOpen(false);
    const line = orders.find(o => o.orderId === n.entityId);
    if (line) { go('My orders'); setOrderView(line); }
  }
  const problemOrders = orders.filter(hasProblem);
  // Only the undecided ones are worth a badge -- a settled return is history.
  const pendingReturns = refunds.filter(r => r.status === 'REQUESTED');
  const openTickets = tickets.filter(t => t.status === 'OPEN').length;
  const shown = products.filter(p => `${p.name} ${p.category?.name}`.toLowerCase().includes(query.toLowerCase()));
  // Units sold per product (cancelled lines left out), so the list can show
  // what's moving and rank demand against the shop's best seller.
  const soldByProduct = {};
  for (const o of orders) if (o.status !== 'CANCELLED') soldByProduct[o.productId] = (soldByProduct[o.productId] || 0) + o.quantity;
  const topSold = Math.max(1, ...Object.values(soldByProduct));
  const demandOf = id => { const s = soldByProduct[id] || 0; if (!s) return null; return s >= topSold * 0.66 ? 'High' : s <= topSold * 0.33 ? 'Low' : 'Medium'; };
  function go(name) { setPage(name); try { sessionStorage.setItem('ntsa-page', name); } catch {} setQuery(''); setMobileNav(false); }
  // If the admin hides the page you're on, fall back to Overview.
  useEffect(() => { if (!nav.some(([name]) => name === page)) setPage('Overview'); }, [hiddenPages]);

  // Only after every hook above has run: returning earlier made the hook count
  // differ between the login screen and the signed-in panel, and React blanked
  // the whole page right after sign-in.
  if (!session) return <Login onLogin={token => { sessionStorage.setItem('ntsa-token', token); setSession(token); }}/>;

  return <div className="app-shell">
    <aside className={mobileNav ? 'sidebar open' : 'sidebar'}>
      <div className="brand"><img className="brand-logo" src="/ntsa_logo.png" alt="NTSA"/></div>
      <div className="workspace-label">SELLER WORKSPACE</div>
      <nav>{nav.map(([name, Icon]) => <button key={name} className={page === name ? 'nav-item active' : 'nav-item'} onClick={() => go(name)}><Icon size={19}/><span>{name}</span>{name === 'My orders' && orders.length > 0 && <small>{orders.length}</small>}{name === 'Returns' && pendingReturns.length > 0 && <small>{pendingReturns.length}</small>}{name === 'To pack' && toPack.length > 0 && <small>{toPack.length}</small>}{name === 'Support' && openTickets > 0 && <small>{openTickets}</small>}</button>)}</nav>
      <div className="sidebar-note"><ShieldCheck size={24}/><strong>{me?.onHoliday ? 'You are on holiday.' : 'Your shop on NTSA.'}</strong><p>{me?.onHoliday ? 'Deliveries are quoted a little later. Come back within 3 days or your products hide from shoppers.' : 'Going away? Put your shop on hold so deliveries are quoted later.'}</p><button className="text-button" style={{ color: me?.onHoliday ? '#ffb45d' : '#86a4b5', marginTop: 10 }} disabled={busy} onClick={() => me?.onHoliday ? action(() => api('/seller/holiday', { method: 'POST', body: { onHoliday: false } }), 'Welcome back — your shop is live') : setHolidayOpen(true)}>{me?.onHoliday ? 'End holiday & go live' : 'Go on holiday'}</button></div>
      <button className="nav-item signout" onClick={logout}><LogOut size={18}/>Sign out</button>
    </aside>
    <div className="main">
      <header className="topbar">
        <div className="breadcrumb"><button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMobileNav(!mobileNav)}><Menu/></button><span>Seller</span><ChevronRight size={14}/><strong>{page}</strong></div>
        <div className="account">
          <div className="notif">
            <button className="icon-button notif-bell" aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`} onClick={() => setNotifOpen(!notifOpen)}><Bell size={18}/>{unreadCount > 0 && <span className="notif-count">{unreadCount > 9 ? '9+' : unreadCount}</span>}</button>
            {notifOpen && <>
              <div className="notif-backdrop" onClick={() => setNotifOpen(false)}/>
              <div className="notif-panel" role="dialog" aria-label="Notifications">
                <div className="notif-head"><strong>Notifications</strong>{unreadCount > 0 && <button className="text-button" onClick={markNotifsRead}>Mark all read</button>}</div>
                <div className="notif-list">{notifs.length ? notifs.map(n => <button key={n.id} className={`notif-item ${n.readAt ? '' : 'unread'} ${BAD_EVENTS.includes(n.type) ? 'bad' : ''}`} onClick={() => openNotif(n)}>
                  <strong>{n.title}</strong>{n.body && <p>{n.body}</p>}<small>{new Date(n.createdAt).toLocaleString('en-IN')}</small>
                </button>) : <Empty text="No alerts yet"/>}</div>
              </div>
            </>}
          </div>
          {(me?.gstVerified || me?.aadharVerified) && <span className="badge green"><BadgeCheck size={12}/> Verified</span>}
          <span className="online-dot"/><span>{me?.shopName || 'Your shop'}</span>
          <span className="avatar">{(me?.shopName || 'S').slice(0, 2).toUpperCase()}</span>
        </div>
      </header>
      <main className="content">
        <div className="page-heading">
          <div>
            <div className="eyebrow">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
            <h1>{page === 'Overview' ? 'A good day to sell.' : page}</h1>
            {page === 'Overview' && <p>Here's how your shop is doing on NTSA.</p>}
          </div>
          {page === 'My products' && <Button onClick={() => setModal({ data: null })}><Plus size={17}/>Add product</Button>}
        </div>
        {me?.onHoliday && <div className="holiday-banner"><Truck size={18}/><span><strong>You're on holiday{holidayDates(me) ? ` — back by ${holidayDates(me).backBy}` : ''}.</strong> Deliveries on your products are quoted {me.holidayDays} day{me.holidayDays === 1 ? '' : 's'} later. {holidayDates(me) ? `Come back by ${holidayDates(me).hideOn} or your products hide from shoppers.` : 'Come back within 3 days or your products hide from shoppers.'} Existing orders still need to be packed and delivered.</span><Button disabled={busy} onClick={() => action(() => api('/seller/holiday', { method: 'POST', body: { onHoliday: false } }), 'Welcome back — your shop is live')}>End holiday</Button></div>}
        {error && <div role="alert" className="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss">✕</button></div>}
        {loading && !me ? <Empty text="Loading your shop…"/> : <>

          {page === 'Overview' && <>
            <section className="hero">
              <div>
                <div className="hero-kicker"><span/> YOUR SHOP, AT A GLANCE</div>
                <h2>{me?.shopName || 'Your shop'}</h2>
                <p>{summary?.products ?? 0} product(s) listed · {summary?.orders ?? 0} order(s) so far.</p>
                <Button onClick={() => go('My products')}>Manage your products<ArrowUpRight size={17}/></Button>
              </div>
              <div className="hero-art" aria-hidden="true"><div className="orbit"/><div className="parcel parcel-back"/><div className="parcel parcel-front"><Store size={52} strokeWidth={1.2}/></div><div className="art-tag"><Check size={15}/>Selling on NTSA</div><span className="sparkle">✦</span></div>
            </section>
            <div className="stats">
              <Stat icon={Wallet} label="Earned" value={money(summary?.earnedPaise)} note={`${summary?.penaltyPaise ? `After NTSA's commission and ${money(summary.penaltyPaise)} in penalties` : "After NTSA's commission, from delivered orders"}${summary?.returnedPaise ? ` · ${money(summary.returnedPaise)} returned to customers, not counted` : ''}`}/>
              <Stat icon={Percent} label="Commission paid" value={money(summary?.commissionPaise)} note={`NTSA's ${summary?.commissionPercent ?? 0}% on delivered orders`}/>
              <Stat icon={Truck} label="On the way" value={money(summary?.awaitingPaise)} note="Ordered, not yet delivered"/>
              <Stat icon={ShoppingBag} label="Pieces sold" value={summary?.piecesSold ?? 0} note={`Across ${summary?.orders ?? 0} order(s)`}/>
              <Stat icon={Package} label="Products listed" value={summary?.products ?? 0} note={`${summary?.outOfStock ?? 0} out of stock`}/>
            </div>
            <div className="chart-grid">
              <section className="panel">
                <div className="panel-heading"><div><h2>Sales, last 14 days</h2><p>What buyers ordered from your shop each day</p></div><BarChart3 size={20}/></div>
                <SalesChart orders={orders}/>
              </section>
              <section className="panel">
                <div className="panel-heading"><div><h2>Order status</h2><p>Where your orders stand right now</p></div><PieChart size={20}/></div>
                <StatusDonut orders={orders}/>
              </section>
            </div>
            <div className="chart-grid" style={{ marginBottom: 22 }}>
              <section className="panel">
                <div className="panel-heading"><div><h2>Settlement</h2><p>How your delivered sales become what NTSA pays you</p></div><Wallet size={20}/></div>
                <div style={{ padding: '18px 24px' }}>
                  <div className="settle-row"><span>Delivered sales (gross)</span><strong>{money(summary?.deliveredGrossPaise)}</strong></div>
                  {summary?.gstPaise > 0 && <div className="settle-row"><span>Product GST (NTSA files it)</span><span className="danger-text">− {money(summary.gstPaise)}</span></div>}
                  <div className="settle-row"><span>NTSA commission</span><span className="danger-text">− {money(summary?.commissionPaise)}</span></div>
                  {summary?.chargesPaise > 0 && <div className="settle-row"><span>GST on commission, delivery & fees</span><span className="danger-text">− {money(summary.chargesPaise)}</span></div>}
                  <div className="settle-row"><span>Penalties</span><span className="danger-text">− {money(summary?.penaltyPaise)}</span></div>
                  <div className="settle-row settle-total"><strong>You get paid</strong><strong>{money(summary?.earnedPaise)}</strong></div>
                  <p className="muted" style={{ marginTop: 12, marginBottom: 0 }}>{summary?.paidOutPaise ? `${money(summary.paidOutPaise)} already paid to you. ` : ''}{money(summary?.awaitingPaise)} more is on the way (ordered, not yet delivered). <button className="text-button" onClick={() => go('Earnings')}>See every charge</button></p>
                </div>
              </section>
              <section className="panel">
                <div className="panel-heading"><div><h2>Performance</h2><p>How your shop is doing — keep these healthy</p></div><BadgeCheck size={20}/></div>
                <div style={{ padding: '18px 24px' }}>
                  <div className="settle-row"><span>Shop rating</span><strong>{summary?.avgRating ? `★ ${summary.avgRating.toFixed(1)} (${summary.ratingCount})` : 'No reviews yet'}</strong></div>
                  <div className="settle-row"><span>Cancellation rate</span><strong className={summary?.cancelRate > 10 ? 'danger-text' : ''}>{summary?.cancelRate ?? 0}%</strong></div>
                  <div className="settle-row"><span>Refund/return rate</span><strong className={summary?.refundRate > 10 ? 'danger-text' : ''}>{summary?.refundRate ?? 0}%</strong></div>
                  <div className="settle-row"><span>Delivered orders</span><strong>{summary?.deliveredOrders ?? 0}</strong></div>
                  <p className="muted" style={{ marginTop: 12, marginBottom: 0 }}>A high cancellation or refund rate can lead to penalties. Pack on time and describe items accurately.</p>
                </div>
              </section>
            </div>
            {penalties.length > 0 && <section className="panel" style={{ marginBottom: 22, border: '1px solid #f0d2cc' }}>
              <div className="panel-heading"><div><h2>Penalties</h2><p>Fines NTSA has applied, and what each was for. These are deducted from your earnings.</p></div><strong className="danger-text">{money(summary?.penaltyPaise)}</strong></div>
              <div className="table-scroll"><table><thead><tr><th>Date</th><th>Amount</th><th>Reason</th></tr></thead>
                <tbody>{penalties.map(p => <tr key={p.id}><td><small>{new Date(p.createdAt).toLocaleDateString('en-IN')}</small></td><td><strong className="danger-text">{money(p.amountPaise)}</strong></td><td>{p.reason}</td></tr>)}</tbody>
              </table></div>
            </section>}
            <div className="overview-grid">
              <section className="panel">
                <div className="panel-heading"><div><h2>Recent orders</h2><p>Your latest sales</p></div><button className="text-button" onClick={() => go('My orders')}>View all<ArrowUpRight size={14}/></button></div>
                <OrderTable orders={orders.slice(0, 6)}/>
              </section>
              <section className="panel stock-panel">
                <div className="panel-heading"><div><h2>Stock watch</h2><p>What is running low</p></div><Package size={20}/></div>
                {products.length ? [...products].sort((a, b) => a.stock - b.stock).slice(0, 6).map(p => <div className="stock-row" key={p.id}>
                  <ProductImage product={p}/>
                  <div><strong>{p.name}</strong><small>{p.category?.name}</small></div>
                  <Badge>{p.stock === 0 ? 'Out of stock' : `${p.stock} left`}</Badge>
                </div>) : <Empty text="Add your first product"/>}
              </section>
            </div>
          </>}

          {page === 'My products' && <section className="panel">
            <div className="panel-heading">
              <div><h2>My products <span className="count">{products.length}</span></h2><p>Only your own stock. The NTSA team's products are not shown here.</p></div>
              <div className="search"><Search size={17}/><input aria-label="Search products" placeholder="Search products or categories…" value={query} onChange={e => setQuery(e.target.value)}/></div>
            </div>
            <div className="table-scroll"><table>
              <thead><tr><th>Product</th><th>Price</th><th>Stock</th><th>Sold · demand</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>{shown.map(p => { const sold = soldByProduct[p.id] || 0, demand = demandOf(p.id); return <tr key={p.id} className={p.active === false ? 'row-hidden' : ''}>
                <td><div className="product-cell"><ProductImage product={p}/><div><strong>{p.name}</strong><small>{p.category?.name}{p.condition && p.condition !== 'NEW' ? ` · ${CONDITION_LABEL[p.condition]}` : ''}</small></div></div></td>
                <td><strong>{money(p.pricePaise)}</strong>{p.mrpPaise ? <small>MRP {money(p.mrpPaise)}</small> : null}</td>
                <td><Badge>{p.stock === 0 ? 'Out of stock' : `${p.stock} units`}</Badge></td>
                <td>{sold ? <><strong>{sold} sold</strong>{demand && <span className={`demand-tag ${demand.toLowerCase()}`}><TrendingUp size={12}/>{demand}</span>}</> : <small className="muted">No sales yet</small>}</td>
                <td><Badge>{p.active === false ? 'Disabled' : 'Active'}</Badge></td>
                <td><div className="row-actions">
                  <button onClick={() => setModal({ data: p })}>Edit</button>
                  {p.active === false
                    ? <button disabled={busy} onClick={() => action(() => api(`/seller/products/${p.id}/visibility`, { method: 'POST', body: { active: true } }), `“${p.name}” is back on the shop`)}><Eye size={14}/>Show</button>
                    : <button disabled={busy} onClick={() => action(() => api(`/seller/products/${p.id}/visibility`, { method: 'POST', body: { active: false } }), `“${p.name}” hidden from shoppers`)}><EyeOff size={14}/>Hide</button>}
                  <button disabled={busy} onClick={() => action(() => api(`/seller/products/${p.id}/duplicate`, { method: 'POST' }), `Copied “${p.name}” — it's hidden; edit it, then show it`)}>Duplicate</button>
                  <button className="danger-text" onClick={() => action(() => api(`/seller/products/${p.id}`, { method: 'DELETE' }), 'Product removed')}>Remove</button>
                </div></td>
              </tr>; })}</tbody>
            </table></div>
            {!shown.length && <Empty text={products.length ? 'No products found' : 'Add the first thing you want to sell'}/>}
          </section>}

          {page === 'My orders' && <section className="panel">
            <div className="panel-heading"><div><h2>My orders <span className="count">{orders.length}</span></h2><p>Every line a buyer has ordered from your shop. Click one to track it. NTSA packs and delivers.</p></div><div className="row-actions"><button className={`filter-toggle ${problemsOnly ? 'on' : ''}`} onClick={() => setProblemsOnly(!problemsOnly)}>Needs attention ({problemOrders.length})</button><button className="text-button" onClick={load}>Refresh</button></div></div>
            <OrderTable orders={problemsOnly ? problemOrders : orders} full onCancel={setCancelOrderId} onOpen={setOrderView}/>
          </section>}

          {page === 'Earnings' && <SellerEarningsPage/>}
          {page === 'Returns' && <SellerReturnsPage refunds={refunds} pending={pendingReturns} onRefresh={load}/>}

          {page === 'To pack' && <section className="panel">
            <div className="panel-heading"><div><h2>To pack <span className="count">{toPack.length}</span></h2><p>Pack your own lines and tick them off. NTSA still delivers everything.</p></div><button className="text-button" onClick={load}>Refresh</button></div>
            {toPack.length ? <div className="table-scroll"><table>
              <thead><tr><th>Item</th><th>Order</th><th>Customer</th><th>Qty</th><th>Action</th></tr></thead>
              <tbody>{toPack.map(o => <tr key={o.id}>
                <td><div className="product-cell">{o.image ? <img className="product-image" src={o.image} alt=""/> : <div className="product-image placeholder"><Package/></div>}<div><strong>{o.name}</strong>{(o.size || o.color) && <small>{[o.size, o.color].filter(Boolean).join(' · ')}</small>}</div></div></td>
                <td><strong>#{o.orderId.slice(0, 10).toUpperCase()}</strong><small>{new Date(o.placedAt).toLocaleDateString('en-IN')}</small></td>
                <td>{o.buyerName ? <><strong>{o.buyerName}</strong>{o.address && <small>{o.address.city}, {o.address.state} {o.address.postalCode}</small>}</> : <span className="muted">—</span>}</td>
                <td>{o.quantity}</td>
                <td><Button disabled={busy} onClick={() => action(() => api(`/seller/orders/${o.id}/pack`, { method: 'POST' }), 'Marked packed')}><Check size={16}/>Mark packed</Button></td>
              </tr>)}</tbody>
            </table></div> : <Empty text="Nothing waiting on you right now"/>}
          </section>}
          {page === 'Support' && <SellerSupportPage tickets={tickets} busy={busy}
            onRaise={(body, done) => action(async () => { await api('/seller/support', { method: 'POST', body }); done(); }, 'Sent to the NTSA team')}
            onReply={(t, body, done) => action(async () => { await api(`/seller/support/${t.id}/message`, { method: 'POST', body: { body } }); done(); })}
            onRate={(t, rating, feedback, done) => action(async () => { await api(`/seller/support/${t.id}/rate`, { method: 'POST', body: { rating, feedback } }); done(); }, 'Thanks for the feedback')}/>}
          {page === 'Settings' && <SellerSettingsPage me={me} busy={busy} action={action} onHoliday={() => me?.onHoliday ? action(() => api('/seller/holiday', { method: 'POST', body: { onHoliday: false } }), 'Welcome back — your shop is live') : setHolidayOpen(true)} onPasswordChanged={() => logout()}/>}
        </>}
        <footer>NTSA <span>·</span> Seller panel<span className="footer-right">Your shop, your customers</span></footer>
      </main>
    </div>
    {toast && <div role="status" className="toast"><Check size={18}/>{toast}</div>}
    {modal && <Modal title={modal.data ? 'Edit product' : 'New product'} close={() => !busy && setModal(null)}>
      {error && <div role="alert" className="alert">{error}</div>}
      <ProductEditor data={modal.data} categories={categories} busy={busy} onSubmit={body => action(
        () => api(`/seller/products${modal.data ? `/${modal.data.id}` : ''}`, { method: modal.data ? 'PUT' : 'POST', body }),
        modal.data ? 'Product updated' : 'Product added',
      )}/>
    </Modal>}
    {cancelOrderId && <Modal title="Cancel this order?" close={() => !busy && setCancelOrderId(null)}>
      {error && <div role="alert" className="alert">{error}</div>}
      <p className="muted">Only works when every line in this order is your own stock. Stock will be put back.</p>
      <form className="editor" onSubmit={e => {
        e.preventDefault();
        const reason = new FormData(e.target).get('reason');
        action(async () => { await api(`/seller/orders/${cancelOrderId}/cancel`, { method: 'POST', body: { reason } }); setCancelOrderId(null); }, 'Order cancelled, stock put back');
      }}>
        <Field label="Why is this order being cancelled?"><textarea name="reason" required maxLength={300} rows={2} placeholder="e.g. Out of stock"/></Field>
        <div style={{ display: 'flex', gap: 10 }}><Button secondary type="button" onClick={() => setCancelOrderId(null)}>Keep order</Button><Button disabled={busy}>Cancel this order</Button></div>
      </form>
    </Modal>}
    {holidayOpen && <Modal title="Go on holiday" close={() => !busy && setHolidayOpen(false)}>
      {error && <div role="alert" className="alert">{error}</div>}
      <p className="muted">While you're away, deliveries on your products are quoted this many days later. If you don't come back within 3 days, your products hide from shoppers until you do.</p>
      <form className="editor" onSubmit={e => { e.preventDefault(); action(async () => { await api('/seller/holiday', { method: 'POST', body: { onHoliday: true, days: holidayDays } }); setHolidayOpen(false); }, 'Your shop is on holiday'); }}>
        <Field label="How many days?" type="number" min="1" max="30" value={holidayDays} onChange={e => setHolidayDays(Math.max(1, Math.min(30, Number(e.target.value) || 1)))}/>
        <div style={{ display: 'flex', gap: 10 }}><Button secondary type="button" onClick={() => setHolidayOpen(false)}>Cancel</Button><Button disabled={busy}>Start holiday</Button></div>
      </form>
    </Modal>}
    {orderView && <Modal title={`Order #${orderView.orderId.slice(0, 10).toUpperCase()}`} close={() => setOrderView(null)}>
      <SellerOrderDetail order={orders.find(o => o.id === orderView.id) || orderView} onSupport={() => { setOrderView(null); go('Support'); }}/>
    </Modal>}
  </div>;
}

// The seller's help desk: raise a request to the NTSA support team, follow the
// back-and-forth, and rate how it was handled once it's resolved.
function SellerSupportPage({ tickets, busy, onRaise, onReply, onRate }) {
  const [raising, setRaising] = useState(false);
  const [openId, setOpenId] = useState(tickets[0]?.id || null);
  return <>
    <section className="panel" style={{ marginBottom: 22 }}>
      <div className="panel-heading">
        <div><h2>Support <span className="count">{tickets.filter(t => t.status === 'OPEN').length} open</span></h2><p>Stuck on something? Raise it with the NTSA team and track the reply here.</p></div>
        {!raising && <Button onClick={() => setRaising(true)}><Plus size={17}/>New request</Button>}
      </div>
      {raising && <form className="editor" style={{ padding: '18px 24px' }} onSubmit={e => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.target));
        if (!f.subject.trim() || !f.body.trim()) return;
        onRaise({ subject: f.subject.trim(), body: f.body.trim() }, () => setRaising(false));
      }}>
        <Field label="Subject" name="subject" required maxLength={120} placeholder="e.g. A payout looks wrong"/>
        <Field label="Tell us what's going on"><textarea name="body" required maxLength={2000} rows={4} placeholder="Share as much detail as you can…"/></Field>
        <div style={{ display: 'flex', gap: 10 }}><Button secondary type="button" onClick={() => setRaising(false)}>Cancel</Button><Button disabled={busy}>Send to NTSA</Button></div>
      </form>}
    </section>
    <section className="panel">
      <div className="panel-heading"><div><h2>Your requests</h2><p>Every conversation you've had with the team.</p></div></div>
      {tickets.length ? <div className="ticket-list">{tickets.map(t => <div key={t.id} className="ticket-card">
        <button className="ticket-card-head" onClick={() => setOpenId(openId === t.id ? null : t.id)}>
          <div><strong>{t.subject}</strong><small>Updated {new Date(t.updatedAt).toLocaleString('en-IN')}</small></div>
          <div className="ticket-card-head-right"><Badge>{t.status === 'OPEN' ? 'Open' : 'Resolved'}</Badge><ChevronRight size={16} className={openId === t.id ? 'rot' : ''}/></div>
        </button>
        {openId === t.id && <SellerTicketThread ticket={t} busy={busy} onReply={onReply} onRate={onRate}/>}
      </div>)}</div> : <Empty text="No requests yet — raise one above if you need a hand"/>}
    </section>
  </>;
}
function SellerTicketThread({ ticket, busy, onReply, onRate }) {
  const [text, setText] = useState('');
  const [rating, setRating] = useState(5);
  const msgs = ticket.messages || [];
  return <div className="support-thread">
    <div className="support-messages">
      {msgs.map((m, i) => <div key={i} className={`support-msg ${m.sender === 'SELLER' ? 'from-support' : 'from-seller'}`}>
        <div className="support-msg-head"><strong>{m.sender === 'SELLER' ? 'You' : (m.name || 'NTSA support')}</strong><small>{new Date(m.at).toLocaleString('en-IN')}</small></div>
        <p>{m.body}</p>
      </div>)}
    </div>
    {ticket.status === 'OPEN' ? <form className="support-reply" onSubmit={e => { e.preventDefault(); const body = text.trim(); if (!body) return; onReply(ticket, body, () => setText('')); }}>
      <textarea value={text} onChange={e => setText(e.target.value)} rows={2} maxLength={2000} placeholder="Add more detail or a reply…"/>
      <div className="support-reply-actions"><Button disabled={busy || !text.trim()}>Send reply</Button></div>
    </form> : ticket.rating ? <p className="muted">You rated this {'★'.repeat(ticket.rating)}{ticket.feedback ? ` — “${ticket.feedback}”` : ''}. Thanks!</p>
      : <form className="support-reply" onSubmit={e => { e.preventDefault(); const feedback = new FormData(e.target).get('feedback').trim(); onRate(ticket, Number(rating), feedback, () => {}); }}>
        <p className="muted">This request is resolved. How did we do?</p>
        <div className="support-reply-actions" style={{ marginBottom: 8 }}>{[5, 4, 3, 2, 1].map(n => <button key={n} type="button" className={`star-btn ${n <= rating ? 'on' : ''}`} onClick={() => setRating(n)} aria-label={`${n} stars`}>★</button>)}</div>
        <textarea name="feedback" rows={2} maxLength={500} placeholder="Anything you'd like to add? (optional)"/>
        <div className="support-reply-actions"><Button disabled={busy}>Submit rating</Button></div>
      </form>}
  </div>;
}
// The seller's own settings: who they are, holiday mode, and their password.
function SellerSettingsPage({ me, busy, action, onHoliday, onPasswordChanged }) {
  const [error, setError] = useState('');
  const verified = (ok, label) => <span className={`verify-chip ${ok ? 'ok' : ''}`}>{ok ? <Check size={12}/> : null}{label} {ok ? 'verified' : 'pending'}</span>;
  return <>
    <section className="panel" style={{ marginBottom: 22 }}>
      <div className="panel-heading"><div><h2>Your shop</h2><p>The details NTSA has on file for your shop.</p></div></div>
      <div style={{ padding: '18px 24px' }}>
        <div className="settle-row"><span>Shop name</span><strong>{me?.shopName || '—'}</strong></div>
        <div className="settle-row"><span>Owner</span><strong>{me?.ownerName || '—'}</strong></div>
        <div className="settle-row"><span>Email</span><strong>{me?.email || '—'}</strong></div>
        <div className="settle-row"><span>Phone</span><strong>{me?.phone || '—'}</strong></div>
        <div className="settle-row"><span>NTSA commission</span><strong>{me?.commissionPercent ?? 0}%</strong></div>
        <div className="settle-row"><span>Verification</span><span style={{ display: 'flex', gap: 8 }}>{verified(me?.gstVerified, 'GST')}{verified(me?.aadharVerified, 'Aadhaar')}</span></div>
      </div>
    </section>
    <section className="panel" style={{ marginBottom: 22 }}>
      <div className="panel-heading"><div><h2>Holiday mode</h2><p>Going away? Pause your shop — deliveries are quoted later and your products hide if you're gone over 3 days.</p></div></div>
      <div style={{ padding: '18px 24px' }}>
        <div className="settle-row"><span>Status</span><strong>{me?.onHoliday ? `On holiday${me.holidayDays ? ` (${me.holidayDays} days)` : ''}` : 'Live — open for orders'}</strong></div>
        <Button secondary={!me?.onHoliday} onClick={onHoliday} disabled={busy} style={{ marginTop: 12 }}>{me?.onHoliday ? 'End holiday & go live' : 'Go on holiday'}</Button>
      </div>
    </section>
    <SellerDevices busy={busy} action={action} onRevoked={onPasswordChanged}/>
    <section className="panel">
      <div className="panel-heading"><div><h2>Change password</h2><p>Changing it signs you out of every other device.</p></div></div>
      <form className="editor" style={{ padding: '18px 24px' }} onSubmit={e => {
        e.preventDefault(); setError('');
        const f = Object.fromEntries(new FormData(e.target));
        if (f.newPassword !== f.confirm) { setError('The new passwords do not match'); return; }
        action(async () => { await api('/me/password', { method: 'POST', body: { currentPassword: f.current, newPassword: f.newPassword } }); e.target.reset(); onPasswordChanged(); }, 'Password changed — please sign in again');
      }}>
        <PasswordField label="Current password" name="current" required autoComplete="current-password"/>
        <PasswordField label="New password (min 8 characters)" name="newPassword" required minLength={8} autoComplete="new-password"/>
        <PasswordField label="Confirm new password" name="confirm" required minLength={8} autoComplete="new-password"/>
        {error && <div role="alert" className="alert">{error}</div>}
        <Button disabled={busy}>Change password</Button>
      </form>
    </section>
  </>;
}
/// Where this shop is signed in. A device the seller doesn't recognise is the
/// first sign that someone else has their password, so the list is theirs to
/// clear without waiting for the admin.
function SellerDevices({ busy, action, onRevoked }) {
  const [devices, setDevices] = useState(null);
  useEffect(() => { api('/seller/devices').then(setDevices).catch(() => setDevices([])); }, []);
  return <section className="panel" style={{ marginBottom: 22 }}>
    <div className="panel-heading"><div><h2>Devices</h2><p>The laptops and phones signed in to your shop. Signing in on a new one sends a code to your registered number.</p></div></div>
    <div className="table-scroll"><table><thead><tr><th>Device</th><th>First used</th><th>Last used</th><th/></tr></thead><tbody>
      {(devices || []).map(d => <tr key={d.id}>
        <td><strong style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{/Android|iPhone/.test(d.label) ? <Smartphone size={15}/> : <Laptop size={15}/>}{d.label}</strong>{d.lastIp && <small className="muted">{d.lastIp}</small>}</td>
        <td><small>{new Date(d.createdAt).toLocaleString('en-IN')}</small></td>
        <td><small>{new Date(d.lastUsedAt).toLocaleString('en-IN')}</small></td>
        {/* The session version is per account, not per device, so removing one
            signs every device out -- said plainly rather than surprising the
            seller. The ones they kept sign back in with no code. */}
        <td><div className="row-actions"><button className="danger-text" disabled={busy} onClick={() => action(async () => { await api(`/seller/devices/${d.id}`, { method: 'DELETE' }); onRevoked(); }, 'Device removed — please sign in again')}>Remove &amp; sign out everywhere</button></div></td>
      </tr>)}
    </tbody></table></div>
    {devices && !devices.length && <Empty text="No devices on record yet"/>}
  </section>;
}
// A dependency-free bar chart of the last 14 days' sales, drawn straight from
// the seller's own order lines (gross value, cancelled lines left out). Kept as
// inline SVG so the seller panel stays a tiny bundle with no chart library.
function SalesChart({ orders }) {
  const days = [];
  for (let i = 13; i >= 0; i--) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i); days.push(d); }
  const key = d => new Date(d).toISOString().slice(0, 10);
  const totals = Object.create(null);
  for (const o of orders) if (o.status !== 'CANCELLED') totals[key(o.placedAt)] = (totals[key(o.placedAt)] || 0) + (o.grossPaise ?? o.unitPaise * o.quantity);
  const data = days.map(d => ({ d, paise: totals[key(d)] || 0 }));
  const max = Math.max(1, ...data.map(x => x.paise));
  const total = data.reduce((s, x) => s + x.paise, 0);
  if (!total) return <Empty text="No sales in the last 14 days yet"/>;
  return <div className="bar-chart">
    <div className="bar-chart-total">{money(total)}<small>total, last 14 days</small></div>
    <div className="bars">{data.map((x, i) => <div key={i} className="bar-col" title={`${x.d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}: ${money(x.paise)}`}>
      <div className="bar" style={{ height: `${Math.round((x.paise / max) * 100)}%` }}/>
      {(i % 2 === 0) && <small>{x.d.getDate()}</small>}
    </div>)}</div>
  </div>;
}
// Order-status mix as an SVG donut, one order counted once (by its id).
function StatusDonut({ orders }) {
  const COLORS = { PLACED: '#e0a63a', PACKED: '#3f86c7', DELIVERED: '#499b76', CANCELLED: '#b4544b' };
  const seen = new Set(), counts = {};
  for (const o of orders) { if (seen.has(o.orderId)) continue; seen.add(o.orderId); counts[o.status] = (counts[o.status] || 0) + 1; }
  const entries = Object.entries(counts).filter(([, n]) => n > 0);
  const total = entries.reduce((s, [, n]) => s + n, 0);
  if (!total) return <Empty text="No orders yet"/>;
  const R = 54, C = 2 * Math.PI * R; let offset = 0;
  return <div className="donut-wrap">
    <svg viewBox="0 0 140 140" className="donut">
      {entries.map(([st, n]) => { const frac = n / total, dash = `${frac * C} ${C}`, el = <circle key={st} cx="70" cy="70" r={R} fill="none" stroke={COLORS[st] || '#9aa8b0'} strokeWidth="18" strokeDasharray={dash} strokeDashoffset={-offset} transform="rotate(-90 70 70)"/>; offset += frac * C; return el; })}
      <text x="70" y="66" textAnchor="middle" className="donut-num">{total}</text>
      <text x="70" y="84" textAnchor="middle" className="donut-lbl">orders</text>
    </svg>
    <div className="donut-legend">{entries.map(([st, n]) => <div key={st} className="legend-row"><span className="dot" style={{ background: COLORS[st] || '#9aa8b0' }}/>{st.charAt(0) + st.slice(1).toLowerCase().replace('_', ' ')}<strong>{n}</strong></div>)}</div>
  </div>;
}
// Courier trouble a seller should spot at a glance, from the journey events.
// 'REFUND_REQUESTED' is a notification type rather than a shipment status, but
// it belongs in the same red: the seller should read it the same way.
const BAD_EVENTS = ['DELIVERY_FAILED', 'RTO_INITIATED', 'RTO_DELIVERED', 'ISSUE_REPORTED', 'REFUND_REQUESTED'];
const ISSUE_LABEL = { NOT_RECEIVED: 'Not received', DAMAGED: 'Damaged', WRONG_ITEM: 'Wrong item', OTHER: 'Other' };
const hasProblem = o => (o.openIssues?.length > 0) || (o.events || []).some(e => BAD_EVENTS.includes(e.status));
function OrderChips({ order }) {
  const has = s => (order.events || []).some(e => e.status === s);
  return <>
    {order.openIssues?.length > 0 && <span className="chip">Customer problem</span>}
    {has('RTO_DELIVERED') ? <span className="chip">Returned to you</span> : has('RTO_INITIATED') ? <span className="chip">Being returned</span> : has('DELIVERY_FAILED') && !has('DELIVERED') && <span className="chip">Delivery failed</span>}
  </>;
}
// Everything a customer has asked to send back from this shop, why, and where
// the refund has got to. Read-only on purpose: approving or rejecting a refund
// is NTSA's call, so the seller gets the facts and the reason, not buttons.
const REFUND_LABEL = { REQUESTED: 'Being decided', APPROVED: 'Refunded to customer', REJECTED: 'Request rejected' };
function SellerReturnsPage({ refunds, pending, onRefresh }) {
  const [pendingOnly, setPendingOnly] = useState(false);
  const shown = pendingOnly ? pending : refunds;
  const day = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return <section className="panel">
    <div className="panel-heading">
      <div><h2>Returns <span className="count">{refunds.length}</span></h2><p>Items customers have asked to send back, and what has happened to each refund. NTSA reviews every one — an approved refund is credited to the customer's wallet.</p></div>
      <div className="row-actions"><button className={`filter-toggle ${pendingOnly ? 'on' : ''}`} onClick={() => setPendingOnly(!pendingOnly)}>Still being decided ({pending.length})</button><button className="text-button" onClick={onRefresh}>Refresh</button></div>
    </div>
    {shown.length ? <div className="table-scroll"><table>
      <thead><tr><th>Item</th><th>Order</th><th>Customer</th><th>Why it is coming back</th><th>Refund amount</th><th>Status</th></tr></thead>
      <tbody>{shown.map(r => <tr key={r.id}>
        <td><div className="product-cell">{r.image ? <img className="product-image" src={r.image} alt=""/> : <div className="product-image placeholder"><Package/></div>}<div><strong>{r.name}</strong>{(r.size || r.color || r.grade) && <small>{[r.size, r.color, r.grade].filter(Boolean).join(' · ')}</small>}<small>{r.quantity} pc</small></div></div></td>
        <td><strong>#{r.orderId.slice(0, 10).toUpperCase()}</strong><small>Ordered {day(r.placedAt)}</small>{r.deliveredAt && <small>Delivered {day(r.deliveredAt)}</small>}</td>
        <td>{r.buyerName ? <strong>{r.buyerName}</strong> : <span className="muted">—</span>}<small>{r.buyer}</small></td>
        <td>{r.reason}</td>
        <td>{money(r.amountPaise)}</td>
        <td><Badge>{REFUND_LABEL[r.status] || r.status}</Badge><small>Asked {day(r.requestedAt)}</small>{r.reviewedAt && <small>Decided {day(r.reviewedAt)}</small>}</td>
      </tr>)}</tbody>
    </table></div> : <Empty text={refunds.length ? 'Nothing waiting on a decision' : 'Nothing has been sent back to you — good news'}/>}
  </section>;
}
function OrderTable({ orders, full, onCancel, onOpen }) {
  return orders.length ? <div className="table-scroll"><table>
    <thead><tr><th>Item</th><th>Order</th>{full && <th>Customer</th>}<th>Qty</th><th>Order value</th>{full && <th>You earn</th>}<th>Status</th>{full && <th>Actions</th>}</tr></thead>
    <tbody>{orders.map(o => <tr key={o.id} className={onOpen ? 'row-clickable' : ''} onClick={onOpen ? () => onOpen(o) : undefined}>
      <td><div className="product-cell">{o.image ? <img className="product-image" src={o.image} alt=""/> : <div className="product-image placeholder"><Package/></div>}<div><strong>{o.name}</strong>{(o.size || o.color) && <small>{[o.size, o.color].filter(Boolean).join(' · ')}</small>}</div></div></td>
      <td><strong>#{o.orderId.slice(0, 10).toUpperCase()}</strong><small>{full ? new Date(o.placedAt).toLocaleDateString('en-IN') : `${o.buyerName || o.buyer} · ${new Date(o.placedAt).toLocaleDateString('en-IN')}`}</small></td>
      {full && <td>{o.buyerName ? <><strong>{o.buyerName}</strong>{o.address && <small>{o.address.city}, {o.address.state} {o.address.postalCode}</small>}</> : <span className="muted">—</span>}</td>}
      <td>{o.quantity}</td>
      <td>{money(o.grossPaise ?? o.unitPaise * o.quantity)}{full && <small>{money(o.unitPaise)} each</small>}</td>
      {full && <td>{money(o.netPaise)}<small>{money(o.commissionPaise)} commission ({o.commissionPercent}%)</small></td>}
      <td><Badge>{o.status}</Badge><OrderChips order={o}/>{full && o.trackingNumber && <small>{o.courierName ? `${o.courierName} · ` : ''}{o.trackingNumber}</small>}</td>
      {full && <td onClick={e => e.stopPropagation()}><div className="row-actions">{onOpen && <button onClick={() => onOpen(o)}>Track</button>}{onCancel && ['PENDING_PAYMENT', 'PLACED'].includes(o.status) && <button className="danger-text" onClick={() => onCancel(o.orderId)}>Cancel</button>}</div></td>}
    </tr>)}</tbody>
  </table></div> : <Empty text="Your first order will show up here"/>;
}
// The lifecycle a seller's order moves through, drawn as a vertical tracker
// with the reached steps filled in. A cancelled order shows that instead.
const ORDER_STEPS = [['PLACED', 'Order placed'], ['PACKED', 'Packed'], ['SHIPPED', 'Shipped'], ['OUT_FOR_DELIVERY', 'Out for delivery'], ['DELIVERED', 'Delivered']];
function OrderTracker({ order }) {
  const order_fmt = d => new Date(d).toLocaleString('en-IN');
  if (order.status === 'CANCELLED') return <div className="order-track"><div className="track-step done cancelled"><span className="track-dot"/><div><strong>Order cancelled</strong><small>This order won't be packed or delivered.</small></div></div></div>;
  const idx = ORDER_STEPS.findIndex(([s]) => s === order.status);
  return <div className="order-track">{ORDER_STEPS.map(([s, label], i) => <div key={s} className={`track-step ${i <= idx ? 'done' : ''} ${i === idx ? 'current' : ''}`}>
    <span className="track-dot">{i <= idx ? <Check size={12}/> : null}</span>
    <div><strong>{label}</strong>{s === 'DELIVERED' && order.deliveredAt ? <small>{order_fmt(order.deliveredAt)}</small> : i === idx && s === 'PLACED' ? <small>{order_fmt(order.placedAt)}</small> : null}</div>
  </div>)}</div>;
}
// Courier, tracking number and the parcel's journey so far, oldest first.
function CourierJourney({ order }) {
  const events = order.events || [];
  if (!order.courierName && !order.trackingNumber && !events.length) return null;
  return <>
    {(order.courierName || order.trackingNumber) && <div className="courier-box">
      {order.courierName && <div>Courier: <strong>{order.courierName}</strong></div>}
      {order.trackingNumber && <div>Tracking number: <code>{order.trackingNumber}</code>{order.trackingUrl && <> · <a href={order.trackingUrl} target="_blank" rel="noopener noreferrer">Track on courier site</a></>}</div>}
    </div>}
    {events.length > 0 && <div className="order-track">{events.map((e, i) => <div key={e.id} className={`track-step done ${BAD_EVENTS.includes(e.status) ? 'bad' : ''} ${i === events.length - 1 ? 'current' : ''}`}>
      <span className="track-dot">{e.status === 'DELIVERED' ? <Check size={12}/> : BAD_EVENTS.includes(e.status) ? <AlertTriangle size={12}/> : null}</span>
      <div><strong>{e.title}</strong><small>{[e.location, new Date(e.occurredAt).toLocaleString('en-IN')].filter(Boolean).join(' · ')}</small></div>
    </div>)}</div>}
  </>;
}
function SellerOrderDetail({ order, onSupport }) {
  return <div className="editor">
    <div className="product-cell" style={{ marginBottom: 14 }}>{order.image ? <img className="product-image" src={order.image} alt=""/> : <div className="product-image placeholder"><Package/></div>}<div><strong>{order.name}</strong>{(order.size || order.color || order.grade) && <small>{[order.size, order.color, order.grade].filter(Boolean).join(' · ')}</small>}<small>Order #{order.orderId.slice(0, 10).toUpperCase()} · {order.quantity} pc</small></div></div>
    {(order.deliveryPartner || order.expectedDeliveryAt) && order.status !== 'CANCELLED' && <p className="muted" style={{ marginTop: 0 }}>{order.deliveryPartner && <>Delivery partner: <strong>{order.deliveryPartner}</strong></>}{order.deliveryPartner && order.expectedDeliveryAt && ' · '}{order.expectedDeliveryAt && order.status !== 'DELIVERED' && <>Expected by <strong>{new Date(order.expectedDeliveryAt).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</strong></>}</p>}
    {order.openIssues?.length > 0 && <div className="issue-box">
      <strong><AlertTriangle size={14} style={{ verticalAlign: -2 }}/> Customer reported a problem: {order.openIssues.map(i => ISSUE_LABEL[i.kind] || i.kind).join(', ')}</strong>
      <p>NTSA support is handling this with the courier. If you need to add anything, <button onClick={onSupport}>contact support from the Support page</button>.</p>
    </div>}
    <CourierJourney order={order}/>
    {!(order.events?.length) && <OrderTracker order={order}/>}
    <div className="settle-row"><span>Order value</span><strong>{money(order.grossPaise ?? order.unitPaise * order.quantity)}</strong></div>
    {order.deductions?.gstPaise > 0 && <div className="settle-row"><span>Product GST (NTSA files it)</span><strong>−{money(order.deductions.gstPaise)}</strong></div>}
    <div className="settle-row"><span>NTSA commission ({order.commissionPercent}%)</span><strong>−{money(order.commissionPaise)}</strong></div>
    {order.deductions && (order.deductions.commissionGstPaise + order.deductions.deliveryPaise + order.deductions.fixedFeePaise + order.deductions.tcsPaise + order.deductions.tdsPaise) > 0 && <div className="settle-row"><span>GST on commission, delivery & fees</span><strong>−{money(order.deductions.commissionGstPaise + order.deductions.deliveryPaise + order.deductions.fixedFeePaise + order.deductions.tcsPaise + order.deductions.tdsPaise)}</strong></div>}
    <div className="settle-row"><span>You earn</span><strong>{money(order.netPaise)}</strong></div>
  </div>;
}

function Login({ onLogin }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  // A sign-in from a laptop or phone NTSA hasn't seen before stops here: the
  // password was right, but the shop's registered number has been texted a
  // code, and nothing is handed over until that code is entered.
  const [challenge, setChallenge] = useState(null);
  const signedIn = r => { rememberDevice(r.deviceToken); onLogin(r.token); };
  const step = handler => async e => {
    e.preventDefault(); setBusy(true); setError('');
    try { await handler(Object.fromEntries(new FormData(e.target))); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const submitPassword = step(async f => {
    const r = await api('/auth/login', { method: 'POST', body: { role: 'SELLER', username: f.username, password: f.password, deviceToken: deviceToken() } });
    if (r.otpRequired) setChallenge(r); else signedIn(r);
  });
  const submitOtp = step(async f => signedIn(await api('/auth/login/otp', { method: 'POST', body: { challengeId: challenge.challengeId, otp: f.otp } })));
  return <div className="login">
    <section className="login-story">
      <div className="brand"><img className="brand-logo" src="/ntsa_logo.png" alt="NTSA"/></div>
      <div>
        <div className="eyebrow">SELL WITH NTSA</div>
        <h1>Your shop.<br/><span>More customers.</span></h1>
        <p>List what you sell, and let NTSA bring the buyers,<br/>the packing and the delivery.</p>
        <div className="login-tags"><span><Check size={16}/>Your own stock</span><span><Check size={16}/>Your own sales</span></div>
      </div>
      <small>Shop smarter. Live better.</small>
    </section>
    <section className="login-form"><div>
      <div className="eyebrow">SELLER SIGN IN</div>
      {challenge ? <>
        <h2>One more step.</h2>
        <p>This is a new device ({challenge.device}), so we've sent a 6-digit code to the number NTSA has on file{challenge.phoneHint ? ` (${challenge.phoneHint})` : ''}.</p>
        <form style={{ marginTop: 28 }} onSubmit={submitOtp}>
          <Field label="6-digit code" name="otp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} placeholder="______" required autoComplete="one-time-code" autoFocus/>
          {/* Dev stand-in, mirroring the customer demo login: with no SMS
              gateway configured the server hands the code back instead. */}
          {challenge.demoOtp && <div className="alert">Demo mode — no SMS was sent. Your code is {challenge.demoOtp}.</div>}
          {error && <div role="alert" className="alert">{error}</div>}
          <Button disabled={busy}>{busy ? 'Checking…' : 'Confirm and sign in'}<ArrowUpRight size={18}/></Button>
        </form>
        <p className="login-help"><ShieldCheck size={17}/>Code not arriving? Ask the NTSA administrator to check the number on your account.</p>
        <Button secondary type="button" style={{ marginTop: 10 }} onClick={() => { setChallenge(null); setError(''); }}>Use a different seller ID</Button>
      </> : <>
        <h2>Welcome back.</h2>
        <p>Use the seller ID and password the NTSA team gave you.</p>
        <form style={{ marginTop: 28 }} onSubmit={submitPassword}>
          <Field label="Seller ID" name="username" placeholder="Your assigned seller ID" required autoComplete="username"/>
          <PasswordField label="Password" name="password" placeholder="Enter your password" required autoComplete="current-password"/>
          {error && <div role="alert" className="alert">{error}</div>}
          <Button disabled={busy}>{busy ? 'Signing in…' : 'Sign in to your shop'}<ArrowUpRight size={18}/></Button>
        </form>
        <p className="login-help"><ShieldCheck size={17}/>Signing in on a new laptop or phone sends a code to your registered number.</p>
      </>}
    </div></section>
  </div>;
}

/// The seller's product form. Deliberately smaller than the admin's: no
/// wholesale price, no "deal of the day", no choosing who sees it.
function ProductEditor({ data, categories, busy, onSubmit }) {
  const [images, setImages] = useState(data?.images?.join('\n') || ''), [uploading, setUploading] = useState(false), [error, setError] = useState('');
  const [videos, setVideos] = useState(data?.videos || []), [uploadingVideo, setUploadingVideo] = useState(false);
  const [categoryId, setCategoryId] = useState(data?.categoryId || '');
  const [showCondition, setShowCondition] = useState(!!data?.condition && data.condition !== 'NEW');
  const [condition, setCondition] = useState(data?.condition || 'NEW');
  // Refurbished/used grades are their own axis, priced like colours (an extra
  // over the base), so a product can have a capacity option, a colour AND a
  // condition grade all at once -- picking "Refurbished" no longer wipes out
  // the other options.
  const gradeMode = showCondition && condition !== 'NEW';
  const [grades, setGrades] = useState(data?.conditionGrades?.join(', ') || '');
  const gradeList = grades.split(',').map(x => x.trim()).filter(Boolean);
  const [gradeExtras, setGradeExtras] = useState(() => Object.fromEntries(Object.entries(data?.conditionGradeExtraPaise || {}).map(([k, v]) => [k, v / 100])));
  const setGradeExtra = (g, value) => setGradeExtras(p => ({ ...p, [g]: value }));
  const toggleGrade = g => setGrades(prev => {
    const picked = prev.split(',').map(x => x.trim()).filter(Boolean);
    const next = picked.includes(g) ? picked.filter(x => x !== g) : [...picked, g];
    return GRADES.filter(x => next.includes(x)).join(', ');
  });
  const allowsUsedStock = !!categories.find(c => c.id === categoryId)?.allowsUsedStock;
  const category = categories.find(c => c.id === categoryId);
  // A free, offline nudge from the product's own name/description, so a
  // shop doesn't end up filing a phone under Books. Only a suggestion --
  // shown while it disagrees with whatever category is actually picked.
  const [suggestion, setSuggestion] = useState(null);
  const checkSuggestion = form => setSuggestion(suggestCategory(`${form.name?.value || ''} ${form.description?.value || ''}`, categories));
  const [sizes, setSizes] = useState(data?.sizes?.join(', ') || '');
  const sizeList = sizes.split(',').map(x => x.trim()).filter(Boolean);
  const [sizePrices, setSizePrices] = useState(() => Object.fromEntries(Object.entries(data?.sizePrices || {}).map(([k, v]) => [k, { retail: v.pricePaise / 100, mrp: v.mrpPaise ? v.mrpPaise / 100 : '' }])));
  const setSizePrice = (size, key, value) => setSizePrices(p => ({ ...p, [size]: { ...p[size], [key]: value } }));
  const [colors, setColors] = useState(data?.colors?.join(', ') || '');
  const colorList = colors.split(',').map(x => x.trim()).filter(Boolean);
  const [colorExtras, setColorExtras] = useState(() => Object.fromEntries(Object.entries(data?.colorExtraPaise || {}).map(([k, v]) => [k, v / 100])));
  const setColorExtra = (color, value) => setColorExtras(p => ({ ...p, [color]: value }));
  const [colorImageMap, setColorImageMap] = useState(() => ({ ...(data?.colorImages || {}) }));
  const [uploadingColor, setUploadingColor] = useState(null);
  const uploadColorImage = async (color, file) => {
    setUploadingColor(color);
    try {
      const form = new FormData(); form.append('image', file);
      const r = await api('/seller/images', { method: 'POST', body: form });
      setColorImageMap(m => ({ ...m, [color]: r.url }));
    } catch (err) { setError(err.message); } finally { setUploadingColor(null); }
  };
  const applyExtra = (form, size, extra) => {
    const add = Number(extra);
    if (!Number.isFinite(add)) return;
    const retail = Number(form.retail?.value), mrp = Number(form.mrp?.value);
    if (!Number.isFinite(retail)) { setError('Fill in the price above first'); return; }
    setSizePrices(p => ({ ...p, [size]: { retail: (retail + add).toFixed(2), mrp: mrp > 0 ? (mrp + add).toFixed(2) : '' } }));
  };

  // The per-option / per-grade price grid. Shown in the options block for a
  // normal product, or right under the grade tick-boxes for a graded one.
  const priceTable = sizeList.length > 0 ? <Field label="Price per option — a bigger option should cost more. Type what it costs extra and the price fills in.">
    <div className="attribute-rows">
      {sizeList.map(s => <div className="option-price-row" key={s}>
        <strong>{s}</strong>
        <input type="number" step="0.01" placeholder="+ Extra ₹" aria-label={`${s} extra over the base price`} onChange={e => applyExtra(e.target.form, s, e.target.value)}/>
        <input type="number" min="0.01" step="0.01" placeholder="Price ₹" aria-label={`${s} price`} value={sizePrices[s]?.retail ?? ''} onChange={e => setSizePrice(s, 'retail', e.target.value)}/>
        <input type="number" min="0.01" step="0.01" placeholder="MRP ₹ (optional)" aria-label={`${s} MRP`} value={sizePrices[s]?.mrp ?? ''} onChange={e => setSizePrice(s, 'mrp', e.target.value)}/>
      </div>)}
    </div>
    {sizeList.some(s => String(sizePrices[s]?.retail ?? '').trim()) && sizeList.some(s => !String(sizePrices[s]?.retail ?? '').trim())
      ? <small className="danger-text">Price every option, or clear them all — a half-filled list is refused.</small>
      : sizeList.every(s => !String(sizePrices[s]?.retail ?? '').trim())
        ? <small>Every option costs the same right now. Is the bigger one really the same price?</small>
        : null}
  </Field> : null;
  return <form className="editor" onSubmit={e => {
    e.preventDefault(); setError('');
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const optionPrices = Object.fromEntries(sizeList.filter(s => String(sizePrices[s]?.retail ?? '').trim()).map(s => {
        const o = sizePrices[s];
        // A seller sets one price; NTSA's wholesale rate is not theirs to set.
        return [s, { pricePaise: paise(o.retail), wholesalePaise: paise(o.retail), mrpPaise: String(o.mrp ?? '').trim() ? paise(o.mrp) : null }];
      }));
      const colorExtraPaise = Object.fromEntries(colorList.filter(c => Number(colorExtras[c]) > 0).map(c => [c, paise(colorExtras[c])]));
      const colorImagesOut = Object.fromEntries(colorList.filter(c => colorImageMap[c]).map(c => [c, colorImageMap[c]]));
      onSubmit({
        name: f.name, description: f.description, sku: f.sku?.trim() || null,
        pricePaise: paise(f.retail), wholesalePaise: paise(f.retail),
        mrpPaise: f.mrp ? paise(f.mrp) : null, marketPricePaise: f.market ? paise(f.market) : null,
        stock: Number(f.stock), categoryId: f.categoryId,
        images: images.split('\n').map(x => x.trim()).filter(Boolean), videos,
        colors: colorList,
        sizes: sizeList, sizeLabel: f.sizeLabel?.trim() || 'Size',
        sizePrices: Object.keys(optionPrices).length ? optionPrices : null,
        colorExtraPaise: Object.keys(colorExtraPaise).length ? colorExtraPaise : null,
        colorImages: Object.keys(colorImagesOut).length ? colorImagesOut : null,
        conditionGrades: gradeMode ? gradeList : [],
        conditionGradeExtraPaise: gradeMode ? (() => { const m = Object.fromEntries(gradeList.filter(g => Number(gradeExtras[g]) > 0).map(g => [g, paise(gradeExtras[g])])); return Object.keys(m).length ? m : null; })() : null,
        attributes: [], audience: 'RETAIL',
        condition, conditionNote: f.conditionNote?.trim() || null,
      });
    } catch (err) { setError(err.message); }
  }}>
    <Field label="Product name" name="name" defaultValue={data?.name} required maxLength={100} onChange={e => checkSuggestion(e.target.form)}/>
    <Field label="Description"><textarea name="description" defaultValue={data?.description} required maxLength={5000} placeholder="What it is, what it's made of, what's in the box…" onChange={e => checkSuggestion(e.target.form)}/></Field>
    <Field label="SKU — your own stock code, optional" name="sku" defaultValue={data?.sku || ''} maxLength={60} placeholder="e.g. SHARMA-001"/>
    <div className="form-grid">
      <Field label="Selling price (₹)" name="retail" type="number" min="0.01" step="0.01" defaultValue={data ? data.pricePaise / 100 : ''} required/>
      <Field label="MRP (₹) — optional, shows a strikethrough discount" name="mrp" type="number" min="0.01" step="0.01" defaultValue={data?.mrpPaise ? data.mrpPaise / 100 : ''}/>
      <Field label="Market price (₹) — optional, what it sells for elsewhere" name="market" type="number" min="0.01" step="0.01" defaultValue={data?.marketPricePaise ? data.marketPricePaise / 100 : ''}/>
    </div>
    <div className="form-grid">
      <Field label="Stock quantity" name="stock" type="number" min="0" step="1" defaultValue={data?.stock ?? 0} required/>
      <Field label="Category">
        <select name="categoryId" value={categoryId} onChange={e => setCategoryId(e.target.value)} required>
          <option value="" disabled>Select a category</option>
          {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
    </div>
    {suggestion && suggestion.id !== categoryId && <p className="muted" style={{ marginTop: -10 }}>This sounds like it belongs in <strong>{suggestion.name}</strong>. <button type="button" className="text-button" style={{ display: 'inline', padding: 0 }} onClick={() => { setCategoryId(suggestion.id); setSuggestion(null); }}>Use this category</button></p>}
    {category && <p className="muted">Anything in {category.name} can be returned within {category.refundWindowHours} hours. NTSA sets that per category.</p>}
    <div className="form-grid">
      <Field label="Colours — comma separated, optional" name="colors" value={colors} onChange={e => setColors(e.target.value)} placeholder="Black, White, Blue"/>
      <Field label="Options (sizes, storage…) — comma separated, optional" name="sizes" value={sizes} onChange={e => setSizes(e.target.value)} placeholder="6, 7, 8  or  128GB, 256GB"/>
    </div>
    {colorList.length > 0 && <Field label="Colour price difference — optional. What a colour costs on top of the price above; leave blank when it costs the same.">
      <div className="attribute-rows">
        {colorList.map(c => <div className="option-price-row" key={c}>
          <strong>{c}</strong>
          <input type="number" min="0" step="0.01" placeholder="+ Extra ₹" aria-label={`${c} extra over the base price`} value={colorExtras[c] ?? ''} onChange={e => setColorExtra(c, e.target.value)}/>
        </div>)}
      </div>
    </Field>}
    {colorList.length > 0 && <Field label="Colour photos — optional. Shown to the shopper when they pick that colour.">
      <div className="attribute-rows">
        {colorList.map(c => <div className="color-image-row" key={c}>
          <strong>{c}</strong>
          {colorImageMap[c] ? <img className="product-image" src={colorImageMap[c]} alt={`${c} sample`}/> : <div className="product-image placeholder"><Image size={16}/></div>}
          <input type="file" accept="image/png,image/jpeg,image/webp" aria-label={`Upload a ${c} photo`} disabled={uploadingColor === c} onChange={e => { if (e.target.files[0]) uploadColorImage(c, e.target.files[0]); }}/>
          {colorImageMap[c] && <button type="button" className="icon-button" aria-label={`Remove ${c} photo`} onClick={() => setColorImageMap(m => { const n = { ...m }; delete n[c]; return n; })}><X size={16}/></button>}
        </div>)}
      </div>
    </Field>}
    {sizeList.length > 0 && <>
      <Field label="Option name shown to shoppers" name="sizeLabel" defaultValue={data?.sizeLabel || 'Size'} maxLength={30} placeholder="Size, Storage, Weight…" required/>
      {priceTable}
    </>}
    <Field label="Image URLs — one per line, up to 5"><textarea value={images} onChange={e => setImages(e.target.value)} placeholder="https://…"/></Field>
    <Field label={uploading ? 'Uploading…' : 'Or upload a photo (max 5 MB) — the NTSA logo is stamped on automatically'} type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading} onChange={async e => {
      if (!e.target.files[0]) return;
      setUploading(true);
      try {
        if (images.split('\n').filter(Boolean).length >= 5) throw new Error('Maximum five images');
        const form = new FormData(); form.append('image', e.target.files[0]);
        const r = await api('/seller/images', { method: 'POST', body: form });
        setImages(v => [v, r.url].filter(Boolean).join('\n'));
      } catch (err) { setError(err.message); } finally { setUploading(false); }
    }}/>
    <Field label={uploadingVideo ? 'Uploading…' : 'Product videos — up to 3 short clips (3-5s each, max 25 MB)'}>
      {videos.length > 0 && <div className="video-list">{videos.map((url, i) => <div key={i} className="video-chip"><video src={url} muted playsInline preload="metadata"/><button type="button" className="icon-button danger-text" aria-label="Remove video" onClick={() => setVideos(vs => vs.filter((_, idx) => idx !== i))}><X size={14}/></button></div>)}</div>}
      {videos.length < 3 && <input type="file" accept="video/mp4,video/webm,video/quicktime" disabled={uploadingVideo} onChange={async e => { if (!e.target.files[0]) return; setUploadingVideo(true); setError(''); try { const form = new FormData(); form.append('video', e.target.files[0]); const r = await api('/seller/videos', { method: 'POST', body: form }); setVideos(vs => [...vs, r.url]); } catch (err) { setError(err.message); } finally { setUploadingVideo(false); e.target.value = ''; } }}/>}
    </Field>
    {!allowsUsedStock && !showCondition ? null : !showCondition
      ? <button type="button" className="button secondary" onClick={() => setShowCondition(true)}>Not brand-new stock? (refurbished / open box)</button>
      : <>
        <Field label="Condition"><select name="condition" value={condition} onChange={e => setCondition(e.target.value)}><option value="NEW">New</option><option value="REFURBISHED">Refurbished</option><option value="OPEN_BOX">Open box — unused, box opened</option><option value="USED">Used</option></select></Field>
        {gradeMode && <><Field label="Condition grades — tick the ones you're selling. The shopper picks one; Fair is the base price, better grades cost extra.">
          <div className="grade-picker">{GRADES.map(g => <label key={g} className="grade-chip"><input type="checkbox" checked={gradeList.includes(g)} onChange={() => toggleGrade(g)}/>{g}</label>)}</div>
        </Field>
        {gradeList.length > 0 && <Field label="Grade price difference — what each grade costs on top of the base price. Leave the cheapest (usually Fair) blank.">
          <div className="attribute-rows">{gradeList.map(g => <div className="option-price-row" key={g}><strong>{g}</strong><input type="number" min="0" step="0.01" placeholder="+ Extra ₹" aria-label={`${g} extra over the base price`} value={gradeExtras[g] ?? ''} onChange={e => setGradeExtra(g, e.target.value)}/></div>)}</div>
        </Field>}</>}
        <Field label="Condition note — shown to the shopper (optional)" name="conditionNote" defaultValue={data?.conditionNote || ''} maxLength={200} placeholder="e.g. Box opened for testing, product unused"/>
      </>}
    {error && <div role="alert" className="alert">{error}</div>}
    <Button disabled={busy || uploading}>{busy ? 'Saving…' : data ? 'Save changes' : 'Add product'}</Button>
  </form>;
}

createRoot(document.getElementById('root')).render(<React.StrictMode><App/></React.StrictMode>);
