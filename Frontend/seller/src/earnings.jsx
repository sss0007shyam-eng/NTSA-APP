// The seller's own view of their money: what one piece of each product earns
// them after every charge NTSA takes, and where each sale's payment stands.
// Read-only -- NTSA's admin sets the charges (Seller payouts in the admin panel).
import React, { useEffect, useState } from 'react';
import { Wallet, Clock, Truck, CheckCircle2, Landmark, Zap } from 'lucide-react';
import { api, money } from './api';
import { Empty, Stat, ProductImage } from './ui';

const STATE = {
  DUE: ['Payment due', 'green'], RETURN_WINDOW: ['Return window', 'amber'], RETURN_OPEN: ['Return requested', 'red'],
  ON_THE_WAY: ['On the way', ''], PAID: ['Paid', 'blue'], RETURNED: ['Returned', 'grey'], CANCELLED: ['Cancelled', 'grey'],
};
const pct = v => `${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;

function Receipt({ product }) {
  const b = product.perPiece, t = product.terms;
  const rows = [
    [`Product GST (${pct(t.gstPercent)}) — NTSA pays this to the government`, b.gstPaise],
    [`NTSA commission (${pct(t.commissionPercent)})`, b.commissionPaise],
    [`GST on commission (${pct(t.commissionGstPercent)})`, b.commissionGstPaise],
    ['Delivery charge', b.deliveryPaise],
    ['Fixed / platform fee', b.fixedFeePaise],
    [`TCS (${pct(t.tcsPercent)})`, b.tcsPaise],
    [`TDS (${pct(t.tdsPercent)})`, b.tdsPaise],
  ].filter(([, v]) => v !== 0);
  return <div className="earn-receipt">
    <div className="settle-row"><span>You sell 1 piece for</span><strong>{money(b.grossPaise)}</strong></div>
    {rows.map(([label, v]) => <div className="settle-row" key={label}><span>{label}</span><span className="danger-text">− {money(v)}</span></div>)}
    <div className="settle-row settle-total"><strong>You get</strong><strong className="earn-good">{money(b.payoutPaise)}</strong></div>
  </div>;
}

export function SellerEarningsPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const [filter, setFilter] = useState('ALL');
  useEffect(() => { api('/seller/payouts').then(setData).catch(e => setError(e.message)); }, []);
  if (error) return <div role="alert" className="alert">{error}</div>;
  if (!data) return <Empty text="Loading your earnings…"/>;
  const { totals, products, lines, payTo } = data;
  const shown = lines.filter(l => filter === 'ALL' || l.state === filter || (filter === 'PENDING' && ['RETURN_WINDOW', 'RETURN_OPEN', 'ON_THE_WAY'].includes(l.state)));
  return <>
    <div className="stats">
      <Stat icon={Wallet} label="Due to you" value={money(totals.DUE)} note="Delivered and past the return window: NTSA will pay this"/>
      <Stat icon={Clock} label="In return window" value={money(totals.RETURN_WINDOW + totals.RETURN_OPEN)} note="Becomes due once the customer can no longer return"/>
      <Stat icon={Truck} label="On the way" value={money(totals.ON_THE_WAY)} note="Ordered, not delivered yet"/>
      <Stat icon={CheckCircle2} label="Paid to you" value={money(totals.PAID)} note={data.penaltyPaise ? `${money(data.penaltyPaise)} in penalties are settled separately` : 'Everything NTSA has paid so far'}/>
    </div>

    <section className="panel" style={{ marginBottom: 22 }}>
      <div className="panel-heading"><div><h2>What each product earns you</h2><p>For one piece at today's price, after every charge. Click a product to see the full breakdown.</p></div>
        <div className="earn-payto">{payTo.razorpay ? <><Zap size={14}/> Paid to your Razorpay account</> : payTo.upiId ? <><Landmark size={14}/> Paid to UPI {payTo.upiId}</> : payTo.bankAccount ? <><Landmark size={14}/> Paid to A/C {payTo.bankAccount}</> : <span className="danger-text">Bank details missing: ask NTSA to add them</span>}</div></div>
      {products.length ? <div className="table-scroll"><table><thead><tr><th>Product</th><th>Price</th><th>GST</th><th>Commission</th><th>Other charges</th><th>You get</th></tr></thead><tbody>
        {products.map(p => { const b = p.perPiece; return <React.Fragment key={p.id}>
          <tr style={{ cursor: 'pointer' }} onClick={() => setOpen(open === p.id ? null : p.id)}>
            <td><div className="product-cell"><ProductImage product={p}/><div><strong>{p.name}</strong>{!p.active && <small className="muted">Hidden from shop</small>}{p.hasVariantPrices && <small className="muted">Some options cost more; shown at base price</small>}</div></div></td>
            <td><strong>{money(p.pricePaise)}</strong></td>
            <td>{money(b.gstPaise)}<small>{pct(p.terms.gstPercent)}</small></td>
            <td>{money(b.commissionPaise)}<small>{pct(p.terms.commissionPercent)}</small></td>
            <td>{money(b.commissionGstPaise + b.deliveryPaise + b.fixedFeePaise + b.tcsPaise + b.tdsPaise)}</td>
            <td><strong className={b.payoutPaise < 0 ? 'danger-text' : 'earn-good'}>{money(b.payoutPaise)}</strong></td>
          </tr>
          {open === p.id && <tr><td colSpan={6} className="earn-open"><Receipt product={p}/></td></tr>}
        </React.Fragment>; })}
      </tbody></table></div> : <Empty text="Add a product to see what it earns you"/>}
    </section>

    <section className="panel">
      <div className="panel-heading"><div><h2>Payments for your sales</h2><p>Every order line, what came off it, and whether NTSA has paid you.</p></div>
        <div className="earn-tabs">{[['ALL', 'All'], ['DUE', 'Due'], ['PENDING', 'Pending'], ['PAID', 'Paid']].map(([v, label]) => <button key={v} className={filter === v ? 'selected' : ''} onClick={() => setFilter(v)}>{label}</button>)}</div></div>
      {shown.length ? <div className="table-scroll"><table><thead><tr><th>Order</th><th>Qty</th><th>Sale</th><th>Charges</th><th>You get</th><th>Status</th></tr></thead><tbody>
        {shown.map(l => <tr key={l.id}>
          <td><strong>{l.name}</strong><small>#{l.orderId.slice(0, 10).toUpperCase()} · {new Date(l.placedAt).toLocaleDateString('en-IN')}</small></td>
          <td>{l.quantity}</td>
          <td>{money(l.grossPaise)}</td>
          <td><span className="danger-text">− {money(l.deductionsPaise)}</span><small>GST {money(l.gstPaise)} · Commission {money(l.commissionPaise + l.commissionGstPaise)}{l.deliveryPaise + l.fixedFeePaise ? ` · Fees ${money(l.deliveryPaise + l.fixedFeePaise)}` : ''}</small></td>
          <td><strong className={['RETURNED', 'CANCELLED'].includes(l.state) ? 'muted' : 'earn-good'}>{['RETURNED', 'CANCELLED'].includes(l.state) ? '—' : money(l.payoutPaise)}</strong></td>
          <td><span className={`earn-state ${STATE[l.state][1]}`}>{STATE[l.state][0]}</span>{l.state === 'RETURN_WINDOW' && l.returnUntil && <small>Due after {new Date(l.returnUntil).toLocaleDateString('en-IN')}</small>}{l.state === 'PAID' && <small>{new Date(l.paidOutAt).toLocaleDateString('en-IN')} · Ref {l.paidOutRef}</small>}</td>
        </tr>)}
      </tbody></table></div> : <Empty text="No sales here yet"/>}
    </section>
  </>;
}
