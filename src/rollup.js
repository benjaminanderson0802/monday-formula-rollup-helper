import {
  SUPPORTED_CURRENCIES,
  normalizeCurrency,
  parseMonetaryToCents,
  centsToDecimalString,
  formatCurrency,
  applyPercentCents,
  roundHalfAwayFromZero
} from './currency.js';
import { extractFormulaValue, extractFormulaNumberCents } from './formula.js';

function findColumn(columnValues, columnId) {
  if (!Array.isArray(columnValues) || !columnId) return null;
  return columnValues.find((col) => col && col.id === columnId) ?? null;
}

function parseQuantity(raw) {
  if (raw === null || raw === undefined || raw === '') return 1;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 1;
  const cleaned = String(raw).trim().replace(/,/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 1;
}

/**
 * Multiplies integer unitPriceCents by a numeric quantity (supporting fractional hours like 1.5 or 2.25)
 * using exact decimal scaling + half-away-from-zero cent rounding.
 *
 * @param {number} unitPriceCents
 * @param {number | string} quantity
 * @returns {number}
 */
export function multiplyCentsByQuantity(unitPriceCents, quantity) {
  if (!Number.isSafeInteger(unitPriceCents)) {
    throw new TypeError(`Expected safe integer unitPriceCents, received: ${unitPriceCents}`);
  }
  const qtyStr = typeof quantity === 'number' ? quantity.toFixed(6) : String(quantity).trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(qtyStr)) {
    throw new TypeError(`Invalid quantity: ${quantity}`);
  }
  const negative = qtyStr.startsWith('-');
  const clean = negative ? qtyStr.slice(1) : qtyStr;
  const [whole, frac = ''] = clean.split('.');
  const scale = 10n ** BigInt(frac.length);
  const scaledQty = BigInt(whole + frac) * (negative ? -1n : 1n);

  return roundHalfAwayFromZero(BigInt(unitPriceCents) * scaledQty, scale);
}

/**
 * Converts integer cents from one currency to another using a decimal FX rate
 * (where 1 unit of sourceCurrency = rate units of targetCurrency) with exact integer rounding.
 *
 * @param {number} cents
 * @param {number | string} rate
 * @returns {number}
 */
export function convertCentsWithRate(cents, rate) {
  return multiplyCentsByQuantity(cents, rate);
}

/**
 * Extracts normalized invoice line items from a monday.com GraphQL parent item with subitems.
 *
 * @param {object} mondayItem
 * @param {object} [mapping]
 * @param {string} [mapping.amountColumnId='formula_total']
 * @param {string} [mapping.quantityColumnId]
 * @param {string} [mapping.unitPriceColumnId]
 * @param {string} [mapping.currencyColumnId]
 * @param {string} [mapping.taxableColumnId]
 * @param {string} [mapping.defaultCurrency='USD']
 * @returns {{ lineItems: Array<object>, warnings: string[] }}
 */
export function extractSubitemLineItems(mondayItem, mapping = {}) {
  const {
    amountColumnId = 'formula_total',
    quantityColumnId,
    unitPriceColumnId,
    currencyColumnId,
    taxableColumnId,
    defaultCurrency = 'USD'
  } = mapping;

  const fallbackCurrency = normalizeCurrency(defaultCurrency);
  const subitems = Array.isArray(mondayItem?.subitems) ? mondayItem.subitems : [];
  const warnings = [];
  const lineItems = [];

  for (const sub of subitems) {
    const cols = Array.isArray(sub?.column_values) ? sub.column_values : [];
    let currency = fallbackCurrency;
    let amountCents = null;
    let quantity = 1;
    let unitPriceCents = null;
    let valueSource = 'none';

    if (currencyColumnId) {
      const curCol = findColumn(cols, currencyColumnId);
      const curExtracted = extractFormulaValue(curCol);
      if (curExtracted.raw) {
        try {
          currency = normalizeCurrency(curExtracted.raw);
        } catch {
          warnings.push(`Subitem "${sub.name ?? sub.id}": unrecognized currency "${curExtracted.raw}", defaulted to ${fallbackCurrency}`);
        }
      }
    }

    const amountCol = findColumn(cols, amountColumnId);
    if (amountCol) {
      const parsed = extractFormulaNumberCents(amountCol);
      if (parsed.warning) warnings.push(`Subitem "${sub.name ?? sub.id}": ${parsed.warning}`);
      if (parsed.detectedCurrency && !currencyColumnId) {
        currency = normalizeCurrency(parsed.detectedCurrency);
      }
      if (parsed.cents !== null) {
        amountCents = parsed.cents;
        valueSource = parsed.source;
      }
    }

    if (quantityColumnId) {
      const qtyCol = findColumn(cols, quantityColumnId);
      const qtyExtracted = extractFormulaValue(qtyCol);
      if (qtyExtracted.raw !== null) {
        quantity = parseQuantity(qtyExtracted.raw);
      }
    }

    if (unitPriceColumnId) {
      const upCol = findColumn(cols, unitPriceColumnId);
      const upParsed = extractFormulaNumberCents(upCol);
      if (upParsed.warning) warnings.push(`Subitem "${sub.name ?? sub.id}": ${upParsed.warning}`);
      if (upParsed.detectedCurrency && !currencyColumnId) {
        currency = normalizeCurrency(upParsed.detectedCurrency);
      }
      if (upParsed.cents !== null) {
        unitPriceCents = upParsed.cents;
      }
    }

    // Fallback to quantity * unitPrice if amount column was missing or null
    if (amountCents === null && unitPriceCents !== null) {
      amountCents = multiplyCentsByQuantity(unitPriceCents, quantity);
      valueSource = 'computed_qty_x_unit_price';
    }

    if (amountCents === null) {
      warnings.push(`Subitem "${sub.name ?? sub.id}": no parseable amount found; skipped from rollup.`);
      continue;
    }

    let taxable = true;
    if (taxableColumnId) {
      const taxCol = findColumn(cols, taxableColumnId);
      const taxVal = extractFormulaValue(taxCol).raw;
      if (taxVal !== null) {
        const lower = taxVal.toLowerCase();
        taxable = !(lower === 'false' || lower === 'no' || lower === '0' || lower === 'exempt');
      }
    }

    lineItems.push({
      id: String(sub.id ?? ''),
      description: String(sub.name ?? ''),
      quantity,
      unitPriceCents: unitPriceCents ?? (quantity === 1 ? amountCents : null),
      amountCents,
      amount: centsToDecimalString(amountCents),
      currency,
      taxable,
      source: valueSource
    });
  }

  return { lineItems, warnings };
}

/**
 * Computes exact-cent totals (subtotal, discount, tax, grand total) for a single-currency bucket.
 */
function computeCurrencyTotals(items, currency, options) {
  const {
    taxRatePercent = 0,
    discountPercent = 0,
    discountAmount = 0,
    discountCents = null,
    locale
  } = options;

  let grossSubtotalCents = 0;
  let lineDiscountTotalCents = 0;
  let netSubtotalCents = 0;
  let taxableBaseCents = 0;

  const normalizedLines = items.map((item) => {
    let rawCents;
    if (Number.isSafeInteger(item.amountCents)) {
      rawCents = item.amountCents;
    } else if (item.amount !== undefined && item.amount !== null) {
      rawCents = parseMonetaryToCents(item.amount);
    } else if (item.unitPriceCents !== undefined || item.unitPrice !== undefined) {
      const up = Number.isSafeInteger(item.unitPriceCents)
        ? item.unitPriceCents
        : parseMonetaryToCents(item.unitPrice);
      const qty = parseQuantity(item.quantity ?? 1);
      rawCents = up !== null ? multiplyCentsByQuantity(up, qty) : null;
    } else {
      rawCents = null;
    }

    if (rawCents === null) {
      throw new TypeError(`Line item "${item.description ?? item.id ?? 'unknown'}" has an invalid monetary amount`);
    }

    const lineDiscPercent = Number(item.discountPercent ?? 0);
    const lineDiscountCents = lineDiscPercent > 0 && rawCents > 0
      ? applyPercentCents(rawCents, lineDiscPercent)
      : 0;

    const lineNetCents = rawCents - lineDiscountCents;
    grossSubtotalCents += rawCents;
    lineDiscountTotalCents += lineDiscountCents;
    netSubtotalCents += lineNetCents;

    const isTaxable = item.taxable !== false;
    if (isTaxable) {
      taxableBaseCents += lineNetCents;
    }

    return {
      id: item.id ?? null,
      description: item.description ?? '',
      quantity: item.quantity ?? 1,
      currency,
      grossCents: rawCents,
      lineDiscountCents,
      netCents: lineNetCents,
      netAmount: centsToDecimalString(lineNetCents),
      formattedNet: formatCurrency(lineNetCents, currency, locale),
      taxable: isTaxable,
      source: item.source ?? 'input'
    };
  });

  // Invoice-level discounts (applied after line-level discounts)
  let invoiceDiscountCents = 0;
  if (Number(discountPercent) > 0 && netSubtotalCents > 0) {
    invoiceDiscountCents += applyPercentCents(netSubtotalCents, discountPercent);
  }
  if (discountCents !== null && discountCents !== undefined) {
    if (!Number.isSafeInteger(discountCents)) {
      throw new TypeError(`discountCents must be a safe integer, received: ${discountCents}`);
    }
    invoiceDiscountCents += Math.abs(discountCents);
  } else if (discountAmount) {
    const parsedFixed = parseMonetaryToCents(discountAmount);
    if (parsedFixed !== null) {
      invoiceDiscountCents += Math.abs(parsedFixed);
    }
  }

  // Allocate invoice-level discount proportionally to taxable base when calculating tax
  let taxableAfterDiscountCents = taxableBaseCents;
  if (invoiceDiscountCents > 0 && netSubtotalCents > 0 && taxableBaseCents > 0) {
    const taxableDiscountShare = roundHalfAwayFromZero(
      BigInt(invoiceDiscountCents) * BigInt(taxableBaseCents),
      BigInt(netSubtotalCents)
    );
    taxableAfterDiscountCents = Math.max(0, taxableBaseCents - taxableDiscountShare);
  } else if (invoiceDiscountCents > 0 && taxableBaseCents <= 0) {
    taxableAfterDiscountCents = 0;
  }

  const subtotalAfterDiscountCents = netSubtotalCents - invoiceDiscountCents;
  const taxCents = Number(taxRatePercent) > 0 && taxableAfterDiscountCents > 0
    ? applyPercentCents(taxableAfterDiscountCents, taxRatePercent)
    : 0;
  const totalCents = subtotalAfterDiscountCents + taxCents;
  const totalDiscountCents = lineDiscountTotalCents + invoiceDiscountCents;

  return {
    currency,
    lineItemCount: normalizedLines.length,
    lineItems: normalizedLines,
    totals: {
      grossSubtotalCents,
      lineDiscountCents: lineDiscountTotalCents,
      invoiceDiscountCents,
      discountCents: totalDiscountCents,
      subtotalCents: subtotalAfterDiscountCents,
      taxableSubtotalCents: taxableAfterDiscountCents,
      taxRatePercent: Number(taxRatePercent),
      taxCents,
      totalCents,
      subtotal: centsToDecimalString(subtotalAfterDiscountCents),
      discount: centsToDecimalString(totalDiscountCents),
      tax: centsToDecimalString(taxCents),
      total: centsToDecimalString(totalCents),
      formattedSubtotal: formatCurrency(subtotalAfterDiscountCents, currency, locale),
      formattedDiscount: formatCurrency(totalDiscountCents, currency, locale),
      formattedTax: formatCurrency(taxCents, currency, locale),
      formattedTotal: formatCurrency(totalCents, currency, locale)
    }
  };
}

/**
 * Rolls up monday.com subitems or normalized line items into exact-cent, invoice-ready JSON.
 *
 * Supports:
 * - Direct monday.com GraphQL `item` (with `subitems` + `FormulaValue.display_value`)
 * - Pre-extracted `lineItems` array
 * - Multi-currency buckets across USD, EUR, GBP, CAD, AUD, CHF
 * - Optional FX consolidation via `baseCurrency` + `fxRates`
 * - Exact-cent tax, percentage discounts, fixed discounts, and negative credits
 *
 * @param {object} input
 * @returns {object} Invoice-ready JSON object
 */
export function calculateInvoiceRollup(input = {}) {
  const warnings = [];
  const defaultCurrency = normalizeCurrency(input.currency ?? 'USD');
  let rawLines = [];

  if (input.item && typeof input.item === 'object') {
    const extracted = extractSubitemLineItems(input.item, {
      amountColumnId: input.amountColumnId,
      quantityColumnId: input.quantityColumnId,
      unitPriceColumnId: input.unitPriceColumnId,
      currencyColumnId: input.currencyColumnId,
      taxableColumnId: input.taxableColumnId,
      defaultCurrency
    });
    rawLines = extracted.lineItems;
    warnings.push(...extracted.warnings);
  } else if (Array.isArray(input.lineItems)) {
    rawLines = input.lineItems;
  }

  // Group line items by normalized currency so mixed currencies are never blindly added
  const buckets = new Map();
  for (const line of rawLines) {
    const lineCurrency = normalizeCurrency(line.currency ?? defaultCurrency);
    if (!buckets.has(lineCurrency)) {
      buckets.set(lineCurrency, []);
    }
    buckets.get(lineCurrency).push({ ...line, currency: lineCurrency });
  }

  if (buckets.size === 0) {
    buckets.set(defaultCurrency, []);
  }

  const byCurrency = {};
  for (const [code, items] of buckets.entries()) {
    byCurrency[code] = computeCurrencyTotals(items, code, {
      taxRatePercent: input.taxRatePercent ?? 0,
      discountPercent: input.discountPercent ?? 0,
      discountAmount: input.discountAmount ?? 0,
      discountCents: input.discountCents ?? null,
      locale: input.locale
    });
  }

  const currencies = Object.keys(byCurrency);
  const isMultiCurrency = currencies.length > 1;

  // Optional FX consolidation into a single baseCurrency
  let consolidated = null;
  if (input.baseCurrency && input.fxRates && typeof input.fxRates === 'object') {
    const targetCurrency = normalizeCurrency(input.baseCurrency);
    const convertedLines = [];

    for (const [code, bucket] of Object.entries(byCurrency)) {
      const rate = code === targetCurrency ? 1 : input.fxRates[code];
      if (rate === undefined || rate === null) {
        throw new RangeError(`Missing fxRates entry for currency "${code}" -> "${targetCurrency}"`);
      }
      for (const line of bucket.lineItems) {
        const convertedGrossCents = convertCentsWithRate(line.grossCents, rate);
        convertedLines.push({
          ...line,
          amountCents: convertedGrossCents,
          currency: targetCurrency,
          originalCurrency: code,
          originalCents: line.grossCents,
          fxRate: Number(rate)
        });
      }
    }

    consolidated = computeCurrencyTotals(convertedLines, targetCurrency, {
      taxRatePercent: input.taxRatePercent ?? 0,
      discountPercent: input.discountPercent ?? 0,
      discountAmount: input.discountAmount ?? 0,
      discountCents: input.discountCents ?? null,
      locale: input.locale
    });
  }

  const primaryCurrency = isMultiCurrency
    ? (consolidated ? consolidated.currency : null)
    : currencies[0];

  const primaryBucket = primaryCurrency
    ? (consolidated ?? byCurrency[primaryCurrency])
    : null;

  return {
    invoiceMeta: {
      itemId: input.item?.id ?? input.invoiceId ?? null,
      itemName: input.item?.name ?? input.invoiceName ?? null,
      supportedCurrencies: Object.keys(SUPPORTED_CURRENCIES),
      isMultiCurrency
    },
    currency: primaryCurrency,
    currencies,
    lineItems: primaryBucket ? primaryBucket.lineItems : Object.values(byCurrency).flatMap((b) => b.lineItems),
    totals: primaryBucket ? primaryBucket.totals : null,
    byCurrency,
    consolidated,
    warnings
  };
}
