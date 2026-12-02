#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import {
  calculateInvoiceRollup,
  MONDAY_SUBITEMS_FORMULA_QUERY
} from '../src/index.js';

const VERSION = '1.0.0';

function printHelp() {
  console.log(`monday-rollup v${VERSION}
Exact-cent monday.com FormulaValue.display_value & multi-currency subitem rollup CLI.

Usage:
  monday-rollup <payload.json> [options]
  cat monday-response.json | monday-rollup [options]
  monday-rollup --query

Options:
  --query                     Print the recommended monday.com GraphQL query with FormulaValue.display_value
  --amount-col <id>           Subitem formula/amount column ID (default: "formula_total")
  --qty-col <id>              Optional subitem quantity column ID
  --unit-price-col <id>       Optional subitem unit price column ID
  --currency-col <id>         Optional subitem currency column ID
  --currency <code>           Default currency: USD, EUR, GBP, CAD, AUD, CHF (default: USD)
  --tax <percent>             Tax rate percentage (e.g. 8.25 or 19)
  --discount-percent <pct>    Invoice-level percentage discount
  --discount-amount <amt>     Invoice-level fixed discount amount (e.g. 25.00)
  -v, --version               Print version
  -h, --help                  Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    file: null,
    query: false,
    amountCol: 'formula_total',
    qtyCol: undefined,
    unitPriceCol: undefined,
    currencyCol: undefined,
    currency: 'USD',
    tax: 0,
    discountPercent: 0,
    discountAmount: 0,
    help: false,
    version: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '-v' || arg === '--version') opts.version = true;
    else if (arg === '--query') opts.query = true;
    else if (arg === '--amount-col') opts.amountCol = argv[++i];
    else if (arg === '--qty-col') opts.qtyCol = argv[++i];
    else if (arg === '--unit-price-col') opts.unitPriceCol = argv[++i];
    else if (arg === '--currency-col') opts.currencyCol = argv[++i];
    else if (arg === '--currency') opts.currency = argv[++i];
    else if (arg === '--tax') opts.tax = Number(argv[++i] ?? 0);
    else if (arg === '--discount-percent') opts.discountPercent = Number(argv[++i] ?? 0);
    else if (arg === '--discount-amount') opts.discountAmount = argv[++i] ?? 0;
    else if (!arg.startsWith('-')) opts.file = arg;
  }
  return opts;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (opts.version) {
    console.log(VERSION);
    process.exit(0);
  }
  if (opts.query) {
    console.log(MONDAY_SUBITEMS_FORMULA_QUERY);
    process.exit(0);
  }

  let raw = '';
  if (opts.file) {
    raw = readFileSync(opts.file, 'utf8');
  } else if (!process.stdin.isTTY) {
    raw = await readStdin();
  } else {
    printHelp();
    process.exit(1);
  }

  const parsed = JSON.parse(raw);

  // Accept full GraphQL envelope { data: { items: [...] } }, single monday item { subitems: [...] }, or { lineItems: [...] }
  let rollupInput;
  if (parsed?.data?.items?.[0]) {
    rollupInput = { item: parsed.data.items[0] };
  } else if (Array.isArray(parsed?.subitems)) {
    rollupInput = { item: parsed };
  } else if (Array.isArray(parsed?.lineItems)) {
    rollupInput = { ...parsed };
  } else if (Array.isArray(parsed)) {
    rollupInput = { lineItems: parsed };
  } else {
    throw new Error('Unrecognized input JSON. Provide a monday.com GraphQL response, item with subitems, or { lineItems: [...] }.');
  }

  const result = calculateInvoiceRollup({
    ...rollupInput,
    amountColumnId: opts.amountCol,
    quantityColumnId: opts.qtyCol,
    unitPriceColumnId: opts.unitPriceCol,
    currencyColumnId: opts.currencyCol,
    currency: rollupInput.currency ?? opts.currency,
    taxRatePercent: rollupInput.taxRatePercent ?? opts.tax,
    discountPercent: rollupInput.discountPercent ?? opts.discountPercent,
    discountAmount: rollupInput.discountAmount ?? opts.discountAmount
  });

  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
