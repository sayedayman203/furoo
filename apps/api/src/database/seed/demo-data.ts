/**
 * Demo data: an Egyptian fashion brand with Egyptian and Saudi branches, and a
 * small Riyadh shop on the starter plan. Shapes match the SRS (size x colour
 * variants, per-currency prices, scoped roles). Development use only.
 */
import type { CurrencyCode, PermissionCode } from '@mbr/shared';

export const DEMO_PASSWORD = 'Demo@12345';

export const PLANS = [
  {
    code: 'starter',
    nameEn: 'Small shop',
    nameAr: 'محل صغير',
    priceMonthly: '19.00',
    maxBranches: 1,
    maxWarehouses: 1,
    maxUsers: 5,
    features: [] as string[],
    sortOrder: 1,
  },
  {
    code: 'growth',
    nameEn: 'Growing chain',
    nameAr: 'سلسلة متنامية',
    priceMonthly: '79.00',
    maxBranches: 10,
    maxWarehouses: 3,
    maxUsers: 40,
    features: [] as string[],
    sortOrder: 2,
  },
  {
    code: 'brand',
    nameEn: 'Brand',
    nameAr: 'براند',
    priceMonthly: '249.00',
    maxBranches: null,
    maxWarehouses: null,
    maxUsers: null,
    features: ['seasons', 'collections', 'bulk_promotions'],
    sortOrder: 3,
  },
];

export interface DemoLocation {
  code: string;
  type: 'branch' | 'warehouse';
  nameEn: string;
  nameAr: string;
  city: string;
  currency?: CurrencyCode;
  /** IANA zone of the business day; defaults to Africa/Cairo. */
  timezone?: string;
}

export interface DemoRole {
  name: string;
  description: string;
  permissions: PermissionCode[];
}

export interface DemoUser {
  email: string;
  fullName: string;
  locale: 'ar' | 'en';
  role?: string;
  /** Location codes, or 'all'. */
  scope?: 'all' | string[];
}

export interface DemoProduct {
  code: string;
  nameEn: string;
  nameAr: string;
  category: string;
  sizes: string[];
  colours: string[];
  /** Base price per currency; `upcharge` lists sizes that cost more. */
  prices: Partial<Record<CurrencyCode, number>>;
  upcharge?: { sizes: string[]; amount: Partial<Record<CurrencyCode, number>> };
  maxDiscountPct: number;
  isReturnable?: boolean;
  season?: string;
  collection?: string;
}

export interface DemoTenant {
  slug: string;
  name: string;
  plan: string;
  currencies: CurrencyCode[];
  owner: { email: string; fullName: string; locale: 'ar' | 'en' };
  locations: DemoLocation[];
  roles: DemoRole[];
  users: DemoUser[];
  sizes: { code: string; sortOrder: number }[];
  colours: { code: string; nameEn: string; nameAr: string; hex: string }[];
  categories: { key: string; nameEn: string; nameAr: string }[];
  seasons?: { code: string; nameEn: string; nameAr: string }[];
  collections?: { code: string; nameEn: string; nameAr: string; season?: string }[];
  products: DemoProduct[];
  /** Seed tills, shifts and sales (M2 demo history). */
  posHistory?: boolean;
}

const ADMIN: PermissionCode[] = [
  'roles.view',
  'roles.manage',
  'users.view',
  'users.manage',
  'settings.manage',
  'audit.view',
  'locations.view',
  'locations.create',
  'locations.update',
  'catalog.view',
  'catalog.manage',
  'prices.manage',
  'reports.view',
  'reports.export',
  'pos.monitor',
  'inventory.view',
  'suppliers.manage',
  'workflows.manage',
  // M4: head office finance confirms remitted cash and signs off large expenses / remittances.
  'cashbox.view',
  'cashbox.approve',
  'cashbox.confirm',
  'expenses.approve',
];

const AREA_SUPERVISOR: PermissionCode[] = [
  'locations.view',
  'catalog.view',
  'inventory.view',
  'transfers.approve',
  'stock_counts.approve',
  'expenses.approve',
  'reports.view',
  'customers.view',
  'pos.monitor',
  'cashbox.view',
  'cashbox.approve',
];

const BRANCH_MANAGER: PermissionCode[] = [
  'locations.view',
  'catalog.view',
  'pos.sell',
  'pos.discount',
  'pos.return',
  'pos.exchange',
  'shifts.manage',
  'customers.view',
  'inventory.view',
  'transfers.request',
  'stock_counts.run',
  'expenses.record',
  'cashbox.remit',
  'cashbox.view',
  'reports.view',
  'pos.monitor',
];

const CASHIER: PermissionCode[] = ['catalog.view', 'pos.sell', 'pos.exchange', 'shifts.manage', 'customers.view'];

const WAREHOUSE_KEEPER: PermissionCode[] = [
  'locations.view',
  'catalog.view',
  'inventory.view',
  'transfers.dispatch',
  'transfers.request',
  'purchases.manage',
  'stock_counts.run',
];

const SIZES = [
  { code: 'XS', sortOrder: 10 },
  { code: 'S', sortOrder: 20 },
  { code: 'M', sortOrder: 30 },
  { code: 'L', sortOrder: 40 },
  { code: 'XL', sortOrder: 50 },
  { code: 'XXL', sortOrder: 60 },
  { code: '30', sortOrder: 100 },
  { code: '32', sortOrder: 110 },
  { code: '34', sortOrder: 120 },
  { code: '36', sortOrder: 130 },
  { code: '4Y', sortOrder: 200 },
  { code: '6Y', sortOrder: 210 },
  { code: '8Y', sortOrder: 220 },
  { code: '10Y', sortOrder: 230 },
];

const COLOURS = [
  { code: 'BLK', nameEn: 'Black', nameAr: 'أسود', hex: '#1F1F1F' },
  { code: 'WHT', nameEn: 'White', nameAr: 'أبيض', hex: '#F5F5F2' },
  { code: 'NVY', nameEn: 'Navy', nameAr: 'كحلي', hex: '#1E2A44' },
  { code: 'BEI', nameEn: 'Beige', nameAr: 'بيج', hex: '#D9C7A7' },
  { code: 'OLV', nameEn: 'Olive', nameAr: 'زيتي', hex: '#5C6339' },
  { code: 'BUR', nameEn: 'Burgundy', nameAr: 'نبيتي', hex: '#6E1F2B' },
  { code: 'GRY', nameEn: 'Heather grey', nameAr: 'رمادي', hex: '#9A9C9E' },
  { code: 'SKY', nameEn: 'Sky blue', nameAr: 'لبني', hex: '#A9C8E6' },
];

export const NILE_THREADS: DemoTenant = {
  slug: 'nile-threads',
  name: 'Nile Threads',
  plan: 'brand',
  posHistory: true,
  currencies: ['EGP', 'SAR'],
  owner: { email: 'owner@nile-threads.example', fullName: 'Ahmed Mansour', locale: 'ar' },
  locations: [
    { code: 'CAI-CS', type: 'branch', nameEn: 'Cairo - City Stars', nameAr: 'القاهرة - سيتي ستارز', city: 'Cairo', currency: 'EGP' },
    { code: 'CAI-MAA', type: 'branch', nameEn: 'Cairo - Maadi', nameAr: 'القاهرة - المعادي', city: 'Cairo', currency: 'EGP' },
    { code: 'CAI-HEL', type: 'branch', nameEn: 'Cairo - Heliopolis', nameAr: 'القاهرة - مصر الجديدة', city: 'Cairo', currency: 'EGP' },
    { code: 'GIZ-MOA', type: 'branch', nameEn: 'Giza - Mall of Arabia', nameAr: 'الجيزة - مول العرب', city: 'Giza', currency: 'EGP' },
    { code: 'ALX-SS', type: 'branch', nameEn: 'Alexandria - San Stefano', nameAr: 'الإسكندرية - سان ستيفانو', city: 'Alexandria', currency: 'EGP' },
    { code: 'MNS-01', type: 'branch', nameEn: 'Mansoura - El Gomhoreya St.', nameAr: 'المنصورة - شارع الجمهورية', city: 'Mansoura', currency: 'EGP' },
    { code: 'TNT-01', type: 'branch', nameEn: 'Tanta - El Bahr St.', nameAr: 'طنطا - شارع البحر', city: 'Tanta', currency: 'EGP' },
    {
      code: 'RUH-NKH',
      type: 'branch',
      nameEn: 'Riyadh - Al Nakheel Mall',
      nameAr: 'الرياض - النخيل مول',
      city: 'Riyadh',
      currency: 'SAR',
      timezone: 'Asia/Riyadh',
    },
    {
      code: 'JED-RSM',
      type: 'branch',
      nameEn: 'Jeddah - Red Sea Mall',
      nameAr: 'جدة - رد سي مول',
      city: 'Jeddah',
      currency: 'SAR',
      timezone: 'Asia/Riyadh',
    },
    {
      code: 'DMM-SHT',
      type: 'branch',
      nameEn: 'Dammam - Al Shatea Mall',
      nameAr: 'الدمام - الشاطئ مول',
      city: 'Dammam',
      currency: 'SAR',
      timezone: 'Asia/Riyadh',
    },
    { code: 'WH-OCT', type: 'warehouse', nameEn: 'Main warehouse - 6th of October', nameAr: 'المخزن الرئيسي - السادس من أكتوبر', city: 'Giza' },
    { code: 'WH-RUH', type: 'warehouse', nameEn: 'Riyadh distribution centre', nameAr: 'مركز توزيع الرياض', city: 'Riyadh', timezone: 'Asia/Riyadh' },
  ],
  roles: [
    { name: 'Head Office Admin', description: 'Catalogue, prices, users and branch setup', permissions: ADMIN },
    { name: 'Area Supervisor', description: 'Approves transfers, counts and expenses for assigned branches', permissions: AREA_SUPERVISOR },
    { name: 'Branch Manager', description: 'Runs a branch: till, cashbox, requests and counts', permissions: BRANCH_MANAGER },
    { name: 'Cashier', description: 'Sells, exchanges and closes own shift', permissions: CASHIER },
    { name: 'Warehouse Keeper', description: 'Receives, dispatches and counts warehouse stock', permissions: WAREHOUSE_KEEPER },
  ],
  users: [
    { email: 'mona.adel@nile-threads.example', fullName: 'Mona Adel', locale: 'ar', role: 'Head Office Admin', scope: 'all' },
    {
      email: 'karim.fathy@nile-threads.example',
      fullName: 'Karim Fathy',
      locale: 'ar',
      role: 'Area Supervisor',
      scope: ['CAI-CS', 'CAI-MAA', 'CAI-HEL'],
    },
    { email: 'sara.ibrahim@nile-threads.example', fullName: 'Sara Ibrahim', locale: 'ar', role: 'Branch Manager', scope: ['CAI-CS'] },
    { email: 'omar.hassan@nile-threads.example', fullName: 'Omar Hassan', locale: 'ar', role: 'Cashier', scope: ['CAI-CS'] },
    { email: 'fahad.alotaibi@nile-threads.example', fullName: 'Fahad Al-Otaibi', locale: 'en', role: 'Branch Manager', scope: ['RUH-NKH'] },
    { email: 'youssef.nabil@nile-threads.example', fullName: 'Youssef Nabil', locale: 'ar', role: 'Warehouse Keeper', scope: ['WH-OCT'] },
  ],
  sizes: SIZES,
  colours: COLOURS,
  categories: [
    { key: 'men-tops', nameEn: 'Men - Tops', nameAr: 'رجالي - تيشيرتات وقمصان' },
    { key: 'men-bottoms', nameEn: 'Men - Trousers', nameAr: 'رجالي - بناطيل' },
    { key: 'women', nameEn: 'Women', nameAr: 'حريمي' },
    { key: 'outerwear', nameEn: 'Outerwear', nameAr: 'جواكت' },
    { key: 'kids', nameEn: 'Kids', nameAr: 'أطفال' },
  ],
  seasons: [
    { code: 'SS26', nameEn: 'Summer 2026', nameAr: 'صيف 2026' },
    { code: 'AW26', nameEn: 'Winter 2026', nameAr: 'شتاء 2026' },
  ],
  collections: [
    { code: 'LINEN', nameEn: 'Linen Essentials', nameAr: 'أساسيات الكتان', season: 'SS26' },
    { code: 'RAMADAN', nameEn: 'Ramadan Collection', nameAr: 'كولكشن رمضان', season: 'AW26' },
  ],
  products: [
    {
      code: 'POLO-01',
      nameEn: 'Classic Piqué Polo',
      nameAr: 'تيشيرت بولو بيكيه كلاسيك',
      category: 'men-tops',
      sizes: ['S', 'M', 'L', 'XL', 'XXL'],
      colours: ['NVY', 'WHT', 'BLK', 'BUR'],
      prices: { EGP: 549, SAR: 89 },
      upcharge: { sizes: ['XXL'], amount: { EGP: 50, SAR: 6 } },
      maxDiscountPct: 20,
    },
    {
      code: 'TEE-02',
      nameEn: 'Cotton Crew-Neck T-shirt',
      nameAr: 'تيشيرت قطن رقبة مستديرة',
      category: 'men-tops',
      sizes: ['S', 'M', 'L', 'XL'],
      colours: ['WHT', 'BLK', 'GRY', 'OLV'],
      prices: { EGP: 299, SAR: 49 },
      maxDiscountPct: 30,
    },
    {
      code: 'SHRT-03',
      nameEn: 'Oxford Button-Down Shirt',
      nameAr: 'قميص أكسفورد بزراير',
      category: 'men-tops',
      sizes: ['S', 'M', 'L', 'XL', 'XXL'],
      colours: ['WHT', 'SKY'],
      prices: { EGP: 799, SAR: 129 },
      upcharge: { sizes: ['XXL'], amount: { EGP: 50, SAR: 10 } },
      maxDiscountPct: 15,
    },
    {
      code: 'LIN-04',
      nameEn: 'Relaxed Linen Shirt',
      nameAr: 'قميص كتان مريح',
      category: 'men-tops',
      sizes: ['S', 'M', 'L', 'XL'],
      colours: ['BEI', 'WHT', 'SKY'],
      prices: { EGP: 950, SAR: 149 },
      maxDiscountPct: 15,
      season: 'SS26',
      collection: 'LINEN',
    },
    {
      code: 'JEAN-05',
      nameEn: 'Slim Fit Jeans',
      nameAr: 'بنطلون جينز سليم فيت',
      category: 'men-bottoms',
      sizes: ['30', '32', '34', '36'],
      colours: ['NVY', 'BLK'],
      prices: { EGP: 1150, SAR: 179 },
      upcharge: { sizes: ['36'], amount: { EGP: 100, SAR: 10 } },
      maxDiscountPct: 15,
    },
    {
      code: 'CHN-06',
      nameEn: 'Chino Trousers',
      nameAr: 'بنطلون شينو',
      category: 'men-bottoms',
      sizes: ['30', '32', '34', '36'],
      colours: ['BEI', 'OLV', 'NVY'],
      prices: { EGP: 899, SAR: 139 },
      maxDiscountPct: 20,
    },
    {
      code: 'ABY-07',
      nameEn: 'Embroidered Abaya',
      nameAr: 'عباية مطرزة',
      category: 'women',
      sizes: ['S', 'M', 'L', 'XL'],
      colours: ['BLK', 'NVY'],
      prices: { EGP: 2400, SAR: 389 },
      maxDiscountPct: 10,
      isReturnable: false,
      season: 'AW26',
      collection: 'RAMADAN',
    },
    {
      code: 'DRS-08',
      nameEn: 'Midi Linen Dress',
      nameAr: 'فستان كتان ميدي',
      category: 'women',
      sizes: ['XS', 'S', 'M', 'L'],
      colours: ['BEI', 'OLV', 'BUR'],
      prices: { EGP: 1350, SAR: 219 },
      maxDiscountPct: 20,
      season: 'SS26',
      collection: 'LINEN',
    },
    {
      code: 'JKT-09',
      nameEn: 'Quilted Puffer Jacket',
      nameAr: 'جاكيت منفوخ مبطّن',
      category: 'outerwear',
      sizes: ['S', 'M', 'L', 'XL', 'XXL'],
      colours: ['BLK', 'OLV', 'NVY'],
      prices: { EGP: 2199, SAR: 349 },
      upcharge: { sizes: ['XXL'], amount: { EGP: 100, SAR: 10 } },
      maxDiscountPct: 25,
      season: 'AW26',
    },
    {
      code: 'HOOD-10',
      nameEn: 'Kids Fleece Hoodie',
      nameAr: 'هودي أطفال فليس',
      category: 'kids',
      sizes: ['4Y', '6Y', '8Y', '10Y'],
      colours: ['GRY', 'SKY', 'BUR'],
      prices: { EGP: 449, SAR: 69 },
      maxDiscountPct: 20,
    },
  ],
};

/** Second tenant: same product and role names on purpose (FR-TEN-03: no collisions). */
export const BAYT_ALAZYAA: DemoTenant = {
  slug: 'bayt-alazyaa',
  name: 'Bayt Al Azyaa',
  plan: 'starter',
  currencies: ['SAR'],
  owner: { email: 'owner@bayt-alazyaa.example', fullName: 'Nora Al-Qahtani', locale: 'ar' },
  locations: [
    {
      code: 'RUH-OLY',
      type: 'branch',
      nameEn: 'Riyadh - Olaya St.',
      nameAr: 'الرياض - شارع العليا',
      city: 'Riyadh',
      currency: 'SAR',
      timezone: 'Asia/Riyadh',
    },
  ],
  roles: [{ name: 'Cashier', description: 'Sells and closes own shift', permissions: CASHIER }],
  users: [{ email: 'cashier@bayt-alazyaa.example', fullName: 'Reem Al-Harbi', locale: 'ar', role: 'Cashier', scope: ['RUH-OLY'] }],
  sizes: SIZES.slice(0, 6),
  colours: COLOURS.slice(0, 4),
  categories: [{ key: 'women', nameEn: 'Women', nameAr: 'حريمي' }],
  products: [
    {
      code: 'POLO-01',
      nameEn: 'Ladies Polo',
      nameAr: 'بولو حريمي',
      category: 'women',
      sizes: ['S', 'M', 'L'],
      colours: ['WHT', 'NVY'],
      prices: { SAR: 75 },
      maxDiscountPct: 10,
    },
    {
      code: 'ABY-01',
      nameEn: 'Everyday Abaya',
      nameAr: 'عباية يومية',
      category: 'women',
      sizes: ['S', 'M', 'L', 'XL'],
      colours: ['BLK'],
      prices: { SAR: 249 },
      maxDiscountPct: 5,
      isReturnable: false,
    },
  ],
};

export const DEMO_TENANTS = [NILE_THREADS, BAYT_ALAZYAA];
