import { z } from 'zod';
import { MAX_MONEY } from './rules.js';
import { AWB_PLACEHOLDER } from './courier.js';
import { config } from '../config.js';
export { z };
const text = z.string().trim().min(1).max(200);
export const money = z.number().int().min(1).max(MAX_MONEY);
export const addressSchema = z.object({ name: text, phone: z.string().regex(/^\+?[0-9]{10,15}$/), line1: text, city: text, state: text, postalCode: z.string().regex(/^[0-9]{6}$/) });
// DEMO_MODE also allows plain http:// so admin/products/:id images can point
// at the local dev upload server (services/storage.js) before Cloudinary is
// configured; production always requires HTTPS.
export const imageUrlSchema = z.string().url().refine(v => v.startsWith('https://') || (config.DEMO_MODE && v.startsWith('http://')), 'Image URL must use HTTPS');
// Up to 20 so a full shoe-size run (or every colour a kurta comes in) fits.
const optionList = z.array(z.string().trim().min(1).max(30)).max(20).default([]);
export const productSchema = z.object({ name: text, brand: z.string({ required_error: 'Enter the company (brand) of the product' }).trim().min(1, 'Enter the company (brand) of the product').max(60), description: z.string().trim().min(1).max(5000), pricePaise: money, wholesalePaise: money,
  // Optional fields also accept null so an edit can clear them (undefined
  // would leave the stored value unchanged).
  sku: z.string().trim().max(60).nullable().optional(),
  hsn: z.string().trim().max(20).nullable().optional(),
  mrpPaise: money.nullable().optional(), marketPricePaise: money.nullable().optional(), featuredRank: z.number().int().min(0).max(1000000).optional(),
  stock: z.number().int().min(0).max(1000000), categoryId: text,
  images: z.array(imageUrlSchema).max(5),
  videos: z.array(imageUrlSchema).max(3).default([]),
  sizes: optionList, colors: optionList,
  // What the size-like option is called in the app, e.g. "Size", "Storage".
  sizeLabel: z.string().trim().min(1).max(30).default('Size'),
  // Optional per-option prices, e.g. { "256GB": { pricePaise, wholesalePaise, mrpPaise } }.
  sizePrices: z.record(z.string(), z.object({ pricePaise: money, wholesalePaise: money, mrpPaise: money.nullable().optional() })).nullable().optional(),
  // Optional per-color photo, e.g. { "Black": "https://...", "White": "https://..." }.
  colorImages: z.record(z.string(), imageUrlSchema).nullable().optional(),
  // What a color adds to the price, e.g. { "Red": 5000 } for 50 rupees more.
  colorExtraPaise: z.record(z.string(), z.number().int().min(0).max(MAX_MONEY)).nullable().optional(),
  // Refurbished/used grades and what each adds to the price, same shape as colours.
  conditionGrades: optionList,
  conditionGradeExtraPaise: z.record(z.string(), z.number().int().min(0).max(MAX_MONEY)).nullable().optional(),
  // Free-form extra specs, e.g. [{ label: "Capacity", value: "20L" }] -- for
  // anything that doesn't fit a fixed field.
  attributes: z.array(z.object({ label: z.string().trim().min(1).max(50), value: z.string().trim().min(1).max(200) })).max(20).default([]),
  // Refurbished / open-box stock is flagged here; NEW products say nothing.
  condition: z.enum(['NEW', 'REFURBISHED', 'OPEN_BOX', 'USED']).default('NEW'),
  // Wholesale-only stock is added from its own page in the panel and is
  // never shown in the shopping app.
  audience: z.enum(['RETAIL', 'WHOLESALE', 'BOTH']).default('BOTH'),
  conditionNote: z.string().trim().max(200).nullable().optional(),
  deal: z.boolean().default(false),
  // Note: no refundWindowHours. The return window is set once per category
  // and copied onto the product whenever it is saved.
}).refine(v => v.wholesalePaise <= v.pricePaise, 'Wholesale price cannot exceed retail price')
  .refine(v => !v.mrpPaise || v.mrpPaise >= v.pricePaise, 'MRP cannot be lower than the selling price')
  .refine(v => Object.keys(v.sizePrices ?? {}).every(k => v.sizes.includes(k)), 'Option prices must match one of the listed options')
  .refine(v => Object.keys(v.colorExtraPaise ?? {}).every(k => v.colors.includes(k)), 'A color price difference must match one of the listed colors')
  .refine(v => Object.keys(v.conditionGradeExtraPaise ?? {}).every(k => v.conditionGrades.includes(k)), 'A grade price difference must match one of the listed grades')
  // A bag of 10kg atta priced like the 5kg one is almost always a slip, so
  // an option either has its own price or is deliberately marked as costing
  // the same -- it cannot be left half-filled.
  .refine(v => {
    const priced = Object.keys(v.sizePrices ?? {}).length;
    return priced === 0 || priced === v.sizes.length;
  }, 'Give every option its own price, or leave them all blank to charge the same for each')
  .refine(v => Object.values(v.sizePrices ?? {}).every(o => o.wholesalePaise <= o.pricePaise), 'An option\'s wholesale price cannot exceed its retail price')
  .refine(v => Object.values(v.sizePrices ?? {}).every(o => !o.mrpPaise || o.mrpPaise >= o.pricePaise), 'An option\'s MRP cannot be lower than its selling price');
// One sentence typed into the shopping assistant, e.g. "mujhe white jute lene
// hain aur 1500 ka mera budget hai". Capped at a sentence's worth: anything
// longer is someone pasting, not shopping.
export const shopQuerySchema = z.object({ query: z.string().trim().min(1).max(200) });
export const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(1).max(1000),
  images: z.array(imageUrlSchema).max(3).default([]),
});
export const limitSchema = z.object({ minPaise: money, maxPaise: money }).refine(v => v.minPaise <= v.maxPaise, 'Minimum must not exceed maximum');
// Wholesale partner KYC, per the client's brief: the super admin fills this
// in when onboarding a vendor (not self-service). Fields are optional so an
// admin can add them later, but each is validated when provided.
const vendorContact = {
  email: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  phone: z.string().regex(/^\+?[0-9]{10,15}$/).nullable().optional(),
  aadharNumber: z.string().regex(/^[0-9]{12}$/, 'Aadhaar number must be exactly 12 digits').nullable().optional(),
  panNumber: z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'Enter a valid PAN (e.g. ABCDE1234F)').nullable().optional(),
  gstNumber: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GST number').nullable().optional(),
  // Ticked by the admin once the documents have been checked by hand.
  gstVerified: z.boolean().optional(),
  aadharVerified: z.boolean().optional(),
};
export const vendorCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  // The admin picks these directly -- no auto-generated credentials.
  username: z.string().trim().min(3).max(50).regex(/^[a-zA-Z0-9_.-]+$/, 'Only letters, numbers, dots, hyphens and underscores'),
  password: z.string().min(8).max(100),
  ...vendorContact,
  limits: limitSchema,
});
export const vendorUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  enabled: z.boolean().optional(),
  ...vendorContact,
  limits: limitSchema.optional(),
});
export const vendorPasswordSchema = z.object({ password: z.string().min(8).max(100) });
// A marketplace seller's own details -- the admin can correct anything on
// here after onboarding, same as a vendor.
export const sellerUpdateSchema = z.object({
  shopName: z.string().trim().min(1).max(100).optional(),
  ownerName: z.string().trim().min(1).max(100).optional(),
  enabled: z.boolean().optional(),
  email: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  phone: z.string().regex(/^\+?[0-9]{10,15}$/).optional(),
  gstNumber: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GST number').nullable().optional(),
  aadharNumber: z.string().regex(/^[0-9]{12}$/, 'Aadhaar number must be exactly 12 digits').nullable().optional(),
  gstVerified: z.boolean().optional(),
  aadharVerified: z.boolean().optional(),
  commissionPercent: z.number().min(0).max(100).optional(),
  penaltyPaise: z.number().int().min(0).max(MAX_MONEY).optional(),
  watermark: z.boolean().optional(),
  panNumber: z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'Enter a valid 10-character PAN, e.g. ABCDE1234F').nullable().optional(),
  businessType: z.enum(['proprietorship', 'individual', 'partnership', 'private_limited', 'public_limited', 'llp']).nullable().optional(),
  address: z.string().trim().min(5, 'Enter the shop address').max(200).nullable().optional(),
  city: z.string().trim().min(2).max(60).nullable().optional(),
  state: z.string().trim().min(2).max(60).nullable().optional(),
  pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, 'Enter a valid 6-digit PIN code').nullable().optional(),
  bankHolder: z.string().trim().min(2).max(100).nullable().optional(),
  bankAccount: z.string().trim().regex(/^[0-9]{9,18}$/, 'Account number is 9-18 digits').nullable().optional(),
  bankIfsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC, e.g. SBIN0001234').nullable().optional(),
  upiId: z.string().trim().regex(/^$|^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,64}$/, 'Enter a valid UPI ID, e.g. shop@okaxis').transform(v => v || null).nullable().optional(),
}).refine(v => !v.panNumber || !v.gstNumber || v.gstNumber.slice(2, 12) === v.panNumber, { message: 'The PAN does not match the GST number (its characters 3-12)', path: ['panNumber'] });
// ---------- Seller payouts (see lib/payout.js) ----------
// A percentage the admin types, e.g. 18 or 7.5 -- two decimals at most, so a
// rate always round-trips through the panel unchanged.
const percent = z.number().min(0).max(100).refine(v => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Use at most two decimals');
const perPiecePaise = z.number().int().min(0).max(MAX_MONEY);
const chargeShape = {
  gstPercent: percent.optional(),
  commissionGstPercent: percent.optional(),
  deliveryPaise: perPiecePaise.optional(),
  fixedFeePaise: perPiecePaise.optional(),
  tcsPercent: percent.optional(),
  tdsPercent: percent.optional(),
};
// Store-wide and per-seller charges. Commission lives on the seller itself.
export const payoutTermsSchema = z.object(chargeShape).strict();
// A single product may override any charge, commission included.
export const productPayoutTermsSchema = z.object({ ...chargeShape, commissionPercent: percent.optional() }).strict();
const optionalText = max => z.string().trim().max(max).transform(v => v || null).nullable().optional();
export const sellerPayoutSchema = z.object({
  commissionPercent: percent.optional(),
  payoutTerms: payoutTermsSchema.nullable().optional(),
  bankHolder: optionalText(100),
  bankAccount: z.string().trim().regex(/^$|^[0-9]{6,20}$/, 'Account number is 6-20 digits').transform(v => v || null).nullable().optional(),
  bankIfsc: z.string().trim().toUpperCase().regex(/^$|^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC, e.g. SBIN0001234').transform(v => v || null).nullable().optional(),
  upiId: z.string().trim().regex(/^$|^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,64}$/, 'Enter a valid UPI ID, e.g. shop@okaxis').transform(v => v || null).nullable().optional(),
  razorpayAccountId: z.string().trim().regex(/^$|^acc_[A-Za-z0-9]{14}$/, 'A Razorpay linked account ID looks like acc_XXXXXXXXXXXXXX').transform(v => v || null).nullable().optional(),
});
// What every new seller must give before they exist: GST, PAN, business
// address and the bank account they are paid into -- the same details a
// Razorpay Route linked account is opened with. The PAN is the one inside the
// GSTIN (characters 3-12), so a mismatch is a typo in one of them.
export const BUSINESS_TYPES = ['proprietorship', 'individual', 'partnership', 'private_limited', 'public_limited', 'llp'];
const gstField = z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GST number');
const panField = z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'Enter a valid 10-character PAN, e.g. ABCDE1234F');
const pincodeField = z.string().trim().regex(/^[1-9][0-9]{5}$/, 'Enter a valid 6-digit PIN code');
const bankAccountField = z.string().trim().regex(/^[0-9]{9,18}$/, 'Account number is 9-18 digits');
const ifscField = z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC, e.g. SBIN0001234');
const upiField = z.string().trim().regex(/^$|^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,64}$/, 'Enter a valid UPI ID, e.g. shop@okaxis').transform(v => v || null).nullable().optional();
export const sellerKycShape = {
  email: z.string().trim().toLowerCase().email('Enter a valid email').max(200),
  gstNumber: gstField,
  panNumber: panField,
  businessType: z.enum(BUSINESS_TYPES),
  address: z.string().trim().min(5, 'Enter the shop address').max(200),
  city: z.string().trim().min(2, 'Enter the city').max(60),
  state: z.string().trim().min(2, 'Pick the state').max(60),
  pincode: pincodeField,
  bankHolder: z.string().trim().min(2, 'Enter the account holder name').max(100),
  bankAccount: bankAccountField,
  bankIfsc: ifscField,
  upiId: upiField,
};
export const panMatchesGst = v => !v.panNumber || !v.gstNumber || v.gstNumber.slice(2, 12) === v.panNumber;
const panGstMessage = { message: 'The PAN does not match the GST number (its characters 3-12)', path: ['panNumber'] };
// The admin signing a shop up directly, without a sales-team application.
export const sellerCreateSchema = z.object({
  shopName: z.string().trim().min(1).max(100),
  ownerName: z.string().trim().min(1).max(100),
  phone: z.string().regex(/^\+?[0-9]{10,15}$/, 'Enter a valid phone number'),
  email: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  gstNumber: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GST number').nullable().optional(),
  aadharNumber: z.string().regex(/^[0-9]{12}$/, 'Aadhaar number must be exactly 12 digits').nullable().optional(),
  gstVerified: z.boolean().default(false),
  aadharVerified: z.boolean().default(false),
  commissionPercent: percent.default(10),
  username: z.string().trim().min(3).max(50).regex(/^[a-zA-Z0-9_.-]+$/, 'Only letters, numbers, dots, hyphens and underscores'),
  password: z.string().min(8).max(100),
  ...sellerKycShape,
}).refine(panMatchesGst, panGstMessage);
export const payoutMarkSchema = z.object({ itemIds: z.array(z.string().min(1).max(40)).min(1).max(200), reference: z.string().trim().min(3).max(100).optional() });
// An admin-posted review: the shown author's name on top of the usual fields.
export const adminReviewSchema = reviewSchema.extend({ authorName: z.string().trim().min(1).max(60) });
// Admin-panel staff: the packing team and the sales team.
export const deliveryRuleSchema = z.object({
  belowPaise: money,
  // 0 is allowed: "free below this amount".
  chargePaise: z.number().int().min(0).max(MAX_MONEY),
});
export const blockedPincodeSchema = z.object({
  pincode: z.string().trim().regex(/^[0-9]{6}$/, 'Enter a 6-digit PIN code'),
  reason: z.string().trim().max(200).nullable().optional(),
});
export const blockedAreaSchema = z.object({
  name: z.string().trim().min(1).max(80),
  reason: z.string().trim().max(200).nullable().optional(),
});
// A delivery company the admin has set up. The tracking link is a template,
// not a finished URL: `{awb}` is required, because that placeholder is the
// whole point -- it's what makes editing this one line re-point every order
// that courier is carrying. HTTPS only, the same rule the per-order tracking
// link already follows.
export const courierPartnerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  trackingUrlTemplate: z.string().trim().url().max(500)
    .refine(v => v.startsWith('https://'), 'Tracking link must use HTTPS')
    .refine(v => v.includes(AWB_PLACEHOLDER), `The tracking link must contain ${AWB_PLACEHOLDER} where the tracking number goes`),
  contactPhone: z.string().trim().regex(/^\+?[0-9]{10,15}$/, 'Enter a valid phone number').nullable().optional(),
  contactEmail: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  active: z.boolean().default(true),
  isDefault: z.boolean().default(false),
});
// An edit sends only what changed, so "make this the default" or "switch this
// one off" doesn't have to re-send the whole row.
export const courierPartnerUpdateSchema = courierPartnerSchema.partial();
export const staffRole = z.enum(['ADMIN', 'PACKING', 'SALES', 'SUPPORT']);
export const staffCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8).max(100),
  role: staffRole,
});
export const staffUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  role: staffRole.optional(),
  enabled: z.boolean().optional(),
});
// A GSTIN on its own. Needed as its own schema because the admin panel can
// now spend a paid portal lookup on whatever number is stored on a seller or
// a wholesale partner -- rejecting a malformed one here saves the call and
// tells the admin what is actually wrong.
export const gstNumberSchema = z.string().trim().toUpperCase()
  .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GST number');
// Which portal the admin asked about. Aadhaar is accepted even though no
// provider can answer it today, so the refusal is recorded against the right
// kind rather than the route pretending the button does not exist.
export const verificationKindSchema = z.enum(['GST', 'AADHAAR']);
// A shopkeeper the sales team signs up; the admin checks the details and
// hands out seller panel credentials.
export const sellerApplicationSchema = z.object({
  shopName: z.string().trim().min(1).max(150),
  ownerName: z.string().trim().min(1).max(100),
  phone: z.string().regex(/^\+?[0-9]{10,15}$/),
  email: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  address: z.string().trim().min(1).max(500),
  gstNumber: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GST number').nullable().optional(),
  aadharNumber: z.string().regex(/^[0-9]{12}$/, 'Aadhaar number must be exactly 12 digits').nullable().optional(),
  documents: z.array(imageUrlSchema).max(6).default([]),
});
// A seller's panel remembers every browser and phone it has been signed in
// on. The token is whatever the client kept from its last sign-in -- a value
// that is stale, forged or missing simply means "a device we don't know", so
// it is accepted loosely here and resolved by looking it up.
export const sellerDeviceLoginSchema = z.object({ deviceToken: z.string().trim().max(200).optional() });
// Second step of a new-device seller sign-in: the code from the SMS.
export const sellerOtpSchema = z.object({
  challengeId: z.string().trim().min(1).max(60),
  otp: z.string().trim().regex(/^[0-9]{6}$/, 'Enter the 6-digit code'),
});
export const sellerApproveSchema = z.object({
  username: z.string().trim().min(3).max(50).regex(/^[a-zA-Z0-9_.-]+$/, 'Only letters, numbers, dots, hyphens and underscores'),
  password: z.string().min(8).max(100),
  gstVerified: z.boolean().default(false),
  aadharVerified: z.boolean().default(false),
  commissionPercent: percent.default(10),
  ...sellerKycShape,
}).refine(panMatchesGst, panGstMessage);
// A chat message carries text, attachments, or both -- a wholesaler can send
// a photo of damaged stock with nothing typed.
export const mediaUrlSchema = z.string().url().refine(v => v.startsWith('https://') || (config.DEMO_MODE && v.startsWith('http://')), 'Attachment URL must use HTTPS');
export const vendorMessageSchema = z.object({
  body: z.string().trim().max(1000).default(''),
  attachments: z.array(mediaUrlSchema).max(4).default([]),
}).refine(v => v.body.length > 0 || v.attachments.length > 0, 'Write a message or attach a photo');
// The Home screen's top banner/slider, fully admin-managed.
export const bannerSchema = z.object({
  title: z.string().trim().min(1).max(100),
  subtitle: z.string().trim().max(200).nullable().optional(),
  imageUrl: imageUrlSchema.nullable().optional(),
  // A banner may be a short clip instead of a still.
  videoUrl: mediaUrlSchema.nullable().optional(),
  backgroundColor: z.string().trim().regex(/^#[0-9A-Fa-f]{6}$/, 'Use a hex color like #13224A').nullable().optional(),
  buttonText: z.string().trim().min(1).max(30).default('Shop Now'),
  active: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(1000).default(0),
  // Seconds on screen before the carousel swipes; null uses the promotions default.
  displaySeconds: z.number().int().min(1).max(30).nullable().optional(),
});
// ---- Paid product promotions (sponsored banners) ----
const ratePaise = z.number().int().min(100).max(100000000);
const displaySeconds = z.number().int().min(1).max(30);
export const promotionCreateSchema = z.object({
  productId: z.string().min(1).max(60),
  kind: z.enum(['PHOTO', 'VIDEO']),
  imageUrl: imageUrlSchema.nullable().optional(),
  videoUrl: mediaUrlSchema.nullable().optional(),
  title: z.string().trim().max(60).default(''),
  startsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'Pick a start date'),
  days: z.coerce.number().int().min(1).max(90),
}).refine(v => v.kind !== 'PHOTO' || v.imageUrl, { message: 'Upload a banner photo', path: ['imageUrl'] })
  .refine(v => v.kind !== 'VIDEO' || v.videoUrl, { message: 'Upload a banner video', path: ['videoUrl'] });
export const promotionRatesSchema = z.object({
  photoPerDayPaise: ratePaise,
  videoPerDayPaise: ratePaise,
  defaultSeconds: displaySeconds,
  tiers: z.array(z.object({ minPerDayPaise: z.number().int().min(0).max(100000000), seconds: displaySeconds })).max(10),
});
export const productPromotionRatesSchema = z.object({
  photoPerDayPaise: ratePaise.nullable().optional(),
  videoPerDayPaise: ratePaise.nullable().optional(),
});
export const promotionApproveSchema = z.object({ displaySeconds: displaySeconds.optional() });
export const promotionUpdateSchema = z.object({ displaySeconds: displaySeconds.optional(), paused: z.boolean().optional() });
export const promotionMarkPaidSchema = z.object({ via: z.literal('MANUAL').default('MANUAL'), ref: z.string().trim().min(1).max(80) });
export const promotionRejectSchema = z.object({ reason: z.string().trim().min(1).max(300) });
// Coupon codes are matched case-insensitively but stored uppercase.
const couponCode = z.string().trim().toUpperCase().min(3).max(30).regex(/^[A-Z0-9]+$/, 'Only letters and numbers');
export const couponSchema = z.object({
  code: couponCode,
  description: z.string().trim().max(200).default(''),
  discountType: z.enum(['PERCENT', 'FLAT']),
  value: z.number().int().min(1),
  minOrderPaise: money.optional().default(1),
  maxDiscountPaise: money.nullable().optional(),
  usageLimit: z.number().int().min(1).nullable().optional(),
  expiresAt: z.string().datetime().optional(),
  active: z.boolean().default(true),
}).refine(v => v.discountType !== 'PERCENT' || v.value <= 100, 'A percent discount cannot exceed 100');
export const checkoutSchema = z.object({
  items: z.array(z.object({ productId: text, quantity: z.number().int().min(1).max(10000), size: z.string().trim().max(30).optional(), color: z.string().trim().max(30).optional(), grade: z.string().trim().max(30).optional() })).min(1).max(100)
    .refine(items => new Set(items.map(i => `${i.productId}|${i.size ?? ''}|${i.color ?? ''}|${i.grade ?? ''}`)).size === items.length, 'Duplicate products are not allowed'),
  addressId: text.optional(), address: addressSchema.optional(),
  paymentMethod: z.enum(['COD', 'WALLET', 'RAZORPAY', 'DEMO']),
  couponCode: couponCode.optional(),
  checkoutKey: z.string().uuid(),
});
// The letterhead every invoice is printed with. One row, filled in by the
// admin on the Settings page -- blank company details still produce a
// working PDF, just with less on it.
export const settingsSchema = z.object({
  companyName: z.string().trim().min(1).max(150),
  companyAddress: z.string().trim().max(500).default(''),
  companyGSTIN: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GST number').nullable().optional(),
  companyPhone: z.string().regex(/^\+?[0-9]{10,15}$/).nullable().optional(),
  companyEmail: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  logoUrl: imageUrlSchema.nullable().optional(),
  invoiceTerms: z.string().trim().max(1500).nullable().optional(),
  invoiceBankDetails: z.string().trim().max(600).nullable().optional(),
  watermarkOwn: z.boolean().optional(),
  ownDeliveryOtp: z.boolean().optional(),
  deliveryTeamPhone: z.string().trim().regex(/^\+?[0-9]{10,15}$/, 'Enter a valid phone number').nullable().optional(),
  // Which item-table columns show and what each is called. `item` and `amount`
  // are always shown; the rest can be toggled and renamed.
  // Built-in columns (item/variant/hsn/qty/rate/amount) plus any number of
  // custom ones. A custom column has a `source`: its value comes from a named
  // product detail (attribute) or is the same constant on every line.
  invoiceColumns: z.array(z.object({
    key: z.string().trim().min(1).max(60),
    label: z.string().trim().min(1).max(24),
    show: z.boolean(),
    source: z.object({ type: z.enum(['attribute', 'constant']), attributeLabel: z.string().trim().max(50).optional(), value: z.string().trim().max(60).optional() }).nullable().optional(),
  })).max(14).nullable().optional(),
});
// The custom charge/discount lines on one order's bill. A negative amount is a
// discount; the label is what prints.
export const invoiceExtrasSchema = z.object({ extras: z.array(z.object({ label: z.string().trim().min(1).max(40), amountPaise: z.number().int().min(-10000000).max(10000000) })).max(12) });
// The admin's page-visibility choices from the "Pages" screen: for each panel
// page, whether it's shown. Only the pages the admin has an opinion on are
// sent; everything else stays on by default.
export const panelPagesSchema = z.object({
  pages: z.array(z.object({
    panel: z.enum(['SELLER', 'PACKING', 'SALES', 'SUPPORT']),
    key: z.string().trim().min(1).max(40),
    enabled: z.boolean(),
  })).max(100),
});
