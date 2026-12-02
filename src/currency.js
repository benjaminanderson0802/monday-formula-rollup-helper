/**
 * Exact-cent integer monetary math and multi-currency parsing/formatting.
 * Avoids IEEE-754 binary floating-point drift (e.g. 0.1 + 0.2 !== 0.30000000000000004).
 */

export const SUPPORTED_CURRENCIES = Object.freeze({
  USD: Object.freeze({ code: 'USD', symbol: '$', minorUnit: 2, defaultLocale: 'en-US' }),
  EUR: Object.freeze({ code: 'EUR', symbol: '€', minorUnit: 2, defaultLocale: 'de-DE' }),
  GBP: Object.freeze({ code: 'GBP', symbol: '£', minorUnit: 2, defaultLocale: 'en-GB' }),
  CAD: Object.freeze({ code: 'CAD', symbol: 'CA$', minorUnit: 2, defaultLocale: 'en-CA' }),
  AUD: Object.freeze({ code: 'AUD', symbol: 'A$', minorUnit: 2, defaultLocale: 'en-AU' }),
  CHF: Object.freeze({ code: 'CHF', symbol: 'CHF', minorUnit: 2, defaultLocale: 'de-CH' })
});

const SYMBOL_TO_CURRENCY = Object.freeze({
  'CA$': 'CAD',
  'C$': 'CAD',
  'A$': 'AUD',
  'AU$': 'AUD',
  'CHF': 'CHF',
  'USD': 'USD',
  'EUR': 'EUR',
  'GBP': 'GBP',
  'CAD': 'CAD',
  'AUD': 'AUD',
  '€': 'EUR',
  '£': 'GBP',
  '$': 'USD'
});

/**
 * Validates and normalizes a currency code against SUPPORTED_CURRENCIES.
 *
 * @param {string} code
 * @returns {keyof typeof SUPPORTED_CURRENCIES}
 */
export function normalizeCurrency(code) {
  if (typeof code !== 'string') {
    throw new TypeError(`Unsupported currency: ${String(code)}`);
  }
  const upper = code.trim().toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(SUPPORTED_CURRENCIES, upper)) {
    throw new RangeError(
      `Unsupported currency "${code}". Supported currencies: ${Object.keys(SUPPORTED_CURRENCIES).join(', ')}`
    );
  }
  return upper;
}

/**
 * Detects a supported currency code from a formatted monetary string (e.g. "€1.250,50", "CHF 900.00", "CA$40").
 *
 * @param {string} raw
 * @returns {string | null}
 */
export function detectCurrencyFromString(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  for (const [token, code] of Object.entries(SYMBOL_TO_CURRENCY)) {
    if (trimmed.toUpperCase().includes(token.toUpperCase())) {
      return code;
    }
  }
  return null;
}

/**
 * Exact integer half-away-from-zero division: rounds numerator / denominator to nearest integer.
 * Uses BigInt internally so intermediate products never lose precision.
 *
 * @param {number | bigint} numerator
 * @param {number | bigint} denominator
 * @returns {number}
 */
export function roundHalfAwayFromZero(numerator, denominator) {
  const num = BigInt(numerator);
  const den = BigInt(denominator);
  if (den === 0n) throw new RangeError('Division by zero');

  const sign = (num < 0n) !== (den < 0n) ? -1n : 1n;
  const absNum = num < 0n ? -num : num;
  const absDen = den < 0n ? -den : den;

  const quotient = absNum / absDen;
  const remainder = absNum % absDen;
  const rounded = remainder * 2n >= absDen ? quotient + 1n : quotient;

  return Number(sign * rounded);
}

/**
 * Parses a decimal string or number into exact integer cents without IEEE-754 drift.
 * Handles:
 * - Standard decimals: "0.1", "1250.50", "-45.25"
 * - Accounting negatives: "($120.00)", "(45.50)"
 * - US/UK grouping: "$1,250.50", "£2,500.00"
 * - EU grouping/comma decimals: "€1.250,50", "1.250,50 EUR", "12,50"
 * - Swiss apostrophe grouping: "CHF 1'250.50"
 *
 * @param {string | number | null | undefined} input
 * @returns {number | null}
 */
export function parseMonetaryToCents(input) {
  if (input === null || input === undefined) return null;

  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    // Convert finite JS number via decimal string to avoid float * 100 drift like 1.005 * 100 = 100.49999999999999
    return parseMonetaryToCents(input.toFixed(6));
  }

  if (typeof input !== 'string') return null;
  let str = input.trim();
  if (str.length === 0) return null;

  // Accounting parentheses indicate negative amount: ($120.50) -> -120.50
  let negative = false;
  if (str.startsWith('(') && str.endsWith(')')) {
    negative = true;
    str = str.slice(1, -1).trim();
  }

  // Strip currency codes, symbols, and whitespace/non-breaking spaces
  str = str
    .replace(/\b(?:USD|EUR|GBP|CAD|AUD|CHF)\b/gi, '')
    .replace(/(?:CA\$|AU\$|C\$|A\$|€|£|\$)/g, '')
    .replace(/[\s\u00A0\u202F']/g, '');

  if (str.startsWith('-')) {
    negative = !negative;
    str = str.slice(1);
  } else if (str.startsWith('+')) {
    str = str.slice(1);
  }

  if (str.length === 0) return null;

  // Determine decimal separator vs thousands separator
  const lastComma = str.lastIndexOf(',');
  const lastDot = str.lastIndexOf('.');

  let normalized = str;
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // European format: 1.250,50 -> dots are thousands, comma is decimal
      normalized = str.replace(/\./g, '').replace(',', '.');
    } else {
      // US/UK format: 1,250.50 -> commas are thousands, dot is decimal
      normalized = str.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    // Only comma(s) present: check if single comma followed by 1-2 digits (decimal) or 3 digits (thousands)
    const parts = str.split(',');
    if (parts.length === 2 && parts[1].length <= 2) {
      normalized = `${parts[0]}.${parts[1]}`;
    } else if (parts.slice(1).every((p) => p.length === 3)) {
      normalized = parts.join('');
    } else {
      // Fallback: treat last comma as decimal
      normalized = `${parts.slice(0, -1).join('')}.${parts[parts.length - 1]}`;
    }
  } else if (lastDot !== -1) {
    const parts = str.split('.');
    if (parts.length > 2 && parts.slice(1).every((p) => p.length === 3)) {
      // European thousands without decimals: 1.250.000
      normalized = parts.join('');
    }
  }

  if (!/^\d+(?:\.\d+)?$/.test(normalized)) {
    return null;
  }

  const [wholePart, fracPart = ''] = normalized.split('.');
  const wholeCents = BigInt(wholePart) * 100n;

  let fracCents = 0n;
  if (fracPart.length === 0) {
    fracCents = 0n;
  } else if (fracPart.length === 1) {
    fracCents = BigInt(fracPart) * 10n;
  } else if (fracPart.length === 2) {
    fracCents = BigInt(fracPart);
  } else {
    // More than 2 decimal places: exact half-away-from-zero rounding on remainder
    const base = BigInt(fracPart.slice(0, 2));
    const nextDigit = Number(fracPart[2]);
    fracCents = nextDigit >= 5 ? base + 1n : base;
  }

  const totalCents = wholeCents + fracCents;
  const signed = negative ? -totalCents : totalCents;
  const num = Number(signed);
  return Object.is(num, -0) ? 0 : num;
}

/**
 * Formats integer cents as an exact two-decimal numeric string (e.g. 30 -> "0.30", -4505 -> "-45.05").
 *
 * @param {number} cents
 * @returns {string}
 */
export function centsToDecimalString(cents) {
  if (!Number.isSafeInteger(cents)) {
    throw new TypeError(`Expected safe integer cents, received: ${cents}`);
  }
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/**
 * Formats integer cents using Intl.NumberFormat for a supported currency.
 *
 * @param {number} cents
 * @param {string} [currency='USD']
 * @param {string} [locale]
 * @returns {string}
 */
export function formatCurrency(cents, currency = 'USD', locale) {
  const code = normalizeCurrency(currency);
  const spec = SUPPORTED_CURRENCIES[code];
  const amount = Number(centsToDecimalString(cents));
  return new Intl.NumberFormat(locale ?? spec.defaultLocale, {
    style: 'currency',
    currency: code,
    minimumFractionDigits: spec.minorUnit,
    maximumFractionDigits: spec.minorUnit
  }).format(amount);
}

/**
 * Applies a percentage rate (e.g. 8.25 for 8.25% tax or 10 for 10% discount)
 * to an exact integer cent amount using integer scaling + half-away-from-zero rounding.
 *
 * @param {number} baseCents
 * @param {number | string} ratePercent
 * @returns {number}
 */
export function applyPercentCents(baseCents, ratePercent) {
  if (!Number.isSafeInteger(baseCents)) {
    throw new TypeError(`Expected safe integer cents, received: ${baseCents}`);
  }
  const rateStr = typeof ratePercent === 'number' ? ratePercent.toFixed(6) : String(ratePercent).trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(rateStr)) {
    throw new TypeError(`Invalid percentage rate: ${ratePercent}`);
  }

  const negative = rateStr.startsWith('-');
  const clean = negative ? rateStr.slice(1) : rateStr;
  const [whole, frac = ''] = clean.split('.');
  const scale = 10n ** BigInt(frac.length);
  const scaledRate = BigInt(whole + frac) * (negative ? -1n : 1n);

  // percent = scaledRate / (100 * scale)
  return roundHalfAwayFromZero(BigInt(baseCents) * scaledRate, 100n * scale);
}
