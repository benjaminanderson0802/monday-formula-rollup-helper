# monday-formula-rollup-helper

[![CI](https://github.com/benjaminanderson0802/monday-formula-rollup-helper/actions/workflows/ci.yml/badge.svg)](https://github.com/benjaminanderson0802/monday-formula-rollup-helper/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-success.svg)](#)

**Zero-dependency Node.js 20+ ESM library & CLI** for extracting evaluated values from monday.com GraphQL `FormulaValue.display_value`, rolling up multi-currency subitems (`USD`, `EUR`, `GBP`, `CAD`, `AUD`, `CHF`) in **exact integer cents**, and computing invoice-ready JSON totals without IEEE-754 floating-point drift.

> **Interactive calculator (zero signup):** [Free Invoice Rollup Calculator](https://plugins.andersonfactory.com/invoice-rollup-calculator/)
> **Deep-dive guide:** [How to Fix Blank monday.com Formula Columns in PDF Exports](https://plugins.andersonfactory.com/fix-monday-graphql-formula-column-blank-pdf/)
> **Need 1-click branded PDF invoices straight from monday.com boards?** Check out **[RollupPDF for monday.com](https://plugins.andersonfactory.com/monday-rolluppdf/)**. Switching from another monday.com document tool? Get **10% off** with a competitor receipt using promo code `SWITCH10`.

---

## Why Legacy `.text` and `.value` Return `null` on monday.com Formula Columns

Every agency and developer building PDF invoices or billing syncs against the monday.com GraphQL API hits the same trap:

```graphql
# ❌ BROKEN: Formula columns return { text: null, value: null }
column_values {
  id
  text
  value
}
```

Because monday.com evaluates Formula columns dynamically, `.text` and `.value` are always `null` on `FormulaValue` nodes — causing blank line totals in generated PDFs. You **must** query the GraphQL inline fragment `... on FormulaValue { display_value }` (and `... on MirrorValue { display_value }` for mirrored subitem columns):

```graphql
# ✅ FIXED: Returns evaluated formula output on display_value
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
```

`monday-formula-rollup-helper`:
1. Safely extracts `FormulaValue.display_value` (with automatic diagnostics if the inline fragment was accidentally omitted, plus clean handling of `#DIV/0!` / `#ERROR` values).
2. Parses US (`$1,250.50`), European (`€1.250,50`), Swiss (`CHF 1'250.50`), and accounting negative (`($45.00)`) strings directly into **exact integer cents** — completely eliminating binary floating-point drift (`0.1 + 0.2 === 0.30000000000000004`).
3. Rolls up subitems across **`USD`, `EUR`, `GBP`, `CAD`, `AUD`, `CHF`** (isolated currency buckets or optional FX consolidation), applying line/invoice discounts, taxable vs. exempt line items, and commercial half-away-from-zero tax rounding.

---

## Quickstart

### Programmatic API (Node 20+ ESM + TypeScript `.d.ts`)

```js
import {
  extractFormulaNumberCents,
  calculateInvoiceRollup,
  MONDAY_SUBITEMS_FORMULA_QUERY
} from 'monday-formula-rollup-helper';

// 1. Safely read a FormulaValue column where .text and .value are null
const extracted = extractFormulaNumberCents({
  id: 'formula_total',
  type: 'formula',
  text: null,
  value: null,
  display_value: '€1.250,50'
});
// -> { cents: 125050, detectedCurrency: 'EUR', raw: '€1.250,50', source: 'display_value', ... }

// 2. Roll up a monday.com GraphQL item + subitems into invoice-ready JSON
const invoice = calculateInvoiceRollup({
  item: {
    id: '987654321',
    name: 'Q4 Product Sprint',
    subitems: [
      {
        id: '101',
        name: 'Architecture Audit',
        column_values: [
          { id: 'formula_total', type: 'formula', text: null, value: null, display_value: '$1,500.00' }
        ]
      },
      {
        id: '102',
        name: 'Early-Payment Credit',
        column_values: [
          { id: 'formula_total', type: 'formula', text: null, value: null, display_value: '($150.00)' }
        ]
      }
    ]
  },
  amountColumnId: 'formula_total',
  currency: 'USD',
  taxRatePercent: 8.25
});

console.log(invoice.totals);
/*
{
  subtotalCents: 135000,
  taxCents: 11138,
  totalCents: 146138,
  subtotal: '1350.00',
  tax: '111.38',
  total: '1461.38',
  formattedTotal: '$1,461.38',
  ...
}
*/
```

### Multi-Currency Subitem Rollup

Subitems in different currencies (`USD`, `EUR`, `GBP`, `CAD`, `AUD`, `CHF`) are automatically grouped into separate exact-cent buckets so mixed currencies are never blindly summed — or pass `baseCurrency` + `fxRates` to produce an exact consolidated total alongside the native buckets:

```js
const multi = calculateInvoiceRollup({
  baseCurrency: 'USD',
  fxRates: { EUR: 1.1, CHF: 1.15 },
  lineItems: [
    { description: 'US Cloud Ops', amount: '1000.00', currency: 'USD' },
    { description: 'EU Workshop', amount: '€500,00', currency: 'EUR' },
    { description: 'Swiss Advisory', amount: "CHF 200.00", currency: 'CHF' }
  ]
});
// multi.totals.total === '1780.00' (USD)
// multi.byCurrency.EUR.totals.total === '500.00'
```

### CLI Usage

```bash
# Print the exact monday.com GraphQL query with FormulaValue.display_value
node ./bin/cli.js --query

# Pipe a monday.com GraphQL JSON response and compute exact-cent invoice JSON
cat monday-item.json | node ./bin/cli.js --amount-col formula_total --currency EUR --tax 19
```

---

## Testing

Uses Node's built-in `node:test` runner — zero dev dependencies required:

```bash
npm test
```

---

## Related Tools & Guides

- **[Free Invoice Rollup Calculator](https://plugins.andersonfactory.com/invoice-rollup-calculator/)** — Interactive browser calculator for exact-cent subitem rollups, discounts, and multi-currency taxes.
- **[Fix Blank monday.com Formula Columns in PDFs](https://plugins.andersonfactory.com/fix-monday-graphql-formula-column-blank-pdf/)** — Technical walkthrough of `FormulaValue.display_value` and GraphQL inline fragments.
- **[RollupPDF for monday.com](https://plugins.andersonfactory.com/monday-rolluppdf/)** — Automated multi-currency subitem rollups and branded PDF invoice generation directly inside monday.com. Use code `SWITCH10` with a competitor receipt for 10% off.

---

## License

MIT © [Anderson Education LLC](./LICENSE)
