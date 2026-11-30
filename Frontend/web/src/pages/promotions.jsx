// Promotions: sellers paying to put one of their products in the customer
// app's Home banner carousel. Three tabs:
//   Requests       -- every promotion; approve, reject, mark paid, pause, and
//                     change how long a live banner stays on screen.
//   Rates & timing -- the default price per day for a photo and a video
//                     banner, and the seconds-on-screen tiers by price.
//   Product rates  -- a different price per day for a single product.
// Money travels as paise; the inputs here are in rupees.
import React, { useEffect, useMemo, useState } from 'react';
import { Megaphone, Search, Plus, Trash2, Clock, Radio, Hourglass, IndianRupee, Play, Pause, Check, X, Info } from 'lucide-react';
import { api, money } from '../api';
import { Button, Field, Empty, Modal, Stat, ProductImage } from '../ui';

const fmtDate = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
// Rupees typed by the admin -> paise; blank stays blank (null).
const toPaise = v => (v === '' || v == null) ? null : Math.round(Number(v) * 100);
const toRupees = p => p == null ? '' : String(p / 100);

// Where a promotion stands, in one word or two.
function promoState(p) {
  if (p.status === 'CANCELLED') return ['Cancelled', 'grey'];
  if (p.status === 'REJECTED') return ['Rejected', 'red'];
  if (p.status === 'PENDING_PAYMENT') return ['Payment pending', 'amber'];
  if (p.status === 'PAID') return ['Needs approval', 'blue'];
  if (p.paused) return ['Paused', 'grey'];
  if (p.live) return ['Live', 'green'];
  const now = Date.now();
  if (new Date(p.startsAt).getTime() > now) return ['Scheduled', 'blue'];
  if (new Date(p.endsAt).getTime() < now) return ['Ended', 'grey'];
  return ['Live', 'green'];
}
const FILTERS = [
  ['Needs approval', p => p.status === 'PAID'],
  ['Payment pending', p => p.status === 'PENDING_PAYMENT'],
  ['Live', p => promoState(p)[0] === 'Live' || promoState(p)[0] === 'Paused'],
  ['Scheduled', p => promoState(p)[0] === 'Scheduled'],
  ['Ended', p => promoState(p)[0] === 'Ended'],
  ['Rejected', p => p.status === 'REJECTED' || p.status === 'CANCELLED'],
  ['All', () => true],
];

export function PromotionsPage({ onToast }) {
  const [tab, setTab] = useState('Requests');
  return <>
    <div className="promo-tabs" role="tablist">{['Requests', 'Rates & timing', 'Product rates'].map(t => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'selected' : ''} onClick={() => setTab(t)}>{t}</button>)}</div>
    {tab === 'Requests' && <Requests onToast={onToast}/>}
    {tab === 'Rates & timing' && <RatesAndTiming onToast={onToast}/>}
    {tab === 'Product rates' && <ProductRates onToast={onToast}/>}
  </>;
}

// The banner itself, small; a click opens it full size.
function Thumb({ p, onOpen }) {
  return <button type="button" className="promo-thumb" onClick={onOpen} aria-label="View banner">
    {p.kind === 'VIDEO' ? <video src={p.videoUrl} muted playsInline preload="metadata"/> : <img src={p.imageUrl} alt=""/>}
    {p.kind === 'VIDEO' && <Play size={16} className="promo-thumb-play"/>}
    <span>{p.kind === 'VIDEO' ? 'Video' : 'Photo'}</span>
  </button>;
}

function Requests({ onToast }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState(null);
  const [view, setView] = useState(null);
  // { type: 'approve' | 'reject' | 'paid' | 'seconds', p }
  const [act, setAct] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => api('/admin/promotions').then(l => { setList(l); setFilter(f => f || (l.some(p => p.status === 'PAID') ? 'Needs approval' : 'All')); }).catch(e => setError(e.message));
  useEffect(() => { load(); }, []);

  async function run(fn, message) {
    setBusy(true); setError('');
    try { await fn(); onToast?.(message); setAct(null); await load(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  if (!list) return error ? <div role="alert" className="alert">{error}</div> : <Empty text="Loading promotions…"/>;
  const shown = list.filter((FILTERS.find(([n]) => n === filter) || FILTERS[6])[1]);
  const live = list.filter(p => promoState(p)[0] === 'Live').length;
  const waiting = list.filter(p => p.status === 'PAID').length;
  const earned = list.filter(p => p.paidAt && p.status !== 'CANCELLED').reduce((s, p) => s + (p.totalPaise || 0), 0);

  return <>
    <div className="stats">
      <Stat icon={Hourglass} label="Needs approval" value={waiting} note="Paid, waiting for you to check the banner"/>
      <Stat icon={Radio} label="Live now" value={live} note="Showing in the app's Home banner"/>
      <Stat icon={IndianRupee} label="Paid by sellers" value={money(earned)} note="Every paid promotion so far"/>
    </div>
    {error && <div role="alert" className="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss">✕</button></div>}
    <section className="panel">
      <div className="panel-heading"><div><h2>Promotion requests <span className="count">{list.length}</span></h2><p>Check the banner, then approve it. It shows in the app between its dates.</p></div><button className="text-button" onClick={load}>Refresh</button></div>
      <div className="promo-filters">{FILTERS.map(([name, test]) => { const n = list.filter(test).length; return <button key={name} className={filter === name ? 'on' : ''} onClick={() => setFilter(name)}>{name}<b>{n}</b></button>; })}</div>
      {shown.length ? <div className="table-scroll"><table className="promo-table"><thead><tr><th>Banner</th><th>Product</th><th>Seller</th><th>Dates</th><th>Amount</th><th>On screen</th><th>Status</th><th>Actions</th></tr></thead><tbody>
        {shown.map(p => { const [label, tone] = promoState(p); return <tr key={p.id}>
          <td><Thumb p={p} onOpen={() => setView(p)}/></td>
          <td><div className="product-cell"><ProductImage product={p.product || { images: [], name: '' }}/><div><strong>{p.product?.name || 'Product removed'}</strong>{p.title && <small>“{p.title}”</small>}</div></div></td>
          <td>{p.seller?.shopName || <span className="muted">—</span>}</td>
          <td><strong>{fmtDate(p.startsAt)}</strong><small>to {fmtDate(p.endsAt)} · {p.days} {p.days === 1 ? 'day' : 'days'}</small></td>
          <td><strong>{money(p.totalPaise)}</strong><small>{money(p.perDayPaise)} / day</small>{p.paidAt && <small>Paid {fmtDate(p.paidAt)} · {p.paidVia === 'MANUAL' ? 'manual' : 'online'}</small>}</td>
          <td>{p.displaySeconds}s</td>
          <td><span className={`promo-state ${tone}`}>{label}</span>{p.status === 'REJECTED' && p.rejectReason && <small className="promo-reason">{p.rejectReason}</small>}</td>
          <td><div className="row-actions">
            {p.status === 'PAID' && <button onClick={() => setAct({ type: 'approve', p })}><Check size={13}/>Approve</button>}
            {p.status === 'PENDING_PAYMENT' && <button onClick={() => setAct({ type: 'paid', p })}><IndianRupee size={13}/>Mark paid</button>}
            {['PAID', 'PENDING_PAYMENT'].includes(p.status) && <button className="danger-text" onClick={() => setAct({ type: 'reject', p })}><X size={13}/>Reject</button>}
            {p.status === 'APPROVED' && <>
              <button disabled={busy} onClick={() => run(() => api(`/admin/promotions/${p.id}`, { method: 'PATCH', body: { paused: !p.paused } }), p.paused ? 'Promotion resumed' : 'Promotion paused')}>{p.paused ? <><Play size={13}/>Resume</> : <><Pause size={13}/>Pause</>}</button>
              <button onClick={() => setAct({ type: 'seconds', p })}><Clock size={13}/>Seconds</button>
            </>}
            {['REJECTED', 'CANCELLED'].includes(p.status) && <span className="muted">—</span>}
          </div></td>
        </tr>; })}
      </tbody></table></div> : <Empty text={filter === 'Needs approval' ? 'Nothing waiting for approval' : 'No promotions here'}/>}
    </section>

    {view && <Modal title={view.product?.name || 'Banner'} close={() => setView(null)} wide>
      <div className="promo-view">
        {view.kind === 'VIDEO' ? <video src={view.videoUrl} controls autoPlay muted loop playsInline/> : <img src={view.imageUrl} alt=""/>}
        <span className="promo-sponsored">Sponsored</span>
      </div>
      <p className="muted promo-view-note">{view.title ? `Headline: “${view.title}” · ` : ''}{view.seller?.shopName} · {fmtDate(view.startsAt)} to {fmtDate(view.endsAt)} · {view.displaySeconds}s on screen</p>
    </Modal>}

    {act && <ActionModal act={act} busy={busy} error={error} close={() => !busy && setAct(null)} run={run}/>}
  </>;
}

// One small form per action: approve (with seconds), reject (reason),
// mark paid (reference), or change seconds on a live one.
function ActionModal({ act, busy, error, close, run }) {
  const { type, p } = act;
  const [seconds, setSeconds] = useState(String(p.displaySeconds ?? ''));
  const [text, setText] = useState('');
  const secondsOk = /^\d+$/.test(seconds) && Number(seconds) >= 1 && Number(seconds) <= 30;
  const name = p.product?.name || 'this product';
  const title = { approve: `Approve · ${name}`, reject: `Reject · ${name}`, paid: `Mark paid · ${name}`, seconds: `Seconds on screen · ${name}` }[type];
  function submit(e) {
    e.preventDefault();
    if (type === 'approve') run(() => api(`/admin/promotions/${p.id}/approve`, { method: 'POST', body: { displaySeconds: Number(seconds) } }), 'Approved: it shows in the app on its dates');
    if (type === 'seconds') run(() => api(`/admin/promotions/${p.id}`, { method: 'PATCH', body: { displaySeconds: Number(seconds) } }), 'Seconds on screen updated');
    if (type === 'reject') run(() => api(`/admin/promotions/${p.id}/reject`, { method: 'POST', body: { reason: text.trim() } }), 'Promotion rejected');
    if (type === 'paid') run(() => api(`/admin/promotions/${p.id}/mark-paid`, { method: 'POST', body: { via: 'MANUAL', ref: text.trim() } }), 'Marked paid');
  }
  return <Modal title={title} close={close}>
    <form className="editor" onSubmit={submit}>
      {error && <div role="alert" className="alert">{error}</div>}
      <p className="muted">{p.seller?.shopName} · {fmtDate(p.startsAt)} to {fmtDate(p.endsAt)} · {money(p.totalPaise)}</p>
      {(type === 'approve' || type === 'seconds') && <Field label="Seconds on screen each time (1–30). Prefilled from the price tier.">
        <input type="number" min="1" max="30" step="1" value={seconds} onChange={e => setSeconds(e.target.value)} required autoFocus/>
      </Field>}
      {type === 'reject' && <Field label="Reason (the seller sees this)"><textarea value={text} onChange={e => setText(e.target.value)} required maxLength={300} rows={3} autoFocus placeholder="e.g. The banner has a phone number on it"/></Field>}
      {type === 'paid' && <Field label="Payment reference (UTR, UPI or receipt number)"><input value={text} onChange={e => setText(e.target.value)} required maxLength={100} autoFocus/></Field>}
      <Button disabled={busy || ((type === 'approve' || type === 'seconds') && !secondsOk) || ((type === 'reject' || type === 'paid') && !text.trim())}>
        {busy ? 'Saving…' : { approve: 'Approve', reject: 'Reject', paid: 'Mark paid', seconds: 'Save' }[type]}
      </Button>
    </form>
  </Modal>;
}

// A sentence a person can read back to check the tiers say what they meant.
function tierSentence(tiers, defaultSeconds) {
  const sorted = tiers.filter(t => t.min !== '' && t.seconds !== '').sort((a, b) => Number(b.min) - Number(a.min));
  if (!sorted.length) return `Every sponsored banner stays on screen for ${defaultSeconds || '…'} seconds.`;
  const parts = sorted.map(t => `${money(toPaise(t.min))} a day or more stays ${t.seconds} ${Number(t.seconds) === 1 ? 'second' : 'seconds'}`);
  return `A banner paying ${parts.join('; ')}. Anything under ${money(toPaise(sorted[sorted.length - 1].min))} a day also stays ${sorted[sorted.length - 1].seconds} ${Number(sorted[sorted.length - 1].seconds) === 1 ? 'second' : 'seconds'}.`;
}

function RatesAndTiming({ onToast }) {
  const [form, setForm] = useState(null);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {
    api('/admin/promotions/settings').then(s => setForm({
      photo: toRupees(s.photoPerDayPaise), video: toRupees(s.videoPerDayPaise), defaultSeconds: String(s.defaultSeconds ?? ''),
      tiers: (s.tiers || []).map(t => ({ min: toRupees(t.minPerDayPaise), seconds: String(t.seconds) })),
    })).catch(e => setError(e.message));
  }, []);
  if (!form) return error ? <div role="alert" className="alert">{error}</div> : <Empty text="Loading rates…"/>;
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const setTier = (i, k, v) => setForm(f => ({ ...f, tiers: f.tiers.map((t, j) => j === i ? { ...t, [k]: v } : t) }));

  async function save(e) {
    e.preventDefault(); setError('');
    const tiers = form.tiers.filter(t => t.min !== '' || t.seconds !== '');
    if (tiers.some(t => t.min === '' || t.seconds === '')) { setError('Fill in both columns of every tier, or remove the row.'); return; }
    if (tiers.some(t => Number(t.seconds) < 1 || Number(t.seconds) > 30)) { setError('Seconds must be between 1 and 30.'); return; }
    setBusy(true);
    try {
      const body = {
        photoPerDayPaise: toPaise(form.photo), videoPerDayPaise: toPaise(form.video), defaultSeconds: Number(form.defaultSeconds),
        tiers: tiers.map(t => ({ minPerDayPaise: toPaise(t.min), seconds: Number(t.seconds) })).sort((a, b) => b.minPerDayPaise - a.minPerDayPaise),
      };
      await api('/admin/promotions/settings', { method: 'PUT', body });
      onToast?.('Rates and timing saved');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  return <form className="promo-settings" onSubmit={save}>
    {error && <div role="alert" className="alert">{error}<button type="button" onClick={() => setError('')} aria-label="Dismiss">✕</button></div>}
    <section className="panel">
      <div className="panel-heading"><div><h2>Price per day</h2><p>What a seller pays for each day their banner runs. A product can have its own price on the Product rates tab.</p></div></div>
      <div className="promo-grid">
        <Field label="Photo banner, ₹ per day"><input type="number" min="0" step="0.01" required value={form.photo} onChange={e => set('photo', e.target.value)}/></Field>
        <Field label="Video banner, ₹ per day"><input type="number" min="0" step="0.01" required value={form.video} onChange={e => set('video', e.target.value)}/></Field>
        <Field label="Default seconds on screen (1–30)"><input type="number" min="1" max="30" step="1" required value={form.defaultSeconds} onChange={e => set('defaultSeconds', e.target.value)}/></Field>
      </div>
      <p className="promo-help"><Info size={13}/> The default seconds also apply to NTSA's own banners that don't have their own time set (Banners page).</p>
    </section>

    <section className="panel promo-tier-panel">
      <div className="panel-heading"><div><h2>Seconds on screen by price</h2><p>The more a seller pays per day, the longer their banner stays before the carousel moves on. You can still change it for one promotion when approving.</p></div>
        <button type="button" className="text-button" onClick={() => set('tiers', [...form.tiers, { min: '', seconds: '' }])}><Plus size={14}/> Add tier</button></div>
      <div className="promo-tiers">
        <div className="promo-tier head"><span>Paying at least (₹ per day)</span><span>Stays on screen (seconds)</span><span/></div>
        {form.tiers.map((t, i) => <div className="promo-tier" key={i}>
          <input type="number" min="0" step="0.01" aria-label="Paying at least, rupees per day" placeholder="e.g. 2000" value={t.min} onChange={e => setTier(i, 'min', e.target.value)}/>
          <input type="number" min="1" max="30" step="1" aria-label="Seconds on screen" placeholder="e.g. 5" value={t.seconds} onChange={e => setTier(i, 'seconds', e.target.value)}/>
          <button type="button" className="icon-button" aria-label="Remove tier" onClick={() => set('tiers', form.tiers.filter((_, j) => j !== i))}><Trash2 size={16}/></button>
        </div>)}
        {!form.tiers.length && <p className="muted">No tiers: every sponsored banner uses the default seconds.</p>}
      </div>
      <div className="promo-example"><Megaphone size={15}/><span>{tierSentence(form.tiers, form.defaultSeconds)}</span></div>
    </section>
    <div className="promo-save"><Button disabled={busy}>{busy ? 'Saving…' : 'Save rates and timing'}</Button></div>
  </form>;
}

function ProductRates({ onToast }) {
  const [list, setList] = useState(null);
  const [defaults, setDefaults] = useState(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [onlyCustom, setOnlyCustom] = useState(false);
  useEffect(() => {
    api('/admin/promotions/product-rates').then(setList).catch(e => setError(e.message));
    api('/admin/promotions/settings').then(setDefaults).catch(() => {});
  }, []);
  const shown = useMemo(() => (list || []).filter(p => {
    if (onlyCustom && !(p.promotionRates && (p.promotionRates.photoPerDayPaise != null || p.promotionRates.videoPerDayPaise != null))) return false;
    return `${p.name} ${p.seller?.shopName || ''}`.toLowerCase().includes(query.trim().toLowerCase());
  }), [list, query, onlyCustom]);
  if (!list) return error ? <div role="alert" className="alert">{error}</div> : <Empty text="Loading products…"/>;
  return <section className="panel">
    <div className="panel-heading"><div><h2>Product rates <span className="count">{list.length}</span></h2><p>Give one product its own price per day. Leave a box blank to use the default{defaults ? ` (${money(defaults.photoPerDayPaise)} photo, ${money(defaults.videoPerDayPaise)} video)` : ''}.</p></div>
      <div className="row-actions"><button className={`promo-toggle ${onlyCustom ? 'on' : ''}`} onClick={() => setOnlyCustom(v => !v)}>Own price only</button>
        <div className="search"><Search size={17}/><input aria-label="Search products" placeholder="Search products or shops…" value={query} onChange={e => setQuery(e.target.value)}/></div></div></div>
    {error && <div role="alert" className="alert">{error}</div>}
    {shown.length ? <div className="table-scroll"><table className="promo-table"><thead><tr><th>Product</th><th>Seller</th><th>Photo ₹ / day</th><th>Video ₹ / day</th><th/></tr></thead><tbody>
      {shown.slice(0, 300).map(p => <RateRow key={p.id} p={p} defaults={defaults} onToast={onToast} onSaved={rates => setList(l => l.map(x => x.id === p.id ? { ...x, promotionRates: rates } : x))}/>)}
    </tbody></table></div> : <Empty text="No products match"/>}
    {shown.length > 300 && <p className="muted promo-help">Showing the first 300. Search to find the rest.</p>}
  </section>;
}

function RateRow({ p, defaults, onToast, onSaved }) {
  const start = { photo: toRupees(p.promotionRates?.photoPerDayPaise), video: toRupees(p.promotionRates?.videoPerDayPaise) };
  const [photo, setPhoto] = useState(start.photo), [video, setVideo] = useState(start.video);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const dirty = photo !== start.photo || video !== start.video;
  async function save() {
    setBusy(true); setError('');
    try {
      const rates = { photoPerDayPaise: toPaise(photo), videoPerDayPaise: toPaise(video) };
      await api(`/admin/promotions/products/${p.id}/rates`, { method: 'PUT', body: rates });
      onSaved(rates.photoPerDayPaise == null && rates.videoPerDayPaise == null ? null : rates);
      onToast?.(`Rates saved for “${p.name}”`);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return <tr>
    <td><div className="product-cell"><ProductImage product={p}/><div><strong>{p.name}</strong>{error && <small className="danger-text">{error}</small>}</div></div></td>
    <td>{p.seller?.shopName || <span className="muted">NTSA</span>}</td>
    <td><input className="promo-rate-input" type="number" min="0" step="0.01" aria-label={`Photo rate for ${p.name}`} placeholder={defaults ? toRupees(defaults.photoPerDayPaise) : 'Default'} value={photo} onChange={e => setPhoto(e.target.value)}/></td>
    <td><input className="promo-rate-input" type="number" min="0" step="0.01" aria-label={`Video rate for ${p.name}`} placeholder={defaults ? toRupees(defaults.videoPerDayPaise) : 'Default'} value={video} onChange={e => setVideo(e.target.value)}/></td>
    <td><Button secondary disabled={busy || !dirty} onClick={save}>{busy ? 'Saving…' : 'Save'}</Button></td>
  </tr>;
}
