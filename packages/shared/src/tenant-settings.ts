import { z } from 'zod';

/**
 * Per-tenant operating settings (SRS 2.5 "configuration over customisation").
 * Everything companies legitimately do differently is a value here, never code.
 * Stored as JSONB; parsed through this schema on every read so new keys get
 * defaults without a data migration.
 */
export const tenantSettingsSchema = z
  .object({
    defaultLocale: z.enum(['ar', 'en']).default('ar'),

    /** FR-OFF-06/07: two independent thresholds for an unsynced till. */
    offline: z
      .object({
        alertAfterHours: z.number().int().min(1).max(720).default(24),
        lockAfterHours: z.number().int().min(1).max(2160).default(72),
      })
      .default({ alertAfterHours: 24, lockAfterHours: 72 })
      .refine((o) => o.lockAfterHours > o.alertAfterHours, {
        message: 'lockAfterHours must be greater than alertAfterHours',
        path: ['lockAfterHours'],
      }),

    /** FR-RET-01/03 */
    returns: z
      .object({
        windowDays: z.number().int().min(0).max(365).default(14),
        receiptRequired: z.boolean().default(true),
        /** Refund at any branch (same currency) or only at the selling branch. */
        allowAnyBranch: z.boolean().default(false),
      })
      .default({ windowDays: 14, receiptRequired: true, allowAnyBranch: false }),

    /** FR-RET-02/03 */
    exchanges: z
      .object({
        windowDays: z.number().int().min(0).max(365).default(30),
        allowAnyBranch: z.boolean().default(true),
      })
      .default({ windowDays: 30, allowAnyBranch: true }),

    /** FR-RES-04 */
    reservations: z.object({ holdHours: z.number().int().min(1).max(720).default(48) }).default({ holdHours: 48 }),

    /** SRS 5.1-5.4: which inventory processes the company uses and report thresholds. */
    inventory: z
      .object({
        /** FR-PUR-01: purchase orders from suppliers. */
        purchasing: z.boolean().default(true),
        /** FR-PUR-02: manufactured / own stock received with a stock-in document. */
        manufacturing: z.boolean().default(true),
        /** FR-TRF-02: false = dispatch and receipt are confirmed separately (goods in transit). */
        autoReceiveTransfers: z.boolean().default(false),
        /** FR-REP-03 */
        lowStockThreshold: z.number().int().min(0).max(1000).default(2),
        slowMovingDays: z.number().int().min(7).max(365).default(60),
      })
      .default({ purchasing: true, manufacturing: true, autoReceiveTransfers: false, lowStockThreshold: 2, slowMovingDays: 60 }),

    /** SRS 3.3 (M4 hardening): "four eyes" - nobody approves a request they submitted. */
    approvals: z.object({ fourEyes: z.boolean().default(false) }).default({ fourEyes: false }),

    /** SRS 6.1 / 6.2: cashbox and expenses. */
    cash: z
      .object({
        /** A cashbox count short by more than this (major units, any currency) raises an alert. 0 = any shortage. */
        shortageAlertAbove: z.number().min(0).max(100000).default(0),
        /** Expenses need a receipt photo before they can be approved/paid. */
        receiptRequired: z.boolean().default(false),
      })
      .default({ shortageAlertAbove: 0, receiptRequired: false }),

    /** Section 9.3: receipt format is data, not code. */
    receipt: z
      .object({
        paperWidthMm: z.union([z.literal(58), z.literal(80)]).default(80),
        header: z.string().max(200).default(''),
        footer: z.string().max(200).default(''),
        showLogo: z.boolean().default(true),
        fields: z
          .array(z.enum(['branch', 'cashier', 'customer', 'barcode', 'sizeColour', 'discount', 'returnPolicy']))
          .default(['branch', 'cashier', 'sizeColour', 'discount', 'returnPolicy']),
      })
      .default({
        paperWidthMm: 80,
        header: '',
        footer: '',
        showLogo: true,
        fields: ['branch', 'cashier', 'sizeColour', 'discount', 'returnPolicy'],
      }),

    /** Section 9.3: barcode sticker format. */
    labels: z
      .object({
        widthMm: z.number().min(20).max(120).default(40),
        heightMm: z.number().min(10).max(80).default(25),
        fields: z
          .array(z.enum(['productName', 'size', 'colour', 'price', 'barcode', 'sku']))
          .default(['productName', 'size', 'colour', 'price', 'barcode']),
      })
      .default({ widthMm: 40, heightMm: 25, fields: ['productName', 'size', 'colour', 'price', 'barcode'] }),
  })
  .strict();

export type TenantSettings = z.infer<typeof tenantSettingsSchema>;

/** Settings PATCH bodies are deep-merged onto the current value, then re-validated. */
export const tenantSettingsPatchSchema = z.record(z.string(), z.unknown());

export const DEFAULT_TENANT_SETTINGS: TenantSettings = tenantSettingsSchema.parse({});
