// The add / edit product page, shared by the admin panel and the seller panel.
// The same file lives in Frontend/web/src/components and Frontend/seller/src/components
// (each panel deploys on its own, so neither can import from outside its folder).
// Change both together.
// A full page, not a pop-up, in plain numbered steps: photos, details, price,
// sizes, colours, condition, extra details. Sizes and colours are picked by
// ticking boxes (shoe numbers, S/M/L, 128GB...), and every ticked size gets
// its own price box beside it.
//
// It knows nothing about either app: the panel passes in how to upload a file
// and what to do with the finished product, and `mode` says whose form it is
// ('admin' also sets wholesale price, HSN, where it is listed, Deals).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Camera, X, Star, Plus, Check, Video, Link2, AlertCircle, Package } from 'lucide-react';
import './product-form.css';

// Ready-made size lists. The shopper sees `label` as the option name.
export const SIZE_SETS = [
  { key: 'shoe', title: 'Shoe size (UK/India)', label: 'Size', options: ['3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] },
  { key: 'kidsShoe', title: 'Kids shoe size', label: 'Size', options: ['C8', 'C9', 'C10', 'C11', 'C12', 'C13', '1', '2', '3'] },
  { key: 'clothes', title: 'Clothes size', label: 'Size', options: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL'] },
  { key: 'waist', title: 'Waist (inches)', label: 'Waist', options: ['26', '28', '30', '32', '34', '36', '38', '40', '42', '44'] },
  { key: 'kids', title: 'Kids age', label: 'Age', options: ['0-6M', '6-12M', '1-2Y', '2-3Y', '3-4Y', '4-5Y', '5-6Y', '6-8Y', '8-10Y', '10-12Y'] },
  { key: 'storage', title: 'Storage', label: 'Storage', options: ['32GB', '64GB', '128GB', '256GB', '512GB', '1TB'] },
  { key: 'ram', title: 'RAM', label: 'RAM', options: ['2GB', '3GB', '4GB', '6GB', '8GB', '12GB', '16GB'] },
  { key: 'weight', title: 'Weight', label: 'Weight', options: ['100g', '250g', '500g', '1kg', '2kg', '5kg', '10kg', '25kg'] },
  { key: 'volume', title: 'Volume', label: 'Volume', options: ['100ml', '200ml', '250ml', '500ml', '1L', '2L', '5L'] },
  { key: 'custom', title: 'Something else', label: 'Option', options: [] },
];
export const COLOURS = [
  ['Black', '#1f1f1f'], ['White', '#ffffff'], ['Grey', '#8d939a'], ['Silver', '#c9cdd2'], ['Red', '#d33a3a'], ['Maroon', '#7b1e2b'],
  ['Pink', '#f08bb4'], ['Orange', '#f08a24'], ['Yellow', '#f5cf2f'], ['Gold', '#d4a73c'], ['Green', '#2f9a57'], ['Olive', '#6f7a35'],
  ['Blue', '#2f6fd6'], ['Navy', '#1f2f5c'], ['Sky Blue', '#7cc3ef'], ['Purple', '#7b4fb8'], ['Brown', '#7a4e2d'], ['Beige', '#e3d3b6'],
  ['Cream', '#f6efdc'], ['Multicolour', 'conic-gradient(#d33a3a,#f5cf2f,#2f9a57,#2f6fd6,#7b4fb8,#d33a3a)'],
];
const GRADES = ['Fair', 'Good', 'Superb'];
const DETAIL_IDEAS = ['Material', 'Warranty', 'Weight', 'Dimensions', 'Pack of', 'Country of origin', 'Care'];
const MAX_OPTIONS = 20, MAX_IMAGES = 5, MAX_VIDEOS = 3;
// A refurbished product must say what state it is in; shorter than this is
// rarely more than "good" and tells the shopper nothing.
const MIN_REFURB_NOTE = 10;

// Rupees typed in a box -> paise, or null when blank. Throws a plain message.
function toPaise(value, what) {
  const v = String(value ?? '').trim();
  if (!v) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(v)) throw new Error(`${what}: enter an amount like 499 or 499.50`);
  const [w, f = ''] = v.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  if (p <= 0) throw new Error(`${what} must be more than ₹0`);
  return p;
}
const rupees = p => p == null ? '' : String(p / 100);
const inr = p => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const hasText = v => String(v ?? '').trim() !== '';

// Which ready-made list to open first, guessed from what the product is.
function guessSizeSet(text, existing) {
  if (existing?.length) {
    const hit = SIZE_SETS.find(s => s.options.length && existing.every(o => s.options.includes(o)));
    return hit?.key || 'custom';
  }
  const t = ` ${text.toLowerCase()} `;
  if (/shoe|sneaker|sandal|chappal|slipper|boot|juta|jutti|footwear|heel|loafer|flip.?flop/.test(t)) return 'shoe';
  if (/jeans|trouser|pant|chino|shorts/.test(t)) return 'waist';
  if (/shirt|kurta|kurti|t-shirt|tshirt|dress|top |jacket|hoodie|sweater|saree|lehenga|blazer|fashion|cloth|kapd/.test(t)) return 'clothes';
  if (/phone|mobile|smartphone|tablet|pendrive|memory card|ssd/.test(t)) return 'storage';
  if (/atta|rice|dal|sugar|flour|grocery|masala|spice|tea|coffee/.test(t)) return 'weight';
  if (/oil|shampoo|lotion|juice|ghee|bottle/.test(t)) return 'volume';
  return null;
}

// The admin's "Refurbished brands" list (Panasonic, Sony...): a seller product
// whose name has one of these as a whole word is always saved as Refurbished
// by the backend. This is the same test, run here only so the seller sees it
// coming instead of being surprised after saving. Letters and digits count
// as word characters, so "Sony" matches "Sony TV" but not "Sonya".
function matchBrand(name, brands) {
  if (!name || !brands?.length) return null;
  return brands.find(b => {
    const t = String(b || '').trim();
    if (!t) return false;
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'iu').test(name);
  }) || null;
}

function Section({ n, title, hint, children, optional, id, bad }) {
  return <section className={`pf-card${bad ? ' bad' : ''}`} id={id}>
    <header><span className="pf-step">{n}</span><div><h2>{title}{optional && <em>Optional</em>}</h2>{hint && <p>{hint}</p>}</div></header>
    <div className="pf-body">{children}</div>
  </section>;
}
function Box({ label, hint, children, wide }) {
  return <label className={`pf-field${wide ? ' wide' : ''}`}><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export function ProductFormPage({ mode = 'seller', data, categories = [], busy, onSubmit, onCancel, upload, suggestCategory, defaultAudience = 'RETAIL', refurbishedBrands = [], error: outerError }) {
  const admin = mode === 'admin';
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const touch = fn => (...a) => { setDirty(true); return fn(...a); };

  // 1. Photos & video
  const [images, setImages] = useState(data?.images || []);
  const [videos, setVideos] = useState(data?.videos || []);
  const [uploading, setUploading] = useState('');
  const [linkOpen, setLinkOpen] = useState(false), [link, setLink] = useState('');
  // 2. Details
  const [name, setName] = useState(data?.name || '');
  const [brandName, setBrandName] = useState(data?.brand || '');
  const [description, setDescription] = useState(data?.description || '');
  const [categoryId, setCategoryId] = useState(data?.categoryId || '');
  const [sku, setSku] = useState(data?.sku || ''), [hsn, setHsn] = useState(data?.hsn || '');
  const [audience, setAudience] = useState(data?.audience || defaultAudience);
  // 3. Price & stock
  const [price, setPrice] = useState(rupees(data?.pricePaise));
  const [mrp, setMrp] = useState(rupees(data?.mrpPaise));
  const [wholesale, setWholesale] = useState(rupees(data?.wholesalePaise));
  const [market, setMarket] = useState(rupees(data?.marketPricePaise));
  const [stock, setStock] = useState(String(data?.stock ?? ''));
  // 4. Sizes: the picked options in order, and each one's own prices (rupees).
  const [sizes, setSizes] = useState(data?.sizes || []);
  const [sizeSet, setSizeSet] = useState(() => guessSizeSet('', data?.sizes));
  const [sizeLabel, setSizeLabel] = useState(data?.sizeLabel || 'Size');
  const [sizePrices, setSizePrices] = useState(() => Object.fromEntries(Object.entries(data?.sizePrices || {}).map(([k, v]) => [k, { price: rupees(v.pricePaise), wholesale: rupees(v.wholesalePaise) }])));
  const [customSize, setCustomSize] = useState('');
  // 5. Colours, what each adds to the price, and each one's photo.
  const [colors, setColors] = useState(data?.colors || []);
  const [colorExtra, setColorExtra] = useState(() => Object.fromEntries(Object.entries(data?.colorExtraPaise || {}).map(([k, v]) => [k, rupees(v)])));
  const [colorImages, setColorImages] = useState(data?.colorImages || {});
  const [customColor, setCustomColor] = useState('');
  // 6. Condition
  const [condition, setCondition] = useState(data?.condition || 'NEW');
  const [grades, setGrades] = useState(data?.conditionGrades || []);
  const [gradeExtra, setGradeExtra] = useState(() => Object.fromEntries(Object.entries(data?.conditionGradeExtraPaise || {}).map(([k, v]) => [k, rupees(v)])));
  const [conditionNote, setConditionNote] = useState(data?.conditionNote || '');
  // 7. More
  const [attributes, setAttributes] = useState(data?.attributes?.length ? data.attributes : []);
  const [deal, setDeal] = useState(!!data?.deal);

  const category = categories.find(c => c.id === categoryId);
  const allowsUsed = !!category?.allowsUsedStock || (data?.condition && data.condition !== 'NEW');
  const suggestion = useMemo(() => suggestCategory ? suggestCategory(`${name} ${description}`, categories) : null, [name, description, categories]);
  const basePaise = (() => { try { return toPaise(price, 'Price'); } catch { return null; } })();
  const mrpPaise = (() => { try { return toPaise(mrp, 'MRP'); } catch { return null; } })();
  const off = basePaise && mrpPaise && mrpPaise > basePaise ? Math.round((1 - basePaise / mrpPaise) * 100) : 0;
  // A brand on the Refurbished list, found in the "Company / brand" box or in
  // the product name. The condition is then locked to Refurbished for the
  // admin and sellers alike (the backend switches it anyway).
  const brand = useMemo(() => matchBrand(brandName, refurbishedBrands) || matchBrand(name, refurbishedBrands), [brandName, name, refurbishedBrands]);
  const lockedRefurb = !!brand;
  // What the condition was before the lock, so un-matching the name (a typo
  // fixed) puts their own choice back.
  const [beforeLock, setBeforeLock] = useState(null);
  useEffect(() => {
    if (lockedRefurb && condition !== 'REFURBISHED') { setBeforeLock(condition); setCondition('REFURBISHED'); }
    else if (!lockedRefurb && beforeLock !== null) { setCondition(beforeLock); setBeforeLock(null); }
  }, [lockedRefurb]);
  // The moment a typed brand (or name) turns out to be on the list, a pop-up
  // explains why the condition just changed and asks for the refurbished
  // details. It waits until typing pauses, pops once per brand (not on every
  // keystroke), and only when the lock really changed the condition -- so
  // opening a product that is already Refurbished stays quiet.
  const [popFor, setPopFor] = useState(null);
  const poppedFor = useRef('');
  useEffect(() => {
    if (!brand || beforeLock === null || brand.toLowerCase() === poppedFor.current) return;
    const t = setTimeout(() => { poppedFor.current = brand.toLowerCase(); setPopFor(brand); }, 600);
    return () => clearTimeout(t);
  }, [brand, beforeLock]);
  const noteRef = useRef(null);
  function fillDetails() {
    setPopFor(null);
    document.getElementById('pf-condition')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => noteRef.current?.focus({ preventScroll: true }), 350);
  }
  // Refurbished -- forced by a brand or picked by hand -- needs its condition
  // described: a note and at least one grade.
  const refurb = lockedRefurb || condition === 'REFURBISHED';
  const refurbMissing = refurb ? [
    conditionNote.trim().length < MIN_REFURB_NOTE && 'Condition note (refurbished)',
    !grades.length && 'Grade (refurbished)',
  ].filter(Boolean) : [];
  const [conditionBad, setConditionBad] = useState(false);
  useEffect(() => { if (!refurbMissing.length) setConditionBad(false); }, [refurbMissing.length]);
  const brandNotice = lockedRefurb && <p className="pf-brand-lock" role="status"><AlertCircle size={16}/><span><strong>{brand} products are always listed as Refurbished on NTSA.</strong> The condition has been set for you.</span></p>;

  // Opening the page: lock the panel behind it, Esc goes back (or, with the
  // refurbished pop-up open, just closes the pop-up).
  const popOpen = useRef(false); popOpen.current = !!popFor;
  useEffect(() => {
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    // Esc only closes the pop-up: on a full-page form a stray Esc (e.g. while
    // using the browser's DevTools) must not offer to throw the work away.
    const onKey = e => { if (e.key === 'Escape' && popOpen.current) setPopFor(null); };
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey); };
  });
  // Guess the size list once the product has a name, if none is picked yet.
  useEffect(() => { if (!sizeSet && !sizes.length) { const g = guessSizeSet(`${name} ${category?.name || ''}`); if (g) setSizeSet(g); } }, [name, categoryId]);
  function leave() { if (busy) return; if (!dirty || window.confirm('Leave without saving? Your changes will be lost.')) onCancel(); }

  async function addFiles(files, kind) {
    setError('');
    for (const file of files) {
      if (kind === 'image' && images.length >= MAX_IMAGES) { setError(`Up to ${MAX_IMAGES} photos`); break; }
      if (kind === 'video' && videos.length >= MAX_VIDEOS) { setError(`Up to ${MAX_VIDEOS} videos`); break; }
      setUploading(kind);
      try { const url = await upload(kind, file); setDirty(true); kind === 'image' ? setImages(v => [...v, url].slice(0, MAX_IMAGES)) : setVideos(v => [...v, url].slice(0, MAX_VIDEOS)); }
      catch (e) { setError(e.message); break; }
      finally { setUploading(''); }
    }
  }
  async function uploadColour(c, file) {
    setUploading(`colour:${c}`); setError('');
    try { const url = await upload('image', file); setDirty(true); setColorImages(m => ({ ...m, [c]: url })); } catch (e) { setError(e.message); } finally { setUploading(''); }
  }
  const toggleSize = touch(o => setSizes(list => {
    if (list.includes(o)) return list.filter(x => x !== o);
    if (list.length >= MAX_OPTIONS) { setError(`Up to ${MAX_OPTIONS} sizes`); return list; }
    // Keep the ready-made order (6 before 7) when ticking out of order.
    const set = SIZE_SETS.find(s => s.key === sizeSet);
    const next = [...list, o];
    return set?.options.length ? next.sort((a, b) => { const ia = set.options.indexOf(a), ib = set.options.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); }) : next;
  }));
  const pickSet = touch(key => { setSizeSet(key); const s = SIZE_SETS.find(x => x.key === key); if (s && (!sizes.length || sizeLabel === 'Size' || SIZE_SETS.some(x => x.label === sizeLabel))) setSizeLabel(s.label); });
  const addCustomSize = touch(() => { const v = customSize.trim().slice(0, 30); if (!v) return; if (!sizes.includes(v)) { if (sizes.length >= MAX_OPTIONS) return setError(`Up to ${MAX_OPTIONS} sizes`); setSizes([...sizes, v]); } setCustomSize(''); });
  const setSizePrice = touch((s, key, v) => setSizePrices(p => ({ ...p, [s]: { ...p[s], [key]: v } })));
  const toggleColour = touch(c => setColors(list => list.includes(c) ? list.filter(x => x !== c) : list.length >= MAX_OPTIONS ? list : [...list, c]));
  const addCustomColour = touch(() => { const v = customColor.trim().slice(0, 30); if (!v) return; const nice = v[0].toUpperCase() + v.slice(1); if (!colors.includes(nice) && colors.length < MAX_OPTIONS) setColors([...colors, nice]); setCustomColor(''); });
  const toggleGrade = touch(g => setGrades(list => GRADES.filter(x => (list.includes(g) ? list.filter(y => y !== g) : [...list, g]).includes(x))));

  // What's still missing, shown on the side so nobody hunts for the red box.
  const missing = [
    !images.length && 'Add at least one photo',
    !name.trim() && 'Product name',
    !brandName.trim() && 'Company / brand',
    !categoryId && 'Category',
    !description.trim() && 'Description',
    !hasText(price) && 'Selling price',
    admin && !hasText(wholesale) && 'Wholesale price',
    !hasText(stock) && 'Stock',
    ...refurbMissing,
  ].filter(Boolean);

  function build() {
    if (!name.trim()) throw new Error('Enter the product name');
    if (!brandName.trim()) throw new Error('Enter the company (brand) of this product');
    if (!categoryId) throw new Error('Pick a category');
    if (!description.trim()) throw new Error('Write a short description');
    const pricePaise = toPaise(price, 'Selling price');
    if (!pricePaise) throw new Error('Enter the selling price');
    const wholesalePaise = admin ? toPaise(wholesale, 'Wholesale price') : pricePaise;
    if (!wholesalePaise) throw new Error('Enter the wholesale price');
    if (wholesalePaise > pricePaise) throw new Error('Wholesale price cannot be more than the selling price');
    const mrpOut = toPaise(mrp, 'MRP');
    if (mrpOut && mrpOut < pricePaise) throw new Error('MRP cannot be less than the selling price');
    const stockN = Number(stock);
    if (!Number.isInteger(stockN) || stockN < 0) throw new Error('Stock must be a whole number, 0 or more');
    // Sizes: a blank price box means "same as the main price". If any size has
    // its own price, every size gets one, the blanks filled with the main
    // price, so nothing is left half-priced.
    let sizePricesOut = null;
    if (sizes.length && sizes.some(s => hasText(sizePrices[s]?.price))) {
      sizePricesOut = {};
      for (const s of sizes) {
        const own = toPaise(sizePrices[s]?.price, `Price for ${s}`) ?? pricePaise;
        const diff = own - pricePaise;
        let ws = admin ? toPaise(sizePrices[s]?.wholesale, `Wholesale price for ${s}`) : own;
        if (ws == null) ws = Math.max(1, Math.min(own, wholesalePaise + diff));
        if (ws > own) throw new Error(`Wholesale price for ${s} cannot be more than its selling price`);
        const m = mrpOut ? Math.max(own, mrpOut + diff) : null;
        sizePricesOut[s] = { pricePaise: own, wholesalePaise: ws, mrpPaise: m };
      }
    }
    const extras = (list, map, what) => { const out = {}; for (const k of list) { const v = toPaise(map[k], `${what} ${k}`); if (v) out[k] = v; } return Object.keys(out).length ? out : null; };
    // Locked brands save as Refurbished even if the effect above has not run yet.
    const cond = lockedRefurb ? 'REFURBISHED' : condition;
    const graded = cond !== 'NEW';
    if (cond === 'REFURBISHED') {
      if (conditionNote.trim().length < MIN_REFURB_NOTE) { setConditionBad(true); throw new Error(`Refurbished products need a condition note of at least ${MIN_REFURB_NOTE} letters, e.g. "Fully tested, minor scratches on the back"`); }
      if (!grades.length) { setConditionBad(true); throw new Error('Refurbished products need at least one grade: tick Fair, Good or Superb under Condition'); }
    }
    return {
      name: name.trim(), brand: brandName.trim(), description: description.trim(), sku: sku.trim() || null, hsn: admin ? (hsn.trim() || null) : undefined,
      pricePaise, wholesalePaise, mrpPaise: mrpOut, marketPricePaise: toPaise(market, 'Market price'),
      stock: stockN, categoryId, images, videos,
      sizes, sizeLabel: sizeLabel.trim() || 'Size', sizePrices: sizePricesOut,
      colors, colorExtraPaise: extras(colors, colorExtra, 'Extra price for'),
      colorImages: (() => { const m = Object.fromEntries(colors.filter(c => colorImages[c]).map(c => [c, colorImages[c]])); return Object.keys(m).length ? m : null; })(),
      condition: cond, conditionGrades: graded ? grades : [], conditionGradeExtraPaise: graded ? extras(grades, gradeExtra, 'Extra price for') : null,
      conditionNote: graded ? (conditionNote.trim() || null) : null,
      attributes: attributes.map(a => ({ label: a.label.trim(), value: a.value.trim() })).filter(a => a.label && a.value),
      audience: admin ? audience : 'RETAIL', ...(admin ? { deal } : {}),
    };
  }
  function save(e) {
    e?.preventDefault(); setError('');
    try { const body = build(); if (body.hsn === undefined) delete body.hsn; onSubmit(body); }
    catch (err) { setError(err.message); window.scrollTo?.(0, 0); document.querySelector('.pf-page')?.scrollTo({ top: 0, behavior: 'smooth' }); }
  }

  const set = SIZE_SETS.find(s => s.key === sizeSet);
  const shownError = error || outerError;
  let n = 0;
  return <div className="pf-page" role="dialog" aria-modal="true" aria-label={data ? 'Edit product' : 'Add product'}>
    <div className="pf-top">
      <button type="button" className="pf-back" onClick={leave}><ArrowLeft size={18}/>Back</button>
      <h1>{data ? `Edit · ${data.name}` : 'Add a new product'}</h1>
      <button type="button" className="pf-save" disabled={busy || !!uploading} onClick={save}>{busy ? 'Saving…' : <><Check size={17}/>{data ? 'Save changes' : 'Add product'}</>}</button>
    </div>
    <form className="pf-layout" onSubmit={save} noValidate>
      <div className="pf-main">
        {shownError && <div className="pf-error" role="alert"><AlertCircle size={18}/>{shownError}</div>}

        <Section n={++n} title="Photos & video" hint={`Up to ${MAX_IMAGES} photos. The first one is the cover shoppers see. The NTSA logo is added automatically.`}>
          <div className="pf-photos">
            {images.map((url, i) => <div key={url + i} className={`pf-photo${i === 0 ? ' cover' : ''}`}>
              <img src={url} alt={`Photo ${i + 1}`}/>
              {i === 0 ? <span className="pf-cover-tag">Cover</span> : <button type="button" className="pf-photo-btn left" title="Make this the cover" onClick={touch(() => setImages(v => [v[i], ...v.filter((_, j) => j !== i)]))}><Star size={14}/></button>}
              <button type="button" className="pf-photo-btn" aria-label="Remove photo" onClick={touch(() => setImages(v => v.filter((_, j) => j !== i)))}><X size={14}/></button>
            </div>)}
            {images.length < MAX_IMAGES && <label className="pf-add-photo">
              <input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={!!uploading} onChange={e => { addFiles([...e.target.files], 'image'); e.target.value = ''; }}/>
              <Camera size={26}/><strong>{uploading === 'image' ? 'Uploading…' : images.length ? 'Add more' : 'Add photos'}</strong><small>JPG / PNG, up to 5 MB</small>
            </label>}
          </div>
          <div className="pf-row-links">
            <button type="button" className="pf-link" onClick={() => setLinkOpen(!linkOpen)}><Link2 size={14}/>Add a photo by link</button>
            <label className="pf-link">{uploading === 'video' ? 'Uploading video…' : <><Video size={14}/>Add a short video ({videos.length}/{MAX_VIDEOS})</>}<input hidden type="file" accept="video/mp4,video/webm,video/quicktime" disabled={!!uploading || videos.length >= MAX_VIDEOS} onChange={e => { addFiles([...e.target.files].slice(0, 1), 'video'); e.target.value = ''; }}/></label>
          </div>
          {linkOpen && <div className="pf-inline"><input placeholder="https://…" value={link} onChange={e => setLink(e.target.value)}/><button type="button" className="pf-small" onClick={touch(() => { const u = link.trim(); if (/^https?:\/\//.test(u) && images.length < MAX_IMAGES) { setImages([...images, u]); setLink(''); setLinkOpen(false); } else setError('Paste a full link starting with https://'); })}>Add</button></div>}
          {videos.length > 0 && <div className="pf-videos">{videos.map((url, i) => <div key={url} className="pf-video"><video src={url} muted playsInline preload="metadata"/><button type="button" className="pf-photo-btn" aria-label="Remove video" onClick={touch(() => setVideos(v => v.filter((_, j) => j !== i)))}><X size={14}/></button></div>)}</div>}
        </Section>

        <Section n={++n} title="What are you selling?">
          <div className="pf-grid">
            <Box label="Product name" wide><input value={name} maxLength={100} placeholder="e.g. Men's running shoes, Cotton kurta" onChange={touch(e => setName(e.target.value))}/></Box>
            <Box label="Company / brand" hint="Who made it. Pick from the list or type it."><input value={brandName} maxLength={60} list="pf-brand-list" placeholder="e.g. Sony, Puma, Samsung" onChange={touch(e => setBrandName(e.target.value))}/></Box>
            <datalist id="pf-brand-list">{refurbishedBrands.map(b => <option key={b} value={b}/>)}</datalist>
            {brandNotice && <div className="pf-brand-wide">{brandNotice}</div>}
            <Box label="Category" hint={category ? `Customers can return this within ${category.refundWindowHours} hours (set per category).` : null}>
              <select value={categoryId} onChange={touch(e => setCategoryId(e.target.value))}><option value="">Pick a category…</option>{categories.map(c => <option key={c.id} value={c.id}>{c.path || c.name}</option>)}</select>
            </Box>
            {admin ? <Box label="Where it is listed"><select value={audience} onChange={touch(e => setAudience(e.target.value))}><option value="RETAIL">Shop only (customers in the app)</option><option value="WHOLESALE">Wholesale only (partners)</option><option value="BOTH">Shop and wholesale</option></select></Box>
              : <Box label="Your stock code (SKU)" hint="Optional, for your own records"><input value={sku} maxLength={60} placeholder="e.g. SHOE-001" onChange={touch(e => setSku(e.target.value))}/></Box>}
          </div>
          {suggestion && suggestion.id !== categoryId && <p className="pf-tip">This sounds like <strong>{suggestion.name}</strong>. <button type="button" onClick={touch(() => setCategoryId(suggestion.id))}>Use {suggestion.name}</button></p>}
          <Box label="Description" hint="What it is, what it is made of, what is in the box." wide><textarea rows={4} value={description} maxLength={5000} onChange={touch(e => setDescription(e.target.value))}/></Box>
          {admin && <div className="pf-grid"><Box label="SKU (stock code)" hint="Optional"><input value={sku} maxLength={60} placeholder="e.g. NTSA-SHT-005" onChange={touch(e => setSku(e.target.value))}/></Box><Box label="HSN code" hint="Optional, prints on the tax invoice"><input value={hsn} maxLength={20} placeholder="e.g. 6403" onChange={touch(e => setHsn(e.target.value))}/></Box></div>}
        </Section>

        <Section n={++n} title="Price & stock" hint="If different sizes cost different amounts, set this to the usual price. You can change each size's price in the next step.">
          <div className="pf-grid">
            <Box label="Selling price (₹)"><div className="pf-money"><span>₹</span><input inputMode="decimal" value={price} placeholder="0" onChange={touch(e => setPrice(e.target.value))}/></div></Box>
            <Box label="MRP (₹)" hint={off > 0 ? `Shoppers see ${off}% off` : 'Optional. Shows a cut price and % off'}><div className="pf-money"><span>₹</span><input inputMode="decimal" value={mrp} placeholder="Optional" onChange={touch(e => setMrp(e.target.value))}/></div></Box>
            {admin && <Box label="Wholesale price (₹)" hint="What wholesale partners pay"><div className="pf-money"><span>₹</span><input inputMode="decimal" value={wholesale} placeholder="0" onChange={touch(e => setWholesale(e.target.value))}/></div></Box>}
            <Box label="Pieces in stock"><input inputMode="numeric" value={stock} placeholder="e.g. 25" onChange={touch(e => setStock(e.target.value.replace(/\D/g, '')))}/></Box>
            <Box label="Price elsewhere (₹)" hint="Optional. What it costs in other shops"><div className="pf-money"><span>₹</span><input inputMode="decimal" value={market} placeholder="Optional" onChange={touch(e => setMarket(e.target.value))}/></div></Box>
          </div>
        </Section>

        <Section n={++n} title="Sizes" optional hint="Tick the sizes you have. A size that costs more or less? Type its price in the box next to it. Leave it blank if it costs the same.">
          <div className="pf-chips">{SIZE_SETS.map(s => <button type="button" key={s.key} className={sizeSet === s.key ? 'on' : ''} onClick={() => pickSet(s.key)}>{s.title}</button>)}</div>
          {set && set.options.length > 0 && <div className="pf-ticks">{set.options.map(o => <label key={o} className={sizes.includes(o) ? 'on' : ''}><input type="checkbox" checked={sizes.includes(o)} onChange={() => toggleSize(o)}/>{o}</label>)}</div>}
          {set && <div className="pf-inline"><input placeholder={set.key === 'custom' ? 'Type an option, e.g. Small pack, 1 Seater' : 'Another size not in the list?'} value={customSize} maxLength={30} onChange={e => setCustomSize(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomSize(); } }}/><button type="button" className="pf-small" onClick={addCustomSize}><Plus size={14}/>Add</button></div>}
          {sizes.length > 0 && <>
            <div className="pf-option-head"><Box label="What shoppers see this called"><input value={sizeLabel} maxLength={30} onChange={touch(e => setSizeLabel(e.target.value))}/></Box><span className="pf-count">{sizes.length} picked</span></div>
            <div className="pf-option-table">
              <div className={`pf-option-row head${admin ? ' wide' : ''}`}><span>{sizeLabel || 'Size'}</span><span>Price (₹)</span>{admin && <span>Wholesale (₹)</span>}<span/></div>
              {sizes.map(s => { const own = (() => { try { return toPaise(sizePrices[s]?.price, s); } catch { return null; } })(); const diff = own && basePaise ? own - basePaise : 0;
                return <div className={`pf-option-row${admin ? ' wide' : ''}`} key={s}>
                  <strong>{s}</strong>
                  <div className="pf-money small"><span>₹</span><input inputMode="decimal" value={sizePrices[s]?.price ?? ''} placeholder={price ? `${price} (same price)` : 'Same price'} onChange={e => setSizePrice(s, 'price', e.target.value)}/>{diff !== 0 && <em className={diff > 0 ? 'up' : 'down'}>{diff > 0 ? '+' : '−'}{inr(Math.abs(diff))}</em>}</div>
                  {admin && <div className="pf-money small"><span>₹</span><input inputMode="decimal" value={sizePrices[s]?.wholesale ?? ''} placeholder="Wholesale: auto" onChange={e => setSizePrice(s, 'wholesale', e.target.value)}/></div>}
                  <button type="button" className="pf-x" aria-label={`Remove ${s}`} onClick={() => toggleSize(s)}><X size={15}/></button>
                </div>; })}
            </div>
            <p className="pf-note">Stock is shared across sizes.{admin ? ' Blank wholesale boxes move up or down with the size price automatically.' : ''}</p>
          </>}
        </Section>

        <Section n={++n} title="Colours" optional hint="Tick the colours you have. Add a photo of each colour so shoppers see it when they pick it.">
          <div className="pf-swatches">{COLOURS.map(([c, hex]) => <label key={c} className={colors.includes(c) ? 'on' : ''} title={c}><input type="checkbox" checked={colors.includes(c)} onChange={() => toggleColour(c)}/><i style={{ background: hex }}/>{c}</label>)}</div>
          <div className="pf-inline"><input placeholder="Another colour, e.g. Rani pink" value={customColor} maxLength={30} onChange={e => setCustomColor(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomColour(); } }}/><button type="button" className="pf-small" onClick={addCustomColour}><Plus size={14}/>Add</button></div>
          {colors.length > 0 && <div className="pf-option-table">
            <div className="pf-option-row colour head"><span>Colour</span><span>Costs extra (₹)</span><span>Photo</span><span/></div>
            {colors.map(c => { const hex = COLOURS.find(([x]) => x === c)?.[1]; return <div className="pf-option-row colour" key={c}>
              <strong><i className="pf-dot" style={{ background: hex || '#cfd6db' }}/>{c}</strong>
              <div className="pf-money small"><span>+₹</span><input inputMode="decimal" value={colorExtra[c] ?? ''} placeholder="0 (same)" onChange={touch(e => setColorExtra(m => ({ ...m, [c]: e.target.value })))}/></div>
              <label className="pf-colour-photo">{colorImages[c] ? <img src={colorImages[c]} alt={`${c} photo`}/> : <Camera size={16}/>}<span>{uploading === `colour:${c}` ? 'Uploading…' : colorImages[c] ? 'Change' : 'Add photo'}</span><input hidden type="file" accept="image/png,image/jpeg,image/webp" disabled={!!uploading} onChange={e => { if (e.target.files[0]) uploadColour(c, e.target.files[0]); e.target.value = ''; }}/></label>
              <button type="button" className="pf-x" aria-label={`Remove ${c}`} onClick={() => toggleColour(c)}><X size={15}/></button>
            </div>; })}
          </div>}
        </Section>

        {(allowsUsed || lockedRefurb) && <Section n={++n} id="pf-condition" bad={conditionBad} title="Condition" hint={refurb ? 'Refurbished: describe its condition and tick the grades you sell. Both are required.' : 'Is it brand new, or refurbished / used?'}>
          {lockedRefurb && brandNotice}
          <div className="pf-chips">{[['NEW', 'Brand new'], ['OPEN_BOX', 'Open box (unused)'], ['REFURBISHED', 'Refurbished'], ['USED', 'Used']].map(([v, l]) => <button type="button" key={v} className={condition === v ? 'on' : ''} disabled={lockedRefurb && v !== 'REFURBISHED'} title={lockedRefurb && v !== 'REFURBISHED' ? `${brand} products are always Refurbished` : undefined} onClick={touch(() => setCondition(v))}>{l}</button>)}</div>
          {condition !== 'NEW' && <>
            <p className="pf-note">Tick the grades you sell. Fair is the base price; a better grade can cost extra.</p>
            <div className="pf-option-table">{GRADES.map(g => <div className="pf-option-row grade" key={g}>
              <label className="pf-tick-inline"><input type="checkbox" checked={grades.includes(g)} onChange={() => toggleGrade(g)}/><strong>{g}</strong></label>
              {grades.includes(g) ? <div className="pf-money small"><span>+₹</span><input inputMode="decimal" value={gradeExtra[g] ?? ''} placeholder="0 (same)" onChange={touch(e => setGradeExtra(m => ({ ...m, [g]: e.target.value })))}/></div> : <span/>}
            </div>)}</div>
            {refurb && !grades.length && <p className="pf-req">Tick at least one grade.</p>}
            <Box label={refurb ? 'Condition note (required)' : 'Note for the shopper'} hint={refurb ? `What state is it in? At least ${MIN_REFURB_NOTE} letters.` : 'Optional'} wide><input ref={noteRef} className={refurb && conditionBad && conditionNote.trim().length < MIN_REFURB_NOTE ? 'pf-bad-input' : ''} value={conditionNote} maxLength={200} placeholder={refurb ? 'e.g. Fully tested, minor scratches on the back' : 'e.g. Box opened for testing, product unused'} onChange={touch(e => setConditionNote(e.target.value))}/></Box>
          </>}
        </Section>}

        <Section n={++n} title="More details" optional hint="Anything else shoppers ask about. Tap a suggestion or add your own.">
          <div className="pf-chips small">{DETAIL_IDEAS.filter(d => !attributes.some(a => a.label === d)).map(d => <button type="button" key={d} onClick={touch(() => setAttributes([...attributes, { label: d, value: '' }]))}><Plus size={12}/>{d}</button>)}</div>
          {attributes.map((a, i) => <div className="pf-detail-row" key={i}>
            <input placeholder="e.g. Material" value={a.label} maxLength={50} onChange={touch(e => setAttributes(rows => rows.map((r, j) => j === i ? { ...r, label: e.target.value } : r)))}/>
            <input placeholder="e.g. 100% cotton" value={a.value} maxLength={200} autoFocus={!a.value && !!a.label} onChange={touch(e => setAttributes(rows => rows.map((r, j) => j === i ? { ...r, value: e.target.value } : r)))}/>
            <button type="button" className="pf-x" aria-label="Remove detail" onClick={touch(() => setAttributes(rows => rows.filter((_, j) => j !== i)))}><X size={15}/></button>
          </div>)}
          {attributes.length < 20 && <button type="button" className="pf-small ghost" onClick={touch(() => setAttributes([...attributes, { label: '', value: '' }]))}><Plus size={14}/>Add a detail</button>}
          {admin && <label className="pf-toggle"><input type="checkbox" checked={deal} onChange={touch(e => setDeal(e.target.checked))}/><span/>Show in <strong>Deals of the Day</strong></label>}
        </Section>

        <div className="pf-bottom"><button type="button" className="pf-cancel" onClick={leave}>Cancel</button><button type="submit" className="pf-save" disabled={busy || !!uploading}>{busy ? 'Saving…' : data ? 'Save changes' : 'Add product'}</button></div>
      </div>

      <aside className="pf-side">
        <div className="pf-preview">
          <div className="pf-preview-img">{images[0] ? <img src={images[0]} alt=""/> : <Package size={40}/>}</div>
          <div className="pf-preview-body">
            <strong>{name || 'Product name'}</strong>
            <div className="pf-preview-price">{basePaise ? inr(basePaise) : '₹—'}{off > 0 && <><s>{inr(mrpPaise)}</s><em>{off}% off</em></>}</div>
            {sizes.length > 0 && <div className="pf-preview-opts"><small>{sizeLabel}</small>{sizes.map(s => <span key={s}>{s}</span>)}</div>}
            {colors.length > 0 && <div className="pf-preview-opts"><small>Colour</small>{colors.map(c => <i key={c} title={c} className="pf-dot" style={{ background: COLOURS.find(([x]) => x === c)?.[1] || '#cfd6db' }}/>)}</div>}
            <small className="pf-preview-note">How it looks in the app</small>
          </div>
        </div>
        <div className={`pf-checklist${missing.length ? '' : ' done'}`}>
          <strong>{missing.length ? 'Still needed' : 'Ready to save'}</strong>
          {missing.length ? <ul>{missing.map(m => <li key={m}>{m}</li>)}</ul> : <p><Check size={15}/>Everything required is filled in.</p>}
        </div>
      </aside>
    </form>
    {popFor && <div className="pf-pop-overlay" onClick={fillDetails}>
      <section className="pf-pop" role="alertdialog" aria-modal="true" aria-labelledby="pf-pop-title" onClick={e => e.stopPropagation()}>
        <AlertCircle size={28}/>
        <h2 id="pf-pop-title">{popFor} products are sold as Refurbished</h2>
        <p>On NTSA, every product from this company is listed as Refurbished. Please fill in the refurbished details below: the condition note and the grade(s).</p>
        <button type="button" className="pf-save" autoFocus onClick={fillDetails}>OK, fill details</button>
      </section>
    </div>}
  </div>;
}
