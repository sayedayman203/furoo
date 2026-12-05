/**
 * The permission catalogue: the complete vocabulary of granular actions
 * (SRS FR-RBAC-02). Tenants never edit this list; they compose their own roles
 * from it (FR-RBAC-01). The API syncs it into the `permissions` table on migrate.
 *
 * `scope` decides how a grant is evaluated (FR-RBAC-04):
 *  - `tenant`:   a company-wide action (e.g. editing roles). Holding the permission
 *                through any role assignment is enough.
 *  - `location`: an action performed *at* a branch or warehouse (e.g. approving a
 *                transfer). It applies only inside the locations the granting
 *                assignment covers, or everywhere for an all-locations assignment.
 *
 * `milestone` is the delivery milestone that ships the screens/endpoints using the
 * permission. Later-milestone permissions are already assignable so tenants can
 * design their roles up front.
 */
export type PermissionScope = 'tenant' | 'location';

export interface PermissionDefinition {
  readonly code: string;
  readonly module: PermissionModule;
  readonly scope: PermissionScope;
  readonly milestone: 1 | 2 | 3 | 4;
  readonly en: string;
  readonly ar: string;
}

export const PERMISSION_MODULES = {
  administration: { en: 'Administration', ar: 'الإدارة' },
  locations: { en: 'Branches & warehouses', ar: 'الفروع والمخازن' },
  catalog: { en: 'Catalogue & prices', ar: 'المنتجات والأسعار' },
  pos: { en: 'Point of sale', ar: 'نقطة البيع' },
  inventory: { en: 'Inventory & transfers', ar: 'المخزون والتحويلات' },
  cash: { en: 'Cashbox & expenses', ar: 'الخزنة والمصروفات' },
  reports: { en: 'Reports', ar: 'التقارير' },
} as const;

export type PermissionModule = keyof typeof PERMISSION_MODULES;

export const PERMISSIONS = [
  // --- Administration (M1)
  { code: 'roles.view', module: 'administration', scope: 'tenant', milestone: 1, en: 'View roles', ar: 'عرض الأدوار' },
  {
    code: 'roles.manage',
    module: 'administration',
    scope: 'tenant',
    milestone: 1,
    en: 'Create, edit and delete roles',
    ar: 'إنشاء وتعديل وحذف الأدوار',
  },
  { code: 'users.view', module: 'administration', scope: 'tenant', milestone: 1, en: 'View users', ar: 'عرض المستخدمين' },
  {
    code: 'users.manage',
    module: 'administration',
    scope: 'tenant',
    milestone: 1,
    en: 'Invite users and assign roles',
    ar: 'إضافة المستخدمين وتعيين الأدوار',
  },
  { code: 'settings.manage', module: 'administration', scope: 'tenant', milestone: 1, en: 'Edit company settings', ar: 'تعديل إعدادات الشركة' },
  { code: 'audit.view', module: 'administration', scope: 'tenant', milestone: 1, en: 'View the audit log', ar: 'عرض سجل التدقيق' },

  // --- Locations (M1)
  { code: 'locations.view', module: 'locations', scope: 'location', milestone: 1, en: 'View branches and warehouses', ar: 'عرض الفروع والمخازن' },
  {
    code: 'locations.create',
    module: 'locations',
    scope: 'tenant',
    milestone: 1,
    en: 'Open new branches and warehouses',
    ar: 'فتح فروع ومخازن جديدة',
  },
  {
    code: 'locations.update',
    module: 'locations',
    scope: 'location',
    milestone: 1,
    en: 'Edit branch or warehouse details',
    ar: 'تعديل بيانات الفرع أو المخزن',
  },

  // --- Catalogue (M1)
  { code: 'catalog.view', module: 'catalog', scope: 'tenant', milestone: 1, en: 'View products and variants', ar: 'عرض المنتجات والمتغيرات' },
  {
    code: 'catalog.manage',
    module: 'catalog',
    scope: 'tenant',
    milestone: 1,
    en: 'Create and edit products and variants',
    ar: 'إنشاء وتعديل المنتجات والمتغيرات',
  },
  { code: 'prices.manage', module: 'catalog', scope: 'tenant', milestone: 1, en: 'Edit price lists', ar: 'تعديل قوائم الأسعار' },

  // --- Point of sale (M2)
  { code: 'pos.sell', module: 'pos', scope: 'location', milestone: 2, en: 'Sell at the till', ar: 'البيع على الكاشير' },
  {
    code: 'pos.discount',
    module: 'pos',
    scope: 'location',
    milestone: 2,
    en: 'Apply discounts (within product limit)',
    ar: 'تطبيق خصم (في حدود المنتج)',
  },
  { code: 'pos.return', module: 'pos', scope: 'location', milestone: 2, en: 'Process returns', ar: 'تنفيذ المرتجعات' },
  { code: 'pos.exchange', module: 'pos', scope: 'location', milestone: 2, en: 'Process exchanges', ar: 'تنفيذ الاستبدال' },
  { code: 'shifts.manage', module: 'pos', scope: 'location', milestone: 2, en: 'Open and close cashier shifts', ar: 'فتح وقفل ورديات الكاشير' },
  { code: 'customers.view', module: 'pos', scope: 'location', milestone: 2, en: 'Look up customers and history', ar: 'البحث عن العملاء وسجلهم' },
  {
    code: 'pos.monitor',
    module: 'pos',
    scope: 'location',
    milestone: 2,
    en: 'View shifts, sales and till sync health',
    ar: 'متابعة الورديات والمبيعات وحالة مزامنة الكاشير',
  },

  // --- Inventory (M3)
  { code: 'inventory.view', module: 'inventory', scope: 'location', milestone: 3, en: 'View stock levels', ar: 'عرض أرصدة المخزون' },
  {
    code: 'transfers.request',
    module: 'inventory',
    scope: 'location',
    milestone: 3,
    en: 'Request transfers and reservations',
    ar: 'طلب التحويلات والحجوزات',
  },
  {
    code: 'transfers.approve',
    module: 'inventory',
    scope: 'location',
    milestone: 3,
    en: 'Approve transfers and reservations',
    ar: 'اعتماد التحويلات والحجوزات',
  },
  {
    code: 'transfers.dispatch',
    module: 'inventory',
    scope: 'location',
    milestone: 3,
    en: 'Dispatch and receive transfers',
    ar: 'شحن واستلام التحويلات',
  },
  {
    code: 'purchases.manage',
    module: 'inventory',
    scope: 'location',
    milestone: 3,
    en: 'Purchase orders and goods receipt',
    ar: 'أوامر الشراء واستلام البضاعة',
  },
  { code: 'stock_counts.run', module: 'inventory', scope: 'location', milestone: 3, en: 'Run stock counts', ar: 'تنفيذ الجرد' },
  { code: 'stock_counts.approve', module: 'inventory', scope: 'location', milestone: 3, en: 'Approve stock adjustments', ar: 'اعتماد تسويات الجرد' },
  {
    code: 'suppliers.manage',
    module: 'inventory',
    scope: 'tenant',
    milestone: 3,
    en: 'Manage suppliers and record supplier payments',
    ar: 'إدارة الموردين وتسجيل مدفوعاتهم',
  },
  {
    code: 'workflows.manage',
    module: 'administration',
    scope: 'tenant',
    milestone: 3,
    en: 'Configure approval workflows',
    ar: 'ضبط دورات الاعتماد',
  },

  // --- Cash (M4)
  { code: 'cashbox.view', module: 'cash', scope: 'location', milestone: 4, en: 'View the branch cashbox', ar: 'عرض خزنة الفرع' },
  { code: 'expenses.record', module: 'cash', scope: 'location', milestone: 4, en: 'Record expenses', ar: 'تسجيل المصروفات' },
  { code: 'expenses.approve', module: 'cash', scope: 'location', milestone: 4, en: 'Approve expenses above limit', ar: 'اعتماد المصروفات فوق الحد' },
  {
    code: 'cashbox.remit',
    module: 'cash',
    scope: 'location',
    milestone: 4,
    en: 'Remit cash and close cashbox periods',
    ar: 'توريد النقدية وقفل فترات الخزنة',
  },
  {
    code: 'cashbox.approve',
    module: 'cash',
    scope: 'location',
    milestone: 4,
    en: 'Approve cash remittances',
    ar: 'اعتماد توريدات النقدية',
  },
  {
    code: 'cashbox.confirm',
    module: 'cash',
    scope: 'tenant',
    milestone: 4,
    en: 'Confirm receipt of remitted cash (head office / bank)',
    ar: 'تأكيد استلام النقدية الموردة (الإدارة / البنك)',
  },

  // --- Reports (M4)
  { code: 'reports.view', module: 'reports', scope: 'location', milestone: 4, en: 'View dashboards and reports', ar: 'عرض لوحات المتابعة والتقارير' },
  {
    code: 'reports.export',
    module: 'reports',
    scope: 'location',
    milestone: 4,
    en: 'Export reports to Excel and PDF',
    ar: 'تصدير التقارير Excel وPDF',
  },
] as const satisfies readonly PermissionDefinition[];

export type PermissionCode = (typeof PERMISSIONS)[number]['code'];

export const PERMISSION_CODES = PERMISSIONS.map((p) => p.code) as [PermissionCode, ...PermissionCode[]];

const byCode = new Map<string, PermissionDefinition>(PERMISSIONS.map((p) => [p.code, p]));

export function getPermission(code: string): PermissionDefinition | undefined {
  return byCode.get(code);
}

export function isPermissionCode(code: string): code is PermissionCode {
  return byCode.has(code);
}
