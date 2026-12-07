// Product name cleanup shared by the history import and the n8n lines extractor.
// Input: a raw product name as printed on a Plus Tensions customer invoice.
// Output: { name, family, variant } in upper case. Pure function, no dependencies.
// The text layer of these PDFs sometimes drops the letter L ("100M" for "100ML"), and the
// invoice template cuts long names with "...". Known cases are mapped explicitly in FIXES.

const FIXES = {
  'CMOOD COLOR CERAM 5/3': 'MOOD COLOR CREAM 5/3',
  'COLOR CREAM MOOD 3': 'MOOD COLOR CREAM 3',
  '8MOOD DEMI DOUBLE 100ML 7.88': 'MOOD DEMI DOUBLE 100ML 7.88',
  'UXURY VOL UP SHAMPOO 250': 'LUXURY VOL UP SHAMPOO 250ML',
  'LUXURY VOL UP SHAMPOO 250': 'LUXURY VOL UP SHAMPOO 250ML',
  'LUXURY UP STYLE DRY TEXTURIZER U1 200ML 200ML': 'LUXURY UP STYLE DRY TEXTURIZER 200ML',
  'LUXURY SMOTHER SPA SHAMPOO 250ML': 'LUXURY SMOOTHER SPA SHAMPOO 250ML',
  'BODY BUILDER DENSIFYING SHAMPOO 1000...': 'BODY BUILDER DENSIFYING SHAMPOO 1000ML',
  'COLOR PROTECT CONDITIONER 1000...': 'COLOR PROTECT CONDITIONER 1000ML',
  'VEGGIE RELAXING CONDITIONER 500...': 'VEGGIE RELAXING CONDITIONER 500ML',
  'ULTRA CARE RESTORING SH 400...': 'ULTRA CARE RESTORING SHAMPOO 400ML',
  'ULTRA CARE RESTORING SH 400ML': 'ULTRA CARE RESTORING SHAMPOO 400ML',
  'ULTRA CARE RESTORING MOUSSE 20...': 'ULTRA CARE RESTORING MOUSSE 200ML',
  'KERATIN 2IN1 CREAM LONG HAIR 200...': 'KERATIN 2IN1 CREAM LONG HAIR 200ML',
  'SILVER SPECIFIC SHAMPOO 1000': 'SILVER SPECIFIC SHAMPOO 1000ML',
  'DAILY C LEAVE-IN CONDITIONER 200ML': 'DAILY CARE LEAVE-IN CONDITIONER 200ML',
  'SUNCARE LEAVE IN 10 IN 1 200ML': 'SUNCARE LEAVE-IN 10 IN 1 200ML',
  'WELLA BLONDO 800G': 'WELLA BLONDOR 800G',
  'WELLA BLONDOR7 800G': 'WELLA BLONDOR 7 800G',
  'WELLA BLONDOR9 800G': 'WELLA BLONDOR 9 800G',
};

// MOOD care lines are named without the brand on the price list; invoices mix both forms.
const MOOD_CARE = ['COLOR PROTECT', 'SILVER SPECIFIC', 'DAILY CARE', 'ULTRA CARE', 'KERATIN', 'VEGGIE', 'SUNCARE', 'DREAM CURLS', 'DEEP CLEANCING'];

// Families whose last token is a shade number.
const SHADE_FAMILIES = [
  'MOOD COLOR CREAM ARCTIC VIBES 100ML', 'MOOD COLOR CREAM', 'MOOD COLOR 100ML', 'MOOD DEMI DOUBLE 100ML',
  'IMAGINE! COLOR NH3 (VEGAN) 120ML', 'MOOD PAINT COLORS NEUTRAL', 'DR JACKSON',
];
const COLOR_WORDS = ['ANTI-ROSSO', 'ROSSO', 'BLUE', 'VIOLA', 'ARANCIO'];

function clean(raw) {
  let s = String(raw || '').toUpperCase().replace(/\s+/g, ' ').trim();
  s = s.replace(/(\d)\s*M\s*L{1,2}\b/g, '$1ML');        // "200M L", "100MLL", "5000 ML" -> "200ML"
  s = s.replace(/(\d)\s+G\b/g, '$1G');                   // "800 G" -> "800G"
  s = s.replace(/(\d)M(?=\s|$|\.\.\.)/g, '$1ML');        // dropped L: "100M" -> "100ML"
  s = s.replace(/(\d)ML\.(?=\s|\d)/g, '$1ML ');          // "100ML. 1", "100ML.7/22" -> "100ML 1"
  s = s.replace(/([A-Z])(\d{3,4}(ML|\.\.\.))/g, '$1 $2'); // "CONDITIONER1000ML" -> "CONDITIONER 1000ML"
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function normalizeProduct(raw) {
  let s = clean(raw);
  if (s === 'VERZENDEN KOSTEN') return { name: s, family: s, variant: null, isProduct: false };
  for (const line of MOOD_CARE) if (s.startsWith('MOOD ' + line)) { s = s.slice(5); break; }
  if (FIXES[s]) s = FIXES[s];
  s = s.replace(/\s+/g, ' ').trim();

  let family = s, variant = null;
  const fam = SHADE_FAMILIES.find(f => s.startsWith(f + ' '));
  if (fam) {
    family = fam;
    variant = s.slice(fam.length + 1).replace(/\s+NEW$/, '');
    if (fam === 'MOOD COLOR 100ML') variant = variant.replace(/^(\d{1,2})\.(\d{1,2})$/, '$1/$2');
    if (fam === 'MOOD COLOR CREAM ARCTIC VIBES 100ML') variant = variant.replace(/^(\d{1,2})AV$/, '$1/00AV');
    if (fam === 'MOOD COLOR CREAM' && !COLOR_WORDS.includes(variant) && !/^[\d\/]+$/.test(variant)) { family = s; variant = null; }
    s = variant ? family + ' ' + variant : family;
  } else {
    let m;
    if ((m = s.match(/^(.*\S) (\d+ VOL|\d+%|\d+V)$/))) { family = m[1]; variant = m[2]; }
    else if ((m = s.match(/^(.*\S) (\d+(?:ML|G))$/)) && !/\.\.\.$/.test(s)) { family = m[1]; variant = m[2]; }
  }
  return { name: s, family, variant, isProduct: true };
}

module.exports = { normalizeProduct, clean };
