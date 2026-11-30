// Refurbished brands: companies (Panasonic, Sony...) whose products are always
// listed as Refurbished. The backend applies it on save -- for sellers and the
// admin alike -- and switches existing seller products when a brand is added.
// The product form runs the same check so whoever is adding the product sees
// the condition locked before they save.
//
// The page loads its own list (it is only needed here and in the product
// form), so it does not sit in main.jsx's big start-up fetch.
import React, { useEffect, useState } from 'react';
import { Recycle, Plus, Trash2, CheckCircle2, Search } from 'lucide-react';
import { api } from '../api';
import { Button, Empty } from '../ui';

const day = iso => iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

export function RefurbishedBrandsPage() {
  const [brands, setBrands] = useState(null);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = () => api('/admin/refurbished-brands').then(list => setBrands(list || [])).catch(e => { setBrands(b => b || []); setError(e.message); });
  useEffect(() => { load(); }, []);
  // The success line fades on its own, like the panel's toast.
  useEffect(() => { if (notice) { const t = setTimeout(() => setNotice(''), 6000); return () => clearTimeout(t); } }, [notice]);

  async function add(e) {
    e.preventDefault();
    const value = name.trim();
    if (!value || busy) return;
    if (brands?.some(b => b.name.toLowerCase() === value.toLowerCase())) { setError(`${value} is already on the list`); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const r = await api('/admin/refurbished-brands', { method: 'POST', body: { name: value } });
      const n = r?.converted || 0;
      setNotice(`${r?.brand?.name || value} added · ${n ? `${n} existing product${n === 1 ? '' : 's'} switched to Refurbished` : 'no existing products needed switching'}`);
      setName('');
      await load();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function remove(b) {
    if (busy || !window.confirm(`Remove ${b.name} from the list? New products from ${b.name} will no longer be switched to Refurbished. Products already switched stay as they are.`)) return;
    setBusy(true); setError(''); setNotice('');
    try { await api(`/admin/refurbished-brands/${b.id}`, { method: 'DELETE' }); setNotice(`${b.name} removed`); await load(); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  const shown = (brands || []).filter(b => b.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="panel rb-panel">
    <div className="panel-heading"><div><h2>Refurbished brands {brands && <span className="count">{brands.length}</span>}</h2>
      <p>Products from these companies are always listed as Refurbished, whether a seller or the admin adds them, even if nobody ticks Refurbished.</p></div>
      {brands?.length > 5 && <div className="search"><Search size={17}/><input aria-label="Search brands" placeholder="Search brands…" value={query} onChange={e => setQuery(e.target.value)}/></div>}
    </div>

    <form className="rb-add" onSubmit={add}>
      <label className="rb-input"><Recycle size={18}/><input aria-label="Company name" placeholder="Company name, e.g. Panasonic" value={name} maxLength={60} disabled={busy} onChange={e => { setName(e.target.value); setError(''); }}/></label>
      <Button disabled={busy || !name.trim()}><Plus size={16}/>{busy ? 'Saving…' : 'Add'}</Button>
    </form>
    <p className="rb-help muted">A product matches when its company or its name has the brand as a whole word: "Sony" matches "Sony Bravia TV", not "Sonya". Adding a brand also switches the matching products already on sale.</p>
    {error && <div className="alert rb-alert" role="alert">{error}</div>}
    {notice && <div className="rb-notice" role="status"><CheckCircle2 size={17}/>{notice}</div>}

    {!brands ? <Empty text="Loading brands…"/> : !brands.length ? <Empty text="No brands yet. Type a company name above to add one"/> : <>
      <div className="table-scroll"><table className="rb-table"><thead><tr><th>Company</th><th>Seller products matched</th><th>Added</th><th/></tr></thead><tbody>
        {shown.map(b => <tr key={b.id}>
          <td><strong className="rb-name"><Recycle size={15}/>{b.name}</strong></td>
          <td>{b.productCount ?? 0}<small className="muted"> product{b.productCount === 1 ? '' : 's'}</small></td>
          <td>{day(b.createdAt)}</td>
          <td><div className="row-actions"><button type="button" disabled={busy} aria-label={`Remove ${b.name}`} onClick={() => remove(b)}><Trash2 size={13}/> Remove</button></div></td>
        </tr>)}
      </tbody></table></div>
      {!shown.length && <Empty text="No brand matches your search"/>}
    </>}
  </section>;
}
