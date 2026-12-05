import type { MovementReason } from '@mbr/shared';
import type { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely';

/**
 * Kysely table types. Column names are camelCase here and snake_case in
 * Postgres; the CamelCasePlugin translates between them.
 */
type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type CreatedAt = ColumnType<Date, never, never>;
/** numeric columns come back from `pg` as strings to keep exact precision. */
type Numeric = ColumnType<string, string | number, string | number>;

export interface PlansTable {
  id: Generated<string>;
  code: string;
  nameEn: string;
  nameAr: string;
  priceMonthly: Numeric;
  priceCurrency: Generated<string>;
  maxBranches: number | null;
  maxWarehouses: number | null;
  maxUsers: number | null;
  features: Generated<string[]>;
  isActive: Generated<boolean>;
  sortOrder: Generated<number>;
  createdAt: CreatedAt;
  updatedAt: Timestamp;
}

export interface TenantsTable {
  id: Generated<string>;
  slug: string;
  name: string;
  planId: string;
  status: Generated<'active' | 'suspended'>;
  createdAt: CreatedAt;
  updatedAt: Timestamp;
}

export interface PermissionsTable {
  code: string;
  module: string;
  scope: 'tenant' | 'location';
  milestone: number;
  nameEn: string;
  nameAr: string;
}

export interface TenantSettingsTable {
  tenantId: string;
  settings: ColumnType<Record<string, unknown>, string, string>;
  updatedAt: Timestamp;
}

export interface TenantCountersTable {
  tenantId: string;
  name: string;
  value: ColumnType<string, string | number, string | number>;
}

export interface UsersTable {
  id: Generated<string>;
  tenantId: string;
  email: string;
  fullName: string;
  passwordHash: string;
  locale: Generated<'ar' | 'en'>;
  isActive: Generated<boolean>;
  isOwner: Generated<boolean>;
  lastLoginAt: Date | null;
  createdAt: CreatedAt;
  updatedAt: Timestamp;
}

export interface RolesTable {
  id: Generated<string>;
  tenantId: string;
  name: string;
  description: string | null;
  isSystem: Generated<boolean>;
  createdAt: CreatedAt;
  updatedAt: Timestamp;
}

export interface RolePermissionsTable {
  tenantId: string;
  roleId: string;
  permissionCode: string;
}

export interface LocationsTable {
  id: Generated<string>;
  tenantId: string;
  type: 'branch' | 'warehouse';
  code: string;
  nameEn: string;
  nameAr: string;
  currency: string | null;
  city: string | null;
  address: string | null;
  phone: string | null;
  timezone: Generated<string>;
  isActive: Generated<boolean>;
  createdAt: CreatedAt;
  updatedAt: Timestamp;
}

export interface RoleAssignmentsTable {
  id: Generated<string>;
  tenantId: string;
  userId: string;
  roleId: string;
  allLocations: Generated<boolean>;
  createdAt: CreatedAt;
}

export interface RoleAssignmentLocationsTable {
  tenantId: string;
  assignmentId: string;
  locationId: string;
}

export interface RefreshTokensTable {
  id: Generated<string>;
  tenantId: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: CreatedAt;
}

export interface AuditLogsTable {
  id: Generated<string>;
  tenantId: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  locationId: string | null;
  before: ColumnType<unknown, string | null, never>;
  after: ColumnType<unknown, string | null, never>;
  ip: string | null;
  createdAt: CreatedAt;
}

export interface CategoriesTable {
  id: Generated<string>;
  tenantId: string;
  nameEn: string;
  nameAr: string;
  parentId: string | null;
  createdAt: CreatedAt;
}

export interface SizesTable {
  id: Generated<string>;
  tenantId: string;
  code: string;
  sortOrder: Generated<number>;
}

export interface ColoursTable {
  id: Generated<string>;
  tenantId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  hex: string | null;
}

export interface SeasonsTable {
  id: Generated<string>;
  tenantId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  createdAt: CreatedAt;
}

export interface CollectionsTable {
  id: Generated<string>;
  tenantId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  seasonId: string | null;
  createdAt: CreatedAt;
}

export interface ProductsTable {
  id: Generated<string>;
  tenantId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  description: string | null;
  categoryId: string | null;
  seasonId: string | null;
  collectionId: string | null;
  maxDiscountPct: Numeric;
  isReturnable: Generated<boolean>;
  isExchangeable: Generated<boolean>;
  isActive: Generated<boolean>;
  createdAt: CreatedAt;
  updatedAt: Timestamp;
}

export interface ProductVariantsTable {
  id: Generated<string>;
  tenantId: string;
  productId: string;
  sizeId: string;
  colourId: string;
  sku: string;
  barcode: string;
  isActive: Generated<boolean>;
  createdAt: CreatedAt;
  updatedAt: Generated<Date>;
}

export interface PriceListsTable {
  id: Generated<string>;
  tenantId: string;
  currency: string;
  name: string;
  createdAt: CreatedAt;
}

export interface VariantPricesTable {
  tenantId: string;
  priceListId: string;
  variantId: string;
  price: Numeric;
  updatedAt: Timestamp;
}

// ------------------------------------------------------------------ M2: POS
type Json = ColumnType<Record<string, unknown>, string, string>;
type NullableTs = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type NullableNumeric = ColumnType<string | null, string | number | null | undefined, string | number | null>;

export interface StockLevelsTable {
  tenantId: string;
  locationId: string;
  variantId: string;
  onHand: number;
  reserved: Generated<number>;
  updatedAt: Generated<Date>;
}

export interface StockMovementsTable {
  id: Generated<string>;
  tenantId: string;
  locationId: string;
  variantId: string;
  qty: number;
  reason: MovementReason;
  bucket: Generated<'on_hand' | 'reserved'>;
  refType: string | null;
  refId: string | null;
  userId: string | null;
  createdAt: CreatedAt;
}

export interface PosDevicesTable {
  tenantId: string;
  id: string;
  locationId: string;
  code: string;
  name: string;
  registeredBy: string | null;
  appVersion: string | null;
  lastSyncAt: NullableTs;
  lastSeq: ColumnType<string, string | number | undefined, string | number>;
  pendingCount: Generated<number>;
  oldestPendingAt: NullableTs;
  isActive: Generated<boolean>;
  createdAt: CreatedAt;
}

export interface CustomersTable {
  tenantId: string;
  id: string;
  name: string;
  mobile: string;
  createdAt: CreatedAt;
}

export interface ShiftsTable {
  tenantId: string;
  id: string;
  locationId: string;
  deviceId: string;
  currency: string;
  status: Generated<'open' | 'closed'>;
  openedBy: string;
  openedAt: Timestamp;
  openingFloat: Numeric;
  closedBy: string | null;
  closedAt: NullableTs;
  countedCash: NullableNumeric;
  expectedCash: NullableNumeric;
  variance: NullableNumeric;
  closeNote: string | null;
  syncedAt: Generated<Date>;
}

export interface SalesTable {
  tenantId: string;
  id: string;
  receiptNo: string;
  kind: 'sale' | 'return' | 'exchange';
  locationId: string;
  deviceId: string;
  shiftId: string;
  cashierId: string;
  customerId: string | null;
  originalSaleId: string | null;
  currency: string;
  subtotal: Numeric;
  discountTotal: Numeric;
  total: Numeric;
  occurredAt: Timestamp;
  syncedAt: Generated<Date>;
}

export interface SaleLinesTable {
  tenantId: string;
  id: string;
  saleId: string;
  lineNo: number;
  variantId: string;
  qty: number;
  unitPrice: Numeric;
  discountPct: Numeric;
  discountAmount: Numeric;
  lineTotal: Numeric;
  originalLineId: string | null;
}

export interface SalePaymentsTable {
  tenantId: string;
  saleId: string;
  seq: number;
  method: 'cash' | 'card' | 'ewallet';
  amount: Numeric;
  tendered: NullableNumeric;
  reference: string | null;
}

export interface SyncEventsTable {
  tenantId: string;
  eventId: string;
  deviceId: string;
  seq: ColumnType<string, string | number, string | number>;
  type: string;
  status: 'applied' | 'rejected';
  error: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  payload: ColumnType<unknown, string | null | undefined, string | null>;
  occurredAt: Timestamp;
  receivedAt: Generated<Date>;
}

export interface PosAlertsTable {
  tenantId: string;
  id: Generated<string>;
  locationId: string;
  deviceId: string | null;
  type: string;
  refType: string | null;
  refId: string | null;
  details: Json;
  createdAt: Generated<Date>;
  resolvedAt: NullableTs;
  resolvedBy: string | null;
}

// ---------------------------------------------------------------- M3 inventory
type Opt<T> = ColumnType<T | null, T | null | undefined, T | null>;

export interface SuppliersTable {
  tenantId: string;
  id: Generated<string>;
  code: string;
  name: string;
  phone: Opt<string>;
  email: Opt<string>;
  isActive: Generated<boolean>;
  createdAt: CreatedAt;
}

export interface PurchaseOrdersTable {
  tenantId: string;
  id: Generated<string>;
  number: string;
  supplierId: string;
  locationId: string;
  currency: string;
  status: Generated<'ordered' | 'partially_received' | 'received' | 'cancelled'>;
  expectedAt: Opt<string>;
  note: Opt<string>;
  createdBy: Opt<string>;
  createdAt: CreatedAt;
  updatedAt: Generated<Date>;
}

export interface PurchaseOrderLinesTable {
  tenantId: string;
  poId: string;
  lineNo: number;
  variantId: string;
  qtyOrdered: number;
  qtyReceived: Generated<number>;
  unitCost: Numeric;
}

export interface GoodsReceiptsTable {
  tenantId: string;
  id: Generated<string>;
  number: string;
  kind: 'purchase' | 'manufacture';
  purchaseOrderId: Opt<string>;
  supplierId: Opt<string>;
  locationId: string;
  currency: Opt<string>;
  invoiceNo: Opt<string>;
  note: Opt<string>;
  receivedBy: Opt<string>;
  receivedAt: Generated<Date>;
}

export interface GoodsReceiptLinesTable {
  tenantId: string;
  receiptId: string;
  lineNo: number;
  variantId: string;
  qty: number;
  qtyExpected: Opt<number>;
  unitCost: NullableNumeric;
}

export interface SupplierPaymentsTable {
  tenantId: string;
  id: Generated<string>;
  supplierId: string;
  currency: string;
  amount: Numeric;
  paidAt: ColumnType<string, string | undefined, string>;
  reference: Opt<string>;
  recordedBy: Opt<string>;
  createdAt: CreatedAt;
}

export interface WorkflowStagesTable {
  tenantId: string;
  process: string;
  stageNo: number;
  nameEn: string;
  nameAr: string;
  permissionCode: string;
  roleId: Opt<string>;
  side: string;
  minQty: Opt<number>;
  minValue: NullableNumeric;
  valueCurrency: Opt<string>;
}

export interface ApprovalRequestsTable {
  tenantId: string;
  id: Generated<string>;
  process: string;
  documentId: string;
  documentNumber: string;
  locationId: string;
  status: Generated<'pending' | 'approved' | 'rejected' | 'returned' | 'cancelled'>;
  currentStage: Generated<number>;
  stageCount: number;
  qty: Generated<number>;
  summary: Generated<string>;
  amount: NullableNumeric;
  currency: Opt<string>;
  requestedBy: Opt<string>;
  createdAt: Generated<Date>;
  decidedAt: Opt<Date>;
}

export interface ApprovalRequestStagesTable {
  tenantId: string;
  requestId: string;
  stageNo: number;
  nameEn: string;
  nameAr: string;
  permissionCode: string;
  roleId: Opt<string>;
  locationId: string;
}

export interface ApprovalActionsTable {
  id: Generated<string>;
  tenantId: string;
  requestId: string;
  stageNo: Opt<number>;
  action: 'submit' | 'approve' | 'reject' | 'return' | 'auto_approve' | 'cancel';
  actorId: Opt<string>;
  comment: Opt<string>;
  createdAt: Generated<Date>;
}

export interface ReservationsTable {
  tenantId: string;
  id: Generated<string>;
  number: string;
  sourceLocationId: string;
  requestingLocationId: string;
  variantId: string;
  qty: number;
  customerId: string;
  status: Generated<'pending_approval' | 'returned' | 'rejected' | 'held' | 'in_transit' | 'arrived' | 'expired' | 'cancelled'>;
  expiresAt: Opt<Date>;
  note: Opt<string>;
  requestedBy: Opt<string>;
  createdAt: Generated<Date>;
  updatedAt: Generated<Date>;
}

export interface TransfersTable {
  tenantId: string;
  id: Generated<string>;
  number: string;
  sourceLocationId: string;
  destinationLocationId: string;
  status: Generated<
    'draft' | 'pending_approval' | 'returned' | 'rejected' | 'approved' | 'in_transit' | 'partially_received' | 'received' | 'cancelled'
  >;
  reservationId: Opt<string>;
  note: Opt<string>;
  hasDiscrepancy: Generated<boolean>;
  requestedBy: Opt<string>;
  createdAt: Generated<Date>;
  updatedAt: Generated<Date>;
  approvedAt: Opt<Date>;
  dispatchedAt: Opt<Date>;
  dispatchedBy: Opt<string>;
  receivedAt: Opt<Date>;
  receivedBy: Opt<string>;
}

export interface TransferLinesTable {
  tenantId: string;
  transferId: string;
  lineNo: number;
  variantId: string;
  qtyRequested: number;
  qtyDispatched: Generated<number>;
  qtyReceived: Generated<number>;
}

export interface StockCountsTable {
  tenantId: string;
  id: Generated<string>;
  number: string;
  locationId: string;
  scope: 'full' | 'partial';
  status: Generated<'counting' | 'pending_approval' | 'returned' | 'approved' | 'rejected' | 'cancelled'>;
  note: Opt<string>;
  startedBy: Opt<string>;
  createdAt: Generated<Date>;
  updatedAt: Generated<Date>;
  submittedAt: Opt<Date>;
  decidedAt: Opt<Date>;
}

export interface StockCountLinesTable {
  tenantId: string;
  countId: string;
  variantId: string;
  countedQty: Generated<number>;
  bookQty: Opt<number>;
}

export interface Database {
  plans: PlansTable;
  tenants: TenantsTable;
  permissions: PermissionsTable;
  tenantSettings: TenantSettingsTable;
  tenantCounters: TenantCountersTable;
  users: UsersTable;
  roles: RolesTable;
  rolePermissions: RolePermissionsTable;
  locations: LocationsTable;
  roleAssignments: RoleAssignmentsTable;
  roleAssignmentLocations: RoleAssignmentLocationsTable;
  refreshTokens: RefreshTokensTable;
  auditLogs: AuditLogsTable;
  categories: CategoriesTable;
  sizes: SizesTable;
  colours: ColoursTable;
  seasons: SeasonsTable;
  collections: CollectionsTable;
  products: ProductsTable;
  productVariants: ProductVariantsTable;
  priceLists: PriceListsTable;
  variantPrices: VariantPricesTable;
  stockLevels: StockLevelsTable;
  stockMovements: StockMovementsTable;
  posDevices: PosDevicesTable;
  customers: CustomersTable;
  shifts: ShiftsTable;
  sales: SalesTable;
  saleLines: SaleLinesTable;
  salePayments: SalePaymentsTable;
  syncEvents: SyncEventsTable;
  posAlerts: PosAlertsTable;
  suppliers: SuppliersTable;
  purchaseOrders: PurchaseOrdersTable;
  purchaseOrderLines: PurchaseOrderLinesTable;
  goodsReceipts: GoodsReceiptsTable;
  goodsReceiptLines: GoodsReceiptLinesTable;
  supplierPayments: SupplierPaymentsTable;
  workflowStages: WorkflowStagesTable;
  approvalRequests: ApprovalRequestsTable;
  approvalRequestStages: ApprovalRequestStagesTable;
  approvalActions: ApprovalActionsTable;
  reservations: ReservationsTable;
  transfers: TransfersTable;
  transferLines: TransferLinesTable;
  stockCounts: StockCountsTable;
  stockCountLines: StockCountLinesTable;
  cashboxPeriods: CashboxPeriodsTable;
  cashboxMovements: CashboxMovementsTable;
  remittances: RemittancesTable;
  expenseCategories: ExpenseCategoriesTable;
  expenseLimits: ExpenseLimitsTable;
  expenses: ExpensesTable;
  exportJobs: ExportJobsTable;
}

// ---------------------------------------------------------------- M4: cash & reports

export interface CashboxPeriodsTable {
  tenantId: string;
  id: Generated<string>;
  number: string;
  locationId: string;
  currency: string;
  status: Generated<'open' | 'closed'>;
  openingBalance: Generated<string>;
  openedAt: Timestamp;
  closedAt: NullableTs;
  expectedCash: NullableNumeric;
  countedCash: NullableNumeric;
  variance: NullableNumeric;
  remitted: NullableNumeric;
  carriedOver: NullableNumeric;
  closedBy: Opt<string>;
  note: Opt<string>;
  createdAt: Generated<Date>;
  updatedAt: Generated<Date>;
}

export interface CashboxMovementsTable {
  id: Generated<string>;
  tenantId: string;
  periodId: string;
  locationId: string;
  currency: string;
  kind: 'opening' | 'shift_close' | 'expense' | 'count_variance' | 'remittance' | 'remittance_reversal';
  amount: Numeric;
  refType: Opt<string>;
  refId: Opt<string>;
  note: Opt<string>;
  userId: Opt<string>;
  createdAt: Timestamp;
}

export interface RemittancesTable {
  tenantId: string;
  id: Generated<string>;
  number: string;
  locationId: string;
  periodId: string;
  currency: string;
  amount: Numeric;
  destination: 'head_office' | 'bank';
  reference: Opt<string>;
  note: Opt<string>;
  status: Generated<'pending_approval' | 'returned' | 'in_transit' | 'received' | 'rejected' | 'cancelled'>;
  receivedAmount: NullableNumeric;
  receivedBy: Opt<string>;
  receivedAt: NullableTs;
  receivedNote: Opt<string>;
  requestedBy: Opt<string>;
  createdAt: Timestamp;
  updatedAt: Generated<Date>;
}

export interface ExpenseCategoriesTable {
  tenantId: string;
  id: Generated<string>;
  nameEn: string;
  nameAr: string;
  isActive: Generated<boolean>;
  createdAt: Generated<Date>;
}

export interface ExpenseLimitsTable {
  tenantId: string;
  locationId: string;
  perExpense: NullableNumeric;
  monthly: NullableNumeric;
  updatedAt: Generated<Date>;
}

export interface ExpensesTable {
  tenantId: string;
  id: Generated<string>;
  number: string;
  locationId: string;
  categoryId: string;
  currency: string;
  amount: Numeric;
  description: string;
  payee: Opt<string>;
  /** `date` column: kept as 'YYYY-MM-DD' text by the pg type parser. */
  spentOn: ColumnType<string, string, string>;
  status: Generated<'pending_approval' | 'returned' | 'paid' | 'rejected' | 'cancelled'>;
  overPerExpense: Generated<boolean>;
  overMonthly: Generated<boolean>;
  receiptKey: Opt<string>;
  receiptName: Opt<string>;
  receiptType: Opt<string>;
  receiptSize: Opt<number>;
  paidAt: NullableTs;
  periodId: Opt<string>;
  requestedBy: Opt<string>;
  createdAt: Timestamp;
  updatedAt: Generated<Date>;
}

export interface ExportJobsTable {
  tenantId: string;
  id: Generated<string>;
  report: string;
  format: 'xlsx' | 'pdf';
  locale: Generated<'ar' | 'en'>;
  params: Json;
  status: Generated<'queued' | 'running' | 'done' | 'failed'>;
  fileKey: Opt<string>;
  fileName: Opt<string>;
  sizeBytes: Opt<number>;
  rowCount: Opt<number>;
  error: Opt<string>;
  requestedBy: string;
  createdAt: Generated<Date>;
  startedAt: NullableTs;
  finishedAt: NullableTs;
}

export type User = Selectable<UsersTable>;
export type NewUser = Insertable<UsersTable>;
export type UserUpdate = Updateable<UsersTable>;
export type Location = Selectable<LocationsTable>;
export type Plan = Selectable<PlansTable>;
export type Product = Selectable<ProductsTable>;
