import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { randomInt, timingSafeEqual } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { db, atomic } from './db.js';
import { config } from './config.js';
import { z, productSchema, addressSchema, vendorCreateSchema, vendorUpdateSchema, vendorPasswordSchema, vendorMessageSchema, bannerSchema, reviewSchema, adminReviewSchema, couponSchema, staffCreateSchema, staffUpdateSchema, sellerApplicationSchema, sellerApproveSchema, sellerUpdateSchema, sellerCreateSchema, sellerPayoutSchema, payoutTermsSchema, productPayoutTermsSchema, payoutMarkSchema, sellerDeviceLoginSchema, sellerOtpSchema, blockedPincodeSchema, deliveryRuleSchema, courierPartnerSchema, courierPartnerUpdateSchema, settingsSchema, invoiceExtrasSchema, panelPagesSchema, blockedAreaSchema, shopQuerySchema, gstNumberSchema, verificationKindSchema, promotionCreateSchema, promotionRatesSchema, productPromotionRatesSchema, promotionApproveSchema, promotionUpdateSchema, promotionMarkPaidSchema, promotionRejectSchema } from './lib/validation.js';
import { requireThat, holidayGraceCutoff, HttpError, moneyReturned, refundAccepted } from './lib/rules.js';
import { rankByImage, visualSearchEnabled } from './services/visualSearch.js';
import { interpretQuery, searchTerms, describeQuery, pickResults } from './lib/shopQuery.js';
import { variantFor, priceFor, publicSizePrices } from './lib/variants.js';
import { auth, roles, tokenFor } from './services/auth.js';
import { verifyCustomer, pushToUser, deleteFirebaseUser } from './services/firebase.js';
import { knownDevice, registerDevice, startOtpChallenge, completeOtpChallenge, completeFirebaseChallenge, deviceLabel, listDevices } from './services/sellerDevices.js';
import { recordShipmentEvent, normalizeStatus } from './services/shipping.js';
import { trackingLinkFor, matchCourier, courierPartnerJoin } from './lib/courier.js';
import { uploadImage, uploadAttachment } from './services/storage.js';
import { gateway, gatewayConfigured, validSignature, routeConfigured, transferToSeller, openLinkedAccount, refreshLinkedAccount } from './services/payments.js';
import { DEFAULT_TERMS, resolveTerms, breakdown, linePayout, payoutState } from './lib/payout.js';
import { checkout, ownedOrder, publicOrder, orderInclude, ownerWhere, changeStatus, cancelOrder, CANCELLABLE_BY_BUYER, deliveryCode, deliver, requestRefund, reviewRefund, payoutRefund, assertDeliverable } from './services/orders.js';
import { streamInvoice, invoiceNumberFor } from './services/invoice.js';
import { adminBuyerList, adminBuyerProfile, sellerBuyerList, sellerBuyerProfile } from './services/buyers.js';
import { verifyGstin, verifyAadhaar, gstProviderConfigured, aadhaarProviderConfigured } from './services/verification.js';
import { isVerifiedOutcome } from './lib/verification.js';
import { isRefurbishedBrand } from './lib/refurbished.js';
import { storeRates, ratesFor, quote, isLive, promotionWindow, todayInIndia } from './lib/promotions.js';
export const router = Router();
const admin = roles('ADMIN'), customer = roles('CUSTOMER'), buyer = roles('CUSTOMER', 'VENDOR');
// Panel staff: packing sees the orders to pack, sales signs up new sellers.
const packing = roles('ADMIN', 'PACKING'), sales = roles('ADMIN', 'SALES'), support = roles('ADMIN', 'SUPPORT');
const panel = roles('ADMIN', 'PACKING', 'SALES', 'SUPPORT');
const loginLimiter = rateLimit({ windowMs: 15 * 60000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });
const safeVendor = v => { const { passwordHash, sessionVersion, ...safe } = v; return safe; };
const safeStaff = a => { const { passwordHash, sessionVersion, ...safe } = a; return safe; };
// Enough recent portal checks for the panel to show the latest GST and the
// latest Aadhaar answer per row, without pulling a whole history into a list.
const LAST_CHECKS = { orderBy: { checkedAt: 'desc' }, take: 6 };
const notify = (audience, type, title, body, entityId) => db.notification.create({ data: { audience, type, title, body, entityId } });
async function customerSession(firebase) {
  const user = await db.user.upsert({ where: { firebaseUid: firebase.uid }, update: {}, create: { firebaseUid: firebase.uid, name: firebase.name || '', email: firebase.email, phone: firebase.phone_number, wallet: { create: {} } } });
  requireThat(!user.blocked, 403, 'This account has been blocked. Please contact NTSA support.');
  return { token: tokenFor('CUSTOMER', user), role: 'CUSTOMER', user };
}
// One login endpoint for every panel. Sellers and wholesale partners are
// looked up by the username the admin gave them; panel staff by e-mail.
router.post('/auth/login', loginLimiter, async (req, res) => {
  const data = z.object({ username: z.string().min(1).max(200), password: z.string().min(1).max(200), role: z.enum(['ADMIN', 'VENDOR', 'SELLER']) }).extend(sellerDeviceLoginSchema.shape).parse(req.body);
  const account = data.role === 'ADMIN' ? await db.admin.findUnique({ where: { email: data.username.toLowerCase() } })
    : data.role === 'SELLER' ? await db.seller.findUnique({ where: { username: data.username } })
    : await db.vendor.findUnique({ where: { username: data.username } });
  const valid = await bcrypt.compare(data.password, account?.passwordHash || '$2b$10$QqMrTyHMrtVX.UHX.oHJ9OvU5c3ALhIzWiZiOKLjckSLKtNuizHcK');
  // A disabled or removed seller/partner is turned away like a wrong password.
  const usable = data.role === 'ADMIN' ? account?.enabled : account?.enabled && !account?.deleted;
  requireThat(account && valid && usable, 401, 'Invalid credentials');
  // A seller's shop panel is their till, so the right password on a laptop or
  // phone we have never seen before buys a one-time code sent to the number
  // the admin has on file -- not a session. Vendors and panel staff are
  // unchanged: they sign in from the office, on known machines.
  if (data.role === 'SELLER') {
    const seen = { ip: req.ip, userAgent: req.get('user-agent') || '' };
    if (!await knownDevice(account.id, data.deviceToken, seen)) {
      const label = deviceLabel(seen.userAgent);
      // The very first sign-in has no known device to compare against and no
      // live session to protect, so it enrols this device instead of
      // challenging it. Without that, every seller created before this
      // existed -- and every seller the admin unlocks by clearing their
      // devices -- would be shut out, because nothing can send the SMS yet
      // (see services/sms.js). It is also what keeps the demo_seller dev
      // login working untouched.
      if (await db.sellerDevice.count({ where: { sellerId: account.id } }) > 0) {
        return res.json(await startOtpChallenge(account, { label, ...seen }));
      }
      const deviceToken = await registerDevice(account.id, { label, ...seen });
      return res.json({ token: tokenFor('SELLER', account), role: 'SELLER', name: account.shopName || undefined, deviceToken });
    }
  }
  // Panel staff sign in on the same page; the token carries their own role so
  // packing/sales only ever reach their own endpoints.
  const role = data.role === 'ADMIN' ? account.role : data.role;
  res.json({ token: tokenFor(role, account), role, name: account.name || account.shopName || undefined });
});
// Second step of a new-device seller sign-in. Only a correct code inside the
// 10-minute window hands over a token, and it also enrols the device so the
// seller isn't asked again on the same browser.
// The same second step when the code was texted by Firebase (see
// startOtpChallenge): the panel sends Firebase's ID token instead of the code.
router.post('/auth/login/otp/firebase', loginLimiter, async (req, res) => {
  const data = z.object({ challengeId: z.string().trim().min(1).max(60), idToken: z.string().min(20).max(5000) }).parse(req.body);
  const { seller, deviceToken } = await completeFirebaseChallenge({ challengeId: data.challengeId, idToken: data.idToken, ip: req.ip, userAgent: req.get('user-agent') || '' });
  res.json({ token: tokenFor('SELLER', seller), role: 'SELLER', name: seller.shopName || undefined, deviceToken });
});
router.post('/auth/login/otp', loginLimiter, async (req, res) => {
  const data = sellerOtpSchema.parse(req.body);
  const { seller, deviceToken } = await completeOtpChallenge({ challengeId: data.challengeId, otp: data.otp, ip: req.ip, userAgent: req.get('user-agent') || '' });
  res.json({ token: tokenFor('SELLER', seller), role: 'SELLER', name: seller.shopName || undefined, deviceToken });
});
router.post('/auth/firebase', loginLimiter, async (req, res) => {
  const { idToken } = z.object({ idToken: z.string().min(1).max(10000) }).parse(req.body);
  res.json(await customerSession(await verifyCustomer(idToken)));
});
// Demo stand-in for Firebase phone-OTP until SMS credentials exist: the OTP
// is generated and checked here, but "delivered" by logging it and returning
// it in the response (DEMO_MODE only) instead of an SMS. In-memory, so it
// assumes a single server instance, which is all DEMO_MODE runs on.
const demoOtps = new Map();
const OTP_TTL_MS = 5 * 60000, OTP_RESEND_MS = 30000, OTP_MAX_ATTEMPTS = 5;
const demoPhone = z.string().trim().regex(/^[6-9][0-9]{9}$/, 'Enter a valid 10-digit mobile number');
router.post('/auth/demo/otp', loginLimiter, async (req, res) => {
  requireThat(config.DEMO_MODE, 404, 'Not found');
  const { phone } = z.object({ phone: demoPhone }).parse(req.body ?? {});
  const existing = demoOtps.get(phone);
  requireThat(!existing || Date.now() - existing.sentAt >= OTP_RESEND_MS, 429, 'Please wait a few seconds before requesting another OTP');
  const otp = String(randomInt(100000, 1000000));
  demoOtps.set(phone, { otp, sentAt: Date.now(), expiresAt: Date.now() + OTP_TTL_MS, attempts: 0 });
  console.log(`[demo OTP] +91 ${phone}: ${otp}`);
  res.json({ sent: true, expiresInSeconds: OTP_TTL_MS / 1000, resendInSeconds: OTP_RESEND_MS / 1000, demoOtp: otp });
});
router.post('/auth/demo', loginLimiter, async (req, res) => {
  requireThat(config.DEMO_MODE, 404, 'Not found');
  // Each number maps to its own account, the same way a real phone login
  // would. No phone (the Google/Apple buttons) uses one shared demo account.
  const { phone, otp } = z.object({ phone: demoPhone.optional(), otp: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit OTP').optional() }).parse(req.body ?? {});
  if (phone) {
    const entry = demoOtps.get(phone);
    requireThat(entry && entry.expiresAt > Date.now() && entry.attempts < OTP_MAX_ATTEMPTS, 400, 'OTP expired. Please request a new one');
    requireThat(otp, 400, 'Enter the 6-digit OTP');
    if (otp !== entry.otp) { entry.attempts++; requireThat(false, 400, 'Incorrect OTP'); }
    demoOtps.delete(phone);
  }
  const uid = phone ? `local-demo-${phone}` : 'local-demo-customer';
  res.json(await customerSession({ uid, name: '', phone_number: phone }));
});
// Flat list, each top-level category followed by its subcategories, so a
// plain <select> reads as a tree. `path` is "Shoes › Men" for a subcategory.
router.get('/categories', async (req, res) => {
  const all = await db.category.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  const byId = new Map(all.map(c => [c.id, c]));
  const kids = c => all.filter(k => k.parentId === c.id).map(k => ({ ...k, path: `${c.name} › ${k.name}` }));
  // A child whose parent is gone cannot happen (RESTRICT), but list it rather than lose it.
  const orphans = all.filter(c => c.parentId && !byId.has(c.parentId)).map(c => ({ ...c, path: c.name }));
  res.json([...all.filter(c => !c.parentId).flatMap(c => [{ ...c, path: c.name }, ...kids(c)]), ...orphans]);
});
// A category and its subcategories: browsing "Shoes" shows Men, Women and Kids too.
const categoryWithChildren = async id => [id, ...(await db.category.findMany({ where: { parentId: id }, select: { id: true } })).map(c => c.id)];
// The home carousel: the admin's own banners first, then sellers' paid
// promotions that are live right now (highest per-day price first). Every
// item says how many seconds it stays on screen; old app versions ignore the
// new fields and keep working.
router.get('/banners', async (req, res) => {
  const now = new Date();
  const [own, promotions, rates] = await Promise.all([
    db.banner.findMany({ where: { active: true }, orderBy: { sortOrder: 'asc' } }),
    db.promotion.findMany({
      where: { status: 'APPROVED', paused: false, startsAt: { lte: now }, endsAt: { gt: now }, product: { active: true }, seller: { enabled: true, deleted: false } },
      include: { product: { select: { name: true } }, seller: { select: { shopName: true } } },
      orderBy: [{ perDayPaise: 'desc' }, { approvedAt: 'asc' }],
    }),
    db.settings.findUnique({ where: { id: 'singleton' }, select: { promotionRates: true } }),
  ]);
  const { defaultSeconds } = storeRates(rates?.promotionRates);
  res.json([
    ...own.map(b => ({ ...b, displaySeconds: b.displaySeconds ?? defaultSeconds, productId: null, sponsored: false })),
    ...promotions.map(p => ({
      id: p.id, title: p.title || p.product.name, subtitle: null, imageUrl: p.imageUrl, videoUrl: p.videoUrl,
      backgroundColor: null, buttonText: 'Shop Now', active: true, sortOrder: 0, createdAt: p.approvedAt ?? p.createdAt,
      displaySeconds: p.displaySeconds, productId: p.productId, sponsored: true, sellerName: p.seller.shopName,
    })),
  ]);
});
// A product is on the storefront if it's NTSA's own, its seller isn't away,
// or its seller only just went away (within the 3-day grace). Past the grace,
// an unreturned seller's products drop off until they come back.
const onSaleSellerOr = () => [{ sellerId: null }, { seller: { onHoliday: false } }, { seller: { onHoliday: true, holidayStart: { gt: holidayGraceCutoff() } } }];
// How a product is shown on the storefront: no wholesale price, the public
// variant prices, and its review aggregate. Shared by the product list and
// photo search so both return the same shape.
const discountOf = p => p.mrpPaise && p.mrpPaise > p.pricePaise ? Math.round((1 - p.pricePaise / p.mrpPaise) * 100) : 0;
// payoutTerms is the seller's commission/charges: never shown to shoppers.
const storefrontRow = ({ wholesalePaise, payoutTerms, reviews, ...p }) => ({ ...p, sizePrices: publicSizePrices(p.sizePrices), rating: reviews.length ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : null, reviewCount: reviews.length, discountPercent: discountOf(p) });
router.get('/products', async (req, res) => {
  const q = z.object({
    categoryId: z.string().optional(), search: z.string().max(100).optional(), deal: z.enum(['true', 'false']).optional(),
    // Shopper filters and sort, same idea as Amazon/Flipkart's left rail.
    sort: z.enum(['featured', 'price_asc', 'price_desc', 'newest', 'rating', 'discount', 'popular']).optional(),
    minPrice: z.coerce.number().int().min(0).optional(), maxPrice: z.coerce.number().int().min(0).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(), inStock: z.enum(['true', 'false']).optional(),
    minDiscount: z.coerce.number().int().min(0).max(100).optional(),
  }).parse(req.query);
  // The search box (and the AI assistant's free-text queries) match against
  // both the name and description, since a shopper describing what they want
  // ("something to carry my laptop") rarely types the exact product name.
  const where = { active: true, audience: { in: ['RETAIL', 'BOTH'] }, categoryId: q.categoryId ? { in: await categoryWithChildren(q.categoryId) } : undefined, deal: q.deal ? q.deal === 'true' : undefined,
    ...(q.inStock === 'true' ? { stock: { gt: 0 } } : {}),
    ...(q.minPrice != null || q.maxPrice != null ? { pricePaise: { ...(q.minPrice != null ? { gte: q.minPrice * 100 } : {}), ...(q.maxPrice != null ? { lte: q.maxPrice * 100 } : {}) } } : {}),
    // A shop on holiday is hidden from the storefront until it's back. Kept in
    // AND with the search OR so the two OR-groups don't collide.
    AND: [
      { OR: onSaleSellerOr() },
      ...(q.search ? [{ OR: [{ name: { contains: q.search, mode: 'insensitive' } }, { description: { contains: q.search, mode: 'insensitive' } }] }] : []),
    ] };
  // Price and recency sort cleanly at the database; rating, discount and
  // popularity need the review aggregate, so those are ordered in memory below.
  const dbOrder = { price_asc: [{ pricePaise: 'asc' }], price_desc: [{ pricePaise: 'desc' }], newest: [{ createdAt: 'desc' }] }[q.sort] || [{ featuredRank: 'desc' }, { createdAt: 'desc' }];
  const products = await db.product.findMany({ where, include: { category: true, reviews: { select: { rating: true } } }, orderBy: dbOrder, take: 200 });
  let rows = products.map(storefrontRow);
  if (q.minRating != null) rows = rows.filter(p => (p.rating ?? 0) >= q.minRating);
  if (q.minDiscount != null) rows = rows.filter(p => p.discountPercent >= q.minDiscount);
  if (q.sort === 'rating') rows.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
  else if (q.sort === 'discount') rows.sort((a, b) => b.discountPercent - a.discountPercent);
  else if (q.sort === 'popular') rows.sort((a, b) => b.reviewCount - a.reviewCount);
  res.json(rows);
});
// Photo search: the shopper sends a picture and gets the catalog products
// that look most like it, best first. `confident` is false when nothing
// looks close, so the app can say "closest matches" instead of "results".
const visualLimiter = rateLimit({ windowMs: 60000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false });
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('image');
router.post('/products/visual-search', visualLimiter, photoUpload, async (req, res) => {
  requireThat(visualSearchEnabled(), 503, 'Photo search is not available on this server');
  requireThat(req.file && /^image\//.test(req.file.mimetype), 400, 'Send a photo in the "image" field');
  const products = await db.product.findMany({ where: { active: true, audience: { in: ['RETAIL', 'BOTH'] }, OR: onSaleSellerOr() }, include: { category: true, reviews: { select: { rating: true } } }, take: 500 });
  let ranked;
  try { ranked = await rankByImage(req.file.buffer, products); }
  catch (e) { console.warn('photo search failed:', e.message); throw new HttpError(422, 'We could not read that photo. Please try another one.'); }
  const best = ranked[0]?.score ?? 0;
  const picked = ranked.filter((r, i) => i < 3 || r.score >= Math.max(0.2, best * 0.45)).slice(0, 12);
  res.json({ confident: best >= 0.45, products: picked.map(r => storefrontRow(r.product)) });
});
// The shopping assistant: the shopper types what they're after in their own
// words ("mujhe white jute lene hain aur 1500 ka mera budget hai") and gets
// real catalog products back, plus `summary` -- how the sentence was read --
// so a wrong guess is visible and can be retyped instead of silently
// returning the wrong shelf. The reading itself is lib/shopQuery.js; this
// route is only the catalog query, and it is the same storefront query as
// GET /products, so the same rules hold: live products only, nothing
// wholesale-only, a shop on holiday hidden, and no wholesale price in the
// response (storefrontRow strips it).
const assistLimiter = rateLimit({ windowMs: 60000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false });
router.post('/products/assist', assistLimiter, async (req, res) => {
  const { query } = shopQuerySchema.parse(req.body ?? {});
  const categories = await db.category.findMany({ select: { id: true, name: true } });
  const parsed = await interpretQuery(query, categories);
  const terms = searchTerms(parsed);
  // Retrieval is deliberately wide -- any term, or the guessed category --
  // because the narrowing happens in pickResults, which can loosen a
  // constraint and say that it did rather than show an empty screen.
  const match = [
    ...terms.flatMap(t => [{ name: { contains: t, mode: 'insensitive' } }, { description: { contains: t, mode: 'insensitive' } }]),
    ...(parsed.categoryId ? [{ categoryId: parsed.categoryId }] : []),
  ];
  const products = await db.product.findMany({
    where: { active: true, audience: { in: ['RETAIL', 'BOTH'] }, AND: [{ OR: onSaleSellerOr() }, ...(match.length ? [{ OR: match }] : [])] },
    include: { category: true, reviews: { select: { rating: true } } }, take: 200,
  });
  const { products: picked, relaxed } = pickResults(products.map(storefrontRow), parsed);
  res.json({
    query,
    // What it searched for, spelled out and in parts, so the app can show the
    // sentence back in the shopper's own language.
    summary: describeQuery(parsed),
    understood: { color: parsed.color, item: parsed.item?.label ?? null, category: parsed.categoryName, minRupees: parsed.minRupees, maxRupees: parsed.maxRupees, keywords: parsed.keywords },
    // null when everything asked for was met; otherwise the constraint that
    // had to be dropped ('color', 'budget', 'all'), or 'none' for no matches.
    relaxed,
    products: picked,
  });
});
router.get('/products/:id', async (req, res) => {
  const p = await db.product.findFirst({ where: { id: req.params.id, active: true, audience: { in: ['RETAIL', 'BOTH'] }, OR: onSaleSellerOr() }, include: { category: true, reviews: { select: { rating: true, comment: true, images: true, createdAt: true, authorName: true, user: { select: { name: true } } }, take: 100, orderBy: { createdAt: 'desc' } } } });
  requireThat(p, 404, 'Product not found'); const { wholesalePaise, payoutTerms, ...safe } = p;
  // A review shows the customer's name, or the name the admin gave a seeded one.
  safe.reviews = safe.reviews.map(({ user, authorName, ...r }) => ({ ...r, authorName: user?.name || authorName || 'Customer' }));
  res.json({ ...safe, sizePrices: publicSizePrices(safe.sizePrices) });
});
router.get('/coupons', async (req, res) => res.json(await db.coupon.findMany({ where: { active: true, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, orderBy: { createdAt: 'desc' } })));
// The app shows the delivery charge in the cart before checkout; the server
// works it out again when the order is placed.
router.get('/delivery-rules', async (req, res) => res.json(await db.deliveryRule.findMany({ orderBy: { belowPaise: 'asc' }, select: { id: true, belowPaise: true, chargePaise: true } })));
// Tracking webhook for the courier (or an aggregator like Shiprocket). It sits
// above `router.use(auth)` because the courier has no login -- it proves itself
// with a shared secret instead. Whatever shape their payload has, a thin adapter
// maps it to { awb, status, location, remarks, timestamp } and posts it here.
// Unknown AWBs get a 202 so the courier doesn't retry forever.
router.post('/webhooks/courier', async (req, res) => {
  const secret = config.COURIER_WEBHOOK_SECRET;
  requireThat(secret, 404, 'Not found');
  const given = Buffer.from(String(req.get('x-webhook-secret') || ''));
  requireThat(given.length === Buffer.byteLength(secret) && timingSafeEqual(given, Buffer.from(secret)), 401, 'Invalid webhook secret');
  const body = z.object({
    awb: z.string().trim().min(1).max(60), status: z.string().trim().min(1).max(200),
    location: z.string().trim().max(200).nullish(), remarks: z.string().trim().max(500).nullish(),
    timestamp: z.string().max(40).nullish(), courier: z.string().trim().max(80).nullish(),
  }).parse(req.body);
  const order = await db.order.findFirst({ where: { trackingNumber: body.awb }, orderBy: { createdAt: 'desc' }, select: { id: true, courierName: true, courierPartnerId: true } });
  if (!order) { console.warn('Courier webhook for an unknown AWB', body.awb); return res.status(202).json({ ok: true, matched: false }); }
  // The courier keeps sending its own name, so the name is matched against the
  // configured partners rather than trusted as-is: a partner the admin has
  // since renamed, or one the courier spells differently ("ecom-express"),
  // still resolves (lib/courier.js). A partner it resolves to is also linked
  // onto the order when nothing was linked -- e.g. the shipment was booked by
  // typing the name -- so the Track link starts working from this event on.
  const partner = matchCourier(body.courier, await db.courierPartner.findMany({ select: { id: true, name: true } }));
  if (partner && !order.courierPartnerId) await db.order.update({ where: { id: order.id }, data: { courierPartnerId: partner.id } });
  const status = normalizeStatus(body.status);
  const when = body.timestamp && !Number.isNaN(Date.parse(body.timestamp)) ? new Date(body.timestamp) : new Date();
  const result = await recordShipmentEvent({
    orderId: order.id, status, title: status === 'UPDATE' ? body.status : undefined, location: body.location, note: body.remarks,
    source: 'COURIER', actorName: partner?.name || body.courier || order.courierName, occurredAt: when, dedupeKey: `${body.awb}:${body.status}:${when.toISOString()}`,
  });
  res.json({ ok: true, matched: true, courier: partner?.name ?? null, duplicate: result.duplicate });
});
// Public feature flags the app reads at startup, so it can show or hide things
// an admin controls -- today, whether NTSA runs its own delivery OTP.
router.get('/app-config', async (_req, res) => res.json({ ownDeliveryOtp: (await getSettings())?.ownDeliveryOtp === true }));
router.use(auth);
router.get('/me', async (req, res) => {
  const { passwordHash, sessionVersion, ...account } = req.actor.account;
  if (req.actor.role === 'VENDOR') account.limits = await db.vendorLimit.findUnique({ where: { vendorId: account.id } });
  res.json({ ...account, role: req.actor.role });
});
router.patch('/me', customer, async (req, res) => {
  const data = z.object({ name: z.string().trim().min(1).max(100).optional(), email: z.string().email().optional(), fcmToken: z.string().max(4096).nullable().optional() }).strict().parse(req.body);
  // A phone's push token belongs to one customer at a time: if someone else
  // signed in on this phone before, their pushes must stop here.
  if (data.fcmToken) await db.user.updateMany({ where: { fcmToken: data.fcmToken, id: { not: req.actor.id } }, data: { fcmToken: null } });
  res.json(await db.user.update({ where: { id: req.actor.id }, data }));
});
// Any password-holding account changes its own password: verify the current
// one, set the new one, and hand back a fresh token since bumping the session
// version signs every other device out.
router.post('/me/password', roles('ADMIN', 'PACKING', 'SALES', 'SUPPORT', 'VENDOR', 'SELLER'), async (req, res) => {
  const { currentPassword, newPassword } = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(8).max(200) }).parse(req.body);
  const model = { ADMIN: db.admin, PACKING: db.admin, SALES: db.admin, SUPPORT: db.admin, VENDOR: db.vendor, SELLER: db.seller }[req.actor.role];
  requireThat(await bcrypt.compare(currentPassword, req.actor.account.passwordHash), 400, 'Your current password is not correct');
  const updated = await model.update({ where: { id: req.actor.id }, data: { passwordHash: await bcrypt.hash(newPassword, 12), sessionVersion: { increment: 1 } } });
  res.json({ token: tokenFor(req.actor.role, updated) });
});
router.post('/me/photo', customer, multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('photo'), async (req, res) => {
  const { url } = await uploadImage(req.file);
  res.json(await db.user.update({ where: { id: req.actor.id }, data: { photoUrl: url } }));
});
// A customer deleting their own account (a Play Store requirement). Personal
// data goes: name, phone, email, photo, addresses, cart, wishlist, reviews and
// the Firebase sign-in. Past orders stay, detached from any person, because
// invoices must be kept for tax law. Refused while an order or a return is
// still under way, so nobody loses track of a parcel or a refund.
const OPEN_ORDER = ['PENDING_PAYMENT', 'PLACED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY'];
const OPEN_REFUND = ['REQUESTED', 'APPROVED', 'PICKUP_SCHEDULED', 'PICKED_UP'];
router.delete('/me', customer, async (req, res) => {
  const id = req.actor.id;
  const [openOrders, openRefunds] = await Promise.all([
    db.order.count({ where: { userId: id, status: { in: OPEN_ORDER } } }),
    db.refund.count({ where: { status: { in: OPEN_REFUND }, orderItem: { order: { userId: id } } } }),
  ]);
  requireThat(!openOrders, 409, 'You have an order on its way. Please wait until it is delivered, or cancel it, before deleting your account.');
  requireThat(!openRefunds, 409, 'You have a return or refund in progress. Please wait until it is completed before deleting your account.');
  const firebaseUid = req.actor.account.firebaseUid;
  await atomic(async tx => {
    await tx.address.deleteMany({ where: { userId: id } });
    await tx.cartItem.deleteMany({ where: { userId: id } });
    await tx.wishlist.deleteMany({ where: { userId: id } });
    await tx.review.deleteMany({ where: { userId: id } });
    await tx.user.update({ where: { id }, data: {
      name: 'Deleted user', email: null, phone: null, photoUrl: null, fcmToken: null,
      // Frees the Firebase id, so the same phone can sign up again afresh.
      firebaseUid: `deleted:${id}`, deletedAt: new Date(),
    } });
  });
  if (!firebaseUid.startsWith('local-demo-') && !firebaseUid.startsWith('seed-')) await deleteFirebaseUser(firebaseUid);
  res.status(204).end();
});
// Generic customer-facing image upload, e.g. for attaching a photo to a review.
router.post('/uploads', customer, multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('image'), async (req, res) => res.status(201).json(await uploadImage(req.file)));
// Saving an address in a blocked area is refused up front, so the shopper
// finds out before they have a cart full of things.
router.get('/addresses', customer, async (req, res) => res.json(await db.address.findMany({ where: { userId: req.actor.id } })));
router.post('/addresses', customer, async (req, res) => {
  const data = addressSchema.parse(req.body);
  await assertDeliverable(db, data);
  res.status(201).json(await db.address.create({ data: { ...data, userId: req.actor.id } }));
});
router.put('/addresses/:id', customer, async (req, res) => {
  const data = addressSchema.parse(req.body);
  await assertDeliverable(db, data);
  const result = await db.address.updateMany({ where: { id: req.params.id, userId: req.actor.id }, data });
  requireThat(result.count, 404, 'Address not found'); res.json({ ok: true });
});
router.delete('/addresses/:id', customer, async (req, res) => { await db.address.deleteMany({ where: { id: req.params.id, userId: req.actor.id } }); res.status(204).end(); });
router.get('/wallet', customer, async (req, res) => res.json(await db.wallet.findUnique({ where: { userId: req.actor.id }, include: { transactions: { orderBy: { createdAt: 'desc' }, take: 100 } } })));
// Each cart line is one product + size + color; unitPaise/mrpPaise are that
// option's price so the app doesn't have to work it out.
router.get('/cart', customer, async (req, res) => {
  const items = await db.cartItem.findMany({ where: { userId: req.actor.id }, include: { product: { select: { id: true, name: true, pricePaise: true, wholesalePaise: true, mrpPaise: true, stock: true, active: true, images: true, sizes: true, colors: true, sizeLabel: true, sizePrices: true, colorExtraPaise: true, conditionGrades: true, conditionGradeExtraPaise: true, category: true } } } });
  res.json(items.map(({ product: { wholesalePaise, sizePrices, ...product }, ...item }) => {
    const { pricePaise, mrpPaise } = priceFor({ ...product, wholesalePaise, sizePrices }, item.size, item.color, item.grade);
    return { ...item, unitPaise: pricePaise, mrpPaise, product: { ...product, sizePrices: publicSizePrices(sizePrices) } };
  }));
});
const cartKey = z.object({ size: z.string().trim().max(30).optional(), color: z.string().trim().max(30).optional(), grade: z.string().trim().max(30).optional() });
router.put('/cart/:id', customer, async (req, res) => {
  const { quantity, ...pick } = cartKey.extend({ quantity: z.number().int().min(1).max(10000) }).parse(req.body);
  const p = await db.product.findFirst({ where: { id: req.params.id, active: true } });
  requireThat(p && p.stock >= quantity, 400, 'Product unavailable or insufficient stock');
  const { size, color, grade } = variantFor(p, pick.size, pick.color, pick.grade);
  const key = { userId: req.actor.id, productId: p.id, size, color, grade };
  res.json(await db.cartItem.upsert({ where: { userId_productId_size_color_grade: key }, update: { quantity }, create: { ...key, quantity } }));
});
router.delete('/cart/:id', customer, async (req, res) => {
  const { size = '', color = '', grade = '' } = cartKey.parse(req.query);
  await db.cartItem.deleteMany({ where: { userId: req.actor.id, productId: req.params.id, size, color, grade } }); res.status(204).end();
});
router.get('/wishlist', customer, async (req, res) => res.json(await db.wishlist.findMany({ where: { userId: req.actor.id }, include: { product: { select: { id: true, name: true, pricePaise: true, images: true, stock: true, active: true, sizes: true, colors: true } } } })));
router.put('/wishlist/:id', customer, async (req, res) => {
  requireThat(await db.product.findFirst({ where: { id: req.params.id, active: true } }), 404, 'Product not found');
  const key = { userId: req.actor.id, productId: req.params.id };
  res.json(await db.wishlist.upsert({ where: { userId_productId: key }, update: {}, create: key }));
});
router.delete('/wishlist/:id', customer, async (req, res) => { await db.wishlist.deleteMany({ where: { userId: req.actor.id, productId: req.params.id } }); res.status(204).end(); });
// Lets the app show/hide the "Write a Review" button -- only a customer who
// has received this product may review it (same rule POST enforces below).
router.get('/products/:id/review-eligibility', customer, async (req, res) => {
  const [delivered, existing] = await Promise.all([
    db.orderItem.findFirst({ where: { productId: req.params.id, order: { userId: req.actor.id, status: 'DELIVERED' } } }),
    db.review.findUnique({ where: { userId_productId: { userId: req.actor.id, productId: req.params.id } } }),
  ]);
  res.json({ canReview: !!delivered, hasReviewed: !!existing });
});
router.post('/products/:id/reviews', customer, async (req, res) => {
  const data = reviewSchema.parse(req.body);
  requireThat(await db.orderItem.findFirst({ where: { productId: req.params.id, order: { userId: req.actor.id, status: 'DELIVERED' } } }), 403, 'You must receive this product before reviewing it');
  res.json(await db.review.upsert({ where: { userId_productId: { userId: req.actor.id, productId: req.params.id } }, update: data, create: { ...data, userId: req.actor.id, productId: req.params.id } }));
});
router.get('/orders', async (req, res) => res.json((await db.order.findMany({ where: ownerWhere(req.actor), include: orderInclude, orderBy: { createdAt: 'desc' }, take: 200 })).map(publicOrder)));
router.post('/orders', buyer, async (req, res) => res.status(201).json(await checkout(req.actor, req.body)));
router.get('/orders/:id', async (req, res) => res.json(publicOrder(await ownedOrder(req.actor, req.params.id))));
// The row every invoice is printed with; a fresh install has none yet, and
// streamInvoice() fills in sensible defaults until the admin sets it up.
async function getSettings() { return db.settings.findUnique({ where: { id: 'singleton' } }); }
// One invoice route for the customer, the wholesale partner and the admin --
// ownedOrder() already scopes each of those correctly. Packing has its own
// route just below, since it does not own orders the same way.
router.get('/orders/:id/invoice', async (req, res) => {
  const order = await ownedOrder(req.actor, req.params.id);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${invoiceNumberFor(order)}.pdf"`);
  await streamInvoice(order, await getSettings(), res);
});
router.post('/orders/:id/delivery-code', buyer, async (req, res) => {
  // In the courier model (the default) the courier runs its own OTP, so NTSA
  // never issues one -- refuse rather than hand out a code no rider will ask for.
  requireThat((await getSettings())?.ownDeliveryOtp === true, 400, 'This order is delivered by a courier, which sends its own OTP. No NTSA OTP is needed.');
  res.json(await deliveryCode(req.actor, req.params.id));
});
// A shopper or wholesale buyer calling off their own order before it's packed.
router.post('/orders/:id/cancel', buyer, async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().max(300).optional() }).parse(req.body ?? {});
  const order = await cancelOrder(req.actor, req.params.id, reason);
  const who = req.actor.role === 'VENDOR' ? req.actor.account.name : (req.actor.account.name || 'A customer');
  const short = `#${order.id.slice(0, 10).toUpperCase()}`;
  await Promise.all([
    notify('ADMIN', 'ORDER_CANCELLED', 'Order cancelled', `${who} cancelled order ${short}${reason ? `: ${reason}` : ''}. Stock has been put back.`, order.id),
    notify('PACKING', 'ORDER_CANCELLED', 'Do not pack this order', `Order ${short} was cancelled by the buyer.`, order.id),
  ]);
  res.json(order);
});
router.post('/orders/:id/refunds', customer, async (req, res) => {
  const data = z.object({
    itemId: z.string(), reason: z.string().trim().min(5).max(1000),
    kind: z.enum(['RETURN', 'EXCHANGE']).default('RETURN'),
    exchangeNote: z.string().trim().max(500).optional(),
    // How the customer wants a return's money back. A COD order has no card to
    // reverse, so they pick WALLET (instant credit) or give a BANK/UPI to be paid.
    refundMethod: z.enum(['WALLET', 'BANK', 'UPI']).default('WALLET'),
    bankAccount: z.string().trim().regex(/^\d{6,18}$/, 'Enter a valid account number').optional(),
    bankIfsc: z.string().trim().regex(/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/, 'Enter a valid IFSC').optional(),
    bankHolder: z.string().trim().min(2).max(100).optional(),
    upiId: z.string().trim().regex(/^[\w.\-]{2,256}@[a-zA-Z]{2,64}$/, 'Enter a valid UPI id').optional(),
  }).parse(req.body);
  const { itemId, reason, kind, exchangeNote, refundMethod } = data;
  // An exchange sends a replacement, so it never collects bank/UPI.
  const method = kind === 'EXCHANGE' ? 'WALLET' : refundMethod;
  if (method === 'BANK') requireThat(data.bankAccount && data.bankIfsc && data.bankHolder, 400, 'Enter the account number, IFSC and account holder name');
  if (method === 'UPI') requireThat(data.upiId, 400, 'Enter a UPI id');
  const order = await ownedOrder(req.actor, req.params.id);
  const line = order.items.find(i => i.id === itemId);
  requireThat(line, 404, 'Order item not found');
  const refund = await requestRefund(req.actor, itemId, reason, kind, exchangeNote, method, {
    bankAccount: data.bankAccount, bankIfsc: data.bankIfsc?.toUpperCase(), bankHolder: data.bankHolder, upiId: data.upiId,
  });
  // The shop whose item is coming back hears it straight away, the same way
  // the courier's own bad news reaches them (SELLER_ALERT in services/
  // shipping.js) -- a return is theirs to answer for, and learning of it as a
  // number on their summary is too late. Only that one shop is told; another
  // seller's line in the same order is none of their business.
  if (line.sellerId) {
    await notify(`SELLER:${line.sellerId}`, 'REFUND_REQUESTED', 'A customer wants to return your item',
      `${line.name} in order #${order.id.slice(0, 10).toUpperCase()}: "${reason}". NTSA will review the refund.`, order.id);
  }
  res.status(201).json(refund);
});
router.post('/orders/:id/payment', buyer, async (req, res) => {
  const order = await ownedOrder(req.actor, req.params.id);
  requireThat(order.status === 'PENDING_PAYMENT' && order.paymentMethod === 'RAZORPAY', 400, 'Order is not awaiting payment');
  // Save one gateway order under the same DB lock; repeated requests reuse its ID.
  const result = await atomic(async tx => {
    const current = await ownedOrder(req.actor, order.id, tx);
    requireThat(current.status === 'PENDING_PAYMENT', 409, 'Order is no longer awaiting payment');
    if (current.razorpayOrderId) return current;
    const payment = await gateway().orders.create({ amount: current.totalPaise, currency: 'INR', receipt: current.id });
    return tx.order.update({ where: { id: current.id }, data: { razorpayOrderId: payment.id } });
  });
  res.json({ key: process.env.RAZORPAY_KEY_ID, orderId: result.razorpayOrderId, amount: result.totalPaise, currency: 'INR' });
});
router.post('/orders/:id/payment/verify', buyer, async (req, res) => {
  const data = z.object({ paymentId: z.string().max(100), signature: z.string().max(128) }).parse(req.body);
  const order = await ownedOrder(req.actor, req.params.id);
  requireThat(order.razorpayOrderId && validSignature(order.razorpayOrderId, data.paymentId, data.signature, process.env.RAZORPAY_KEY_SECRET || ''), 400, 'Invalid payment signature');
  const payment = await gateway().payments.fetch(data.paymentId);
  requireThat(payment.order_id === order.razorpayOrderId && Number(payment.amount) === order.totalPaise && payment.currency === 'INR' && payment.status === 'captured', 400, 'Payment has not been captured for this order');
  const result = await atomic(async tx => {
    const current = await ownedOrder(req.actor, order.id, tx);
    if (current.paymentId === data.paymentId) return current;
    requireThat(current.status === 'PENDING_PAYMENT', 409, 'Reservation expired. Contact support for payment reconciliation');
    return tx.order.update({ where: { id: order.id }, data: { status: 'PLACED', paymentId: data.paymentId }, include: orderInclude });
  });
  res.json(publicOrder(result));
});
// ---------- Admin-panel staff (packing + sales) ----------
// Bell notifications for whoever is signed into the panel.
router.get('/notifications', panel, async (req, res) => res.json(await db.notification.findMany({ where: { audience: req.actor.role }, orderBy: { createdAt: 'desc' }, take: 100 })));
router.post('/notifications/read', panel, async (req, res) => {
  const { ids } = z.object({ ids: z.array(z.string()).max(100).optional() }).parse(req.body ?? {});
  await db.notification.updateMany({ where: { audience: req.actor.role, readAt: null, ...(ids ? { id: { in: ids } } : {}) }, data: { readAt: new Date() } });
  res.json({ ok: true });
});
// Clearing is scoped to the caller's own role's audience, same as the list
// -- packing can never clear what sales sees, or the other way round.
router.delete('/notifications', panel, async (req, res) => { await db.notification.deleteMany({ where: { audience: req.actor.role } }); res.status(204).end(); });
router.delete('/notifications/:id', panel, async (req, res) => {
  const changed = await db.notification.deleteMany({ where: { id: req.params.id, audience: req.actor.role } });
  requireThat(changed.count === 1, 404, 'Notification not found');
  res.status(204).end();
});
// Image upload for panel staff, e.g. the sales team's GST/Aadhaar photos.
router.post('/panel/images', panel, multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('image'), async (req, res) => res.status(201).json(await uploadImage(req.file)));

// Packing team: what to pack, and marking it packed.
// The packing team packs; what the seller is paid for a line is not theirs to see.
const packingInclude = { items: { omit: { payout: true, sellerPayoutPaise: true, paidOutAt: true, paidOutRef: true, paidOutVia: true }, include: { seller: { select: { shopName: true } } } } };
router.get('/packing/orders', packing, async (req, res) => {
  const { status = 'PLACED' } = z.object({ status: z.enum(['PLACED', 'PACKED', 'CANCELLED']).optional() }).parse(req.query);
  const orders = await db.order.findMany({ where: { status }, include: { ...packingInclude, user: { select: { name: true, phone: true } }, vendor: { select: { name: true, phone: true } } }, orderBy: { createdAt: 'asc' }, take: 200 });
  res.json(orders.map(({ deliveryOtpHash, deliveryOtpExpiresAt, deliveryOtpAttempts, ...o }) => o));
});
// So the packing team can print or check the same bill that ships with the
// parcel, with the buyer's name and address on it, per the client's brief.
router.get('/packing/orders/:id/invoice', packing, async (req, res) => {
  const order = await db.order.findUnique({ where: { id: req.params.id }, include: packingInclude });
  requireThat(order, 404, 'Order not found');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${invoiceNumberFor(order)}.pdf"`);
  await streamInvoice(order, await getSettings(), res);
});
router.post('/packing/orders/:id/packed', packing, async (req, res) => {
  const order = await changeStatus(req.params.id, 'PACKED');
  const who = req.actor.account.name || req.actor.account.email;
  await notify('ADMIN', 'ORDER_PACKED', 'Order packed', `${who} packed order #${order.id.slice(0, 10).toUpperCase()} (${order.items.length} item(s)) and it is ready to send.`, order.id);
  res.json(order);
});

// Sales team: signs up shopkeepers who want to sell on NTSA.
router.post('/sales/applications', sales, async (req, res) => {
  const data = sellerApplicationSchema.parse(req.body);
  const application = await db.sellerApplication.create({ data: { ...data, submittedById: req.actor.id } });
  const who = req.actor.account.name || req.actor.account.email;
  await notify('ADMIN', 'SELLER_APPLICATION', 'New seller to verify', `${who} added ${application.shopName} (${application.ownerName}). Check the GST/Aadhaar details and approve to create their seller login.`, application.id);
  res.status(201).json(application);
});
router.get('/sales/applications', sales, async (req, res) => res.json(await db.sellerApplication.findMany({
  where: req.actor.role === 'ADMIN' ? {} : { submittedById: req.actor.id },
  include: { seller: { select: { username: true } } }, orderBy: { createdAt: 'desc' }, take: 200,
})));

router.get('/vendor/products', roles('VENDOR'), async (req, res) => res.json((await db.product.findMany({ where: { active: true, audience: { in: ['WHOLESALE', 'BOTH'] } }, include: { category: true }, orderBy: { name: 'asc' }, take: 200 })).map(({ payoutTerms, ...p }) => p)));
// The wholesale portal's "message admin" thread -- a vendor only ever sees
// their own messages; the admin side (below) can see and reply to any vendor's.
router.get('/vendor/messages', roles('VENDOR'), async (req, res) => res.json(await db.vendorMessage.findMany({ where: { vendorId: req.actor.id }, orderBy: { createdAt: 'asc' } })));
router.post('/vendor/messages', roles('VENDOR'), async (req, res) => {
  const { body, attachments } = vendorMessageSchema.parse(req.body);
  const message = await db.vendorMessage.create({ data: { vendorId: req.actor.id, sender: 'VENDOR', body, attachments } });
  // So the admin bell flags an incoming wholesaler message instead of it
  // sitting unread until someone happens to open that thread.
  await notify('ADMIN', 'VENDOR_MESSAGE', 'New wholesale message', `${req.actor.account.name} sent a message${attachments?.length ? ' with an attachment' : ''}.`, req.actor.id);
  res.status(201).json(message);
});
// A photo or short clip a wholesaler attaches to the thread. Video files are
// much bigger than product photos, so this cap is 25 MB rather than 5.
router.post('/vendor/attachments', roles('VENDOR'), multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } }).single('file'), async (req, res) => res.status(201).json(await uploadAttachment(req.file)));
// The wholesaler's own profile photo, shown on their wholesale home -- same
// idea as a customer's /me/photo, kept on the vendor record.
router.post('/vendor/photo', roles('VENDOR'), multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('photo'), async (req, res) => {
  const { url } = await uploadImage(req.file);
  res.json(await db.vendor.update({ where: { id: req.actor.id }, data: { photoUrl: url } }));
});
router.use('/admin', admin);
// The company letterhead invoices are printed with. Upserted as one fixed
// row, so there is always exactly one to read or write.
router.get('/admin/settings', async (req, res) => res.json(await getSettings() ?? { id: 'singleton', companyName: 'NTSA', companyAddress: '', companyGSTIN: null, companyPhone: null, companyEmail: null, logoUrl: null }));
router.put('/admin/settings', async (req, res) => {
  const data = settingsSchema.parse(req.body);
  if (data.invoiceColumns === null) data.invoiceColumns = Prisma.DbNull;
  res.json(await db.settings.upsert({ where: { id: 'singleton' }, update: data, create: { id: 'singleton', ...data } }));
});
// Orders past the delivery date the customer was promised and still not
// delivered, most overdue first. Each carries who to chase -- the shops
// involved and the delivery team's number -- so the admin can call or message
// straight from the list. Orders from before delivery dates were stored fall
// back to a 7-day promise from the day they were placed.
const LATE_STATUSES = ['PLACED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY'];
router.get('/admin/late-orders', async (req, res) => {
  const DAY = 86400000, now = Date.now();
  const [orders, settings] = await Promise.all([
    db.order.findMany({
      where: { status: { in: LATE_STATUSES } }, orderBy: { createdAt: 'asc' }, take: 500,
      include: {
        user: { select: { name: true, phone: true } }, vendor: { select: { name: true, phone: true } },
        items: { select: { id: true, name: true, quantity: true, packedAt: true, sellerId: true, seller: { select: { id: true, shopName: true, ownerName: true, phone: true } } } },
        events: { orderBy: { occurredAt: 'desc' }, take: 1, select: { title: true, location: true, occurredAt: true } },
        tickets: { where: { status: 'OPEN' }, select: { id: true, kind: true, awaitingDeliveryTeam: true } },
        ...courierPartnerJoin,
      },
    }),
    getSettings(),
  ]);
  const late = orders
    .map(o => { const dueAt = o.expectedDeliveryAt ?? new Date(o.createdAt.getTime() + 7 * DAY); return { o, dueAt, lateMs: now - dueAt.getTime() }; })
    .filter(x => x.lateMs > 0)
    .sort((a, b) => b.lateMs - a.lateMs)
    .map(({ o, dueAt, lateMs }) => {
      const sellers = [...new Map(o.items.filter(i => i.seller).map(i => [i.seller.id, i.seller])).values()];
      return {
        id: o.id, status: o.status, totalPaise: o.totalPaise, paymentMethod: o.paymentMethod, createdAt: o.createdAt,
        dueAt, hoursLate: Math.floor(lateMs / 3600000), daysLate: Math.floor(lateMs / DAY), deliveryPartner: o.deliveryPartner,
        courierName: o.courierName, trackingNumber: o.trackingNumber, trackingUrl: trackingLinkFor(o), lastEvent: o.events[0] ?? null,
        customer: { name: o.address?.name || o.user?.name || o.vendor?.name || 'Customer', phone: o.address?.phone || o.user?.phone || o.vendor?.phone || null, city: o.address?.city || null },
        sellers,
        unpackedCount: o.items.filter(i => i.sellerId && !i.packedAt).length,
        // Has the customer already complained about this one? Support is on it.
        openTickets: o.tickets.map(t => ({ id: t.id, kind: t.kind, awaitingDeliveryTeam: t.awaitingDeliveryTeam })),
        items: o.items.map(i => ({ name: i.name, quantity: i.quantity, sellerName: i.seller?.shopName ?? null })),
      };
    });
  res.json({ deliveryTeamPhone: settings?.deliveryTeamPhone ?? null, count: late.length, oldestDaysLate: late[0]?.daysLate ?? 0, orders: late });
});
// The admin's custom charge/discount lines on one order's bill.
router.patch('/admin/orders/:id/invoice-extras', async (req, res) => {
  const { extras } = invoiceExtrasSchema.parse(req.body);
  const order = await db.order.update({ where: { id: req.params.id }, data: { invoiceExtras: extras.length ? extras : Prisma.DbNull }, include: orderInclude });
  res.json(publicOrder(order));
});
// Panel staff accounts (packing / sales). The admin hands out the logins.
router.get('/admin/staff', async (req, res) => res.json((await db.admin.findMany({ orderBy: { createdAt: 'asc' } })).map(safeStaff)));
router.post('/admin/staff', async (req, res) => {
  const data = staffCreateSchema.parse(req.body);
  res.status(201).json(safeStaff(await db.admin.create({ data: { name: data.name, email: data.email, role: data.role, passwordHash: await bcrypt.hash(data.password, 12) } })));
});
router.patch('/admin/staff/:id', async (req, res) => {
  const data = staffUpdateSchema.parse(req.body);
  // Changing a role or disabling an account ends that person's session.
  requireThat(req.params.id !== req.actor.id || (data.enabled !== false && !data.role), 400, 'You cannot disable or change your own account');
  res.json(safeStaff(await db.admin.update({ where: { id: req.params.id }, data: { ...data, sessionVersion: { increment: 1 } } })));
});
router.post('/admin/staff/:id/reset-password', async (req, res) => {
  const { password } = vendorPasswordSchema.parse(req.body);
  await db.admin.update({ where: { id: req.params.id }, data: { passwordHash: await bcrypt.hash(password, 12), sessionVersion: { increment: 1 } } });
  res.status(204).end();
});
router.delete('/admin/staff/:id', async (req, res) => {
  requireThat(req.params.id !== req.actor.id, 400, 'You cannot remove your own account');
  const staff = await db.admin.findUnique({ where: { id: req.params.id } });
  requireThat(staff?.role !== 'ADMIN' || await db.admin.count({ where: { role: 'ADMIN', enabled: true } }) > 1, 400, 'Keep at least one admin account');
  await db.admin.update({ where: { id: req.params.id }, data: { enabled: false, sessionVersion: { increment: 1 } } });
  res.status(204).end();
});

// Delivery charge slabs, e.g. below ₹500 costs ₹30.
router.get('/admin/delivery-rules', async (req, res) => res.json(await db.deliveryRule.findMany({ orderBy: { belowPaise: 'asc' } })));
router.post('/admin/delivery-rules', async (req, res) => {
  const data = deliveryRuleSchema.parse(req.body);
  const existing = await db.deliveryRule.findFirst({ where: { belowPaise: data.belowPaise } });
  requireThat(!existing, 409, 'There is already a slab for that amount; remove it first');
  res.status(201).json(await db.deliveryRule.create({ data }));
});
router.delete('/admin/delivery-rules/:id', async (req, res) => {
  await db.deliveryRule.deleteMany({ where: { id: req.params.id } });
  res.status(204).end();
});

// The delivery companies the client works with. The point of keeping them
// here rather than typing one per order: switching delivery company, or fixing
// a courier's tracking link, is one edit on this screen and it takes effect on
// every order that courier is carrying (the Track link is built from the
// template on read -- see lib/courier.js).
router.get('/admin/couriers', async (req, res) => res.json(await db.courierPartner.findMany({ orderBy: [{ isDefault: 'desc' }, { name: 'asc' }] })));
router.post('/admin/couriers', async (req, res) => {
  const data = courierPartnerSchema.parse(req.body);
  res.status(201).json(await atomic(async tx => {
    if (data.isDefault) await tx.courierPartner.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
    return tx.courierPartner.create({ data });
  }));
});
router.put('/admin/couriers/:id', async (req, res) => {
  const data = courierPartnerUpdateSchema.parse(req.body);
  res.json(await atomic(async tx => {
    // Exactly one default, so making this one the default stands the others down.
    if (data.isDefault) await tx.courierPartner.updateMany({ where: { isDefault: true, id: { not: req.params.id } }, data: { isDefault: false } });
    const saved = await tx.courierPartner.update({ where: { id: req.params.id }, data });
    // A switched-off courier can't stay the one the panel offers first.
    return saved.active ? saved : tx.courierPartner.update({ where: { id: saved.id }, data: { isDefault: false } });
  }));
});
// Removing a courier leaves its past orders alone: the link on the order is
// cleared (schema.prisma: onDelete SetNull) and each keeps the courier name it
// was booked under, so order history doesn't go blank.
router.delete('/admin/couriers/:id', async (req, res) => {
  await db.courierPartner.deleteMany({ where: { id: req.params.id } });
  res.status(204).end();
});

// PIN codes the shop won't deliver to, plus the numbers behind that call.
router.get('/admin/blocked-pincodes', async (req, res) => res.json(await db.blockedPincode.findMany({ orderBy: { createdAt: 'desc' } })));
router.post('/admin/blocked-pincodes', async (req, res) => {
  const data = blockedPincodeSchema.parse(req.body);
  res.status(201).json(await db.blockedPincode.upsert({ where: { pincode: data.pincode }, update: { reason: data.reason ?? null }, create: { pincode: data.pincode, reason: data.reason ?? null } }));
});
router.delete('/admin/blocked-pincodes/:pincode', async (req, res) => {
  await db.blockedPincode.deleteMany({ where: { pincode: req.params.pincode } });
  res.status(204).end();
});
// Whole areas/cities the shop won't deliver to -- for when it's not a single
// PIN code but a neighbourhood that keeps costing returns. Matched on the
// address's city, case-insensitively, so it's stored lower-cased.
router.get('/admin/blocked-areas', async (req, res) => res.json(await db.blockedArea.findMany({ orderBy: { createdAt: 'desc' } })));
router.post('/admin/blocked-areas', async (req, res) => {
  const data = blockedAreaSchema.parse(req.body);
  const name = data.name.toLowerCase();
  res.status(201).json(await db.blockedArea.upsert({ where: { name }, update: { reason: data.reason ?? null }, create: { name, reason: data.reason ?? null } }));
});
router.delete('/admin/blocked-areas/:id', async (req, res) => {
  await db.blockedArea.deleteMany({ where: { id: req.params.id } });
  res.status(204).end();
});
// Orders vs refunds per PIN code, so a block is a decision, not a guess.
router.get('/admin/pincode-stats', async (req, res) => {
  const rows = await db.$queryRaw`
    SELECT o.address->>'postalCode' AS pincode,
           COUNT(DISTINCT o.id)::int AS orders,
           COUNT(DISTINCT r.id)::int AS refunds,
           COUNT(DISTINCT CASE WHEN o.status = 'CANCELLED' THEN o.id END)::int AS cancelled
    FROM orders o
    LEFT JOIN order_items i ON i."orderId" = o.id
    LEFT JOIN refunds r ON r."orderItemId" = i.id
    GROUP BY 1
    HAVING o.address->>'postalCode' IS NOT NULL
    ORDER BY 3 DESC, 2 DESC
    LIMIT 50`;
  res.json(rows);
});
// Shoppers, with what they've actually bought -- for the Customers page.
router.get('/admin/customers', async (req, res) => res.json(await adminBuyerList()));
// One shopper's whole record: profile, addresses, every order and item, returns,
// reviews, tickets, wallet, and the warning signs (see services/buyers.js).
router.get('/admin/customers/:id', async (req, res) => {
  const profile = await adminBuyerProfile(req.params.id);
  requireThat(profile, 404, 'Customer not found');
  res.json(profile);
});
router.patch('/admin/customers/:id', async (req, res) => {
  const { blocked } = z.object({ blocked: z.boolean() }).parse(req.body);
  const user = await db.user.update({ where: { id: req.params.id }, data: { blocked } });
  res.json({ id: user.id, blocked: user.blocked });
});
// Reviews are the customer's own words, but a fake or abusive one is the
// admin's to take down.
router.get('/admin/reviews', async (req, res) => res.json(await db.review.findMany({
  include: { user: { select: { name: true, phone: true } }, product: { select: { name: true, images: true, seller: { select: { shopName: true } } } } },
  orderBy: { createdAt: 'desc' }, take: 300,
})));
router.delete('/admin/reviews/:id', async (req, res) => { await db.review.delete({ where: { id: req.params.id } }); res.status(204).end(); });
// Revenue, order mix and top sellers for the dashboard charts and the
// Reports page. `days` is how far back to look; the same window one period
// earlier gives the trend arrows a "vs last period" to compare against.
// Collected vs pending splits out COD orders that haven't reached the
// customer yet -- that cash isn't in hand until it is, unlike an online
// payment, which is captured before the order is ever PLACED.
// One place to see every seller's whole picture: their products, how many
// times each was ordered, what they've sold, and how often it came back as a
// refund. Built from the order lines that carry a sellerId.
router.get('/admin/seller-insights', async (req, res) => {
  const [sellers, products, items] = await Promise.all([
    db.seller.findMany({ where: { deleted: false }, orderBy: { createdAt: 'desc' } }),
    db.product.findMany({ where: { sellerId: { not: null }, active: true }, select: { id: true, name: true, images: true, stock: true, pricePaise: true, sellerId: true } }),
    db.orderItem.findMany({ where: { sellerId: { not: null } }, select: { sellerId: true, productId: true, orderId: true, name: true, quantity: true, unitPaise: true, order: { select: { status: true } }, refund: { select: { status: true, kind: true } } } }),
  ]);
  // Start every active product at zero so a listing with no sales still shows.
  const prodMap = new Map();
  for (const p of products) prodMap.set(p.id, { productId: p.id, sellerId: p.sellerId, name: p.name, image: p.images[0] ?? null, stock: p.stock, timesOrdered: 0, units: 0, revenuePaise: 0, refunds: 0, active: true });
  for (const it of items) {
    if (!prodMap.has(it.productId)) prodMap.set(it.productId, { productId: it.productId, sellerId: it.sellerId, name: it.name, image: null, stock: null, timesOrdered: 0, units: 0, revenuePaise: 0, refunds: 0, active: false });
    const row = prodMap.get(it.productId);
    const cancelled = it.order.status === 'CANCELLED';
    if (!cancelled) { row.timesOrdered += 1; row.units += it.quantity; if (!moneyReturned(it)) row.revenuePaise += it.quantity * it.unitPaise; }
    if (it.refund) row.refunds += 1;
  }
  const byProduct = [...prodMap.values()];
  const result = sellers.map(s => {
    const prods = byProduct.filter(p => p.sellerId === s.id).sort((a, b) => b.units - a.units || b.timesOrdered - a.timesOrdered);
    const live = items.filter(i => i.sellerId === s.id && i.order.status !== 'CANCELLED');
    return {
      id: s.id, shopName: s.shopName, ownerName: s.ownerName, commissionPercent: s.commissionPercent, penaltyPaise: s.penaltyPaise, enabled: s.enabled,
      productCount: prods.filter(p => p.active).length,
      orders: new Set(live.map(i => i.orderId)).size,
      orderLines: live.length,
      unitsSold: live.reduce((n, i) => n + i.quantity, 0),
      revenuePaise: live.filter(i => !moneyReturned(i)).reduce((n, i) => n + i.quantity * i.unitPaise, 0),
      refunds: items.filter(i => i.sellerId === s.id && i.refund).length,
      refundsApproved: items.filter(i => i.sellerId === s.id && refundAccepted(i)).length,
      products: prods,
    };
  });
  res.json(result);
});
router.get('/admin/reports', async (req, res) => {
  const { days: rawDays } = z.object({ days: z.coerce.number().int().min(1).max(365).optional() }).parse(req.query);
  const days = rawDays ?? 30;
  const since = new Date(Date.now() - days * 86400000);
  const previousSince = new Date(Date.now() - days * 2 * 86400000);
  // PENDING_PAYMENT orders are excluded everywhere below, not just from
  // revenue: an unpaid Razorpay checkout isn't a real order yet (it either
  // gets paid and becomes PLACED, or auto-cancels within 30 minutes), so it
  // shouldn't count toward "orders" either -- otherwise the order count and
  // the status-breakdown donut it's supposed to add up to would disagree.
  const [periods, revenueByDay, statusBreakdown, topProducts] = await Promise.all([
    db.$queryRaw`
      SELECT ("createdAt" >= ${since}) AS current,
        COUNT(*)::int AS orders,
        COALESCE(SUM("totalPaise") FILTER (WHERE status != 'CANCELLED'), 0)::int AS "revenuePaise",
        COALESCE(SUM("totalPaise") FILTER (WHERE status != 'CANCELLED' AND ("paymentMethod" != 'COD' OR status = 'DELIVERED')), 0)::int AS "collectedPaise",
        COALESCE(SUM("totalPaise") FILTER (WHERE "paymentMethod" = 'COD' AND status NOT IN ('CANCELLED', 'DELIVERED')), 0)::int AS "pendingPaise"
      FROM orders WHERE "createdAt" >= ${previousSince} AND status != 'PENDING_PAYMENT' GROUP BY 1`,
    db.$queryRaw`
      SELECT DATE_TRUNC('day', "createdAt")::date AS date,
        COUNT(*)::int AS orders,
        COALESCE(SUM("totalPaise") FILTER (WHERE status != 'CANCELLED'), 0)::int AS "revenuePaise"
      FROM orders WHERE "createdAt" >= ${since} AND status != 'PENDING_PAYMENT' GROUP BY 1 ORDER BY 1`,
    db.$queryRaw`
      SELECT status, COUNT(*)::int AS count FROM orders
      WHERE "createdAt" >= ${since} AND status != 'PENDING_PAYMENT' GROUP BY status`,
    db.$queryRaw`
      SELECT i.name, SUM(i.quantity)::int AS quantity, SUM(i.quantity * i."unitPaise")::int AS "revenuePaise"
      FROM order_items i JOIN orders o ON o.id = i."orderId"
      WHERE o."createdAt" >= ${since} AND o.status NOT IN ('CANCELLED', 'PENDING_PAYMENT')
      GROUP BY i.name ORDER BY quantity DESC LIMIT 8`,
  ]);
  const zero = { orders: 0, revenuePaise: 0, collectedPaise: 0, pendingPaise: 0 };
  const current = periods.find(p => p.current) || zero;
  const previous = periods.find(p => !p.current) || zero;
  const changePct = (now, before) => before === 0 ? (now > 0 ? 100 : 0) : Math.round(((now - before) / before) * 1000) / 10;
  res.json({
    days,
    summary: {
      revenuePaise: current.revenuePaise, orders: current.orders,
      collectedPaise: current.collectedPaise, pendingPaise: current.pendingPaise,
      avgOrderValuePaise: current.orders ? Math.round(current.revenuePaise / current.orders) : 0,
      revenueChangePct: changePct(current.revenuePaise, previous.revenuePaise),
      ordersChangePct: changePct(current.orders, previous.orders),
    },
    revenueByDay, statusBreakdown, topProducts,
  });
});

// Seller sign-ups from the sales team: verify, then create their login.
router.get('/admin/seller-applications', async (req, res) => res.json(await db.sellerApplication.findMany({
  include: { submittedBy: { select: { name: true, email: true } }, seller: { select: { id: true, username: true, enabled: true } } },
  orderBy: { createdAt: 'desc' }, take: 200,
})));
router.post('/admin/seller-applications/:id/approve', async (req, res) => {
  const data = sellerApproveSchema.parse(req.body);
  const application = await db.sellerApplication.findUnique({ where: { id: req.params.id }, include: { seller: true } });
  requireThat(application, 404, 'Application not found');
  requireThat(application.status === 'PENDING', 409, 'This application has already been reviewed');
  const seller = await atomic(async tx => {
    const { username, password, ...details } = data;
    const created = await tx.seller.create({ data: {
      shopName: application.shopName, ownerName: application.ownerName, phone: application.phone, aadharNumber: application.aadharNumber,
      ...details,
      username, passwordHash: await bcrypt.hash(password, 12), applicationId: application.id,
    } });
    await tx.sellerApplication.update({ where: { id: application.id }, data: { status: 'APPROVED', reviewedAt: new Date() } });
    return created;
  });
  await notify('SALES', 'SELLER_APPROVED', 'Seller approved', `${application.shopName} is approved and can sign in as "${seller.username}".`, application.id);
  const { passwordHash, sessionVersion, ...safe } = seller;
  res.status(201).json(safe);
});
router.post('/admin/seller-applications/:id/reject', async (req, res) => {
  const { note } = z.object({ note: z.string().trim().min(1).max(500) }).parse(req.body);
  const application = await db.sellerApplication.findUnique({ where: { id: req.params.id } });
  requireThat(application?.status === 'PENDING', 409, 'This application has already been reviewed');
  const updated = await db.sellerApplication.update({ where: { id: req.params.id }, data: { status: 'REJECTED', note, reviewedAt: new Date() } });
  await notify('SALES', 'SELLER_REJECTED', 'Seller rejected', `${application.shopName} was rejected: ${note}`, application.id);
  res.json(updated);
});
router.get('/admin/products', async (req, res) => {
  // 'Products' asks for the shop's own list, 'Wholesale products' for the
  // dealer-only one; without the filter the panel gets everything.
  // `hidden=true` lists the products taken off the shop, so one can be put back.
  const { audience, hidden } = z.object({ audience: z.enum(['RETAIL', 'WHOLESALE', 'BOTH']).optional(), hidden: z.enum(['true', 'false']).optional() }).parse(req.query);
  const where = { active: hidden !== 'true', ...(audience === 'RETAIL' ? { audience: { in: ['RETAIL', 'BOTH'] } } : audience === 'WHOLESALE' ? { audience: { in: ['WHOLESALE', 'BOTH'] } } : {}) };
  res.json(await db.product.findMany({ where, include: { category: true, seller: { select: { shopName: true } } }, orderBy: [{ featuredRank: 'desc' }, { createdAt: 'desc' }] }));
});
// Prisma won't take a bare null for a Json column; DbNull clears it. The
// return window is not asked for here: it is whatever the chosen category
// allows, copied on so orders and the app keep reading it off the product.
//
// A product whose brand (or, failing that, name) is on the admin's
// refurbished-brands list and was left as NEW is saved as REFURBISHED. That
// is NTSA's rule, not the lister's choice, so it is not held back by the
// category's "allows refurbished" tick.
const productData = async body => {
  const data = productSchema.parse(body);
  for (const key of ['colorImages', 'sizePrices', 'colorExtraPaise', 'conditionGradeExtraPaise']) if (data[key] === null) data[key] = Prisma.DbNull;
  const category = await db.category.findUnique({ where: { id: data.categoryId } });
  requireThat(category, 400, 'Choose a category for this product');
  const forcedRefurbished = data.condition === 'NEW' && isRefurbishedBrand(data, await refurbishedBrandNames());
  if (forcedRefurbished) data.condition = 'REFURBISHED';
  requireThat(forcedRefurbished || data.condition === 'NEW' || category.allowsUsedStock, 400, category.name + ' does not sell refurbished or open-box stock. Tick that on the category first.');
  // A refurbished listing, forced or chosen, has to tell the shopper what
  // state it is in. Grades stay optional here; the forms ask for them.
  requireThat(data.condition !== 'REFURBISHED' || (data.conditionNote ?? '').trim().length >= 10, 400, 'Describe the refurbished condition (e.g. tested, scratches, battery health)');
  return { ...data, refundWindowHours: category.refundWindowHours };
};
router.post('/admin/products', async (req, res) => res.status(201).json(await db.product.create({ data: await productData(req.body) })));
router.put('/admin/products/:id', async (req, res) => res.json(await db.product.update({ where: { id: req.params.id }, data: await productData(req.body) })));
router.delete('/admin/products/:id', async (req, res) => { await db.product.update({ where: { id: req.params.id }, data: { active: false } }); res.status(204).end(); });
router.post('/admin/products/:id/restore', async (req, res) => res.json(await db.product.update({ where: { id: req.params.id }, data: { active: true } })));
// The admin flags a product to the support team to look into.
router.post('/admin/products/:id/report', async (req, res) => {
  const { note } = z.object({ note: z.string().trim().min(1).max(500) }).parse(req.body);
  const product = await db.product.findUnique({ where: { id: req.params.id }, select: { name: true, sellerId: true } });
  requireThat(product, 404, 'Product not found');
  const ticket = await db.supportTicket.create({ data: { sellerId: product.sellerId, productId: req.params.id, raisedByRole: 'ADMIN', subject: `Product flagged: ${product.name}`, messages: [{ sender: 'ADMIN', name: 'Admin', body: note, at: new Date().toISOString() }] } });
  await notify('SUPPORT', 'SUPPORT_TICKET', 'Admin flagged a product', `${product.name}: ${note}`, ticket.id);
  res.status(201).json(ticket);
});
// ---------- A customer's order problems, and the support chat about them ----------
const ISSUE_TITLES = { NOT_RECEIVED: 'Not received', DAMAGED: 'Arrived damaged', WRONG_ITEM: 'Wrong item received', OTHER: 'Other problem' };
const REPORT_WINDOW_DAYS = 14;
// What the customer may read of a ticket: the staff-only notes about what the
// delivery team said stay out.
const publicTicket = t => ({
  id: t.id, kind: t.kind, subject: t.subject, status: t.status, orderId: t.orderId, rating: t.rating, createdAt: t.createdAt, updatedAt: t.updatedAt,
  messages: (t.messages || []).filter(m => !m.internal).map(({ sender, name, body, at }) => ({ sender, name, body, at })),
  order: t.order ? { id: t.order.id, status: t.order.status, courierName: t.order.courierName, trackingNumber: t.order.trackingNumber, trackingUrl: trackingLinkFor(t.order) } : null,
});
const ticketInclude = { order: { select: { id: true, status: true, courierName: true, trackingNumber: true, trackingUrl: true, ...courierPartnerJoin } } };
// "I didn't get it / it came broken": opens (or adds to) one support request for
// the order. Support gets the order, courier and timeline beside it; the seller
// sees a "problem reported" step on their copy of the order.
router.post('/orders/:id/report-issue', customer, async (req, res) => {
  const { kind, message } = z.object({ kind: z.enum(['NOT_RECEIVED', 'DAMAGED', 'WRONG_ITEM', 'OTHER']), message: z.string().trim().min(3).max(1000) }).parse(req.body);
  const order = await ownedOrder(req.actor, req.params.id);
  const sent = ['SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status);
  requireThat(kind === 'OTHER' ? !['PENDING_PAYMENT', 'CANCELLED'].includes(order.status) : kind === 'NOT_RECEIVED' ? sent : order.status === 'DELIVERED', 400,
    kind === 'NOT_RECEIVED' ? 'This order has not been shipped yet' : kind === 'OTHER' ? 'This order cannot be reported' : 'You can report this once the order is delivered');
  requireThat(!order.deliveredAt || Date.now() - order.deliveredAt.getTime() <= REPORT_WINDOW_DAYS * 86400000, 400, `This order was delivered more than ${REPORT_WINDOW_DAYS} days ago. Please contact support.`);
  const name = order.address?.name || req.actor.account.name || 'Customer';
  const ref = `order #${order.id.slice(0, 10).toUpperCase()}`;
  const entry = { sender: 'CUSTOMER', name, body: message, at: new Date().toISOString() };
  const open = await db.supportTicket.findFirst({ where: { orderId: order.id, userId: req.actor.id, kind, status: 'OPEN' } });
  if (open) {
    const t = await db.supportTicket.update({ where: { id: open.id }, data: { messages: [...(open.messages || []), entry] }, include: ticketInclude });
    await notify('SUPPORT', 'SUPPORT_TICKET', 'New message on an order problem', `${name}: ${ISSUE_TITLES[kind]} (${ref})`, t.id);
    return res.json(publicTicket(t));
  }
  const ticket = await db.supportTicket.create({
    data: { userId: req.actor.id, orderId: order.id, kind, raisedByRole: 'CUSTOMER', subject: `${ref.replace('order', 'Order')}: ${ISSUE_TITLES[kind]}`, messages: [entry] }, include: ticketInclude,
  });
  await recordShipmentEvent({ orderId: order.id, status: 'ISSUE_REPORTED', title: `Customer reported: ${ISSUE_TITLES[kind].toLowerCase()}`, source: 'CUSTOMER', actorName: name });
  await notify('SUPPORT', 'SUPPORT_TICKET', 'Order problem reported', `${name}: ${ISSUE_TITLES[kind]} (${ref})`, ticket.id);
  res.status(201).json(publicTicket(ticket));
});
router.get('/tickets', customer, async (req, res) => res.json((await db.supportTicket.findMany({ where: { userId: req.actor.id }, include: ticketInclude, orderBy: { updatedAt: 'desc' }, take: 100 })).map(publicTicket)));
router.get('/tickets/:id', customer, async (req, res) => {
  const ticket = await db.supportTicket.findFirst({ where: { id: req.params.id, userId: req.actor.id }, include: ticketInclude });
  requireThat(ticket, 404, 'Ticket not found');
  res.json(publicTicket(ticket));
});
router.post('/tickets/:id/message', customer, async (req, res) => {
  const { body } = z.object({ body: z.string().trim().min(1).max(2000) }).parse(req.body);
  const ticket = await db.supportTicket.findFirst({ where: { id: req.params.id, userId: req.actor.id } });
  requireThat(ticket, 404, 'Ticket not found');
  const messages = [...(ticket.messages || []), { sender: 'CUSTOMER', name: req.actor.account.name || 'Customer', body, at: new Date().toISOString() }];
  const updated = await db.supportTicket.update({ where: { id: ticket.id }, data: { messages, status: 'OPEN' }, include: ticketInclude });
  await notify('SUPPORT', 'SUPPORT_TICKET', 'New reply on an order problem', `${req.actor.account.name || 'Customer'} replied: ${ticket.subject}`, ticket.id);
  res.json(publicTicket(updated));
});
// ---------- Support team panel (ADMIN + SUPPORT) ----------
router.get('/support/tickets', support, async (req, res) => {
  const tickets = await db.supportTicket.findMany({
    include: {
      seller: { select: { shopName: true } }, user: { select: { name: true, phone: true } },
      order: { select: { id: true, status: true, courierName: true, trackingNumber: true, trackingUrl: true, deliveryPartner: true, expectedDeliveryAt: true, ...courierPartnerJoin } },
    },
    orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }], take: 300,
  });
  // The courier partner is joined only so the Track link can be built from its
  // template here; it doesn't need to go out with the ticket.
  res.json(tickets.map(t => ({ ...t, order: t.order ? { ...t.order, courierPartner: undefined, trackingUrl: trackingLinkFor(t.order) } : null })));
});
// Everything support needs about one order in one place: who ordered it, whose
// products, which courier and AWB, the whole journey so far, and who to call --
// the delivery team, the customer, the sellers.
router.get('/support/orders/:id', support, async (req, res) => {
  const [order, settings] = await Promise.all([
    db.order.findUnique({
      where: { id: req.params.id },
      include: {
        user: { select: { name: true, phone: true } }, vendor: { select: { name: true, phone: true } }, events: { orderBy: { occurredAt: 'asc' } },
        items: { include: { seller: { select: { id: true, shopName: true, ownerName: true, phone: true } } } },
        tickets: { select: { id: true, kind: true, status: true, subject: true, awaitingDeliveryTeam: true }, orderBy: { createdAt: 'desc' } },
        ...courierPartnerJoin,
      },
    }),
    getSettings(),
  ]);
  requireThat(order, 404, 'Order not found');
  const { user, vendor, items, deliveryOtpHash, deliveryOtpExpiresAt, deliveryOtpAttempts, courierPartner, ...rest } = order;
  res.json({
    ...rest, deliveryTeamPhone: settings?.deliveryTeamPhone ?? null,
    trackingUrl: trackingLinkFor(order),
    // The courier's own contacts, so support can chase the parcel with the
    // company carrying it rather than only with NTSA's delivery team.
    courier: courierPartner ? { name: courierPartner.name, contactPhone: courierPartner.contactPhone, contactEmail: courierPartner.contactEmail } : null,
    customer: { name: order.address?.name || user?.name || vendor?.name || 'Customer', phone: order.address?.phone || user?.phone || vendor?.phone || null, address: order.address },
    sellers: [...new Map(items.filter(i => i.seller).map(i => [i.seller.id, i.seller])).values()],
    items: items.map(i => ({ id: i.id, name: i.name, quantity: i.quantity, unitPaise: i.unitPaise, sellerName: i.seller?.shopName ?? null, packedAt: i.packedAt })),
  });
});
// Courier and tracking number, when the admin/support books the shipment (or
// corrects it). Leaves a line on the order's journey so everyone sees who set it.
// The configured couriers the panel offers when booking a shipment. Readable
// by support as well as the admin -- support books the shipments; only the
// admin may change the list (/admin/couriers below).
router.get('/support/couriers', support, async (req, res) => res.json(await db.courierPartner.findMany({
  where: { active: true }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
  select: { id: true, name: true, trackingUrlTemplate: true, contactPhone: true, contactEmail: true, isDefault: true },
})));
router.put('/support/orders/:id/tracking', support, async (req, res) => {
  const data = z.object({
    // Normally the panel sends `courierId`, one of the configured partners.
    // `courierName` stays accepted on its own for a courier that isn't set up
    // yet, and `trackingUrl` stays an override for a link the template can't
    // build (a one-off portal, a consolidated manifest link).
    courierId: z.string().trim().max(60).nullish(),
    courierName: z.string().trim().min(1).max(80).nullish(), trackingNumber: z.string().trim().min(3).max(60),
    trackingUrl: z.string().trim().url().max(500).refine(v => v.startsWith('https://'), 'Tracking link must use HTTPS').nullish(),
  }).parse(req.body);
  const order = await db.order.findUnique({ where: { id: req.params.id }, select: { status: true } });
  requireThat(order, 404, 'Order not found');
  requireThat(!['PENDING_PAYMENT', 'CANCELLED'].includes(order.status), 400, 'This order cannot be shipped');
  const partner = data.courierId ? await db.courierPartner.findUnique({ where: { id: data.courierId } }) : null;
  requireThat(!data.courierId || partner, 404, 'That courier is no longer set up');
  // The partner's name is also written onto the order, as the name it was
  // booked under: everything that already prints the courier's name keeps
  // working, and the order still reads right if the partner is later renamed.
  const courierName = partner?.name ?? data.courierName;
  requireThat(courierName, 400, 'Pick a courier, or type the name of one that is not set up');
  await db.order.update({ where: { id: req.params.id }, data: { courierPartnerId: partner?.id ?? null, courierName, trackingNumber: data.trackingNumber, trackingUrl: data.trackingUrl || null } });
  await recordShipmentEvent({ orderId: req.params.id, status: 'UPDATE', title: `Courier: ${courierName}, tracking number ${data.trackingNumber}`, source: req.actor.role === 'ADMIN' ? 'ADMIN' : 'SUPPORT', actorName: req.actor.account.name });
  res.json(publicOrder(await ownedOrder({ role: 'ADMIN' }, req.params.id)));
});
// For couriers with no webhook: the admin/support adds a step by hand. Only the
// admin can close an order as delivered this way (a real delivery comes from the
// courier or the recipient's OTP).
router.post('/support/orders/:id/events', support, async (req, res) => {
  const { status, note, location } = z.object({
    status: z.enum(['PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERY_FAILED', 'DELIVERED', 'RTO_INITIATED', 'RTO_DELIVERED', 'UPDATE']),
    note: z.string().trim().min(1).max(500).optional(), location: z.string().trim().max(200).optional(),
  }).parse(req.body);
  requireThat(status !== 'DELIVERED' || req.actor.role === 'ADMIN', 403, 'Only the admin can mark an order delivered by hand');
  requireThat(status !== 'UPDATE' || note, 400, 'Add a note describing the update');
  // A courier's webhook may arrive out of order and is kept (and flagged); a
  // step typed in by hand must not put "Delivered" on an order nobody packed,
  // because the customer sees the journey as the truth.
  if (status !== 'UPDATE') {
    const current = await db.order.findUnique({ where: { id: req.params.id }, select: { status: true } });
    requireThat(current, 404, 'Order not found');
    requireThat(current.status !== 'CANCELLED', 400, 'This order was cancelled; only a note can be added');
    requireThat(!['PENDING_PAYMENT', 'PLACED'].includes(current.status), 400, 'This order is not packed yet. Mark it packed first, then add delivery steps');
    requireThat(!(status === 'DELIVERED' && current.status === 'DELIVERED'), 400, 'This order is already delivered');
  }
  await recordShipmentEvent({ orderId: req.params.id, status, title: status === 'UPDATE' ? note : undefined, note: status === 'UPDATE' ? undefined : note, location, source: req.actor.role === 'ADMIN' ? 'ADMIN' : 'SUPPORT', actorName: req.actor.account.name });
  res.json(publicOrder(await ownedOrder({ role: 'ADMIN' }, req.params.id)));
});
router.post('/support/tickets/:id/message', support, async (req, res) => {
  const { body } = supportMsg.parse(req.body);
  const ticket = await db.supportTicket.findUnique({ where: { id: req.params.id }, include: { user: { select: { id: true, fcmToken: true } } } });
  requireThat(ticket, 404, 'Ticket not found');
  const messages = [...(ticket.messages || []), { sender: req.actor.role === 'ADMIN' ? 'ADMIN' : 'SUPPORT', name: req.actor.account.name || 'Support', body, at: new Date().toISOString() }];
  const updated = await db.supportTicket.update({ where: { id: ticket.id }, data: { messages, handledByName: req.actor.account.name || 'Support' } });
  // A customer's problem: tell their phone that support has answered.
  if (ticket.user) await pushToUser(ticket.user, { title: 'NTSA support replied', body: body.slice(0, 120), data: { ticketId: ticket.id } });
  res.json(updated);
});
// What support told the delivery team, and what came back. Staff-only: kept on
// the ticket so the next person on shift sees the whole chase, but never shown
// to the customer or the seller. Sending marks the ticket "waiting on the
// delivery team"; logging their reply clears it.
router.post('/support/tickets/:id/delivery-team', support, async (req, res) => {
  const { body, direction } = z.object({ body: z.string().trim().min(1).max(1000), direction: z.enum(['SENT', 'REPLY']) }).parse(req.body);
  const ticket = await db.supportTicket.findUnique({ where: { id: req.params.id } });
  requireThat(ticket, 404, 'Ticket not found');
  const entry = { sender: 'SUPPORT', name: req.actor.account.name || 'Support', body: `${direction === 'SENT' ? 'Asked the delivery team' : 'Delivery team replied'}: ${body}`, at: new Date().toISOString(), internal: true };
  res.json(await db.supportTicket.update({ where: { id: ticket.id }, data: { messages: [...(ticket.messages || []), entry], awaitingDeliveryTeam: direction === 'SENT', handledByName: req.actor.account.name || 'Support' } }));
});
router.post('/support/tickets/:id/resolve', support, async (req, res) => res.json(await db.supportTicket.update({ where: { id: req.params.id }, data: { status: 'RESOLVED', handledByName: req.actor.account.name || 'Support' } })));
router.post('/support/tickets/:id/reopen', support, async (req, res) => res.json(await db.supportTicket.update({ where: { id: req.params.id }, data: { status: 'OPEN' } })));
// The support team can also take a seller's product off the shop (or put it
// back) when something's wrong with it.
router.get('/support/products', support, async (req, res) => res.json(await db.product.findMany({ where: { sellerId: { not: null } }, include: { category: { select: { name: true } }, seller: { select: { shopName: true, onHoliday: true, holidayStart: true, holidayDays: true } } }, orderBy: { createdAt: 'desc' }, take: 300 })));
router.post('/support/products/:id/hide', support, async (req, res) => res.json(await db.product.update({ where: { id: req.params.id }, data: { active: false } })));
router.post('/support/products/:id/restore', support, async (req, res) => res.json(await db.product.update({ where: { id: req.params.id }, data: { active: true } })));
// The sellers the support team works with -- name, who to contact, and how
// many products they have, so support can open one shop at a time.
router.get('/support/sellers', support, async (req, res) => res.json(await db.seller.findMany({
  where: { deleted: false },
  select: { id: true, shopName: true, ownerName: true, email: true, phone: true, onHoliday: true, gstVerified: true, aadharVerified: true, _count: { select: { products: true } } },
  orderBy: { shopName: 'asc' },
})));
// Support can also place a seller's product: pin it to the top of the shop,
// push it to the bottom, or clear it back to normal order. Same featuredRank
// the admin uses, so the two never fight over placement.
router.post('/support/products/:id/feature', support, async (req, res) => {
  const { placement } = z.object({ placement: z.enum(['top', 'bottom', 'none']) }).parse(req.body);
  const agg = await db.product.aggregate({ _max: { featuredRank: true }, _min: { featuredRank: true } });
  const rank = placement === 'top' ? (agg._max.featuredRank || 0) + 1 : placement === 'bottom' ? (agg._min.featuredRank || 0) - 1 : 0;
  res.json(await db.product.update({ where: { id: req.params.id }, data: { featuredRank: rank }, include: { category: { select: { name: true } }, seller: { select: { shopName: true, onHoliday: true } } } }));
});
// ---------- Page visibility (the admin "Pages" screen) ----------
// The admin turns each panel's pages on or off here. Only overrides are
// stored; a page with no row is on. Every panel reads its own list to decide
// which nav items to show.
router.get('/admin/pages', roles('ADMIN'), async (req, res) => res.json(await db.panelPage.findMany()));
router.put('/admin/pages', roles('ADMIN'), async (req, res) => {
  const { pages } = panelPagesSchema.parse(req.body);
  await db.$transaction(pages.map(p => db.panelPage.upsert({
    where: { panel_key: { panel: p.panel, key: p.key } },
    update: { enabled: p.enabled },
    create: { panel: p.panel, key: p.key, enabled: p.enabled },
  })));
  res.json(await db.panelPage.findMany());
});
// What the caller's panel should show: the native pages the admin turned off
// (`hidden`), and any admin pages the admin added to this panel (`adminPages`,
// e.g. "orders"). Admin-page grants are stored as rows keyed "admin:<key>".
router.get('/panel/pages', roles('SELLER', 'PACKING', 'SALES', 'SUPPORT'), async (req, res) => {
  const rows = await db.panelPage.findMany({ where: { panel: req.actor.role } });
  res.json({
    hidden: rows.filter(r => !r.enabled && !r.key.startsWith('admin:')).map(r => r.key),
    adminPages: rows.filter(r => r.enabled && r.key.startsWith('admin:')).map(r => r.key.slice(6)),
  });
});
// Data for an admin page the admin has shared into a staff panel. The grant is
// checked here, so a staff member only ever gets a page the admin turned on for
// their panel. Read-only views -- actions on these pages stay admin-only.
const SHAREABLE_ADMIN = {
  orders: async () => (await db.order.findMany({ include: orderInclude, orderBy: { createdAt: 'desc' }, take: 200 })).map(publicOrder),
  products: () => db.product.findMany({ where: { active: true, audience: { in: ['RETAIL', 'BOTH'] } }, include: { category: true, seller: { select: { shopName: true } } }, orderBy: [{ featuredRank: 'desc' }, { createdAt: 'desc' }] }),
  customers: () => adminBuyerList(),
};
// A shared Users page opens a customer's profile too, read-only like the list.
router.get('/panel/admin-data/customers/:id', roles('PACKING', 'SALES', 'SUPPORT'), async (req, res) => {
  const grant = await db.panelPage.findUnique({ where: { panel_key: { panel: req.actor.role, key: 'admin:customers' } } });
  requireThat(grant?.enabled, 403, 'This page is not enabled for your panel');
  const profile = await adminBuyerProfile(req.params.id);
  requireThat(profile, 404, 'Customer not found');
  res.json(profile);
});
router.get('/panel/admin-data/:key', roles('PACKING', 'SALES', 'SUPPORT'), async (req, res) => {
  const fn = SHAREABLE_ADMIN[req.params.key];
  requireThat(fn, 404, 'Unknown page');
  const grant = await db.panelPage.findUnique({ where: { panel_key: { panel: req.actor.role, key: `admin:${req.params.key}` } } });
  requireThat(grant?.enabled, 403, 'This page is not enabled for your panel');
  res.json(await fn());
});
// A fresh copy to tweak -- same stock, a "(copy)" name, and hidden until the
// admin is happy with it, so a near-identical listing is a click, not a retype.
router.post('/admin/products/:id/duplicate', async (req, res) => {
  const src = await db.product.findUnique({ where: { id: req.params.id } });
  requireThat(src, 404, 'Product not found');
  const { id, createdAt, categoryId, sellerId, ...p } = src;
  res.status(201).json(await db.product.create({ data: {
    ...p, name: `${p.name} (copy)`, active: false, featuredRank: 0,
    category: { connect: { id: categoryId } }, ...(sellerId ? { seller: { connect: { id: sellerId } } } : {}),
  } }));
});
// Pushes a product to the top of the shop (above everything ranked so far),
// or clears its placement back to plain newest-first order.
router.post('/admin/products/:id/feature', async (req, res) => {
  const { top } = z.object({ top: z.boolean() }).parse(req.body);
  const max = top ? (await db.product.aggregate({ _max: { featuredRank: true } }))._max.featuredRank || 0 : 0;
  res.json(await db.product.update({ where: { id: req.params.id }, data: { featuredRank: top ? max + 1 : 0 } }));
});
// The admin can seed a review on any product -- a launch review, a migrated
// one -- under a shown name, with the same star/photo fields a customer gets.
router.post('/admin/products/:id/reviews', async (req, res) => {
  const data = adminReviewSchema.parse(req.body);
  requireThat(await db.product.findUnique({ where: { id: req.params.id } }), 404, 'Product not found');
  res.status(201).json(await db.review.create({ data: { ...data, productId: req.params.id } }));
});
// The return window is set here, once per category: "anything in Grocery
// can be returned for 2 hours".
const categorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  icon: z.string().max(50).default('shopping_bag'),
  refundWindowHours: z.number().int().min(0).max(720).default(24),
  // Refurbished and open-box only make sense for some things.
  allowsUsedStock: z.boolean().default(false),
  // Set to make this a subcategory (Shoes > Men). Only one level deep.
  parentId: z.string().min(1).nullable().default(null),
  sortOrder: z.number().int().min(0).max(9999).default(0),
});
async function checkCategoryPlace(data, id) {
  if (data.parentId) {
    requireThat(data.parentId !== id, 400, 'A category cannot be its own parent');
    const parent = await db.category.findUnique({ where: { id: data.parentId } });
    requireThat(parent, 400, 'The parent category was not found');
    requireThat(!parent.parentId, 400, 'Pick a main category as the parent (subcategories cannot have their own subcategories)');
    if (id) requireThat(!await db.category.count({ where: { parentId: id } }), 400, 'This category has subcategories, so it cannot become a subcategory itself');
  }
  const clash = await db.category.findFirst({ where: { parentId: data.parentId, name: { equals: data.name, mode: 'insensitive' }, ...(id ? { NOT: { id } } : {}) } });
  requireThat(!clash, 409, data.parentId ? `"${data.name}" already exists in this category` : `A category named "${data.name}" already exists`);
}
router.post('/admin/categories', async (req, res) => {
  const data = categorySchema.parse(req.body);
  await checkCategoryPlace(data);
  res.status(201).json(await db.category.create({ data }));
});
router.put('/admin/categories/:id', async (req, res) => {
  const data = categorySchema.parse(req.body);
  await checkCategoryPlace(data, req.params.id);
  // Changing it here changes it for everything in the category; orders
  // already placed keep the window they were bought under.
  const [category] = await db.$transaction([
    db.category.update({ where: { id: req.params.id }, data }),
    db.product.updateMany({ where: { categoryId: req.params.id }, data: { refundWindowHours: data.refundWindowHours } }),
  ]);
  res.json(category);
});
router.delete('/admin/categories/:id', async (req, res) => {
  // Removed products are only deactivated (kept for order history), so they
  // still reference the category; Postgres would reject the delete with a raw
  // RESTRICT error that surfaces as a 500.
  const [active, total] = await Promise.all([
    db.product.count({ where: { categoryId: req.params.id, active: true } }),
    db.product.count({ where: { categoryId: req.params.id } }),
  ]);
  const children = await db.category.count({ where: { parentId: req.params.id } });
  requireThat(!children, 409, `This category still has ${children} subcategor${children === 1 ? 'y' : 'ies'}. Remove or move them first.`);
  requireThat(!active, 409, `This category still has ${active} product(s). Move or remove them first.`);
  requireThat(!total, 409, 'This category is linked to removed products kept for order history, so it cannot be deleted. Rename it instead.');
  await db.category.delete({ where: { id: req.params.id } }); res.status(204).end();
});

// ---- Refurbished brands ----
// Company names (Panasonic, Sony...) that NTSA only takes as refurbished
// stock. This applies to every product, the admin's own included.
const refurbishedBrandNames = async () => (await db.refurbishedBrand.findMany({ select: { name: true }, orderBy: { name: 'asc' } })).map(b => b.name);
// Products that carry `brand` in their brand field or their name. Postgres
// narrows it down with a plain "contains"; isRefurbishedBrand then drops
// those where the brand is only part of a longer word ("Sonyx").
const productsWithBrand = async (brand, where = {}) => {
  const firstWord = brand.split(/\s+/)[0];
  const contains = { contains: firstWord, mode: 'insensitive' };
  const products = await db.product.findMany({ where: { ...where, OR: [{ brand: contains }, { name: contains }] }, select: { id: true, name: true, brand: true } });
  return products.filter(p => isRefurbishedBrand(p, [brand]));
};
router.get('/admin/refurbished-brands', async (req, res) => {
  const brands = await db.refurbishedBrand.findMany({ orderBy: { name: 'asc' } });
  res.json(await Promise.all(brands.map(async b => ({ ...b, productCount: (await productsWithBrand(b.name, { active: true })).length }))));
});
// Adding a brand also turns the products already listed under it
// (and still marked NEW) into refurbished ones, so the list never disagrees
// with what is on the shop. `converted` says how many were changed.
router.post('/admin/refurbished-brands', async (req, res) => {
  const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(req.body);
  const clash = await db.refurbishedBrand.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
  requireThat(!clash, 409, `${clash?.name} is already on the list`);
  const brand = await db.refurbishedBrand.create({ data: { name } });
  const ids = (await productsWithBrand(name, { condition: 'NEW' })).map(p => p.id);
  const { count } = ids.length ? await db.product.updateMany({ where: { id: { in: ids }, condition: 'NEW' }, data: { condition: 'REFURBISHED' } }) : { count: 0 };
  res.status(201).json({ brand, converted: count });
});
// Taking a brand off the list leaves the products as they are: whoever
// listed them can mark them NEW again if that is right.
router.delete('/admin/refurbished-brands/:id', async (req, res) => {
  const removed = await db.refurbishedBrand.deleteMany({ where: { id: req.params.id } });
  requireThat(removed.count === 1, 404, 'Brand not found');
  res.status(204).end();
});
// Product photos are stamped with the NTSA logo on the way in; a banner is
// the shop's own artwork, so the panel sends watermark=false for those.
router.post('/admin/images', multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('image'), async (req, res) => {
  // Banners/logos/review photos pass watermark=false explicitly; a product
  // photo sends nothing and follows the NTSA-own watermark setting.
  const watermark = req.body?.watermark === 'false' ? false : req.body?.watermark === 'true' ? true : (await getSettings())?.watermarkOwn !== false;
  res.status(201).json(await uploadImage(req.file, { watermark }));
});
router.post('/admin/videos', multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } }).single('video'), async (req, res) => res.status(201).json(await uploadAttachment(req.file)));
router.get('/admin/banners', async (req, res) => res.json(await db.banner.findMany({ orderBy: { sortOrder: 'asc' } })));
router.post('/admin/banners', async (req, res) => res.status(201).json(await db.banner.create({ data: bannerSchema.parse(req.body) })));
router.put('/admin/banners/:id', async (req, res) => res.json(await db.banner.update({ where: { id: req.params.id }, data: bannerSchema.parse(req.body) })));
router.delete('/admin/banners/:id', async (req, res) => { await db.banner.delete({ where: { id: req.params.id } }); res.status(204).end(); });
router.get('/admin/coupons', async (req, res) => res.json(await db.coupon.findMany({ orderBy: { createdAt: 'desc' } })));
router.post('/admin/coupons', async (req, res) => {
  const data = couponSchema.parse(req.body);
  res.status(201).json(await db.coupon.create({ data: { ...data, expiresAt: data.expiresAt ? new Date(data.expiresAt) : null } }));
});
router.put('/admin/coupons/:id', async (req, res) => {
  const data = couponSchema.parse(req.body);
  res.json(await db.coupon.update({ where: { id: req.params.id }, data: { ...data, expiresAt: data.expiresAt ? new Date(data.expiresAt) : null } }));
});
router.delete('/admin/coupons/:id', async (req, res) => { await db.coupon.delete({ where: { id: req.params.id } }); res.status(204).end(); });
router.get('/admin/vendors', async (req, res) => res.json((await db.vendor.findMany({ where: { deleted: false }, include: { limits: true, verificationChecks: LAST_CHECKS }, orderBy: { createdAt: 'desc' } })).map(safeVendor)));
router.post('/admin/vendors', async (req, res) => {
  const data = vendorCreateSchema.parse(req.body);
  const vendor = await db.vendor.create({ data: {
    name: data.name, username: data.username, passwordHash: await bcrypt.hash(data.password, 12),
    email: data.email, phone: data.phone, aadharNumber: data.aadharNumber, panNumber: data.panNumber, gstNumber: data.gstNumber,
    gstVerified: data.gstVerified ?? false, aadharVerified: data.aadharVerified ?? false,
    limits: { create: data.limits },
  }, include: { limits: true } });
  res.status(201).json(safeVendor(vendor));
});
router.patch('/admin/vendors/:id', async (req, res) => {
  const data = vendorUpdateSchema.parse(req.body);
  res.json(safeVendor(await db.vendor.update({ where: { id: req.params.id }, data: {
    name: data.name, enabled: data.enabled, email: data.email, phone: data.phone, aadharNumber: data.aadharNumber, panNumber: data.panNumber, gstNumber: data.gstNumber,
    gstVerified: data.gstVerified, aadharVerified: data.aadharVerified,
    sessionVersion: { increment: 1 }, ...(data.limits ? { limits: { update: data.limits } } : {}),
  }, include: { limits: true } })));
});
router.post('/admin/vendors/:id/reset-password', async (req, res) => {
  // The admin sets the new password themselves -- nothing is auto-generated
  // or returned, since only the bcrypt hash is ever persisted.
  const { password } = vendorPasswordSchema.parse(req.body);
  await db.vendor.update({ where: { id: req.params.id }, data: { passwordHash: await bcrypt.hash(password, 12), sessionVersion: { increment: 1 } } });
  res.status(204).end();
});
router.delete('/admin/vendors/:id', async (req, res) => { await db.vendor.update({ where: { id: req.params.id }, data: { deleted: true, enabled: false, sessionVersion: { increment: 1 } } }); res.status(204).end(); });
router.get('/admin/vendors/:id/messages', async (req, res) => res.json(await db.vendorMessage.findMany({ where: { vendorId: req.params.id }, orderBy: { createdAt: 'asc' } })));
router.post('/admin/vendors/:id/messages', async (req, res) => {
  const { body, attachments } = vendorMessageSchema.parse(req.body);
  res.status(201).json(await db.vendorMessage.create({ data: { vendorId: req.params.id, sender: 'ADMIN', body, attachments } }));
});
router.post('/admin/attachments', multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } }).single('file'), async (req, res) => res.status(201).json(await uploadAttachment(req.file)));
router.patch('/admin/orders/:id/status', async (req, res) => {
  const { status } = z.object({ status: z.enum(['PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY']) }).parse(req.body);
  res.json(await changeStatus(req.params.id, status));
});
router.post('/admin/orders/:id/cancel', async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(1).max(300) }).parse(req.body);
  const order = await cancelOrder(req.actor, req.params.id, reason);
  await notify('PACKING', 'ORDER_CANCELLED', 'Do not pack this order', `Order #${order.id.slice(0, 10).toUpperCase()} was cancelled by the admin: ${reason}`, order.id);
  res.json(order);
});
router.post('/admin/orders/:id/deliver', loginLimiter, async (req, res) => {
  const { otp } = z.object({ otp: z.string().regex(/^\d{6}$/) }).parse(req.body);
  res.json(await deliver(req.params.id, otp));
});
// Who's delivering an order and when it's expected -- set by the admin,
// shown to the customer on their order tracking. Either can be cleared.
router.patch('/admin/orders/:id/delivery', async (req, res) => {
  const { deliveryPartner, expectedDeliveryAt } = z.object({
    deliveryPartner: z.string().trim().max(120).nullable().optional(),
    expectedDeliveryAt: z.string().datetime().nullable().optional(),
  }).parse(req.body);
  const data = {};
  if (deliveryPartner !== undefined) data.deliveryPartner = deliveryPartner || null;
  if (expectedDeliveryAt !== undefined) data.expectedDeliveryAt = expectedDeliveryAt ? new Date(expectedDeliveryAt) : null;
  const order = await db.order.update({ where: { id: req.params.id }, data, include: orderInclude });
  res.json(publicOrder(order));
});
// When a seller is late, the admin can tick their line off for them so the
// order isn't stuck waiting.
router.post('/admin/order-items/:itemId/pack', async (req, res) => {
  const item = await db.orderItem.findUnique({ where: { id: req.params.itemId }, include: { order: { select: { status: true } } } });
  requireThat(item, 404, 'Order item not found');
  requireThat(item.order.status === 'PLACED', 400, 'This order is not waiting to be packed');
  requireThat(!item.packedAt, 409, 'Already marked packed');
  res.json(await db.orderItem.update({ where: { id: item.id }, data: { packedAt: new Date() } }));
});
// Sellers the admin has approved: their logins are handed out here, so
// they are enabled, disabled and reset here too.
// --- "Verify from portal" ------------------------------------------------
// The gstVerified / aadharVerified tick-boxes are untouched by any of this and
// still save through the ordinary PATCH: an admin with the paperwork in front
// of them does not need a portal. These routes are the other half the client
// asked for -- a button pressed when the admin wants the real portal asked,
// with the answer kept.
//
// Admin-only comes from `router.use('/admin', admin)` above. That is not
// incidental: a GST lookup costs money per call and its answer is a judgement
// about a seller, so the sales and support desks do not get it.
const DEFINITE_NO = ['MISMATCH', 'INACTIVE', 'NOT_FOUND'];
// Written once for sellers and for wholesale partners, because the only real
// differences are which table the row is in and which names NTSA has on file
// for the portal's answer to be compared against.
async function portalCheck({ kind, model, link, row, namesOnFile, actorName }) {
  const number = kind === 'GST' ? row.gstNumber : row.aadharNumber;
  const label = kind === 'GST' ? 'GST' : 'Aadhaar';
  requireThat(number, 400, `There is no ${label} number on file to check. Add it first, then verify.`);
  // A paid lookup is not spent on a number that cannot be real, and "the
  // number on file is malformed" is a more useful answer than the portal's.
  if (kind === 'GST') requireThat(gstNumberSchema.safeParse(number).success, 400, 'The GST number on file is not a valid 15-character GSTIN. Correct it before checking the portal.');
  const result = kind === 'GST' ? await verifyGstin(number, namesOnFile) : await verifyAadhaar();
  const check = await db.verificationCheck.create({ data: {
    kind: verificationKindSchema.parse(kind), ...link,
    outcome: result.outcome,
    provider: result.provider,
    // Only a GST number is recorded. It is public business information,
    // whereas copying an Aadhaar number into a second table would spread
    // exactly the data NTSA should be holding less of.
    subject: kind === 'GST' ? number : null,
    legalName: result.legalName ?? null,
    tradeName: result.tradeName ?? null,
    registrationStatus: result.registrationStatus ?? null,
    address: result.address ?? null,
    nameOnFile: namesOnFile.filter(Boolean).join(' / ') || null,
    nameMatch: result.nameMatch ?? null,
    message: result.message ?? null,
    checkedByName: actorName || null,
  } });
  // The portal is the authority on a GSTIN, so its answer moves the tick: up
  // on a confirmed match, and back down on a definite no. A green tick sitting
  // beside "registered to a different name" is the single thing this feature
  // exists to prevent.
  //
  // An UNAVAILABLE or ERROR check moves nothing. No portal answered, so the
  // admin's own tick is still the only thing NTSA knows -- and a check that
  // did not happen must never read as one that did.
  let verified = kind === 'GST' ? row.gstVerified : row.aadharVerified;
  if (kind === 'GST') {
    if (isVerifiedOutcome(result.outcome)) verified = true;
    else if (DEFINITE_NO.includes(result.outcome)) verified = false;
    if (verified !== row.gstVerified) await model.update({ where: { id: row.id }, data: { gstVerified: verified } });
  }
  // A mismatch is the fraud signal, so it is pushed at the admin rather than
  // left sitting for whoever next happens to open this row.
  if (DEFINITE_NO.includes(result.outcome)) {
    const said = result.outcome === 'MISMATCH' ? `registered to "${check.legalName || check.tradeName || 'another name'}"`
      : result.outcome === 'INACTIVE' ? `as ${check.registrationStatus || 'not active'}`
      : 'unknown to the portal';
    await notify('ADMIN', 'VERIFICATION_FAILED', `${label} check failed`, `${label} ${number} for ${row.shopName || row.name} came back ${said}.`, row.id);
  }
  return { check, verified, providerConfigured: kind === 'GST' ? gstProviderConfigured() : aadhaarProviderConfigured() };
}
// Two routes per subject rather than one with a `:kind` parameter, so the URL
// says what it does and a future Aadhaar path can diverge freely.
const verifyRoutes = (path, load) => {
  for (const [suffix, kind] of [['verify-gst', 'GST'], ['verify-aadhaar', 'AADHAAR']]) {
    router.post(`${path}/:id/${suffix}`, async (req, res) => {
      const { model, row, namesOnFile, link } = await load(req.params.id);
      requireThat(row, 404, 'Not found');
      res.json(await portalCheck({ kind, model, link, row, namesOnFile, actorName: req.actor.account.name }));
    });
  }
};
verifyRoutes('/admin/sellers', async id => {
  const row = await db.seller.findFirst({ where: { id, deleted: false } });
  // A shop is often registered under its owner's personal name, so either one
  // matching is a legitimate match (see nameMatch in lib/verification.js).
  return { model: db.seller, row, link: { sellerId: id }, namesOnFile: [row?.shopName, row?.ownerName] };
});
verifyRoutes('/admin/vendors', async id => {
  const row = await db.vendor.findFirst({ where: { id, deleted: false } });
  return { model: db.vendor, row, link: { vendorId: id }, namesOnFile: [row?.name] };
});
// Whether the buttons can do anything at all, so the panel can say "no
// provider is configured" before the admin presses one instead of after.
router.get('/admin/verification/providers', async (req, res) => res.json({ gst: gstProviderConfigured(), aadhaar: aadhaarProviderConfigured() }));
router.get('/admin/sellers', async (req, res) => {
  const sellers = await db.seller.findMany({
    where: { deleted: false },
    include: { _count: { select: { products: { where: { active: true } }, items: true } }, application: { select: { address: true } }, verificationChecks: LAST_CHECKS },
    orderBy: { createdAt: 'desc' },
  });
  res.json(sellers.map(({ passwordHash, sessionVersion, ...safe }) => safe));
});
router.patch('/admin/sellers/:id', async (req, res) => {
  const data = sellerUpdateSchema.parse(req.body);
  if (data.panNumber || data.gstNumber) {
    const current = await db.seller.findUnique({ where: { id: req.params.id }, select: { panNumber: true, gstNumber: true } });
    requireThat(current, 404, 'Seller not found');
    const pan = data.panNumber !== undefined ? data.panNumber : current.panNumber, gst = data.gstNumber !== undefined ? data.gstNumber : current.gstNumber;
    requireThat(!pan || !gst || gst.slice(2, 12) === pan, 400, 'The PAN does not match the GST number (its characters 3-12)');
  }
  // Turning a seller off (or changing anything else about their account)
  // ends their current session as well as blocking their next login.
  const seller = await db.seller.update({ where: { id: req.params.id }, data: { ...data, sessionVersion: { increment: 1 } } });
  const { passwordHash, sessionVersion, ...safe } = seller;
  res.json(safe);
});
router.post('/admin/sellers/:id/password', async (req, res) => {
  const { password } = vendorPasswordSchema.parse(req.body);
  await db.seller.update({ where: { id: req.params.id }, data: { passwordHash: await bcrypt.hash(password, 12), sessionVersion: { increment: 1 } } });
  res.status(204).end();
});
// Soft-deleted, same as a vendor: order history keeps pointing at a real
// row, and their products are pulled from sale rather than deleted outright.
router.delete('/admin/sellers/:id', async (req, res) => {
  await db.product.updateMany({ where: { sellerId: req.params.id }, data: { active: false } });
  await db.seller.update({ where: { id: req.params.id }, data: { deleted: true, enabled: false, sessionVersion: { increment: 1 } } });
  res.status(204).end();
});
// Where a seller is signed in. The admin needs this when a seller is locked
// out of their own panel -- no SMS gateway is wired up yet, so clearing the
// devices is the only way back in: the next sign-in is then a first-ever one
// and enrols itself (see /auth/login). Verify who is asking by phone first.
router.get('/admin/sellers/:id/devices', async (req, res) => res.json(await listDevices(req.params.id)));
router.delete('/admin/sellers/:id/devices', async (req, res) => {
  const { count } = await db.sellerDevice.deleteMany({ where: { sellerId: req.params.id } });
  await db.sellerLoginChallenge.deleteMany({ where: { sellerId: req.params.id } });
  // Bumping the session version signs the removed devices out now rather than
  // letting a token already in a browser run for the rest of its 8 hours.
  await db.seller.update({ where: { id: req.params.id }, data: { sessionVersion: { increment: 1 } } });
  res.json({ removed: count });
});
// "View their dashboard": a real seller-role token so the admin's browser
// can open the actual seller panel, signed in as them -- not a copy of the
// page, the same site. Blocked the same way a real login would be if the
// account is frozen or deleted (see auth()'s SELLER check).
router.post('/admin/sellers/:id/impersonate', async (req, res) => {
  const seller = await db.seller.findUnique({ where: { id: req.params.id } });
  requireThat(seller && !seller.deleted, 404, 'Seller not found');
  res.json({ token: tokenFor('SELLER', seller) });
});
// A fine for a late or mishandled order: a row the seller can read (reason
// + date) and the running total on their account, kept in step.
router.post('/admin/sellers/:id/penalty', async (req, res) => {
  const { amountPaise, reason } = z.object({ amountPaise: z.number().int().min(1).max(10000000), reason: z.string().trim().min(1).max(300) }).parse(req.body);
  const seller = await db.seller.findUnique({ where: { id: req.params.id } });
  requireThat(seller && !seller.deleted, 404, 'Seller not found');
  const [, updated] = await db.$transaction([
    db.sellerPenalty.create({ data: { sellerId: req.params.id, amountPaise, reason } }),
    db.seller.update({ where: { id: req.params.id }, data: { penaltyPaise: { increment: amountPaise } } }),
  ]);
  res.json({ penaltyPaise: updated.penaltyPaise });
});
router.get('/admin/sellers/:id/penalties', async (req, res) => res.json(await db.sellerPenalty.findMany({ where: { sellerId: req.params.id }, orderBy: { createdAt: 'desc' } })));
// Reversing a penalty gives the seller that much of the total back.
router.delete('/admin/sellers/:id/penalties/:penaltyId', async (req, res) => {
  const penalty = await db.sellerPenalty.findFirst({ where: { id: req.params.penaltyId, sellerId: req.params.id } });
  requireThat(penalty, 404, 'Penalty not found');
  const [, updated] = await db.$transaction([
    db.sellerPenalty.delete({ where: { id: penalty.id } }),
    db.seller.update({ where: { id: req.params.id }, data: { penaltyPaise: { decrement: penalty.amountPaise } } }),
  ]);
  res.json({ penaltyPaise: updated.penaltyPaise });
});
// The admin signing a shop up directly -- no sales-team application first.
router.post('/admin/sellers', async (req, res) => {
  const { password, ...data } = sellerCreateSchema.parse(req.body);
  const taken = await db.seller.findUnique({ where: { username: data.username } });
  requireThat(!taken, 409, 'That seller ID is already taken');
  const created = await db.seller.create({ data: { ...data, aadharNumber: data.aadharNumber || null, passwordHash: await bcrypt.hash(password, 12) } });
  const { passwordHash, sessionVersion, ...safe } = created;
  res.status(201).json(safe);
});
// ---------- Seller payouts ----------
// What each seller is paid for what they sell, every deduction on the way
// (lib/payout.js), and paying them -- by hand with a bank/UPI reference, or
// through Razorpay Route once it is switched on (services/payments.js).
const payoutItemInclude = { order: { select: { id: true, status: true, createdAt: true, deliveredAt: true, paymentMethod: true, paymentId: true } }, refund: { select: { status: true, kind: true } }, product: { select: { images: true } } };
function payoutLine(item, commissionPercent, now = new Date()) {
  const money = linePayout(item, commissionPercent);
  return {
    id: item.id, orderId: item.orderId, productId: item.productId, name: item.name, size: item.size, color: item.color, grade: item.grade,
    image: item.product?.images?.[0] ?? null, quantity: item.quantity, unitPaise: item.unitPaise,
    placedAt: item.order.createdAt, deliveredAt: item.order.deliveredAt, orderStatus: item.order.status, paymentMethod: item.order.paymentMethod,
    returnUntil: item.refundEligible ? item.refundExpiresAt : null,
    state: payoutState(item, item.order, now), terms: item.payout?.terms ?? null, legacy: !item.payout,
    grossPaise: money.grossPaise, gstPaise: money.gstPaise, commissionPaise: money.commissionPaise, commissionGstPaise: money.commissionGstPaise,
    deliveryPaise: money.deliveryPaise, fixedFeePaise: money.fixedFeePaise, tcsPaise: money.tcsPaise, tdsPaise: money.tdsPaise,
    deductionsPaise: money.deductionsPaise, payoutPaise: money.payoutPaise,
    paidOutAt: item.paidOutAt, paidOutRef: item.paidOutRef, paidOutVia: item.paidOutVia,
  };
}
function payoutTotals(lines) {
  const totals = { DUE: 0, PAID: 0, ON_THE_WAY: 0, RETURN_WINDOW: 0, RETURN_OPEN: 0, dueLines: 0 };
  for (const l of lines) if (l.state in totals) totals[l.state] += l.payoutPaise;
  totals.dueLines = lines.filter(l => l.state === 'DUE').length;
  return totals;
}
// What one piece of a product pays the seller at its listed price.
function productPayout(product, store, seller) {
  const { terms, source } = resolveTerms(store, seller, product.payoutTerms);
  return { id: product.id, name: product.name, images: product.images, active: product.active, pricePaise: product.pricePaise, mrpPaise: product.mrpPaise,
    hasVariantPrices: !!(product.sizePrices && Object.keys(product.sizePrices).length) || !!(product.colorExtraPaise && Object.keys(product.colorExtraPaise).length),
    overrides: product.payoutTerms || null, terms, source, perPiece: breakdown(product.pricePaise, 1, terms) };
}
const sellerPayoutFields = { id: true, shopName: true, ownerName: true, phone: true, email: true, enabled: true, gstNumber: true, commissionPercent: true, penaltyPaise: true, payoutTerms: true, bankHolder: true, bankAccount: true, bankIfsc: true, upiId: true, razorpayAccountId: true, razorpayStatus: true, razorpayProductId: true };
async function storeTerms() { return (await db.settings.findUnique({ where: { id: 'singleton' }, select: { payoutTerms: true } }))?.payoutTerms ?? null; }
async function sellerPayoutView(sellerId) {
  const [seller, store] = await Promise.all([db.seller.findFirst({ where: { id: sellerId, deleted: false }, select: sellerPayoutFields }), storeTerms()]);
  requireThat(seller, 404, 'Seller not found');
  const [products, items] = await Promise.all([
    db.product.findMany({ where: { sellerId }, orderBy: [{ active: 'desc' }, { createdAt: 'desc' }], select: { id: true, name: true, images: true, active: true, pricePaise: true, mrpPaise: true, sizePrices: true, colorExtraPaise: true, payoutTerms: true } }),
    db.orderItem.findMany({ where: { sellerId }, include: payoutItemInclude, orderBy: { id: 'desc' }, take: 500 }),
  ]);
  const now = new Date();
  const lines = items.map(i => payoutLine(i, seller.commissionPercent, now));
  return { seller, store: { terms: store, resolved: resolveTerms(store, null, null).terms }, sellerTerms: resolveTerms(store, seller, null), products: products.map(p => productPayout(p, store, seller)), lines, totals: payoutTotals(lines), routeEnabled: routeConfigured() };
}
router.get('/admin/payouts', async (req, res) => {
  const [sellers, store, items] = await Promise.all([
    db.seller.findMany({ where: { deleted: false }, select: { ...sellerPayoutFields, _count: { select: { products: { where: { active: true } } } } }, orderBy: { shopName: 'asc' } }),
    storeTerms(),
    db.orderItem.findMany({ where: { sellerId: { not: null } }, include: { order: payoutItemInclude.order, refund: payoutItemInclude.refund } }),
  ]);
  const now = new Date();
  res.json({
    defaults: DEFAULT_TERMS, store, resolved: resolveTerms(store, null, null).terms, routeEnabled: routeConfigured(),
    sellers: sellers.map(({ _count, bankAccount, ...s }) => {
      const lines = items.filter(i => i.sellerId === s.id).map(i => payoutLine(i, s.commissionPercent, now));
      return { ...s, products: _count.products, hasBank: !!((bankAccount && s.bankIfsc) || s.upiId), totals: payoutTotals(lines) };
    }),
  });
});
router.put('/admin/payouts/terms', async (req, res) => {
  const terms = payoutTermsSchema.parse(req.body);
  const saved = await db.settings.upsert({ where: { id: 'singleton' }, update: { payoutTerms: terms }, create: { id: 'singleton', payoutTerms: terms } });
  res.json(saved.payoutTerms);
});
router.get('/admin/payouts/sellers/:id', async (req, res) => res.json(await sellerPayoutView(req.params.id)));
router.patch('/admin/payouts/sellers/:id', async (req, res) => {
  const data = sellerPayoutSchema.parse(req.body);
  const seller = await db.seller.findFirst({ where: { id: req.params.id, deleted: false } });
  requireThat(seller, 404, 'Seller not found');
  // An empty set of overrides is the same as none: use the store's defaults.
  if (data.payoutTerms !== undefined) data.payoutTerms = data.payoutTerms && Object.keys(data.payoutTerms).length ? data.payoutTerms : Prisma.DbNull;
  await db.seller.update({ where: { id: seller.id }, data });
  res.json(await sellerPayoutView(seller.id));
});
// One product's own charges; an empty body (or null) goes back to the seller's.
router.put('/admin/payouts/products/:id', async (req, res) => {
  const terms = productPayoutTermsSchema.nullable().parse(req.body?.terms ?? null);
  const product = await db.product.findUnique({ where: { id: req.params.id }, select: { id: true, sellerId: true } });
  requireThat(product?.sellerId, 404, 'Seller product not found');
  await db.product.update({ where: { id: product.id }, data: { payoutTerms: terms && Object.keys(terms).length ? terms : Prisma.DbNull } });
  res.json(await sellerPayoutView(product.sellerId));
});
// The lines the admin picked that are actually payable right now.
async function dueLines(sellerId, itemIds) {
  const seller = await db.seller.findFirst({ where: { id: sellerId, deleted: false }, select: sellerPayoutFields });
  requireThat(seller, 404, 'Seller not found');
  const items = await db.orderItem.findMany({ where: { id: { in: itemIds }, sellerId }, include: payoutItemInclude });
  const due = items.filter(i => payoutState(i, i.order) === 'DUE');
  requireThat(due.length, 400, 'None of these are due for payment yet');
  return { seller, due };
}
// Paid outside NTSA (bank transfer / UPI): record the reference against each line.
router.post('/admin/payouts/sellers/:id/mark-paid', async (req, res) => {
  const { itemIds, reference } = payoutMarkSchema.parse(req.body);
  requireThat(reference, 400, 'Enter the bank/UPI reference (UTR) of the payment');
  const { due } = await dueLines(req.params.id, itemIds);
  // paidOutAt: null in the filter so two admins can't both pay the same line.
  const { count } = await db.orderItem.updateMany({ where: { id: { in: due.map(i => i.id) }, paidOutAt: null }, data: { paidOutAt: new Date(), paidOutRef: reference, paidOutVia: 'MANUAL' } });
  await notify(`SELLER:${req.params.id}`, 'PAYOUT_SENT', 'NTSA paid you', `${count} order line(s) were paid. Reference: ${reference}.`, null);
  res.json({ paid: count, view: await sellerPayoutView(req.params.id) });
});
// Paid through Razorpay Route: one transfer per line, so an online order is
// split straight off its own payment.
router.post('/admin/payouts/sellers/:id/razorpay', async (req, res) => {
  const { itemIds } = payoutMarkSchema.parse(req.body);
  requireThat(routeConfigured(), 503, 'Razorpay Route is not switched on yet. Pay by bank/UPI and record the reference instead');
  const { seller, due } = await dueLines(req.params.id, itemIds);
  requireThat(seller.razorpayAccountId, 400, "Add this seller's Razorpay linked account ID first");
  const now = new Date();
  const results = [];
  for (const item of due) {
    const amountPaise = linePayout(item, seller.commissionPercent).payoutPaise;
    if (amountPaise <= 0) { results.push({ id: item.id, ok: false, error: 'Nothing to pay on this line' }); continue; }
    // Claim the line before calling Razorpay so a double click can't pay twice.
    const claimed = await db.orderItem.updateMany({ where: { id: item.id, paidOutAt: null }, data: { paidOutAt: now, paidOutVia: 'RAZORPAY', paidOutRef: 'processing' } });
    if (!claimed.count) continue;
    try {
      const transferId = await transferToSeller({ account: seller.razorpayAccountId, amountPaise, paymentId: item.order.paymentMethod === 'RAZORPAY' ? item.order.paymentId : null, notes: { orderId: item.orderId, orderItemId: item.id, seller: seller.shopName } });
      await db.orderItem.update({ where: { id: item.id }, data: { paidOutRef: transferId || 'transfer' } });
      results.push({ id: item.id, ok: true, transferId });
    } catch (e) {
      await db.orderItem.update({ where: { id: item.id }, data: { paidOutAt: null, paidOutVia: null, paidOutRef: null } });
      results.push({ id: item.id, ok: false, error: e?.error?.description || e.message || 'Transfer failed' });
    }
  }
  const paid = results.filter(r => r.ok).length;
  if (paid) await notify(`SELLER:${seller.id}`, 'PAYOUT_SENT', 'NTSA paid you', `${paid} order line(s) were paid to your Razorpay account.`, null);
  res.json({ paid, failed: results.filter(r => !r.ok), view: await sellerPayoutView(seller.id) });
});
// "Connect to Razorpay": opens the seller's Route linked account from the
// details they were added with, so nothing has to be typed into the Razorpay
// dashboard. Safe to press again -- it carries on from the last step done.
router.post('/admin/payouts/sellers/:id/razorpay-connect', async (req, res) => {
  const seller = await db.seller.findFirst({ where: { id: req.params.id, deleted: false } });
  requireThat(seller, 404, 'Seller not found');
  const save = data => db.seller.update({ where: { id: seller.id }, data });
  const result = await openLinkedAccount(seller, save);
  res.json({ ...result, view: await sellerPayoutView(seller.id) });
});
// Re-reads where Razorpay's review of the linked account has got to.
router.post('/admin/payouts/sellers/:id/razorpay-refresh', async (req, res) => {
  const seller = await db.seller.findFirst({ where: { id: req.params.id, deleted: false } });
  requireThat(seller, 404, 'Seller not found');
  const result = await refreshLinkedAccount(seller, data => db.seller.update({ where: { id: seller.id }, data }));
  res.json({ ...result, view: await sellerPayoutView(seller.id) });
});
// Undo a manual "paid" entered by mistake. Razorpay transfers can't be undone here.
router.post('/admin/payouts/items/:id/unpay', async (req, res) => {
  const item = await db.orderItem.findUnique({ where: { id: req.params.id } });
  requireThat(item?.sellerId && item.paidOutAt, 404, 'Paid line not found');
  requireThat(item.paidOutVia === 'MANUAL', 400, 'A Razorpay transfer has to be reversed from the Razorpay dashboard');
  await db.orderItem.update({ where: { id: item.id }, data: { paidOutAt: null, paidOutRef: null, paidOutVia: null } });
  res.json(await sellerPayoutView(item.sellerId));
});
router.get('/admin/refunds', async (req, res) => res.json(await db.refund.findMany({ include: { orderItem: { include: { order: true } } }, orderBy: { createdAt: 'desc' }, take: 200 })));
router.patch('/admin/refunds/:id', async (req, res) => {
  const { status, pickupAt } = z.object({
    status: z.enum(['APPROVED', 'REJECTED', 'PICKUP_SCHEDULED', 'PICKED_UP', 'COMPLETED']),
    pickupAt: z.coerce.date().optional(),
  }).parse(req.body);
  res.json(await reviewRefund(req.params.id, status, pickupAt));
});
// Records a bank/UPI refund payout (and finishes the return). The admin passes
// the UTR of the transfer they made by hand; once a payout gateway is wired the
// transfer happens automatically and its own reference is used instead.
router.post('/admin/refunds/:id/payout', async (req, res) => {
  const { payoutRef } = z.object({ payoutRef: z.string().trim().min(2).max(60).optional() }).parse(req.body);
  res.json(await payoutRefund(req.params.id, payoutRef));
});

// ---- The seller panel (its own site; see Frontend/seller) ----
// A shop that sells through NTSA. It only ever sees its own stock and the
// order lines that belong to it -- never another seller's, and never the
// wholesale side.
const seller = roles('SELLER');
const sellerProductData = async (body, sellerId) => ({ ...await productData(body), sellerId });
// The brand names only, so the product form can warn the seller before they
// save that the listing will go up as refurbished.
router.get('/seller/refurbished-brands', seller, async (req, res) => res.json(await refurbishedBrandNames()));
// All of this seller's products, hidden ones included, so they can show them
// again from their own list.
router.get('/seller/products', seller, async (req, res) => res.json(await db.product.findMany({
  where: { sellerId: req.actor.id }, include: { category: true }, orderBy: { createdAt: 'desc' },
})));
// The seller takes their own product off the shop, or puts it back.
router.post('/seller/products/:id/visibility', seller, async (req, res) => {
  const { active } = z.object({ active: z.boolean() }).parse(req.body);
  const changed = await db.product.updateMany({ where: { id: req.params.id, sellerId: req.actor.id }, data: { active } });
  requireThat(changed.count === 1, 404, 'Product not found');
  res.json(await db.product.findUnique({ where: { id: req.params.id }, include: { category: true } }));
});
router.post('/seller/products', seller, async (req, res) => res.status(201).json(await db.product.create({ data: await sellerProductData(req.body, req.actor.id) })));
router.put('/seller/products/:id', seller, async (req, res) => {
  // updateMany scopes the write to this seller, so guessing another shop's
  // product id changes nothing.
  const changed = await db.product.updateMany({ where: { id: req.params.id, sellerId: req.actor.id }, data: await sellerProductData(req.body, req.actor.id) });
  requireThat(changed.count === 1, 404, 'Product not found');
  res.json(await db.product.findUnique({ where: { id: req.params.id }, include: { category: true } }));
});
router.delete('/seller/products/:id', seller, async (req, res) => {
  const changed = await db.product.updateMany({ where: { id: req.params.id, sellerId: req.actor.id }, data: { active: false } });
  requireThat(changed.count === 1, 404, 'Product not found');
  res.status(204).end();
});
// A seller can copy one of their own listings; the copy stays hidden and in
// their shop, never jumping placement (that's the admin's to set).
router.post('/seller/products/:id/duplicate', seller, async (req, res) => {
  const src = await db.product.findFirst({ where: { id: req.params.id, sellerId: req.actor.id } });
  requireThat(src, 404, 'Product not found');
  const { id, createdAt, categoryId, sellerId, ...p } = src;
  res.status(201).json(await db.product.create({ data: { ...p, name: `${p.name} (copy)`, active: false, featuredRank: 0, category: { connect: { id: categoryId } }, seller: { connect: { id: req.actor.id } } } }));
});
// The seller's sales: one row per order line of theirs, with just enough of
// the order to fulfil it. Another seller's lines in the same order are not
// included, and neither is the buyer's full address until it is theirs to
// pack -- the packing team handles delivery.
// Buyer name comes straight off the order's own address snapshot -- a
// seller's products are retail-only (never wholesale), so that's always a
// customer's name, never a vendor's. The full address/phone still isn't
// here: NTSA packs and delivers for sellers, so that's the packing team's
// business, not the seller's.
// A seller's own alerts: delivered, delivery failed, being returned, or the
// customer reported a problem with their item.
// The seller's own list of signed-in devices, and a way to throw one off.
router.get('/seller/devices', seller, async (req, res) => res.json(await listDevices(req.actor.id)));
router.delete('/seller/devices/:id', seller, async (req, res) => {
  const { count } = await db.sellerDevice.deleteMany({ where: { id: req.params.id, sellerId: req.actor.id } });
  requireThat(count, 404, 'Device not found');
  // A removed laptop must stop working immediately, and the session version is
  // per account, not per device -- so every signed-in device is logged out and
  // the ones the seller kept simply sign in again (they stay enrolled, so no
  // OTP). Said plainly on the button in the panel.
  await db.seller.update({ where: { id: req.actor.id }, data: { sessionVersion: { increment: 1 } } });
  res.status(204).end();
});
router.get('/seller/notifications', seller, async (req, res) => res.json(await db.notification.findMany({ where: { audience: `SELLER:${req.actor.id}` }, orderBy: { createdAt: 'desc' }, take: 100 })));
router.post('/seller/notifications/read', seller, async (req, res) => {
  await db.notification.updateMany({ where: { audience: `SELLER:${req.actor.id}`, readAt: null }, data: { readAt: new Date() } });
  res.status(204).end();
});
router.get('/seller/orders', seller, async (req, res) => {
  const commissionPercent = req.actor.account.commissionPercent;
  const items = await db.orderItem.findMany({
    where: { sellerId: req.actor.id },
    include: { order: { select: { id: true, status: true, createdAt: true, paymentMethod: true, vendorId: true, address: true, deliveryPartner: true, expectedDeliveryAt: true, deliveredAt: true, courierName: true, trackingNumber: true, trackingUrl: true, ...courierPartnerJoin,
      events: { select: { id: true, status: true, title: true, location: true, occurredAt: true }, orderBy: { occurredAt: 'asc' } },
      tickets: { where: { status: 'OPEN', kind: { not: 'GENERAL' } }, select: { id: true, kind: true } } } }, product: { select: { images: true } }, refund: { select: { status: true, kind: true } } },
    orderBy: { id: 'desc' }, take: 200,
  });
  res.json(items.map(({ order, product, payout, sellerPayoutPaise, ...item }) => {
    const money = linePayout({ ...item, payout }, commissionPercent);
    const grossPaise = money.grossPaise, commissionPaise = money.commissionPaise;
    return { ...item, image: product.images[0] ?? null, orderId: order.id, status: order.status, placedAt: order.createdAt,
      // NTSA's courier delivers, the shop only packs: it gets the area, not the
      // customer's phone or street.
      buyerName: order.address?.name || null, buyer: order.vendorId ? 'Wholesale' : 'Customer',
      address: order.address ? { city: order.address.city, state: order.address.state, postalCode: order.address.postalCode } : null,
      deliveryPartner: order.deliveryPartner || null, expectedDeliveryAt: order.expectedDeliveryAt || null, deliveredAt: order.deliveredAt || null,
      courierName: order.courierName || null, trackingNumber: order.trackingNumber || null, trackingUrl: trackingLinkFor(order),
      events: order.events, openIssues: order.tickets,
      grossPaise, commissionPercent: payout?.terms?.commissionPercent ?? commissionPercent, commissionPaise, netPaise: money.payoutPaise,
      deductions: { gstPaise: money.gstPaise, commissionGstPaise: money.commissionGstPaise, deliveryPaise: money.deliveryPaise, fixedFeePaise: money.fixedFeePaise, tcsPaise: money.tcsPaise, tdsPaise: money.tdsPaise },
      payoutState: payoutState({ ...item }, order), paidOutAt: item.paidOutAt, paidOutRef: item.paidOutRef };
  }));
});
// Packing one of the seller's own lines. NTSA still delivers everything --
// this only means "my part is ready", same as the packing team ticking off
// its own lines; the order moves to PACKED once every line is.
router.post('/seller/orders/:itemId/pack', seller, async (req, res) => {
  const item = await db.orderItem.findUnique({ where: { id: req.params.itemId }, include: { order: { select: { status: true } } } });
  requireThat(item && item.sellerId === req.actor.id, 404, 'Order item not found');
  requireThat(item.order.status === 'PLACED', 400, 'This order is not ready to pack, or has already moved past packing');
  requireThat(!item.packedAt, 409, 'Already marked packed');
  const { order, ...updated } = await db.orderItem.update({ where: { id: item.id }, data: { packedAt: new Date() } });
  res.json(updated);
});
// A seller can only cancel an order that is entirely their own -- see
// cancelOrder() for why a mixed cart isn't theirs to call off.
router.post('/seller/orders/:id/cancel', seller, async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(1).max(300) }).parse(req.body);
  const order = await cancelOrder(req.actor, req.params.id, reason);
  const short = `#${order.id.slice(0, 10).toUpperCase()}`;
  await Promise.all([
    notify('ADMIN', 'ORDER_CANCELLED', 'Order cancelled', `${req.actor.account.shopName} cancelled order ${short}: ${reason}. Stock has been put back.`, order.id),
    notify('PACKING', 'ORDER_CANCELLED', 'Do not pack this order', `Order ${short} was cancelled by the seller: ${reason}`, order.id),
  ]);
  res.json(order);
});
// Returns on this shop's own items: what came back, why the customer sent it
// back, what it's worth, and whether NTSA has decided yet. Read-only -- a
// refund is the admin's call to approve or reject, never the seller's.
// Scoped through the order line's own `sellerId`, exactly the way
// `/seller/orders` is, so another shop's line in the same order is never
// reachable from here. No photos ride along: nothing in the return request
// collects any yet (see `POST /orders/:id/refunds`).
router.get('/seller/refunds', seller, async (req, res) => {
  const refunds = await db.refund.findMany({
    where: { orderItem: { sellerId: req.actor.id } },
    include: { orderItem: { include: {
      order: { select: { id: true, status: true, createdAt: true, deliveredAt: true, address: true, vendorId: true } },
      product: { select: { images: true } },
    } } },
    orderBy: { createdAt: 'desc' }, take: 200,
  });
  // One flat row per return, shaped like the orders list so the panel reads
  // them the same way. The buyer's name comes off the order's own address
  // snapshot; the rest of the address stays out, because NTSA collects the
  // parcel, not the seller.
  res.json(refunds.map(({ orderItem: item, ...refund }) => ({
    id: refund.id, status: refund.status, reason: refund.reason,
    requestedAt: refund.createdAt, reviewedAt: refund.reviewedAt,
    orderItemId: item.id, orderId: item.orderId, orderStatus: item.order.status,
    name: item.name, size: item.size, color: item.color, grade: item.grade, quantity: item.quantity,
    image: item.product.images[0] ?? null,
    amountPaise: item.unitPaise * item.quantity,
    buyerName: item.order.address?.name || null, buyer: item.order.vendorId ? 'Wholesale' : 'Customer',
    placedAt: item.order.createdAt, deliveredAt: item.order.deliveredAt,
  })));
});
// What the shop has earned: cancelled orders don't count, and money is only
// counted as earned once the order is delivered. `earnedPaise` is net, after
// NTSA's commission -- `commissionPaise` is the other half of that split.
async function sellerSummaryFor(sellerId, commissionPercent, penaltyPaise = 0) {
  const items = await db.orderItem.findMany({ where: { sellerId }, include: { order: { select: { status: true, cancelledBy: true } }, refund: { select: { status: true, kind: true } } } });
  const live = items.filter(i => i.order.status !== 'CANCELLED');
  const value = rows => rows.reduce((sum, i) => sum + i.unitPaise * i.quantity, 0);
  const delivered = live.filter(i => i.order.status === 'DELIVERED');
  // A returned line's money went back to the customer, so it is not the
  // shop's to earn and NTSA takes no commission on it.
  const settled = delivered.filter(i => !moneyReturned(i));
  const deliveredGrossPaise = value(settled);
  const sum = key => settled.reduce((t, i) => t + linePayout(i, commissionPercent)[key], 0);
  const commissionPaise = sum('commissionPaise');
  const gstPaise = sum('gstPaise');
  const chargesPaise = sum('commissionGstPaise') + sum('deliveryPaise') + sum('fixedFeePaise') + sum('tcsPaise') + sum('tdsPaise');
  const payoutPaise = sum('payoutPaise');
  const paidOutPaise = settled.filter(i => i.paidOutAt).reduce((t, i) => t + linePayout(i, commissionPercent).payoutPaise, 0);
  // Performance signals, the same ones a real marketplace grades a seller on.
  const totalOrders = new Set(items.map(i => i.orderId)).size;
  const sellerCancelledOrders = new Set(items.filter(i => i.order.status === 'CANCELLED' && i.order.cancelledBy === 'SELLER').map(i => i.orderId)).size;
  const refundedItems = items.filter(i => i.refund).length;
  const ratingAgg = await db.review.aggregate({ where: { product: { sellerId } }, _avg: { rating: true }, _count: true });
  return {
    products: await db.product.count({ where: { sellerId, active: true } }),
    outOfStock: await db.product.count({ where: { sellerId, active: true, stock: 0 } }),
    orders: new Set(live.map(i => i.orderId)).size,
    piecesSold: live.reduce((sum, i) => sum + i.quantity, 0),
    salesPaise: value(live),
    commissionPercent,
    commissionPaise,
    // The settlement: what's actually payable, step by step.
    deliveredGrossPaise,
    gstPaise, chargesPaise, paidOutPaise,
    earnedPaise: payoutPaise - penaltyPaise,
    penaltyPaise,
    returnedPaise: value(delivered.filter(moneyReturned)),
    awaitingPaise: value(live.filter(i => i.order.status !== 'DELIVERED')),
    cancelledPaise: value(items.filter(i => i.order.status === 'CANCELLED')),
    // Performance: rates as whole-number percentages, plus the shop's rating.
    deliveredOrders: new Set(delivered.map(i => i.orderId)).size,
    cancelRate: totalOrders ? Math.round(sellerCancelledOrders / totalOrders * 100) : 0,
    refundRate: delivered.length ? Math.round(refundedItems / delivered.length * 100) : 0,
    avgRating: ratingAgg._avg.rating,
    ratingCount: ratingAgg._count,
  };
}
// What each of this shop's products pays out per piece, and where every
// order line's money stands. Read-only: the admin sets the charges.
// The people who bought from this shop, counted on this shop's lines only.
router.get('/seller/buyers', seller, async (req, res) => res.json(await sellerBuyerList(req.actor.id)));
router.get('/seller/buyers/:id', seller, async (req, res) => {
  const profile = await sellerBuyerProfile(req.actor.id, req.params.id);
  requireThat(profile, 404, 'Buyer not found');
  res.json(profile);
});
router.get('/seller/payouts', seller, async (req, res) => {
  const { seller: account, sellerTerms, products, lines, totals, routeEnabled } = await sellerPayoutView(req.actor.id);
  res.json({ sellerTerms, products: products.map(({ overrides, ...p }) => p), lines, totals, routeEnabled,
    penaltyPaise: account.penaltyPaise,
    payTo: { bankHolder: account.bankHolder, bankAccount: account.bankAccount ? '••••' + account.bankAccount.slice(-4) : null, bankIfsc: account.bankIfsc, upiId: account.upiId, razorpay: !!account.razorpayAccountId } });
});
router.get('/seller/summary', seller, async (req, res) => res.json(await sellerSummaryFor(req.actor.id, req.actor.account.commissionPercent, req.actor.account.penaltyPaise)));
// Going on holiday pushes this shop's delivery promises back by the number of
// days taken, and -- if the seller doesn't come back within 3 days -- drops
// their products off the storefront. Coming back puts everything live again.
// The admin and the support team are told either way.
router.post('/seller/holiday', seller, async (req, res) => {
  const { onHoliday, days } = z.object({ onHoliday: z.boolean(), days: z.number().int().min(1).max(30).optional() }).parse(req.body);
  const updated = await db.seller.update({ where: { id: req.actor.id }, data: onHoliday
    ? { onHoliday: true, holidayStart: new Date(), holidayDays: days ?? 2 }
    : { onHoliday: false, holidayStart: null } });
  const n = updated.holidayDays;
  const title = onHoliday ? 'Seller on holiday' : 'Seller back from holiday';
  const body = onHoliday
    ? `${req.actor.account.shopName} is on holiday for ${n} day${n === 1 ? '' : 's'} — deliveries are quoted ${n} day${n === 1 ? '' : 's'} later, and their products hide if they're not back within 3 days.`
    : `${req.actor.account.shopName} is back and their products are live again.`;
  await notify('ADMIN', 'SELLER_HOLIDAY', title, body, req.actor.id);
  await notify('SUPPORT', 'SELLER_HOLIDAY', title, body, req.actor.id);
  res.json({ onHoliday: updated.onHoliday, holidayStart: updated.holidayStart, holidayDays: updated.holidayDays });
});
// Every penalty the admin has docked this shop, with the reason, so the
// seller knows exactly what each deduction on their earnings was for.
router.get('/seller/penalties', seller, async (req, res) => res.json(await db.sellerPenalty.findMany({ where: { sellerId: req.actor.id }, orderBy: { createdAt: 'desc' } })));
// ---------- Support tickets ----------
const supportMsg = z.object({ body: z.string().trim().min(1).max(2000) });
// A seller raises a help request; the support team is told a new one is in.
router.post('/seller/support', seller, async (req, res) => {
  const { subject, body } = z.object({ subject: z.string().trim().min(1).max(120), body: z.string().trim().min(1).max(2000) }).parse(req.body);
  const ticket = await db.supportTicket.create({ data: { sellerId: req.actor.id, raisedByRole: 'SELLER', subject, messages: [{ sender: 'SELLER', name: req.actor.account.shopName, body, at: new Date().toISOString() }] } });
  await notify('SUPPORT', 'SUPPORT_TICKET', 'New support request', `${req.actor.account.shopName}: ${subject}`, ticket.id);
  res.status(201).json(ticket);
});
router.get('/seller/support', seller, async (req, res) => res.json(await db.supportTicket.findMany({ where: { sellerId: req.actor.id }, orderBy: { updatedAt: 'desc' } })));
router.post('/seller/support/:id/message', seller, async (req, res) => {
  const { body } = supportMsg.parse(req.body);
  const ticket = await db.supportTicket.findFirst({ where: { id: req.params.id, sellerId: req.actor.id } });
  requireThat(ticket, 404, 'Ticket not found');
  const messages = [...(ticket.messages || []), { sender: 'SELLER', name: req.actor.account.shopName, body, at: new Date().toISOString() }];
  const updated = await db.supportTicket.update({ where: { id: ticket.id }, data: { messages, status: 'OPEN' } });
  await notify('SUPPORT', 'SUPPORT_TICKET', 'New reply on a ticket', `${req.actor.account.shopName} replied: ${ticket.subject}`, ticket.id);
  res.json(updated);
});
// Once resolved, the seller can rate and review how the member helped.
router.post('/seller/support/:id/rate', seller, async (req, res) => {
  const { rating, feedback } = z.object({ rating: z.number().int().min(1).max(5), feedback: z.string().trim().max(500).optional() }).parse(req.body);
  const ticket = await db.supportTicket.findFirst({ where: { id: req.params.id, sellerId: req.actor.id } });
  requireThat(ticket && ticket.status === 'RESOLVED', 400, 'You can rate a ticket once it is resolved');
  res.json(await db.supportTicket.update({ where: { id: ticket.id }, data: { rating, feedback: feedback || null } }));
});
// Photos for the seller's own products, watermarked like every other one.
router.post('/seller/images', seller, multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('image'), async (req, res) => res.status(201).json(await uploadImage(req.file, { watermark: req.actor.account.watermark !== false })));
// A short product clip (3-5s). Same size cap as the wholesale-chat videos.
router.post('/seller/videos', seller, multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } }).single('video'), async (req, res) => res.status(201).json(await uploadAttachment(req.file)));
// ---- Paid product promotions (sponsored banners) ----
// A seller pays per day to show a banner (photo or short clip) of one of
// their products in the app's home carousel. The admin sets the rates,
// approves each paid request, and can pause one or change its seconds on
// screen. Price and seconds are frozen on the promotion when it is created.
const promotionProduct = { select: { id: true, name: true, images: true } };
const withLive = p => ({ ...p, live: isLive(p) });
async function promotionStoreRates() { return (await db.settings.findUnique({ where: { id: 'singleton' }, select: { promotionRates: true } }))?.promotionRates ?? null; }
// The seller's own promotion, or a 404 for anyone else's.
async function ownPromotion(req) {
  const promotion = await db.promotion.findFirst({ where: { id: req.params.id, sellerId: req.actor.id } });
  requireThat(promotion, 404, 'Promotion not found');
  return promotion;
}
async function promotableProduct(sellerId, productId) {
  const product = await db.product.findFirst({ where: { id: productId, sellerId, active: true }, select: { id: true, name: true, images: true, promotionRates: true } });
  requireThat(product, 404, 'Pick one of your own products that is on sale');
  return product;
}
router.get('/seller/promotions/quote', seller, async (req, res) => {
  const q = z.object({ productId: z.string().min(1).max(60), kind: z.enum(['PHOTO', 'VIDEO']), days: z.coerce.number().int().min(1).max(90) }).parse(req.query);
  const product = await promotableProduct(req.actor.id, q.productId);
  const rates = ratesFor(await promotionStoreRates(), product.promotionRates);
  res.json({ ...quote(q.kind, q.days, rates), days: q.days, rates: { photoPerDayPaise: rates.photoPerDayPaise, videoPerDayPaise: rates.videoPerDayPaise }, onlinePayment: gatewayConfigured() });
});
router.get('/seller/promotions', seller, async (req, res) => res.json((await db.promotion.findMany({
  where: { sellerId: req.actor.id }, include: { product: promotionProduct }, orderBy: { createdAt: 'desc' }, take: 500,
})).map(withLive)));
router.post('/seller/promotions', seller, async (req, res) => {
  const data = promotionCreateSchema.parse(req.body);
  const product = await promotableProduct(req.actor.id, data.productId);
  let span;
  try { span = promotionWindow(data.startsAt, data.days); } catch (e) { throw new HttpError(400, e.message); }
  requireThat(span.date >= todayInIndia(), 400, 'The start date must be today or later');
  const price = quote(data.kind, data.days, ratesFor(await promotionStoreRates(), product.promotionRates));
  const promotion = await db.promotion.create({ data: {
    sellerId: req.actor.id, productId: product.id, kind: data.kind,
    imageUrl: data.imageUrl || null, videoUrl: data.kind === 'VIDEO' ? data.videoUrl : null, title: data.title,
    startsAt: span.startsAt, endsAt: span.endsAt, days: data.days, ...price,
  }, include: { product: promotionProduct } });
  res.status(201).json(withLive(promotion));
});
router.post('/seller/promotions/:id/pay', seller, async (req, res) => {
  const promotion = await ownPromotion(req);
  requireThat(promotion.status === 'PENDING_PAYMENT', 400, 'This promotion is not waiting for payment');
  // Answered here, not thrown: the error handler hides every 5xx message.
  if (!gatewayConfigured()) return res.status(503).json({ error: "Online payment isn't set up yet. NTSA will share payment details; your request is saved.", code: 'PAYMENT_NOT_CONFIGURED' });
  // Reuse one gateway order per promotion so a double click doesn't make two.
  const result = await atomic(async tx => {
    const current = await tx.promotion.findUnique({ where: { id: promotion.id } });
    requireThat(current.status === 'PENDING_PAYMENT', 409, 'This promotion is not waiting for payment');
    if (current.razorpayOrderId) return current;
    const order = await gateway().orders.create({ amount: current.totalPaise, currency: 'INR', receipt: current.id, notes: { promotionId: current.id, sellerId: current.sellerId } });
    return tx.promotion.update({ where: { id: current.id }, data: { razorpayOrderId: order.id } });
  });
  res.json({ razorpayOrderId: result.razorpayOrderId, amountPaise: result.totalPaise, keyId: process.env.RAZORPAY_KEY_ID, name: 'NTSA', description: `Promotion: ${result.days} day${result.days === 1 ? '' : 's'} (${result.kind === 'VIDEO' ? 'video' : 'photo'} banner)` });
});
router.post('/seller/promotions/:id/verify', seller, async (req, res) => {
  const data = z.object({ razorpay_order_id: z.string().max(100), razorpay_payment_id: z.string().max(100), razorpay_signature: z.string().max(128) }).parse(req.body);
  const promotion = await ownPromotion(req);
  if (promotion.paymentId === data.razorpay_payment_id) return res.json(withLive(await db.promotion.findUnique({ where: { id: promotion.id }, include: { product: promotionProduct } })));
  requireThat(promotion.razorpayOrderId && promotion.razorpayOrderId === data.razorpay_order_id
    && validSignature(promotion.razorpayOrderId, data.razorpay_payment_id, data.razorpay_signature, process.env.RAZORPAY_KEY_SECRET || ''), 400, 'Invalid payment signature');
  const payment = await gateway().payments.fetch(data.razorpay_payment_id);
  requireThat(payment.order_id === promotion.razorpayOrderId && Number(payment.amount) === promotion.totalPaise && payment.currency === 'INR' && payment.status === 'captured', 400, 'Payment has not been captured for this promotion');
  const paid = await atomic(async tx => {
    const current = await tx.promotion.findUnique({ where: { id: promotion.id } });
    if (current.paymentId === data.razorpay_payment_id) return null;
    requireThat(current.status === 'PENDING_PAYMENT', 409, 'This promotion is no longer waiting for payment. Contact NTSA support.');
    return tx.promotion.update({ where: { id: current.id }, data: { status: 'PAID', paidVia: 'RAZORPAY', paymentId: data.razorpay_payment_id, paidRef: data.razorpay_payment_id, paidAt: new Date() } });
  });
  if (paid) await notify('ADMIN', 'PROMOTION_PAID', 'Promotion paid — approve it', `${req.actor.account.shopName} paid ₹${(paid.totalPaise / 100).toFixed(2)} for a ${paid.days}-day ${paid.kind === 'VIDEO' ? 'video' : 'photo'} banner. Check it and approve it to put it live.`, paid.id);
  res.json(withLive(await db.promotion.findUnique({ where: { id: promotion.id }, include: { product: promotionProduct } })));
});
router.post('/seller/promotions/:id/cancel', seller, async (req, res) => {
  const promotion = await ownPromotion(req);
  const changed = await db.promotion.updateMany({ where: { id: promotion.id, status: 'PENDING_PAYMENT' }, data: { status: 'CANCELLED' } });
  requireThat(changed.count === 1, 400, 'Only a promotion that is not paid yet can be cancelled');
  res.json(withLive(await db.promotion.findUnique({ where: { id: promotion.id }, include: { product: promotionProduct } })));
});
// The banner photo or clip, uploaded as `file`. Never watermarked: it is the
// seller's own artwork. Photos up to 5 MB, videos up to 50 MB.
const promotionMediaUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 1 } }).single('file');
router.post('/seller/promotions/media', seller, (req, res, next) => promotionMediaUpload(req, res, error => next(
  error?.code === 'LIMIT_FILE_SIZE' ? new HttpError(400, 'A banner video can be at most 50 MB') : error,
)), async (req, res) => {
  requireThat(req.file, 400, 'Attach a photo or a video');
  if (req.file.mimetype.startsWith('image/')) {
    requireThat(req.file.size <= 5 * 1024 * 1024, 413, 'A banner photo can be at most 5 MB');
    return res.status(201).json({ ...await uploadImage(req.file), kind: 'IMAGE' });
  }
  res.status(201).json(await uploadAttachment(req.file));
});

// Admin side (guarded by `router.use('/admin', admin)` above).
const promotionAdminInclude = { product: promotionProduct, seller: { select: { id: true, shopName: true } } };
async function adminPromotion(id) {
  const promotion = await db.promotion.findUnique({ where: { id }, include: promotionAdminInclude });
  requireThat(promotion, 404, 'Promotion not found');
  return promotion;
}
router.get('/admin/promotions', async (req, res) => res.json((await db.promotion.findMany({
  include: promotionAdminInclude, orderBy: { createdAt: 'desc' }, take: 1000,
})).map(withLive)));
router.get('/admin/promotions/settings', async (req, res) => res.json(storeRates(await promotionStoreRates())));
router.put('/admin/promotions/settings', async (req, res) => {
  const rates = storeRates(promotionRatesSchema.parse(req.body));
  await db.settings.upsert({ where: { id: 'singleton' }, update: { promotionRates: rates }, create: { id: 'singleton', promotionRates: rates } });
  res.json(rates);
});
router.get('/admin/promotions/product-rates', async (req, res) => res.json(await db.product.findMany({
  where: { sellerId: { not: null }, active: true },
  select: { id: true, name: true, images: true, promotionRates: true, seller: { select: { shopName: true } } },
  orderBy: { name: 'asc' }, take: 2000,
})));
router.put('/admin/promotions/products/:productId/rates', async (req, res) => {
  const data = productPromotionRatesSchema.parse(req.body);
  const product = await db.product.findUnique({ where: { id: req.params.productId }, select: { promotionRates: true } });
  requireThat(product, 404, 'Product not found');
  const next = { ...(product.promotionRates && typeof product.promotionRates === 'object' ? product.promotionRates : {}) };
  for (const key of ['photoPerDayPaise', 'videoPerDayPaise']) {
    if (data[key] === null) delete next[key];
    else if (data[key] !== undefined) next[key] = data[key];
  }
  res.json(await db.product.update({
    where: { id: req.params.productId },
    data: { promotionRates: Object.keys(next).length ? next : Prisma.DbNull },
    select: { id: true, promotionRates: true },
  }));
});
// Paid outside the app (UPI, bank transfer, cash): the admin records the reference.
router.post('/admin/promotions/:id/mark-paid', async (req, res) => {
  const { ref } = promotionMarkPaidSchema.parse(req.body);
  const changed = await db.promotion.updateMany({ where: { id: req.params.id, status: 'PENDING_PAYMENT' }, data: { status: 'PAID', paidVia: 'MANUAL', paidRef: ref, paidAt: new Date() } });
  requireThat(changed.count === 1, 400, 'Only a promotion waiting for payment can be marked paid');
  res.json(withLive(await adminPromotion(req.params.id)));
});
router.post('/admin/promotions/:id/approve', async (req, res) => {
  const { displaySeconds } = promotionApproveSchema.parse(req.body ?? {});
  const changed = await db.promotion.updateMany({ where: { id: req.params.id, status: 'PAID' }, data: { status: 'APPROVED', approvedAt: new Date(), ...(displaySeconds ? { displaySeconds } : {}) } });
  requireThat(changed.count === 1, 400, 'Only a paid promotion can be approved');
  const promotion = await adminPromotion(req.params.id);
  const from = promotion.startsAt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
  await notify(`SELLER:${promotion.sellerId}`, 'PROMOTION_APPROVED', 'Your promotion is approved',
    `The banner for ${promotion.product.name} will show in the NTSA app from ${from} for ${promotion.days} day${promotion.days === 1 ? '' : 's'}.`, promotion.id);
  res.json(withLive(promotion));
});
router.post('/admin/promotions/:id/reject', async (req, res) => {
  const { reason } = promotionRejectSchema.parse(req.body);
  const before = await adminPromotion(req.params.id);
  const changed = await db.promotion.updateMany({ where: { id: before.id, status: { in: ['PENDING_PAYMENT', 'PAID'] } }, data: { status: 'REJECTED', rejectReason: reason } });
  requireThat(changed.count === 1, 400, 'Only a promotion that is not approved yet can be rejected; pause an approved one instead');
  const promotion = await adminPromotion(before.id);
  const refund = before.status === 'PAID' ? ` NTSA will refund your ₹${(before.totalPaise / 100).toFixed(2)} separately.` : '';
  await notify(`SELLER:${promotion.sellerId}`, 'PROMOTION_REJECTED', 'Your promotion was not approved',
    `The banner for ${promotion.product.name} was rejected: ${reason}.${refund}`, promotion.id);
  res.json(withLive(promotion));
});
router.patch('/admin/promotions/:id', async (req, res) => {
  const data = promotionUpdateSchema.parse(req.body);
  await adminPromotion(req.params.id);
  await db.promotion.update({ where: { id: req.params.id }, data });
  res.json(withLive(await adminPromotion(req.params.id)));
});
