import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  SUPPORTED_CURRENCIES,
  parseMonetaryToCents,
  centsToDecimalString,
  formatCurrency,
  applyPercentCents,
  roundHalfAwayFromZero,
  extractFormulaValue,
  extractFormulaNumberCents,
  calculateInvoiceRollup,
  MONDAY_SUBITEMS_FORMULA_QUERY
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = join(__dirname, '..', 'bin', 'cli.js');

describe('monday.com FormulaValue.display_value extraction (null .text immunity)', () => {
  it('extracts FormulaValue.display_value even when legacy .text and .value are null', () => {
    const col = {
      id: 'formula_total',
      type: 'formula',
      __typename: 'FormulaValue',
      text: null,
      value: null,
      display_value: '$1,250.50'
    };
    const res = extractFormulaNumberCents(col);
    assert.equal(res.source, 'display_value');
    assert.equal(res.raw, '$1,250.50');
    assert.equal(res.cents, 125050);
    assert.equal(res.detectedCurrency, 'USD');
    assert.equal(res.missingInlineFragment, false);
    assert.equal(res.warning, null);
  });

  it('emits actionable diagnostic warning when FormulaValue inline fragment was omitted', () => {
    const brokenCol = {
      id: 'formula_subtotal',
      type: 'formula',
      text: null,
      value: null
    };
    const res = extractFormulaValue(brokenCol);
    assert.equal(res.raw, null);
    assert.equal(res.missingInlineFragment, true);
    assert.match(res.warning, /\.\.\. on FormulaValue \{ display_value \}/);
  });

  it('handles monday.com formula error strings cleanly without NaN propagation', () => {
    for (const errToken of ['#DIV/0!', '#ERROR', '#VALUE!', 'NaN']) {
      const res = extractFormulaNumberCents({
        id: 'formula_rate',
        type: 'formula',
        text: null,
        value: null,
        display_value: errToken
      });
      assert.equal(res.hasFormulaError, true);
      assert.equal(res.cents, null);
      assert.match(res.warning, /formula error/i);
    }
  });

  it('falls back to .text and JSON .value for non-formula Numbers columns', () => {
    const fromText = extractFormulaNumberCents({
      id: 'numbers_qty',
      type: 'numbers',
      text: '49.95',
      value: '"49.95"'
    });
    assert.equal(fromText.source, 'text');
    assert.equal(fromText.cents, 4995);

    const fromValue = extractFormulaNumberCents({
      id: 'numbers_only_val',
      type: 'numbers',
      text: null,
      value: '"120.75"'
    });
    assert.equal(fromValue.source, 'value');
    assert.equal(fromValue.cents, 12075);
  });

  it('exports ready-to-use GraphQL query containing FormulaValue & MirrorValue fragments', () => {
    assert.match(MONDAY_SUBITEMS_FORMULA_QUERY, /\.\.\. on FormulaValue \{\s*display_value\s*\}/);
    assert.match(MONDAY_SUBITEMS_FORMULA_QUERY, /\.\.\. on MirrorValue \{\s*display_value\s*\}/);
  });
});

describe('Exact-cent integer math & IEEE-754 drift immunity', () => {
  it('prevents 0.1 + 0.2 floating-point drift (exact 30 cents / "0.30")', () => {
    const rollup = calculateInvoiceRollup({
      currency: 'USD',
      lineItems: [
        { description: 'API call tier A', amount: 0.1 },
        { description: 'API call tier B', amount: 0.2 }
      ]
    });
    assert.equal(rollup.totals.subtotalCents, 30);
    assert.equal(rollup.totals.subtotal, '0.30');
    assert.equal(rollup.totals.totalCents, 30);
    assert.equal(rollup.totals.total, '0.30');
    assert.notEqual(rollup.totals.total, String(0.1 + 0.2));
  });

  it('parses US, European comma-decimal, Swiss apostrophe, and accounting negative formats', () => {
    assert.equal(parseMonetaryToCents('$1,250.50'), 125050);
    assert.equal(parseMonetaryToCents('€1.250,50'), 125050);
    assert.equal(parseMonetaryToCents("CHF 1'250.50"), 125050);
    assert.equal(parseMonetaryToCents('£99.99'), 9999);
    assert.equal(parseMonetaryToCents('($45.25)'), -4525);
    assert.equal(parseMonetaryToCents('-19.95'), -1995);
    assert.equal(parseMonetaryToCents('1.005'), 101); // half away from zero
    assert.equal(parseMonetaryToCents('-1.005'), -101);
  });

  it('rounds commercial half-away-from-zero cleanly on percentage tax and discounts', () => {
    assert.equal(roundHalfAwayFromZero(5, 2), 3);
    assert.equal(roundHalfAwayFromZero(-5, 2), -3);
    // $10.00 * 8.25% = $0.825 -> rounds half-up to 83 cents
    assert.equal(applyPercentCents(1000, 8.25), 83);
    // €100.00 * 19% = €19.00 -> 1900 cents
    assert.equal(applyPercentCents(10000, 19), 1900);
    assert.equal(centsToDecimalString(-4505), '-45.05');
  });
});

describe('Multi-currency support (USD, EUR, GBP, CAD, AUD, CHF)', () => {
  it('supports all 6 required currencies with exact formatting', () => {
    const codes = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF'];
    assert.deepEqual(Object.keys(SUPPORTED_CURRENCIES), codes);

    for (const code of codes) {
      const rollup = calculateInvoiceRollup({
        currency: code,
        lineItems: [
          { description: 'Design Sprint', amount: '1250.50' },
          { description: 'QA Audit', amount: '249.50' }
        ]
      });
      assert.equal(rollup.currency, code);
      assert.equal(rollup.totals.totalCents, 150000);
      assert.equal(rollup.totals.total, '1500.00');
      assert.equal(rollup.totals.formattedTotal, formatCurrency(150000, code));
    }
  });

  it('separates mixed-currency subitems into isolated exact-cent buckets without corrupting totals', () => {
    const rollup = calculateInvoiceRollup({
      lineItems: [
        { description: 'US Cloud Hosting', amount: '400.00', currency: 'USD' },
        { description: 'DE Localization', amount: '€1.200,00', currency: 'EUR' },
        { description: 'UK Legal Review', amount: '350.50', currency: 'GBP' },
        { description: 'US Support Retainer', amount: '100.00', currency: 'USD' }
      ]
    });

    assert.equal(rollup.invoiceMeta.isMultiCurrency, true);
    assert.equal(rollup.currency, null);
    assert.deepEqual(rollup.currencies, ['USD', 'EUR', 'GBP']);
    assert.equal(rollup.byCurrency.USD.totals.totalCents, 50000);
    assert.equal(rollup.byCurrency.EUR.totals.totalCents, 120000);
    assert.equal(rollup.byCurrency.GBP.totals.totalCents, 35050);
  });

  it('consolidates multi-currency subitems into a single baseCurrency when fxRates are provided', () => {
    const rollup = calculateInvoiceRollup({
      baseCurrency: 'USD',
      fxRates: { EUR: 1.1, CHF: 1.15 },
      lineItems: [
        { description: 'US Retainer', amount: '1000.00', currency: 'USD' },
        { description: 'EU Workshop', amount: '500.00', currency: 'EUR' },
        { description: 'Swiss Advisory', amount: '200.00', currency: 'CHF' }
      ]
    });

    // 1000.00 + (500 * 1.10 = 550.00) + (200 * 1.15 = 230.00) = 1780.00 USD
    assert.equal(rollup.currency, 'USD');
    assert.equal(rollup.totals.totalCents, 178000);
    assert.equal(rollup.totals.total, '1780.00');
    assert.equal(rollup.byCurrency.EUR.totals.totalCents, 50000);
    assert.equal(rollup.byCurrency.CHF.totals.totalCents, 20000);
  });

  it('rejects unsupported currency codes loudly', () => {
    assert.throws(
      () => calculateInvoiceRollup({ currency: 'XYZ', lineItems: [{ amount: '10.00' }] }),
      /Unsupported currency/
    );
  });
});

describe('Tax, discounts, and negative credits/adjustments', () => {
  it('handles negative credit memos and accounting-parenthesis adjustments accurately', () => {
    const rollup = calculateInvoiceRollup({
      currency: 'USD',
      taxRatePercent: 10,
      lineItems: [
        { description: 'Implementation Phase 1', amount: '1000.00' },
        { description: 'SLA Downtime Credit', amount: '($150.00)' },
        { description: 'Promo Rebate', amount: '-50.00' }
      ]
    });

    // 1000 - 150 - 50 = 800.00 subtotal; 10% tax = 80.00; total = 880.00
    assert.equal(rollup.totals.subtotalCents, 80000);
    assert.equal(rollup.totals.taxCents, 8000);
    assert.equal(rollup.totals.totalCents, 88000);
    assert.equal(rollup.totals.total, '880.00');
  });

  it('combines line-level discounts, invoice-level discounts, and mixed taxable/exempt items', () => {
    const rollup = calculateInvoiceRollup({
      currency: 'EUR',
      taxRatePercent: 19,
      discountAmount: '50.00',
      lineItems: [
        { description: 'SaaS Annual License', amount: '1000.00', discountPercent: 10, taxable: true }, // net 900.00
        { description: 'Pass-through Gov Filing Fee', amount: '100.00', taxable: false } // net 100.00
      ]
    });

    // Line net subtotal = 1000.00 (900 taxable + 100 exempt)
    // Invoice fixed discount = 50.00 -> proportional taxable share = 50 * 900 / 1000 = 45.00
    // Taxable base after discount = 900 - 45 = 855.00
    // 19% VAT on 855.00 = 162.45 (16245 cents)
    // Subtotal after discount = 950.00; total = 950.00 + 162.45 = 1112.45
    assert.equal(rollup.totals.lineDiscountCents, 10000);
    assert.equal(rollup.totals.invoiceDiscountCents, 5000);
    assert.equal(rollup.totals.discountCents, 15000);
    assert.equal(rollup.totals.subtotalCents, 95000);
    assert.equal(rollup.totals.taxableSubtotalCents, 85500);
    assert.equal(rollup.totals.taxCents, 16245);
    assert.equal(rollup.totals.totalCents, 111245);
    assert.equal(rollup.totals.total, '1112.45');
  });

  it('supports invoice-level percentage discounts and fractional quantities', () => {
    const rollup = calculateInvoiceRollup({
      currency: 'CAD',
      discountPercent: 15,
      taxRatePercent: 5,
      lineItems: [
        { description: 'Senior Engineering (2.5 hrs)', quantity: 2.5, unitPrice: '150.00' } // 375.00
      ]
    });

    // 375.00 - 15% (56.25) = 318.75; 5% GST on 318.75 = 15.9375 -> 15.94 (1594 cents)
    // Total = 318.75 + 15.94 = 334.69
    assert.equal(rollup.totals.grossSubtotalCents, 37500);
    assert.equal(rollup.totals.discountCents, 5625);
    assert.equal(rollup.totals.subtotalCents, 31875);
    assert.equal(rollup.totals.taxCents, 1594);
    assert.equal(rollup.totals.totalCents, 33469);
  });
});

describe('End-to-end monday.com GraphQL item + subitems rollup', () => {
  it('rolls up monday.com subitems using FormulaValue.display_value while text/value are null', () => {
    const mondayItem = {
      id: '987654321',
      name: 'Q4 Website Redesign — Acme Corp',
      subitems: [
        {
          id: '101',
          name: 'UX Discovery Workshop',
          column_values: [
            { id: 'formula_total', type: 'formula', text: null, value: null, display_value: '$1,500.00' }
          ]
        },
        {
          id: '102',
          name: 'Frontend Build (12.5 hrs @ $120)',
          column_values: [
            { id: 'formula_total', type: 'formula', text: null, value: null, display_value: '$1,500.00' }
          ]
        },
        {
          id: '103',
          name: 'Early Payment Credit',
          column_values: [
            { id: 'formula_total', type: 'formula', text: null, value: null, display_value: '-$200.00' }
          ]
        }
      ]
    };

    const invoice = calculateInvoiceRollup({
      item: mondayItem,
      amountColumnId: 'formula_total',
      currency: 'USD',
      taxRatePercent: 8.25
    });

    // Subtotal: 1500 + 1500 - 200 = 2800.00
    // Tax: 2800.00 * 8.25% = 231.00
    // Total: 3031.00
    assert.equal(invoice.invoiceMeta.itemId, '987654321');
    assert.equal(invoice.lineItems.length, 3);
    assert.equal(invoice.totals.subtotalCents, 280000);
    assert.equal(invoice.totals.taxCents, 23100);
    assert.equal(invoice.totals.totalCents, 303100);
    assert.equal(invoice.totals.formattedTotal, '$3,031.00');
    assert.equal(invoice.warnings.length, 0);
  });

  it('falls back to quantity x unit_price when a subitem formula column is empty', () => {
    const mondayItem = {
      id: '555',
      name: 'Retainer Invoice',
      subitems: [
        {
          id: '201',
          name: 'Advisory Hours',
          column_values: [
            { id: 'formula_total', type: 'formula', text: null, value: null, display_value: '' },
            { id: 'qty', type: 'numbers', text: '3.5', value: '"3.5"' },
            { id: 'unit_price', type: 'numbers', text: '200.00', value: '"200.00"' }
          ]
        }
      ]
    };

    const invoice = calculateInvoiceRollup({
      item: mondayItem,
      amountColumnId: 'formula_total',
      quantityColumnId: 'qty',
      unitPriceColumnId: 'unit_price',
      currency: 'AUD'
    });

    assert.equal(invoice.totals.totalCents, 70000);
    assert.equal(invoice.lineItems[0].source, 'computed_qty_x_unit_price');
  });
});

describe('CLI integration', () => {
  it('prints the FormulaValue GraphQL query template via --query', () => {
    const out = execFileSync(process.execPath, [CLI_PATH, '--query'], { encoding: 'utf8' });
    assert.match(out, /\.\.\. on FormulaValue/);
    assert.match(out, /display_value/);
  });

  it('reads monday.com GraphQL response JSON from stdin and outputs invoice-ready JSON', () => {
    const payload = JSON.stringify({
      data: {
        items: [
          {
            id: '42',
            name: 'Agency Sprint',
            subitems: [
              {
                id: '421',
                name: 'Milestone 1',
                column_values: [
                  { id: 'formula_total', type: 'formula', text: null, value: null, display_value: '0.10' }
                ]
              },
              {
                id: '422',
                name: 'Milestone 2',
                column_values: [
                  { id: 'formula_total', type: 'formula', text: null, value: null, display_value: '0.20' }
                ]
              }
            ]
          }
        ]
      }
    });

    const out = execFileSync(process.execPath, [CLI_PATH, '--currency', 'EUR', '--tax', '19'], {
      input: payload,
      encoding: 'utf8'
    });

    const parsed = JSON.parse(out);
    assert.equal(parsed.currency, 'EUR');
    assert.equal(parsed.totals.subtotalCents, 30);
    assert.equal(parsed.totals.subtotal, '0.30');
    assert.equal(parsed.totals.taxCents, 6); // 30 * 0.19 = 5.7 -> 6 cents
    assert.equal(parsed.totals.totalCents, 36);
  });
});
