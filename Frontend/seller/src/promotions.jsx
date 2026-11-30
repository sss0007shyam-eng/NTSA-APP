// Paid product promotions: a seller puts one of their products in the
// customer app's Home banner carousel for a set number of days. They upload a
// banner photo or a short video, pick the dates, pay NTSA's per-day rate, and
// NTSA's admin approves it before it goes live.
//
// The price on screen always comes from the backend's quote -- the admin sets
// the rates (and how long each banner stays on screen), so nothing is worked
// out here except the dates shown back to the seller.
import React, { useEffect, useRef, useState } from 'react';
import { Megaphone, Image as ImageIcon, Video, Upload, X, CalendarDays, Clock, CheckCircle2, IndianRupee, Radio, Info } from 'lucide-react';
import { api, money } from './api';
import { Button, Field, Empty, Stat, ProductImage } from './ui';

const DAY = 86400000;
const DAY_CHIPS = [1, 3, 7, 15, 30];
const MAX_DAYS = 90;
const MAX_IMAGE_MB = 5, MAX_VIDEO_MB = 50;
// The banner slot in the app is roughly 1200×500, so artwork near that shape
// fills it without being cropped.
const BANNER_RATIO = 1200 / 500;

// Today as YYYY-MM-DD in the seller's own timezone (toISOString would give
// yesterday's date late at night in India).
function todayISO() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
const fmtDate = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
// The last day a promotion runs: a 3-day run starting on the 1st ends on the 3rd.
function lastDay(startISO, days) { const [y, m, d] = startISO.split('-').map(Number); return new Date(y, m - 1, d + Math.max(1, days) - 1); }

// One label for where a promotion stands, in the seller's words.
export function promoState(p) {
  if (p.status === 'CANCELLED') return ['Cancelled', 'grey'];
  if (p.status === 'REJECTED') return ['Rejected', 'red'];
  if (p.status === 'PENDING_PAYMENT') return ['Payment pending', 'amber'];
  if (p.status === 'PAID') return ['Paid – waiting for approval', 'blue'];
  if (p.paused) return ['Paused', 'grey'];
  if (p.live) return ['Live', 'green'];
  const now = Date.now();
  if (new Date(p.startsAt).getTime() > now) return ['Scheduled', 'blue'];
  if (new Date(p.endsAt).getTime() < now) return ['Ended', 'grey'];
  return ['Live', 'green'];
}

// Razorpay's checkout script, loaded once, only when a seller actually pays.
let razorpayScript = null;
function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();
  if (!razorpayScript) razorpayScript = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = resolve;
    s.onerror = () => { razorpayScript = null; reject(new Error('Could not load the payment window. Check your connection and try again.')); };
    document.body.appendChild(s);
  });
  return razorpayScript;
}

// Pays for one saved promotion. Resolves with { paid: true, promotion } once
// the backend has verified the payment, or { offline: message } when NTSA has
// no online payment set up (the request stays saved and NTSA marks it paid).
// Rejects if the seller closes the payment window or the payment fails.
export async function payPromotion(promotionId) {
  let order;
  try { order = await api(`/seller/promotions/${promotionId}/pay`, { method: 'POST' }); } catch (e) {
    if (e.status === 503) return { offline: e.message };
    throw e;
  }
  await loadRazorpay();
  return new Promise((resolve, reject) => {
    const checkout = new window.Razorpay({
      key: order.keyId, amount: order.amountPaise, currency: 'INR', order_id: order.razorpayOrderId,
      name: order.name || 'NTSA', description: order.description || 'Product promotion',
      theme: { color: '#092f43' },
      handler: async resp => {
        try {
          const promotion = await api(`/seller/promotions/${promotionId}/verify`, { method: 'POST', body: { razorpay_order_id: resp.razorpay_order_id, razorpay_payment_id: resp.razorpay_payment_id, razorpay_signature: resp.razorpay_signature } });
          resolve({ paid: true, promotion });
        } catch (e) { reject(e); }
      },
      modal: { ondismiss: () => reject(Object.assign(new Error('Payment not finished. Your request is saved under Promotions, so you can pay for it from there any time.'), { dismissed: true })) },
    });
    checkout.on('payment.failed', r => reject(new Error(r?.error?.description || 'The payment failed. Nothing was charged; try again.')));
    checkout.open();
  });
}

// How the banner will look in the customer app's Home carousel.
function BannerPreview({ kind, url, title, product }) {
  return <div className="promo-preview">
    {url ? (kind === 'VIDEO' ? <video src={url} autoPlay muted loop playsInline/> : <img src={url} alt=""/>)
      : <div className="promo-preview-empty">{kind === 'VIDEO' ? <Video size={28}/> : <ImageIcon size={28}/>}<span>Your banner shows here</span></div>}
    <span className="promo-sponsored">Sponsored</span>
    <div className="promo-preview-text">
      <strong>{title || product.name}</strong>
      {title && <small>{product.name}</small>}
      <span className="promo-preview-cta">Shop now</span>
    </div>
  </div>;
}

/// The "Promote <product>" flow: banner, dates, price, pay.
export function PromoteFlow({ product, upload, onClose, onDone }) {
  const [kind, setKind] = useState('PHOTO');
  const [imageUrl, setImageUrl] = useState(''), [videoUrl, setVideoUrl] = useState('');
  const [title, setTitle] = useState('');
  const [startsAt, setStartsAt] = useState(todayISO());
  const [days, setDays] = useState(7);
  const [customDays, setCustomDays] = useState(false);
  const [quote, setQuote] = useState(null), [quoteError, setQuoteError] = useState('');
  const [uploading, setUploading] = useState(false), [shapeHint, setShapeHint] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  // Once the request is saved it's locked: paying again pays the same one
  // rather than creating a second promotion.
  const [saved, setSaved] = useState(null);
  const [offline, setOffline] = useState('');
  const quoteSeq = useRef(0);

  const daysOk = Number.isInteger(days) && days >= 1 && days <= MAX_DAYS;
  // A fresh quote whenever the kind or the number of days changes; a slow
  // older answer never overwrites a newer one.
  useEffect(() => {
    if (!daysOk) return;
    const seq = ++quoteSeq.current;
    const timer = setTimeout(() => {
      api(`/seller/promotions/quote?productId=${encodeURIComponent(product.id)}&kind=${kind}&days=${days}`)
        .then(q => { if (seq === quoteSeq.current) { setQuote(q); setQuoteError(''); } })
        .catch(e => { if (seq === quoteSeq.current) setQuoteError(e.message); });
    }, 250);
    return () => clearTimeout(timer);
  }, [product.id, kind, days, daysOk]);

  // Close on Esc, unless a payment or upload is in progress.
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !busy && !uploading) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, uploading]);

  const mediaUrl = kind === 'VIDEO' ? videoUrl : imageUrl;
  const rates = quote?.rates;

  async function pickFile(file) {
    if (!file) return;
    setError(''); setShapeHint('');
    const isVideo = kind === 'VIDEO';
    const limit = (isVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB) * 1024 * 1024;
    if (file.size > limit) { setError(`That file is too big. ${isVideo ? `Videos up to ${MAX_VIDEO_MB} MB` : `Photos up to ${MAX_IMAGE_MB} MB`}.`); return; }
    setUploading(true);
    try {
      const url = await upload(isVideo ? 'video' : 'image', file, 'banner');
      if (isVideo) setVideoUrl(url);
      else {
        setImageUrl(url);
        // Warn (don't block) when the photo is far from the banner shape.
        const img = new window.Image();
        img.onload = () => { const r = img.naturalWidth / img.naturalHeight; if (Math.abs(r - BANNER_RATIO) / BANNER_RATIO > 0.2) setShapeHint(`This photo is ${img.naturalWidth}×${img.naturalHeight}. A wide photo near 1200×500 fills the banner best; this one will be cropped.`); };
        img.src = url;
      }
    } catch (e) { setError(e.message); } finally { setUploading(false); }
  }

  async function pay() {
    if (!mediaUrl) { setError(kind === 'VIDEO' ? 'Upload a banner video first.' : 'Upload a banner photo first.'); return; }
    if (!daysOk) { setError(`Pick between 1 and ${MAX_DAYS} days.`); return; }
    if (startsAt < todayISO()) { setError('The start date cannot be in the past.'); return; }
    setBusy(true); setError('');
    try {
      let promo = saved;
      if (!promo) {
        promo = await api('/seller/promotions', { method: 'POST', body: { productId: product.id, kind, imageUrl: kind === 'PHOTO' ? imageUrl : undefined, videoUrl: kind === 'VIDEO' ? videoUrl : undefined, title: title.trim() || undefined, startsAt, days } });
        setSaved(promo);
      }
      const result = await payPromotion(promo.id);
      if (result.offline) setOffline(result.offline);
      else onDone(`Paid. “${product.name}” goes live once NTSA approves the banner.`);
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  }

  const total = quote && daysOk ? quote.totalPaise : null;
  const locked = !!saved;

  return <div className="overlay promo-overlay" onClick={() => !busy && !uploading && onClose()}>
    <section role="dialog" aria-modal="true" aria-label={`Promote ${product.name}`} className="modal promo-modal" onClick={e => e.stopPropagation()}>
      <header><h2><Megaphone size={20}/> Promote “{product.name}”</h2><button className="icon-button" aria-label="Close" disabled={busy} onClick={onClose}><X/></button></header>

      {offline ? <div className="promo-done">
        <CheckCircle2 size={40}/>
        <h3>Request saved</h3>
        <p>{offline || 'Online payment is not set up yet.'}</p>
        <p className="muted">NTSA will share the payment details with you and mark the promotion paid. You can follow it on the Promotions page.</p>
        <Button onClick={() => onDone('Promotion request saved')}>Done</Button>
      </div> : <div className="promo-flow">
        <div className="promo-form">
          <fieldset disabled={locked || busy} className="promo-fieldset">
            <div className="promo-step"><span>1</span>Banner type</div>
            <div className="promo-kinds">
              {[['PHOTO', ImageIcon, 'Photo banner', rates?.photoPerDayPaise], ['VIDEO', Video, 'Video banner', rates?.videoPerDayPaise]].map(([k, Icon, label, rate]) =>
                <button type="button" key={k} className={`promo-kind ${kind === k ? 'on' : ''}`} onClick={() => { setKind(k); setError(''); setShapeHint(''); }}>
                  <Icon size={20}/><strong>{label}</strong><small>{rate != null ? `${money(rate)} / day` : '…'}</small>
                </button>)}
            </div>

            <div className="promo-step"><span>2</span>{kind === 'VIDEO' ? 'Upload a short video' : 'Upload the banner photo'}</div>
            <label className={`promo-upload ${uploading ? 'busy' : ''}`}>
              <Upload size={18}/>
              <span>{uploading ? 'Uploading…' : mediaUrl ? 'Replace file' : kind === 'VIDEO' ? `Choose a video (MP4, WebM or MOV, up to ${MAX_VIDEO_MB} MB)` : `Choose a photo (JPG, PNG or WebP, up to ${MAX_IMAGE_MB} MB)`}</span>
              <input hidden type="file" disabled={uploading || locked} accept={kind === 'VIDEO' ? 'video/mp4,video/webm,video/quicktime' : 'image/png,image/jpeg,image/webp'} onChange={e => { pickFile(e.target.files[0]); e.target.value = ''; }}/>
            </label>
            <p className="promo-hint">Recommended size 1200×500 (a wide 16:6.5 shape). {kind === 'VIDEO' ? 'Keep it short; it plays muted on a loop.' : 'Keep text away from the edges.'}</p>
            {shapeHint && <p className="promo-hint warn">{shapeHint}</p>}

            <Field label={`Headline (optional, ${60 - title.length} left)`}><input value={title} maxLength={60} placeholder={product.name} onChange={e => setTitle(e.target.value)}/></Field>

            <div className="promo-step"><span>3</span>When and for how long</div>
            <div className="promo-when">
              <Field label="Start date"><input type="date" value={startsAt} min={todayISO()} onChange={e => setStartsAt(e.target.value)}/></Field>
              <div className="field"><span>Number of days</span>
                <div className="promo-chips">
                  {DAY_CHIPS.map(d => <button type="button" key={d} className={!customDays && days === d ? 'on' : ''} onClick={() => { setCustomDays(false); setDays(d); }}>{d} {d === 1 ? 'day' : 'days'}</button>)}
                  <button type="button" className={customDays ? 'on' : ''} onClick={() => setCustomDays(true)}>Custom</button>
                </div>
                {customDays && <input type="number" min="1" max={MAX_DAYS} step="1" aria-label="Number of days" value={Number.isNaN(days) ? '' : days} onChange={e => setDays(e.target.value === '' ? NaN : Math.floor(Number(e.target.value)))}/>}
                {customDays && !daysOk && <small className="danger-text">Between 1 and {MAX_DAYS} days.</small>}
              </div>
            </div>
            {daysOk && startsAt && <p className="promo-hint"><CalendarDays size={13}/> Runs {fmtDate(lastDay(startsAt, 1))} to {fmtDate(lastDay(startsAt, days))}, if NTSA approves it before then.</p>}
          </fieldset>
        </div>

        <aside className="promo-side">
          <BannerPreview kind={kind} url={mediaUrl} title={title.trim()} product={product}/>
          <div className="promo-price">
            {quoteError ? <div className="alert">{quoteError}</div> : !quote || !daysOk ? <p className="muted">Working out the price…</p> : <>
              <div className="settle-row"><span>{money(quote.perDayPaise)} / day × {quote.days} {quote.days === 1 ? 'day' : 'days'}</span><strong>{money(quote.totalPaise)}</strong></div>
              <div className="promo-seconds"><Clock size={14}/> Shows for {quote.displaySeconds} seconds on screen each time</div>
              {quote.onlinePayment === false && <div className="promo-hint"><Info size={13}/> Online payment isn't set up yet. Your request will be saved and NTSA will share the payment details.</div>}
            </>}
          </div>
          {error && <div role="alert" className="alert">{error}</div>}
          {locked && !error && <p className="promo-hint">Request saved. Paying now pays for this same request.</p>}
          <Button disabled={busy || uploading || !quote || !daysOk || !!quoteError} onClick={pay}>
            <IndianRupee size={16}/>{busy ? 'Opening payment…' : quote?.onlinePayment === false && !locked ? 'Send request' : `Pay ${total != null ? money(total) : ''}`}
          </Button>
          <p className="promo-hint">NTSA checks every banner before it goes live.</p>
        </aside>
      </div>}
    </section>
  </div>;
}

/// The seller's Promotions page: every promotion they've asked for and where it stands.
export function SellerPromotionsPage({ onToast, onGoProducts }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState(null);
  const load = () => api('/seller/promotions').then(setList).catch(e => setError(e.message));
  useEffect(() => { load(); }, []);

  async function payNow(p) {
    setBusyId(p.id); setError(''); setNotice('');
    try {
      const r = await payPromotion(p.id);
      if (r.offline) setNotice(`${r.offline} Your request is saved; NTSA will share the payment details and mark it paid.`);
      else onToast?.('Paid. It goes live once NTSA approves the banner.');
      await load();
    } catch (e) { setError(e.message); } finally { setBusyId(null); }
  }
  async function cancel(p) {
    if (!window.confirm(`Cancel the promotion for “${p.product?.name}”?`)) return;
    setBusyId(p.id); setError('');
    try { await api(`/seller/promotions/${p.id}/cancel`, { method: 'POST' }); onToast?.('Promotion cancelled'); await load(); } catch (e) { setError(e.message); } finally { setBusyId(null); }
  }

  if (!list) return error ? <div role="alert" className="alert">{error}</div> : <Empty text="Loading your promotions…"/>;
  const live = list.filter(p => promoState(p)[0] === 'Live').length;
  const waiting = list.filter(p => ['PENDING_PAYMENT', 'PAID'].includes(p.status)).length;
  const spent = list.filter(p => p.paidAt && p.status !== 'CANCELLED').reduce((s, p) => s + (p.totalPaise || 0), 0);
  return <>
    <div className="stats">
      <Stat icon={Radio} label="Live now" value={live} note="Showing in the app's Home banner right now"/>
      <Stat icon={Clock} label="Waiting" value={waiting} note="To pay, or paid and waiting for NTSA's approval"/>
      <Stat icon={IndianRupee} label="Spent on promotions" value={money(spent)} note="Every paid promotion so far"/>
    </div>
    {error && <div role="alert" className="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss">✕</button></div>}
    {notice && <div className="promo-notice"><Info size={16}/>{notice}</div>}
    <section className="panel">
      <div className="panel-heading"><div><h2>Promotions <span className="count">{list.length}</span></h2><p>Your sponsored banners in the customer app. To start one, press Promote on a product in My products.</p></div>
        <div className="row-actions"><button onClick={onGoProducts}><Megaphone size={14}/> Promote a product</button><button onClick={load}>Refresh</button></div></div>
      {list.length ? <div className="table-scroll"><table className="promo-table"><thead><tr><th>Product</th><th>Banner</th><th>Dates</th><th>Amount</th><th>On screen</th><th>Status</th><th>Actions</th></tr></thead><tbody>
        {list.map(p => { const [label, tone] = promoState(p); return <tr key={p.id}>
          <td><div className="product-cell"><ProductImage product={p.product || { images: [], name: '' }}/><div><strong>{p.product?.name || 'Product removed'}</strong>{p.title && <small>“{p.title}”</small>}</div></div></td>
          <td><div className="promo-thumb">{p.kind === 'VIDEO' ? <video src={p.videoUrl} muted playsInline preload="metadata"/> : <img src={p.imageUrl} alt=""/>}<span>{p.kind === 'VIDEO' ? 'Video' : 'Photo'}</span></div></td>
          <td><strong>{fmtDate(p.startsAt)}</strong><small>to {fmtDate(p.endsAt)} · {p.days} {p.days === 1 ? 'day' : 'days'}</small></td>
          <td><strong>{money(p.totalPaise)}</strong><small>{money(p.perDayPaise)} / day</small></td>
          <td>{p.displaySeconds}s</td>
          <td><span className={`promo-state ${tone}`}>{label}</span>{p.status === 'REJECTED' && p.rejectReason && <small className="promo-reason">{p.rejectReason}</small>}{p.paidAt && <small>Paid {fmtDate(p.paidAt)}{p.paidVia ? ` · ${p.paidVia === 'MANUAL' ? 'by NTSA' : 'online'}` : ''}</small>}</td>
          <td>{p.status === 'PENDING_PAYMENT' ? <div className="row-actions">
            <button disabled={busyId === p.id} onClick={() => payNow(p)}><IndianRupee size={13}/>{busyId === p.id ? 'Working…' : 'Pay now'}</button>
            <button className="danger-text" disabled={busyId === p.id} onClick={() => cancel(p)}>Cancel</button>
          </div> : <span className="muted">—</span>}</td>
        </tr>; })}
      </tbody></table></div> : <Empty text="No promotions yet. Press Promote on any product to put it in the app's Home banner."/>}
    </section>
  </>;
}
