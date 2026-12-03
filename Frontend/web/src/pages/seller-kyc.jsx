// The business and bank details every seller is added with: GST, PAN, the
// shop's registered address and the bank account their payouts go to. The
// same details a Razorpay Route linked account is opened with, so the admin
// can copy them straight across. Shared by Add seller, Approve application and
// the seller's Edit form (where older sellers fill in what they never gave).
import React, { useRef } from 'react';
import { Field } from '../ui';

export const BUSINESS_TYPES = [
  ['proprietorship', 'Sole proprietorship (shop with GST)'],
  ['individual', 'Individual (no registration)'],
  ['partnership', 'Partnership'],
  ['llp', 'LLP'],
  ['private_limited', 'Private limited company'],
  ['public_limited', 'Public limited company'],
];
export const BUSINESS_TYPE_LABEL = Object.fromEntries(BUSINESS_TYPES);
const STATES = ['Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'];
const GST_PATTERN = '[0-9]{2}[A-Za-z]{5}[0-9]{4}[A-Za-z][0-9A-Za-z][zZ][0-9A-Za-z]';
const sectionStyle = { border: '1px solid #e5ebef', borderRadius: 10, padding: '14px 16px 2px', margin: '0 0 16px' };
const legendStyle = { fontSize: 12, fontWeight: 650, color: '#183442', padding: '0 6px' };

/// The inputs. [data] pre-fills them (an application or a stored seller);
/// [required] is off only on the Edit form, where an older seller may not
/// have everything yet.
export function SellerKycFields({ data = {}, required = true }) {
  const pan = useRef(null);
  // The PAN is the middle of the GSTIN, so typing the GST fills the PAN in
  // (unless the admin has typed a different PAN themselves).
  const fillPan = e => {
    const gst = e.target.value.trim().toUpperCase();
    if (pan.current && /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]/.test(gst) && (!pan.current.value || pan.current.dataset.auto === '1')) {
      pan.current.value = gst.slice(2, 12); pan.current.dataset.auto = '1';
    }
  };
  const req = required ? { required: true } : {};
  return <>
    <fieldset style={sectionStyle}>
      <legend style={legendStyle}>Business details</legend>
      <div className="form-grid">
        <Field label="GST number" name="gstNumber" defaultValue={data.gstNumber || ''} pattern={GST_PATTERN} title="15-character GST number, e.g. 08ABCDE1234F1Z5" placeholder="08ABCDE1234F1Z5" onChange={fillPan} style={{ textTransform: 'uppercase' }} {...req}/>
        <Field label="PAN (filled from the GST number)"><input ref={pan} name="panNumber" defaultValue={data.panNumber || ''} pattern="[A-Za-z]{5}[0-9]{4}[A-Za-z]" title="10-character PAN, e.g. ABCDE1234F" placeholder="ABCDE1234F" onInput={e => { e.target.dataset.auto = ''; }} style={{ textTransform: 'uppercase' }} {...req}/></Field>
        <Field label="Business type"><select name="businessType" defaultValue={data.businessType || 'proprietorship'} {...req}>{BUSINESS_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Email" name="email" type="email" defaultValue={data.email || ''} maxLength={200} placeholder="shop@example.com" {...req}/>
      </div>
    </fieldset>
    <fieldset style={sectionStyle}>
      <legend style={legendStyle}>Shop address</legend>
      <Field label="Address (shop no., street, area)" name="address" defaultValue={data.address || ''} minLength={5} maxLength={200} {...req}/>
      <div className="form-grid">
        <Field label="City" name="city" defaultValue={data.city || ''} minLength={2} maxLength={60} {...req}/>
        <Field label="State"><select name="state" defaultValue={data.state || ''} {...req}><option value="">Pick the state</option>{STATES.map(s => <option key={s}>{s}</option>)}</select></Field>
        <Field label="PIN code" name="pincode" defaultValue={data.pincode || ''} pattern="[1-9][0-9]{5}" title="6-digit PIN code" inputMode="numeric" maxLength={6} {...req}/>
      </div>
    </fieldset>
    <fieldset style={sectionStyle}>
      <legend style={legendStyle}>Bank account for payouts</legend>
      <p className="muted" style={{ marginBottom: 12 }}>NTSA pays this seller's earnings into this account (Razorpay Route linked account). It should be in the business's or the owner's name.</p>
      <div className="form-grid">
        <Field label="Account holder name" name="bankHolder" defaultValue={data.bankHolder || ''} minLength={2} maxLength={100} {...req}/>
        <Field label="IFSC" name="bankIfsc" defaultValue={data.bankIfsc || ''} pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" title="11 characters, e.g. SBIN0001234" placeholder="SBIN0001234" style={{ textTransform: 'uppercase' }} {...req}/>
        <Field label="Account number" name="bankAccount" defaultValue={data.bankAccount || ''} pattern="[0-9]{9,18}" title="9-18 digits" inputMode="numeric" autoComplete="off" {...req}/>
        <Field label="Account number again" name="bankAccountConfirm" defaultValue={data.bankAccount || ''} pattern="[0-9]{9,18}" title="Type the account number again" inputMode="numeric" autoComplete="off" onPaste={e => e.preventDefault()} {...req}/>
        <Field label="UPI ID (optional)" name="upiId" defaultValue={data.upiId || ''} placeholder="shop@okaxis" maxLength={320}/>
      </div>
    </fieldset>
  </>;
}

/// The values to send, from the form's FormData. Throws (with a message for
/// the form) when the two account numbers differ. On the Edit form an empty
/// field is sent as null so it can be cleared.
export function readKyc(f, { required = true } = {}) {
  const t = k => String(f[k] ?? '').trim();
  if (t('bankAccount') !== t('bankAccountConfirm')) throw new Error('The two account numbers do not match');
  const v = {
    email: t('email').toLowerCase(), gstNumber: t('gstNumber').toUpperCase(), panNumber: t('panNumber').toUpperCase(), businessType: t('businessType'),
    address: t('address'), city: t('city'), state: t('state'), pincode: t('pincode'),
    bankHolder: t('bankHolder'), bankAccount: t('bankAccount'), bankIfsc: t('bankIfsc').toUpperCase(), upiId: t('upiId') || null,
  };
  if (v.gstNumber && v.panNumber && v.gstNumber.slice(2, 12) !== v.panNumber) throw new Error('The PAN does not match the GST number (its characters 3-12)');
  return required ? v : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x || null]));
}
