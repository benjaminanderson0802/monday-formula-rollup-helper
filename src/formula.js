import { parseMonetaryToCents, detectCurrencyFromString } from './currency.js';

const FORMULA_ERROR_PATTERN = /^(?:#(?:ERROR|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A)|NaN|Infinity|-Infinity)$/i;

/**
 * Recommended monday.com GraphQL query (API 2024-10 / 2025-01+) that prevents blank formula columns
 * by explicitly requesting `... on FormulaValue { display_value }` and `... on MirrorValue { display_value }`.
 */
export const MONDAY_SUBITEMS_FORMULA_QUERY = `query GetInvoiceItemWithSubitems($itemIds: [ID!]!) {
  items(ids: $itemIds) {
    id
    name
    column_values {
      id
      type
      text
      value
      ... on FormulaValue {
        display_value
      }
      ... on MirrorValue {
        display_value
      }
    }
    subitems {
      id
      name
      column_values {
        id
        type
        text
        value
        ... on FormulaValue {
          display_value
        }
        ... on MirrorValue {
          display_value
        }
      }
    }
  }
}`;

/**
 * Safely extracts the evaluated display string from a monday.com GraphQL column_value object.
 *
 * Why this helper exists:
 * In monday.com's GraphQL API, Formula columns return `text: null` and `value: null`.
 * Evaluated values are ONLY returned on `FormulaValue.display_value` via an inline fragment:
 *   `... on FormulaValue { display_value }`
 *
 * @param {object | null | undefined} columnValue
 * @returns {{
 *   raw: string | null,
 *   source: 'display_value' | 'text' | 'value' | 'none',
 *   isFormula: boolean,
 *   hasFormulaError: boolean,
 *   missingInlineFragment: boolean,
 *   warning: string | null
 * }}
 */
export function extractFormulaValue(columnValue) {
  if (!columnValue || typeof columnValue !== 'object') {
    return {
      raw: null,
      source: 'none',
      isFormula: false,
      hasFormulaError: false,
      missingInlineFragment: false,
      warning: null
    };
  }

  const type = String(columnValue.type ?? '').toLowerCase();
  const typename = String(columnValue.__typename ?? '');
  const isFormula = type === 'formula' || typename === 'FormulaValue';

  // 1. Prefer FormulaValue / MirrorValue display_value (the ONLY reliable source for formulas)
  if (columnValue.display_value !== undefined && columnValue.display_value !== null) {
    const raw = String(columnValue.display_value).trim();
    if (raw.length > 0) {
      const hasFormulaError = FORMULA_ERROR_PATTERN.test(raw);
      return {
        raw: hasFormulaError ? null : raw,
        source: 'display_value',
        isFormula,
        hasFormulaError,
        missingInlineFragment: false,
        warning: hasFormulaError
          ? `Column "${columnValue.id ?? 'unknown'}" returned formula error "${raw}"`
          : null
      };
    }
  }

  // 2. Detect the classic blank-PDF bug: Formula column queried without `... on FormulaValue { display_value }`
  const hasDisplayValueProp = Object.prototype.hasOwnProperty.call(columnValue, 'display_value');
  if (isFormula && !hasDisplayValueProp && (columnValue.text === null || columnValue.text === undefined) && (columnValue.value === null || columnValue.value === undefined)) {
    return {
      raw: null,
      source: 'none',
      isFormula: true,
      hasFormulaError: false,
      missingInlineFragment: true,
      warning: `Formula column "${columnValue.id ?? 'unknown'}" has text=null and value=null without display_value. Add "... on FormulaValue { display_value }" to your monday.com GraphQL query.`
    };
  }

  // 3. Fallback to .text for standard Numbers / Text columns
  if (columnValue.text !== undefined && columnValue.text !== null) {
    const raw = String(columnValue.text).trim();
    if (raw.length > 0) {
      const hasFormulaError = FORMULA_ERROR_PATTERN.test(raw);
      return {
        raw: hasFormulaError ? null : raw,
        source: 'text',
        isFormula,
        hasFormulaError,
        missingInlineFragment: false,
        warning: hasFormulaError
          ? `Column "${columnValue.id ?? 'unknown'}" returned formula error "${raw}"`
          : null
      };
    }
  }

  // 4. Fallback to JSON-encoded .value (e.g. "\"125.50\"" or "{\"number\":125.5}")
  if (columnValue.value !== undefined && columnValue.value !== null && columnValue.value !== '') {
    try {
      const parsed = typeof columnValue.value === 'string'
        ? JSON.parse(columnValue.value)
        : columnValue.value;

      let candidate = null;
      if (typeof parsed === 'string' || typeof parsed === 'number') {
        candidate = String(parsed).trim();
      } else if (parsed && typeof parsed === 'object') {
        if (parsed.number !== undefined && parsed.number !== null) candidate = String(parsed.number);
        else if (parsed.value !== undefined && parsed.value !== null) candidate = String(parsed.value);
        else if (parsed.text !== undefined && parsed.text !== null) candidate = String(parsed.text);
      }

      if (candidate && candidate.length > 0) {
        return {
          raw: candidate,
          source: 'value',
          isFormula,
          hasFormulaError: false,
          missingInlineFragment: false,
          warning: null
        };
      }
    } catch {
      const fallback = String(columnValue.value).trim();
      if (fallback.length > 0) {
        return {
          raw: fallback,
          source: 'value',
          isFormula,
          hasFormulaError: false,
          missingInlineFragment: false,
          warning: null
        };
      }
    }
  }

  return {
    raw: null,
    source: 'none',
    isFormula,
    hasFormulaError: false,
    missingInlineFragment: false,
    warning: null
  };
}

/**
 * Extracts a monday.com column value and parses it into exact integer cents + detected currency.
 *
 * @param {object | null | undefined} columnValue
 * @returns {{
 *   cents: number | null,
 *   detectedCurrency: string | null,
 *   raw: string | null,
 *   source: string,
 *   isFormula: boolean,
 *   hasFormulaError: boolean,
 *   missingInlineFragment: boolean,
 *   warning: string | null
 * }}
 */
export function extractFormulaNumberCents(columnValue) {
  const extracted = extractFormulaValue(columnValue);
  const cents = extracted.raw !== null ? parseMonetaryToCents(extracted.raw) : null;
  const detectedCurrency = extracted.raw !== null ? detectCurrencyFromString(extracted.raw) : null;

  return {
    cents,
    detectedCurrency,
    ...extracted
  };
}
