import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

/** Till strings. English is the source of truth; Arabic is type-checked against it. */
const en = {
  appName: 'Furoo POS',
  'lang.switch': 'العربية',
  'common.cancel': 'Cancel',
  'common.back': 'Back',
  'common.confirm': 'Confirm',
  'common.close': 'Close',
  'common.retry': 'Try again',
  'common.qty': 'Qty',
  'common.total': 'Total',
  'common.signOut': 'Sign out',

  'login.title': 'Sign in to the till',
  'login.subtitle': 'Use your Furoo account. The till keeps working offline after the first sign-in.',
  'login.tenant': 'Company',
  'login.email': 'Email',
  'login.password': 'Password',
  'login.submit': 'Sign in',
  'login.failed': 'Wrong company, email or password.',
  'login.offline': 'No connection. The first sign-in on a till needs the internet.',
  'login.demo': 'Demo accounts',

  'setup.title': 'Set up this till',
  'setup.subtitle': 'A till belongs to one branch and sells only that branch’s stock.',
  'setup.branch': 'Branch',
  'setup.name': 'Till name',
  'setup.namePlaceholder': 'Front counter',
  'setup.submit': 'Register till',
  'setup.loading': 'Downloading the branch catalogue…',
  'setup.none': 'You are not allowed to sell at any branch.',

  'shift.openTitle': 'Open a shift',
  'shift.openSubtitle': 'Count the cash in the drawer before the first sale.',
  'shift.float': 'Opening float',
  'shift.open': 'Open shift',
  'shift.closeTitle': 'Close shift',
  'shift.closeSubtitle': 'Count the cash in the drawer. Card and e-wallet payments are not in the drawer.',
  'shift.counted': 'Counted cash',
  'shift.expected': 'Expected cash',
  'shift.variance': 'Variance',
  'shift.short': 'Short',
  'shift.over': 'Over',
  'shift.balanced': 'Balanced',
  'shift.note': 'Note (required when there is a variance)',
  'shift.close': 'Close shift',
  'shift.salesCount': '{n} transactions',
  'shift.since': 'Open since {time}',
  'shift.closed': 'Shift closed. Variance {variance}.',

  'sell.scan': 'Scan or type a barcode / SKU',
  'sell.camera': 'Camera',
  'sell.search': 'Search products',
  'sell.empty': 'Scan an item to start a sale.',
  'sell.notFound': 'No item with code {code}',
  'sell.noPrice': 'This item has no price in {currency} yet.',
  'sell.lowStock': 'Last sync shows {n} in stock at this branch.',
  'sell.discount': 'Discount %',
  'sell.discountMax': 'max {n}%',
  'sell.discountNotAllowed': 'You are not allowed to give discounts.',
  'sell.subtotal': 'Subtotal',
  'sell.discountTotal': 'Discount',
  'sell.pay': 'Pay',
  'sell.clear': 'Clear',
  'sell.afterSales': 'Return / exchange',
  'sell.closeShift': 'Close shift',
  'sell.customer': 'Customer (optional)',
  'sell.customerName': 'Name',
  'sell.customerMobile': 'Mobile',
  'sell.locked': 'This till has been offline for {hours} h. New sales are blocked until it syncs.',
  'sell.alert': 'Offline for {hours} h. Sales stop at {time} unless the till syncs.',
  'sell.items': '{n} items',
  'sell.stock': 'Stock {n}',
  'sell.reserved': '{n} reserved for a customer',
  'sell.reservedStock': '{n} of the remaining units are reserved for a customer order. Selling them will raise an alert.',

  'pay.title': 'Payment',
  'pay.due': 'Amount due',
  'pay.refund': 'Refund due',
  'pay.cash': 'Cash',
  'pay.card': 'Card',
  'pay.ewallet': 'E-wallet',
  'pay.tendered': 'Cash received',
  'pay.change': 'Change',
  'pay.reference': 'Reference (last 4 / txn id)',
  'pay.remaining': 'Remaining',
  'pay.complete': 'Complete',
  'pay.done': 'Sale recorded',
  'pay.print': 'Print receipt',
  'pay.next': 'Next customer',

  'after.title': 'Return or exchange',
  'after.receipt': 'Receipt number',
  'after.find': 'Find',
  'after.notFound': 'Receipt not found.',
  'after.needsOnline': 'This receipt is from another till; finding it needs a connection.',
  'after.return': 'Return',
  'after.exchange': 'Exchange',
  'after.bringBack': 'Bring back',
  'after.sold': 'Sold {n}',
  'after.returned': 'already back {n}',
  'after.newItems': 'New items (scan)',
  'after.difference': 'Difference',
  'after.customerPays': 'Customer pays',
  'after.customerGets': 'Customer receives',
  'after.continue': 'Continue to payment',
  'after.violation.WINDOW_EXPIRED': 'Outside the allowed period',
  'after.violation.OTHER_BRANCH': 'Bought at another branch; not allowed here',
  'after.violation.CURRENCY_MISMATCH': 'Bought in another currency',
  'after.violation.NOT_RETURNABLE': 'This item cannot be returned',
  'after.violation.NOT_EXCHANGEABLE': 'This item cannot be exchanged',
  'after.violation.QTY_EXCEEDED': 'More than was bought',
  'after.violation.RECEIPT_REQUIRED': 'Receipt required',
  'after.violation.DISCOUNT_OVER_LIMIT': 'Discount above the product limit',
  'after.violation.DISCOUNT_NOT_PERMITTED': 'Discount not permitted',
  'after.noPermission': 'You are not allowed to do this.',

  'sync.online': 'Online',
  'sync.offline': 'Offline',
  'sync.syncing': 'Syncing…',
  'sync.error': 'Sync error',
  'sync.pending': '{n} waiting to sync',
  'sync.allSynced': 'All synced',
  'sync.last': 'Last sync {time}',
  'sync.never': 'Never synced',
  'sync.now': 'Sync now',
  'sync.rejected': '{n} rejected — ask your manager',
  'sync.panel': 'Sync status',
  'sync.level.ok': 'Healthy',
  'sync.level.alert': 'Offline alert',
  'sync.level.locked': 'Locked',

  'printer.title': 'Receipt printer',
  'printer.connect': 'Connect USB printer',
  'printer.connected': 'Connected: {name}',
  'printer.none': 'No USB printer. Receipts open in the browser print dialog.',
  'printer.unsupported': 'This browser has no WebUSB. Receipts use the browser print dialog.',
  'printer.test': 'Print test',
  'printer.drawer': 'Open drawer',
  'printer.failed': 'Printing failed: {error}. Using the browser print dialog.',

  'till.code': 'Till {code}',
} as const;

export type MessageKey = keyof typeof en;

const ar: Record<MessageKey, string> = {
  appName: 'فروع — نقطة البيع',
  'lang.switch': 'English',
  'common.cancel': 'إلغاء',
  'common.back': 'رجوع',
  'common.confirm': 'تأكيد',
  'common.close': 'إغلاق',
  'common.retry': 'إعادة المحاولة',
  'common.qty': 'الكمية',
  'common.total': 'الإجمالي',
  'common.signOut': 'تسجيل الخروج',

  'login.title': 'تسجيل الدخول للكاشير',
  'login.subtitle': 'استخدم حسابك في فروع. يستمر الجهاز في العمل بدون إنترنت بعد أول دخول.',
  'login.tenant': 'الشركة',
  'login.email': 'البريد الإلكتروني',
  'login.password': 'كلمة المرور',
  'login.submit': 'دخول',
  'login.failed': 'بيانات الشركة أو البريد أو كلمة المرور غير صحيحة.',
  'login.offline': 'لا يوجد اتصال. أول دخول على الجهاز يحتاج إنترنت.',
  'login.demo': 'حسابات تجريبية',

  'setup.title': 'إعداد جهاز الكاشير',
  'setup.subtitle': 'كل جهاز يتبع فرعًا واحدًا ويبيع من مخزون هذا الفرع فقط.',
  'setup.branch': 'الفرع',
  'setup.name': 'اسم الجهاز',
  'setup.namePlaceholder': 'الكاشير الرئيسي',
  'setup.submit': 'تسجيل الجهاز',
  'setup.loading': 'جاري تحميل أصناف الفرع…',
  'setup.none': 'ليس لديك صلاحية البيع في أي فرع.',

  'shift.openTitle': 'فتح وردية',
  'shift.openSubtitle': 'عُدّ النقدية في الدرج قبل أول عملية بيع.',
  'shift.float': 'رصيد بداية الوردية',
  'shift.open': 'فتح الوردية',
  'shift.closeTitle': 'إغلاق الوردية',
  'shift.closeSubtitle': 'عُدّ النقدية في الدرج. مدفوعات البطاقة والمحفظة ليست في الدرج.',
  'shift.counted': 'النقدية الفعلية',
  'shift.expected': 'النقدية المتوقعة',
  'shift.variance': 'الفرق',
  'shift.short': 'عجز',
  'shift.over': 'زيادة',
  'shift.balanced': 'مطابق',
  'shift.note': 'ملاحظة (مطلوبة عند وجود فرق)',
  'shift.close': 'إغلاق الوردية',
  'shift.salesCount': '{n} عملية',
  'shift.since': 'مفتوحة منذ {time}',
  'shift.closed': 'تم إغلاق الوردية. الفرق {variance}.',

  'sell.scan': 'امسح الباركود أو اكتب الكود',
  'sell.camera': 'الكاميرا',
  'sell.search': 'بحث عن صنف',
  'sell.empty': 'امسح صنفًا لبدء عملية البيع.',
  'sell.notFound': 'لا يوجد صنف بالكود {code}',
  'sell.noPrice': 'هذا الصنف ليس له سعر بعملة {currency} بعد.',
  'sell.lowStock': 'آخر مزامنة: المتاح في الفرع {n}.',
  'sell.discount': 'خصم %',
  'sell.discountMax': 'الحد {n}%',
  'sell.discountNotAllowed': 'ليس لديك صلاحية الخصم.',
  'sell.subtotal': 'الإجمالي قبل الخصم',
  'sell.discountTotal': 'الخصم',
  'sell.pay': 'دفع',
  'sell.clear': 'مسح',
  'sell.afterSales': 'مرتجع / استبدال',
  'sell.closeShift': 'إغلاق الوردية',
  'sell.customer': 'العميل (اختياري)',
  'sell.customerName': 'الاسم',
  'sell.customerMobile': 'الموبايل',
  'sell.locked': 'الجهاز غير متصل منذ {hours} ساعة. البيع متوقف حتى تتم المزامنة.',
  'sell.alert': 'غير متصل منذ {hours} ساعة. سيتوقف البيع الساعة {time} إن لم تتم المزامنة.',
  'sell.items': '{n} قطعة',
  'sell.stock': 'المخزون {n}',
  'sell.reserved': '{n} محجوز لعميل',
  'sell.reservedStock': 'القطع المتبقية ({n}) محجوزة لطلب عميل. بيعها سيُطلق تنبيهًا.',

  'pay.title': 'الدفع',
  'pay.due': 'المطلوب',
  'pay.refund': 'المبلغ المسترد',
  'pay.cash': 'نقدي',
  'pay.card': 'بطاقة',
  'pay.ewallet': 'محفظة إلكترونية',
  'pay.tendered': 'المبلغ المستلم',
  'pay.change': 'الباقي',
  'pay.reference': 'مرجع (آخر 4 أرقام / رقم العملية)',
  'pay.remaining': 'المتبقي',
  'pay.complete': 'إتمام',
  'pay.done': 'تم تسجيل العملية',
  'pay.print': 'طباعة الفاتورة',
  'pay.next': 'العميل التالي',

  'after.title': 'مرتجع أو استبدال',
  'after.receipt': 'رقم الفاتورة',
  'after.find': 'بحث',
  'after.notFound': 'الفاتورة غير موجودة.',
  'after.needsOnline': 'الفاتورة من جهاز آخر؛ البحث عنها يحتاج اتصالًا.',
  'after.return': 'مرتجع',
  'after.exchange': 'استبدال',
  'after.bringBack': 'إرجاع',
  'after.sold': 'المباع {n}',
  'after.returned': 'تم إرجاع {n}',
  'after.newItems': 'الأصناف الجديدة (امسح)',
  'after.difference': 'الفرق',
  'after.customerPays': 'يدفع العميل',
  'after.customerGets': 'يسترد العميل',
  'after.continue': 'متابعة للدفع',
  'after.violation.WINDOW_EXPIRED': 'خارج المدة المسموحة',
  'after.violation.OTHER_BRANCH': 'تم الشراء من فرع آخر؛ غير مسموح هنا',
  'after.violation.CURRENCY_MISMATCH': 'تم الشراء بعملة أخرى',
  'after.violation.NOT_RETURNABLE': 'هذا الصنف لا يُرتجع',
  'after.violation.NOT_EXCHANGEABLE': 'هذا الصنف لا يُستبدل',
  'after.violation.QTY_EXCEEDED': 'أكثر من الكمية المشتراة',
  'after.violation.RECEIPT_REQUIRED': 'الفاتورة مطلوبة',
  'after.violation.DISCOUNT_OVER_LIMIT': 'الخصم أعلى من حد الصنف',
  'after.violation.DISCOUNT_NOT_PERMITTED': 'الخصم غير مسموح',
  'after.noPermission': 'ليس لديك صلاحية لهذا الإجراء.',

  'sync.online': 'متصل',
  'sync.offline': 'غير متصل',
  'sync.syncing': 'جاري المزامنة…',
  'sync.error': 'خطأ في المزامنة',
  'sync.pending': '{n} بانتظار المزامنة',
  'sync.allSynced': 'كل العمليات متزامنة',
  'sync.last': 'آخر مزامنة {time}',
  'sync.never': 'لم تتم مزامنة بعد',
  'sync.now': 'زامن الآن',
  'sync.rejected': '{n} مرفوضة — راجع المدير',
  'sync.panel': 'حالة المزامنة',
  'sync.level.ok': 'سليم',
  'sync.level.alert': 'تنبيه انقطاع',
  'sync.level.locked': 'مقفل',

  'printer.title': 'طابعة الفواتير',
  'printer.connect': 'توصيل طابعة USB',
  'printer.connected': 'متصلة: {name}',
  'printer.none': 'لا توجد طابعة USB. ستفتح الفاتورة في نافذة الطباعة بالمتصفح.',
  'printer.unsupported': 'المتصفح لا يدعم WebUSB. ستُطبع الفواتير من نافذة الطباعة.',
  'printer.test': 'طباعة تجربة',
  'printer.drawer': 'فتح الدرج',
  'printer.failed': 'فشلت الطباعة: {error}. سيتم استخدام نافذة الطباعة.',

  'till.code': 'جهاز {code}',
};

export type Locale = 'ar' | 'en';
const STORAGE_KEY = 'furoo.pos.locale';

interface I18n {
  locale: Locale;
  dir: 'rtl' | 'ltr';
  setLocale: (l: Locale) => void;
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
  name: (r: { nameEn: string; nameAr: string }) => string;
  money: (amount: number | string, currency: string) => string;
  time: (iso: string) => string;
  dateTime: (iso: string) => string;
}

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  // UI preference only (not business data), so localStorage is fine here.
  const [locale, setLocale] = useState<Locale>(() => (localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'ar'));
  const dir = locale === 'ar' ? 'rtl' : 'ltr';

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = dir;
    localStorage.setItem(STORAGE_KEY, locale);
  }, [locale, dir]);

  const t = useCallback<I18n['t']>(
    (key, vars) => {
      const template = (locale === 'ar' ? ar : en)[key] ?? key;
      return vars ? template.replace(/\{(\w+)\}/g, (_, v: string) => String(vars[v] ?? `{${v}}`)) : template;
    },
    [locale],
  );

  const value = useMemo<I18n>(() => {
    const tag = locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
    const timeFmt = new Intl.DateTimeFormat(tag, { timeStyle: 'short' });
    const dtFmt = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' });
    return {
      locale,
      dir,
      setLocale,
      t,
      name: (r) => (locale === 'ar' ? r.nameAr : r.nameEn),
      money: (amount, currency) =>
        new Intl.NumberFormat(tag, {
          style: 'currency',
          currency,
          currencyDisplay: 'code',
          minimumFractionDigits: 2,
          maximumFractionDigits: 3,
        }).format(Number(amount)),
      time: (iso) => timeFmt.format(new Date(iso)),
      dateTime: (iso) => dtFmt.format(new Date(iso)),
    };
  }, [locale, dir, t]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useI18n outside I18nProvider');
  return ctx;
}
