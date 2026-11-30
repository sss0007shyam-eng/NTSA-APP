// Paid product promotions (sponsored banners in the app's home carousel).
// Pure logic only: what a promotion costs and how long its banner stays on
// screen. The admin's rates live in Settings.promotionRates, with an optional
// per-product override in Product.promotionRates; anything unset falls back
// to DEFAULT_RATES. All money is in paise.

export const DEFAULT_RATES = Object.freeze({
  photoPerDayPaise: 50000, // Rs 500 a day
  videoPerDayPaise: 100000, // Rs 1000 a day
  defaultSeconds: 4,
  // The first tier whose minimum the per-day price reaches decides the seconds.
  tiers: Object.freeze([
    Object.freeze({ minPerDayPaise: 200000, seconds: 5 }),
    Object.freeze({ minPerDayPaise: 100000, seconds: 2 }),
    Object.freeze({ minPerDayPaise: 50000, seconds: 1 }),
  ]),
});

export const KINDS = ['PHOTO', 'VIDEO'];
export const MIN_DAYS = 1, MAX_DAYS = 90, MIN_SECONDS = 1, MAX_SECONDS = 30;

const posInt = v => Number.isInteger(v) && v > 0 ? v : null;
const seconds = v => Number.isInteger(v) && v >= MIN_SECONDS && v <= MAX_SECONDS ? v : null;

/** Settings.promotionRates merged over the defaults; tiers sorted highest minimum first. */
export function storeRates(settingsRates) {
  const s = settingsRates && typeof settingsRates === 'object' ? settingsRates : {};
  const tiers = Array.isArray(s.tiers)
    ? s.tiers.filter(t => t && Number.isInteger(t.minPerDayPaise) && t.minPerDayPaise >= 0 && seconds(t.seconds))
      .map(t => ({ minPerDayPaise: t.minPerDayPaise, seconds: t.seconds }))
    : DEFAULT_RATES.tiers.map(t => ({ ...t }));
  tiers.sort((a, b) => b.minPerDayPaise - a.minPerDayPaise);
  return {
    photoPerDayPaise: posInt(s.photoPerDayPaise) ?? DEFAULT_RATES.photoPerDayPaise,
    videoPerDayPaise: posInt(s.videoPerDayPaise) ?? DEFAULT_RATES.videoPerDayPaise,
    defaultSeconds: seconds(s.defaultSeconds) ?? DEFAULT_RATES.defaultSeconds,
    tiers,
  };
}

/** The rates that apply to one product: store rates with the product's own per-day prices on top. */
export function ratesFor(settingsRates, productRates) {
  const rates = storeRates(settingsRates);
  const p = productRates && typeof productRates === 'object' ? productRates : {};
  return {
    ...rates,
    photoPerDayPaise: posInt(p.photoPerDayPaise) ?? rates.photoPerDayPaise,
    videoPerDayPaise: posInt(p.videoPerDayPaise) ?? rates.videoPerDayPaise,
  };
}

/** Seconds on screen for a banner bought at `perDayPaise` a day. */
export function secondsFor(perDayPaise, rates) {
  const r = storeRates(rates);
  // Under the lowest tier gets the lowest tier's time, never more than a
  // seller who paid more. defaultSeconds is only for NTSA's own banners, or
  // when no tiers are set.
  if (!r.tiers.length) return r.defaultSeconds;
  return (r.tiers.find(t => perDayPaise >= t.minPerDayPaise) ?? r.tiers[r.tiers.length - 1]).seconds;
}

/** Price and on-screen time of a `days`-long promotion of `kind` (PHOTO | VIDEO). */
export function quote(kind, days, rates) {
  if (!KINDS.includes(kind)) throw new RangeError('kind must be PHOTO or VIDEO');
  if (!Number.isInteger(days) || days < MIN_DAYS || days > MAX_DAYS) throw new RangeError(`days must be ${MIN_DAYS}-${MAX_DAYS}`);
  const perDayPaise = kind === 'VIDEO' ? rates.videoPerDayPaise : rates.photoPerDayPaise;
  return { perDayPaise, totalPaise: perDayPaise * days, displaySeconds: secondsFor(perDayPaise, rates) };
}

/** Whether a promotion's banner is showing right now. */
export function isLive(p, now = new Date()) {
  if (!p || p.status !== 'APPROVED' || p.paused) return false;
  const t = new Date(now).getTime();
  return new Date(p.startsAt).getTime() <= t && t < new Date(p.endsAt).getTime();
}

// India time: a promotion booked "from 1 December" starts at midnight IST
// whatever timezone the server runs in.
const IST_OFFSET_MS = 330 * 60000;

/** Today's date in India as YYYY-MM-DD. */
export function todayInIndia(now = new Date()) {
  return new Date(new Date(now).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Start (00:00 India time) of a YYYY-MM-DD date, and the end `days` later. */
export function promotionWindow(dateString, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateString));
  if (!m) throw new RangeError('startsAt must be a date like 2026-12-01');
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const utc = Date.UTC(y, mo, d);
  if (new Date(utc).getUTCMonth() !== mo || new Date(utc).getUTCDate() !== d) throw new RangeError('startsAt is not a real date');
  const startsAt = new Date(utc - IST_OFFSET_MS);
  const endsAt = new Date(Date.UTC(y, mo, d + days) - IST_OFFSET_MS);
  return { startsAt, endsAt, date: m[0] };
}
