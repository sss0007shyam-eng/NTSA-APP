// Brands the admin has marked as "always refurbished" (Panasonic, Sony...).
// A product whose brand or name carries one of these is saved as
// REFURBISHED, whatever was picked, because NTSA only takes those brands as
// refurbished stock.

const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The brand must stand as its own word(s): "Sony" matches "Sony WH-1000XM4"
// and "SONY tv" but not "Sonyx". Letters and digits (in any script) count as
// word characters, so a brand is never found inside a longer word. Spaces
// inside a multi-word brand match any run of whitespace.
const patternFor = name => new RegExp(
  '(?<![\\p{L}\\p{N}])' + name.trim().split(/\s+/).map(escapeRegex).join('\\s+') + '(?![\\p{L}\\p{N}])',
  'iu',
);

/** The first brand in `names` found in `text`, or null when none is. */
export function matchBrand(text, names) {
  if (!text) return null;
  for (const name of names ?? []) {
    if (name && name.trim() && patternFor(name).test(text)) return name;
  }
  return null;
}

// Whether a product falls under the refurbished-brands list. The brand field
// is checked first; the name is a fallback, so "Sony TV" still counts when
// the brand was typed as "Sony India" or left blank on an older product.
export function isRefurbishedBrand({ brand, name }, names) {
  return matchBrand(brand, names) !== null || matchBrand(name, names) !== null;
}
