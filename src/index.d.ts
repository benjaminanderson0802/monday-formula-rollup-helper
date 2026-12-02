export type SupportedCurrency = 'USD' | 'EUR' | 'GBP' | 'CAD' | 'AUD' | 'CHF';

export interface CurrencySpec {
  readonly code: SupportedCurrency;
  readonly symbol: string;
  readonly minorUnit: 2;
  readonly defaultLocale: string;
}

export interface MondayColumnValue {
  id?: string;
  type?: string;
  __typename?: string;
  text?: string | null;
  value?: string | null;
  display_value?: string | null;
}

export interface MondaySubitem {
  id?: string | number;
  name?: string;
  column_values?: MondayColumnValue[];
}

export interface MondayItem {
  id?: string | number;
  name?: string;
  column_values?: MondayColumnValue[];
  subitems?: MondaySubitem[];
}

export interface ExtractedFormulaValue {
  raw: string | null;
  source: 'display_value' | 'text' | 'value' | 'none';
  isFormula: boolean;
  hasFormulaError: boolean;
  missingInlineFragment: boolean;
  warning: string | null;
}

export interface ExtractedFormulaCents extends ExtractedFormulaValue {
  cents: number | null;
  detectedCurrency: SupportedCurrency | null;
}

export interface RollupLineItemInput {
  id?: string | null;
  description?: string;
  quantity?: number | string;
  unitPrice?: number | string;
  unitPriceCents?: number;
  amount?: number | string;
  amountCents?: number;
  currency?: SupportedCurrency;
  taxable?: boolean;
  discountPercent?: number;
  source?: string;
}

export interface NormalizedLineItem {
  id: string | null;
  description: string;
  quantity: number | string;
  currency: SupportedCurrency;
  grossCents: number;
  lineDiscountCents: number;
  netCents: number;
  netAmount: string;
  formattedNet: string;
  taxable: boolean;
  source: string;
}

export interface CurrencyTotals {
  grossSubtotalCents: number;
  lineDiscountCents: number;
  invoiceDiscountCents: number;
  discountCents: number;
  subtotalCents: number;
  taxableSubtotalCents: number;
  taxRatePercent: number;
  taxCents: number;
  totalCents: number;
  subtotal: string;
  discount: string;
  tax: string;
  total: string;
  formattedSubtotal: string;
  formattedDiscount: string;
  formattedTax: string;
  formattedTotal: string;
}

export interface CurrencyRollupBucket {
  currency: SupportedCurrency;
  lineItemCount: number;
  lineItems: NormalizedLineItem[];
  totals: CurrencyTotals;
}

export interface InvoiceRollupInput {
  item?: MondayItem;
  invoiceId?: string;
  invoiceName?: string;
  lineItems?: RollupLineItemInput[];
  amountColumnId?: string;
  quantityColumnId?: string;
  unitPriceColumnId?: string;
  currencyColumnId?: string;
  taxableColumnId?: string;
  currency?: SupportedCurrency;
  taxRatePercent?: number;
  discountPercent?: number;
  discountAmount?: number | string;
  discountCents?: number;
  baseCurrency?: SupportedCurrency;
  fxRates?: Partial<Record<SupportedCurrency, number | string>>;
  locale?: string;
}

export interface InvoiceRollupResult {
  invoiceMeta: {
    itemId: string | number | null;
    itemName: string | null;
    supportedCurrencies: SupportedCurrency[];
    isMultiCurrency: boolean;
  };
  currency: SupportedCurrency | null;
  currencies: SupportedCurrency[];
  lineItems: NormalizedLineItem[];
  totals: CurrencyTotals | null;
  byCurrency: Partial<Record<SupportedCurrency, CurrencyRollupBucket>>;
  consolidated: CurrencyRollupBucket | null;
  warnings: string[];
}

export declare const SUPPORTED_CURRENCIES: Readonly<Record<SupportedCurrency, CurrencySpec>>;
export declare const MONDAY_SUBITEMS_FORMULA_QUERY: string;

export declare function normalizeCurrency(code: string): SupportedCurrency;
export declare function detectCurrencyFromString(raw: string): SupportedCurrency | null;
export declare function roundHalfAwayFromZero(numerator: number | bigint, denominator: number | bigint): number;
export declare function parseMonetaryToCents(input: string | number | null | undefined): number | null;
export declare function centsToDecimalString(cents: number): string;
export declare function formatCurrency(cents: number, currency?: SupportedCurrency, locale?: string): string;
export declare function applyPercentCents(baseCents: number, ratePercent: number | string): number;

export declare function extractFormulaValue(columnValue: MondayColumnValue | null | undefined): ExtractedFormulaValue;
export declare function extractFormulaNumberCents(columnValue: MondayColumnValue | null | undefined): ExtractedFormulaCents;

export declare function multiplyCentsByQuantity(unitPriceCents: number, quantity: number | string): number;
export declare function convertCentsWithRate(cents: number, rate: number | string): number;
export declare function extractSubitemLineItems(
  mondayItem: MondayItem,
  mapping?: {
    amountColumnId?: string;
    quantityColumnId?: string;
    unitPriceColumnId?: string;
    currencyColumnId?: string;
    taxableColumnId?: string;
    defaultCurrency?: SupportedCurrency;
  }
): { lineItems: RollupLineItemInput[]; warnings: string[] };

export declare function calculateInvoiceRollup(input?: InvoiceRollupInput): InvoiceRollupResult;
