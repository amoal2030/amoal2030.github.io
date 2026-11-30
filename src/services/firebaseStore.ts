import {
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  increment,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
} from 'firebase/firestore';
import {
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  isPermissionDeniedError,
  testConnection,
} from '../lib/firebase';
import type {
  AdminAnalytics,
  AdminCoupon,
  AdminDownloadLog,
  AdminOrderRecord,
  BankAccountSettings,
  Book,
  BookChapter,
  BookDeliverySource,
  BookFeature,
  BookFileMeta,
  CouponValidationResult,
  CurrencyCode,
  CurrencyConfig,
  DownloadGrant,
  FaqItem,
  OrderItemRecord,
  OrderPublicStatus,
  OrderStatus,
  StoreSettings,
  StorefrontPayload,
} from '../types/store';
import { DEFAULT_CURRENCIES, calculateOrderTotalsSar, convertFromSar } from '../utils/pricing';
import { prepareCoverForFirestore, prepareReceiptForFirestore } from '../utils/receiptFile';
import { STATIC_STOREFRONT_FALLBACK } from '../utils/staticFallback';

const STATUS_LABELS_AR: Record<OrderStatus, string> = {
  awaiting_transfer: 'بانتظار التحويل البنكي ورفع الإيصال',
  receipt_submitted: 'تم رفع الإيصال — قيد المراجعة البنكية',
  paid: 'تم اعتماد الدفع — جاهز للتحميل',
  rejected: 'تم رفض الإيصال — يرجى المراجعة وإعادة الرفع',
  refunded: 'مسترد',
};

export const DEFAULT_SEED_SETTINGS: StoreSettings = {
  storeName: 'MATE PAGE | ميت بيج',
  contactEmail: 'support@matepage.com',
  contactPhone: '+966 50 000 0000',
  twitterHandle: '@matepage_chess',
  supportHours: 'يوميًا من 9 صباحًا حتى 10 مساءً (توقيت الرياض)',
  downloadLinkExpiryHours: 72,
  maxDownloadsPerToken: 5,
  maxResendsPerOrder: 3,
  bankAccount: {
    bankName: 'مصرف الراجحي',
    accountHolder: 'MATE PAGE للكتب الرقمية',
    iban: 'SA00 0000 0000 0000 0000 0000',
    accountNumber: '',
    transferNotes:
      'يرجى تحويل المبلغ كاملًا مع كتابة رقم الطلب في ملاحظات الحوالة، ثم رفع صورة الإيصال ليقوم فريق المتجر بالتحقق الفوري وإتاحة التحميل.',
  },
  currencies: DEFAULT_CURRENCIES,
};

function toIsoString(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

function toNullableIso(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return null;
}

function slugifyTitle(title: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (ascii.length >= 2) return ascii.slice(0, 80);
  return `book-${Date.now().toString(36)}`;
}

function mapBookDoc(data: DocumentData): Book {
  return {
    id: Number(data.id),
    slug: String(data.slug || ''),
    title: String(data.title || ''),
    subtitle: String(data.subtitle || ''),
    author: String(data.author || ''),
    translator: String(data.translator || ''),
    description: String(data.description || ''),
    priceSar: Number(data.priceSar ?? 0),
    compareAtPriceSar:
      data.compareAtPriceSar === null || data.compareAtPriceSar === undefined
        ? null
        : Number(data.compareAtPriceSar),
    pagesCount: Number(data.pagesCount ?? 1),
    language: String(data.language || 'العربية'),
    edition: String(data.edition || 'الإصدار الرقمي الفاخر'),
    featured: Boolean(data.featured),
    active: Boolean(data.active),
    coverImageUrl: data.coverImageUrl ? String(data.coverImageUrl) : null,
    features: Array.isArray(data.features) ? (data.features as BookFeature[]) : [],
    chapters: Array.isArray(data.chapters) ? (data.chapters as BookChapter[]) : [],
    availableFormats: Array.isArray(data.availableFormats)
      ? (data.availableFormats as Array<'pdf' | 'epub'>)
      : ['pdf', 'epub'],
    filesMeta: Array.isArray(data.filesMeta) ? (data.filesMeta as BookFileMeta[]) : [],
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapSettingsDoc(data: DocumentData | undefined): StoreSettings {
  if (!data) return DEFAULT_SEED_SETTINGS;
  const rawCurrencies = (data.currencies || {}) as Partial<Record<CurrencyCode, CurrencyConfig>>;
  const currencies: Record<CurrencyCode, CurrencyConfig> = {
    SAR: rawCurrencies.SAR ?? DEFAULT_CURRENCIES.SAR,
    USD: rawCurrencies.USD ?? DEFAULT_CURRENCIES.USD,
    AED: rawCurrencies.AED ?? DEFAULT_CURRENCIES.AED,
  };
  const bank = (data.bankAccount || {}) as Partial<BankAccountSettings>;
  return {
    storeName: String(data.storeName || DEFAULT_SEED_SETTINGS.storeName),
    contactEmail: String(data.contactEmail || DEFAULT_SEED_SETTINGS.contactEmail),
    contactPhone: String(data.contactPhone || DEFAULT_SEED_SETTINGS.contactPhone),
    twitterHandle: String(data.twitterHandle || DEFAULT_SEED_SETTINGS.twitterHandle),
    supportHours: String(data.supportHours || DEFAULT_SEED_SETTINGS.supportHours),
    downloadLinkExpiryHours: Number(
      data.downloadLinkExpiryHours ?? DEFAULT_SEED_SETTINGS.downloadLinkExpiryHours
    ),
    maxDownloadsPerToken: Number(
      data.maxDownloadsPerToken ?? DEFAULT_SEED_SETTINGS.maxDownloadsPerToken
    ),
    maxResendsPerOrder: Number(data.maxResendsPerOrder ?? DEFAULT_SEED_SETTINGS.maxResendsPerOrder),
    bankAccount: {
      bankName: String(bank.bankName || DEFAULT_SEED_SETTINGS.bankAccount.bankName),
      accountHolder: String(bank.accountHolder || DEFAULT_SEED_SETTINGS.bankAccount.accountHolder),
      iban: String(bank.iban || DEFAULT_SEED_SETTINGS.bankAccount.iban),
      accountNumber: String(bank.accountNumber || ''),
      transferNotes: String(bank.transferNotes || ''),
    },
    currencies,
  };
}

function mapGrantDoc(grantId: string, data: DocumentData): DownloadGrant {
  const expiresAtIso = toIsoString(data.expiresAt);
  const expiresMs = Date.parse(expiresAtIso);
  const maxDownloads = Number(data.maxDownloads ?? 5);
  const downloadsCount = Number(data.downloadsCount ?? 0);
  const remaining = Math.max(0, maxDownloads - downloadsCount);
  const revoked = Boolean(data.revoked);
  const expired = Number.isFinite(expiresMs) ? Date.now() > expiresMs : false;
  const deliveryUrl = data.deliveryUrl ? String(data.deliveryUrl) : '';

  let reason: string | undefined;
  let available = true;
  if (revoked) {
    available = false;
    reason = 'تم إلغاء هذا الرابط من قبل إدارة المتجر.';
  } else if (expired) {
    available = false;
    reason = 'انتهت صلاحية رابط التحميل؛ يمكنك طلب تجديده من دعم المتجر.';
  } else if (remaining <= 0) {
    available = false;
    reason = 'استُنفد الحد الأقصى لعدد مرات التحميل لهذا الرابط.';
  } else if (!deliveryUrl) {
    available = false;
    reason = 'رابط التحميل قيد الإعداد من قِبل مدير المتجر.';
  }

  return {
    grantId,
    format: data.format === 'epub' ? 'epub' : 'pdf',
    bookId: Number(data.bookId),
    bookTitle: String(data.bookTitle || ''),
    available,
    downloadUrl: available ? deliveryUrl : undefined,
    expiresAt: expiresAtIso,
    remainingDownloads: remaining,
    reason,
  };
}

function mapOrderDoc(
  data: DocumentData,
  currencies: Record<CurrencyCode, CurrencyConfig>,
  grants: DownloadGrant[] = []
): AdminOrderRecord {
  const status = (data.status || 'awaiting_transfer') as OrderStatus;
  const currency = (data.currency || 'SAR') as CurrencyCode;
  const subtotalSar = Number(data.subtotalSar ?? 0);
  const discountSar = Number(data.discountSar ?? 0);
  const totalSar = Number(data.totalSar ?? 0);

  return {
    id: Number(data.id ?? 0),
    invoiceNumber: String(data.invoiceNumber || ''),
    customerUid: String(data.customerUid || ''),
    status,
    statusLabelAr: STATUS_LABELS_AR[status] ?? status,
    customerName: String(data.customerName || ''),
    customerEmail: String(data.customerEmail || ''),
    customerPhone: String(data.customerPhone || ''),
    currency,
    subtotal: convertFromSar(subtotalSar, currency, currencies),
    discount: convertFromSar(discountSar, currency, currencies),
    total: convertFromSar(totalSar, currency, currencies),
    subtotalSar,
    discountSar,
    totalSar,
    couponCode: data.couponCode ? String(data.couponCode) : null,
    paymentProvider: 'bank_transfer',
    hasReceipt: Boolean(data.hasReceipt),
    receiptUploadedAt: toNullableIso(data.receiptUploadedAt),
    receiptNote: data.receiptNote ? String(data.receiptNote) : null,
    receiptOriginalName: data.receiptOriginalName ? String(data.receiptOriginalName) : null,
    receiptMimeType: data.receiptMimeType ? String(data.receiptMimeType) : null,
    rejectionReason: data.rejectionReason ? String(data.rejectionReason) : null,
    verificationReference: data.verificationReference ? String(data.verificationReference) : null,
    emailStatus: status === 'paid' ? 'متاح للتحميل في تتبع الطلب' : 'لا يوجد بريد آلي على Spark',
    createdAt: toIsoString(data.createdAt),
    paidAt: toNullableIso(data.paidAt),
    resendCount: Number(data.resendCount ?? 0),
    downloadEventsCount: Number(data.downloadEventsCount ?? 0),
    items: Array.isArray(data.items) ? (data.items as OrderItemRecord[]) : [],
    downloads: grants,
  };
}

// ============================================================================
// Authentication & Admin Role Verification
// ============================================================================

export async function signInWithGoogle(): Promise<User> {
  const cred = await signInWithPopup(auth, googleProvider);
  if (!cred.user.emailVerified) {
    throw new Error('يجب أن يكون البريد الإلكتروني للحساب موثّقًا في Google للمتابعة.');
  }
  return cred.user;
}

export async function signOutCurrentUser(): Promise<void> {
  await signOut(auth);
}

/**
 * Checks whether the currently signed-in user passes Firestore admin rules
 * WITHOUT hardcoding any admin email or secret in frontend code.
 */
export async function checkCurrentUserIsAdmin(): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return false;
  try {
    await getDocFromServer(doc(db, 'settings', 'admin_meta'));
    return true;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      return false;
    }
    throw err;
  }
}

// ============================================================================
// Storefront Public Reads (Zero Private Data Exposed)
// ============================================================================

export async function fetchStorefrontFromFirebase(): Promise<StorefrontPayload> {
  await testConnection();

  let activeBooks: Book[] = [];
  let faqs: FaqItem[] = [];
  let settings: StoreSettings = DEFAULT_SEED_SETTINGS;
  let needsAdminSeed = false;

  try {
    const booksSnap = await getDocs(
      query(collection(db, 'books'), where('active', '==', true))
    );
    activeBooks = booksSnap.docs
      .map((d) => mapBookDoc(d.data()))
      .sort((a, b) => Number(b.featured) - Number(a.featured) || a.id - b.id);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'books');
  }

  try {
    const faqsSnap = await getDocs(query(collection(db, 'faqs'), orderBy('sortOrder', 'asc')));
    faqs = faqsSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: Number(data.id),
        question: String(data.question || ''),
        answer: String(data.answer || ''),
        sortOrder: Number(data.sortOrder ?? 1),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'faqs');
  }

  try {
    const settingsSnap = await getDoc(doc(db, 'settings', 'public'));
    if (settingsSnap.exists()) {
      settings = mapSettingsDoc(settingsSnap.data());
    } else {
      needsAdminSeed = true;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'settings/public');
  }

  if (activeBooks.length === 0) {
    needsAdminSeed = true;
    activeBooks = STATIC_STOREFRONT_FALLBACK.books.map((b) => ({ ...b }));
  }
  if (faqs.length === 0) {
    faqs = STATIC_STOREFRONT_FALLBACK.faqs.map((f) => ({ ...f }));
  }

  return {
    books: activeBooks,
    faqs,
    settings,
    payment: {
      provider: 'bank_transfer',
      labelAr: 'التحويل البنكي المباشر (يدوي)',
      emailConfigured: false,
    },
    needsAdminSeed,
  };
}

export async function validateCouponInFirestore(rawCode: string): Promise<CouponValidationResult> {
  const code = rawCode.trim().toUpperCase();
  if (!code || !/^[a-zA-Z0-9_\-]{2,40}$/.test(code)) {
    return { valid: false, message: 'صيغة رمز الخصم غير صالحة.' };
  }

  try {
    const snap = await getDoc(doc(db, 'coupons', code));
    if (!snap.exists()) {
      return { valid: false, message: 'رمز الخصم غير موجود أو غير مفعّل.' };
    }
    const data = snap.data();
    if (!data.active) {
      return { valid: false, message: 'رمز الخصم متوقف حاليًا.' };
    }
    const maxUses = data.maxUses ?? null;
    const usesCount = Number(data.usesCount ?? 0);
    if (maxUses !== null && usesCount >= Number(maxUses)) {
      return { valid: false, message: 'تم استنفاد الحد الأقصى لاستخدام هذا الكوبون.' };
    }
    const discountType = data.discountType === 'fixed_sar' ? 'fixed_sar' : 'percent';
    const discountValue = Number(data.discountValue ?? 0);
    return {
      valid: true,
      code,
      discountType,
      discountValue,
      message:
        discountType === 'percent'
          ? `تم تطبيق خصم بنسبة ${discountValue}% (${code}).`
          : `تم تطبيق خصم بمقدار ${discountValue} ر.س (${code}).`,
    };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      return { valid: false, message: 'رمز الخصم غير موجود أو غير مفعّل.' };
    }
    handleFirestoreError(err, OperationType.GET, `coupons/${code}`);
  }
}

// ============================================================================
// Customer Order Lifecycle (Verified Google Account Required)
// ============================================================================

function generateInvoiceNumber(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < bytes.length; i += 1) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `MP-${y}${m}${d}-${suffix}`;
}

export async function createOrderInFirestore(input: {
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  currency: CurrencyCode;
  couponCode?: string;
  items: Array<{ bookId: number; quantity: number }>;
}): Promise<{ order: OrderPublicStatus; bankAccount: BankAccountSettings }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('يرجى تسجيل الدخول بحساب Google أولًا لإصدار رقم الطلب وحفظ طلبك بأمان.');
  }

  if (input.items.length === 0 || input.items.length > 5) {
    throw new Error('يمكن طلب من 1 إلى 5 عناوين كتب في الطلب الواحد.');
  }

  const orderItems: OrderItemRecord[] = [];
  for (const item of input.items) {
    const qty = Math.max(1, Math.min(20, Math.floor(item.quantity)));
    const bookSnap = await getDoc(doc(db, 'books', String(item.bookId)));
    if (!bookSnap.exists()) {
      throw new Error(
        'لم تُهيّأ قاعدة بيانات الكتب في Firestore بعد. يرجى دخول مدير المتجر إلى لوحة الإدارة مرة واحدة لإتمام التهيئة الأولى.'
      );
    }
    const book = mapBookDoc(bookSnap.data());
    if (!book.active) {
      throw new Error(`الكتاب «${book.title}» غير متاح حاليًا للبيع.`);
    }
    const lineTotalSar = Math.round(book.priceSar * qty * 100) / 100;
    orderItems.push({
      bookId: book.id,
      bookTitle: book.title,
      quantity: qty,
      unitPriceSar: book.priceSar,
      lineTotalSar,
    });
  }

  let appliedCoupon: CouponValidationResult | null = null;
  let normalizedCoupon: string | null = null;
  if (input.couponCode && input.couponCode.trim()) {
    appliedCoupon = await validateCouponInFirestore(input.couponCode);
    if (!appliedCoupon.valid || !appliedCoupon.code) {
      throw new Error(appliedCoupon.message);
    }
    normalizedCoupon = appliedCoupon.code;
  }

  const totals = calculateOrderTotalsSar(
    orderItems.map((i) => ({ unitPriceSar: i.unitPriceSar, quantity: i.quantity })),
    appliedCoupon?.valid &&
      appliedCoupon.discountType &&
      appliedCoupon.discountValue !== undefined
      ? {
          discountType: appliedCoupon.discountType,
          discountValue: appliedCoupon.discountValue,
        }
      : null
  );

  const invoiceNumber = generateInvoiceNumber();
  const numericId = Date.now();
  const orderPath = `orders/${invoiceNumber}`;

  const payload = {
    id: numericId,
    invoiceNumber,
    customerUid: user.uid,
    status: 'awaiting_transfer' as const,
    customerName: input.customerName.trim().slice(0, 120),
    customerEmail: input.customerEmail.trim().slice(0, 200),
    customerPhone: input.customerPhone.trim().slice(0, 40),
    currency: input.currency,
    subtotalSar: totals.subtotalSar,
    discountSar: totals.discountSar,
    totalSar: totals.totalSar,
    couponCode: normalizedCoupon,
    paymentProvider: 'bank_transfer' as const,
    hasReceipt: false,
    receiptUploadedAt: null,
    receiptNote: null,
    receiptOriginalName: null,
    receiptMimeType: null,
    rejectionReason: null,
    verificationReference: null,
    resendCount: 0,
    downloadEventsCount: 0,
    items: orderItems,
    paidAt: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'orders', invoiceNumber), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, orderPath);
  }

  let settings = DEFAULT_SEED_SETTINGS;
  try {
    const sSnap = await getDoc(doc(db, 'settings', 'public'));
    if (sSnap.exists()) settings = mapSettingsDoc(sSnap.data());
  } catch {
    // Fallback to default display bank account if read fails
  }

  const savedOrderSnap = await getDoc(doc(db, 'orders', invoiceNumber));
  const mappedOrder = mapOrderDoc(
    savedOrderSnap.exists() ? savedOrderSnap.data() : { ...payload, createdAt: new Date().toISOString() },
    settings.currencies,
    []
  );

  return {
    order: mappedOrder,
    bankAccount: settings.bankAccount,
  };
}

export async function uploadReceiptToFirestore(
  order: OrderPublicStatus,
  file: File,
  receiptNote: string
): Promise<OrderPublicStatus> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('يرجى تسجيل الدخول بحساب Google أولًا لرفع إيصال التحويل.');
  }

  const prepared = await prepareReceiptForFirestore(file);
  const noteTrimmed = receiptNote.trim().slice(0, 500) || null;

  const orderRef = doc(db, 'orders', order.invoiceNumber);
  const receiptRef = doc(db, 'orders', order.invoiceNumber, 'private_receipts', 'current');

  const batch = writeBatch(db);
  batch.set(receiptRef, {
    orderId: order.invoiceNumber,
    customerUid: user.uid,
    originalName: prepared.originalName,
    mimeType: prepared.mimeType,
    sizeBytes: prepared.sizeBytes,
    dataUrl: prepared.dataUrl,
    receiptNote: noteTrimmed,
    uploadedAt: serverTimestamp(),
  });
  batch.update(orderRef, {
    status: 'receipt_submitted',
    hasReceipt: true,
    receiptUploadedAt: serverTimestamp(),
    receiptNote: noteTrimmed,
    receiptOriginalName: prepared.originalName,
    receiptMimeType: prepared.mimeType,
    rejectionReason: null,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.WRITE,
      `orders/${order.invoiceNumber}/private_receipts/current`
    );
  }

  const updated = await getOrderDetailsForCustomer(order.invoiceNumber);
  if (!updated) {
    throw new Error('تم حفظ الإيصال لكن تعذر إعادة قراءة تفاصيل الطلب.');
  }
  return updated.order;
}

async function fetchCustomerGrants(invoiceNumber: string, uid: string): Promise<DownloadGrant[]> {
  try {
    const grantsSnap = await getDocs(
      query(
        collection(db, 'orders', invoiceNumber, 'download_grants'),
        where('customerUid', '==', uid),
        where('revoked', '==', false)
      )
    );
    return grantsSnap.docs.map((d) => mapGrantDoc(d.id, d.data()));
  } catch (err) {
    if (isPermissionDeniedError(err)) return [];
    handleFirestoreError(err, OperationType.LIST, `orders/${invoiceNumber}/download_grants`);
  }
}

export async function getOrderDetailsForCustomer(
  invoiceNumberRaw: string
): Promise<{ order: OrderPublicStatus; bankAccount: BankAccountSettings } | null> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('يرجى تسجيل الدخول بحساب Google لعرض تفاصيل طلباتك.');
  }

  const invoiceNumber = invoiceNumberRaw.trim().toUpperCase();
  if (!/^[a-zA-Z0-9_\-]{6,64}$/.test(invoiceNumber)) {
    throw new Error('صيغة رقم الطلب غير صحيحة.');
  }

  let orderSnap;
  try {
    orderSnap = await getDoc(doc(db, 'orders', invoiceNumber));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      throw new Error('هذا الطلب لا ينتمي إلى حساب Google المسجّل به حاليًا أو غير موجود.');
    }
    handleFirestoreError(err, OperationType.GET, `orders/${invoiceNumber}`);
  }

  if (!orderSnap.exists()) {
    return null;
  }

  const sSnap = await getDoc(doc(db, 'settings', 'public')).catch(() => null);
  const settings = mapSettingsDoc(sSnap?.exists() ? sSnap.data() : undefined);
  const data = orderSnap.data();

  const grants =
    data.status === 'paid' ? await fetchCustomerGrants(invoiceNumber, user.uid) : [];

  return {
    order: mapOrderDoc(data, settings.currencies, grants),
    bankAccount: settings.bankAccount,
  };
}

export async function listCustomerOrdersFromFirestore(): Promise<OrderPublicStatus[]> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return [];

  const sSnap = await getDoc(doc(db, 'settings', 'public')).catch(() => null);
  const settings = mapSettingsDoc(sSnap?.exists() ? sSnap.data() : undefined);

  let ordersSnap;
  try {
    ordersSnap = await getDocs(
      query(collection(db, 'orders'), where('customerUid', '==', user.uid))
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'orders');
  }

  const results = await Promise.all(
    ordersSnap.docs.map(async (d) => {
      const data = d.data();
      const grants =
        data.status === 'paid' ? await fetchCustomerGrants(d.id, user.uid) : [];
      return mapOrderDoc(data, settings.currencies, grants);
    })
  );

  return results.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function recordCustomerBookDownload(
  order: OrderPublicStatus,
  grant: DownloadGrant
): Promise<OrderPublicStatus | null> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !grant.grantId) return null;

  const grantRef = doc(db, 'orders', order.invoiceNumber, 'download_grants', grant.grantId);
  const logId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const logRef = doc(db, 'download_logs', logId);

  try {
    await updateDoc(grantRef, {
      downloadsCount: increment(1),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `orders/${order.invoiceNumber}/download_grants/${grant.grantId}`
    );
  }

  try {
    await setDoc(logRef, {
      orderId: order.invoiceNumber,
      invoiceNumber: order.invoiceNumber,
      customerUid: user.uid,
      customerEmail: order.customerEmail,
      bookId: grant.bookId,
      bookTitle: grant.bookTitle,
      format: grant.format,
      downloadedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `download_logs/${logId}`);
  }

  const refreshed = await getOrderDetailsForCustomer(order.invoiceNumber);
  return refreshed?.order ?? null;
}

// ============================================================================
// Admin Seeding & Full CRUD Management (Zero Secrets in Frontend)
// ============================================================================

export async function ensureInitialAdminSeedData(): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return false;

  const metaRef = doc(db, 'settings', 'admin_meta');
  const metaSnap = await getDocFromServer(metaRef).catch((err) => {
    if (isPermissionDeniedError(err)) throw err;
    return null;
  });

  if (metaSnap && metaSnap.exists()) {
    return false;
  }

  const batch = writeBatch(db);
  batch.set(doc(db, 'admins', user.uid), {
    role: 'admin',
    email: user.email || null,
    createdAt: serverTimestamp(),
  });

  const seedBook = STATIC_STOREFRONT_FALLBACK.books[0];
  batch.set(doc(db, 'books', String(seedBook.id)), {
    id: seedBook.id,
    slug: seedBook.slug,
    title: seedBook.title,
    subtitle: seedBook.subtitle,
    author: seedBook.author,
    translator: seedBook.translator,
    description: seedBook.description,
    priceSar: seedBook.priceSar,
    compareAtPriceSar: seedBook.compareAtPriceSar,
    pagesCount: seedBook.pagesCount,
    language: seedBook.language,
    edition: seedBook.edition,
    featured: seedBook.featured,
    active: seedBook.active,
    coverImageUrl: seedBook.coverImageUrl,
    features: seedBook.features,
    chapters: seedBook.chapters,
    availableFormats: [],
    filesMeta: [],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  for (const faq of STATIC_STOREFRONT_FALLBACK.faqs) {
    const faqAnswer =
      faq.id === 1
        ? 'الدفع المعتمد حاليًا هو التحويل البنكي المباشر عبر متجر MATE PAGE. بعد إنشاء طلبك تظهر لك بيانات الحساب البنكي والمبلغ ورقم الطلب الفريد، ثم ترفع صورة إيصال التحويل ليقوم مدير المتجر بالتحقق من وصول المبلغ فعليًا وتفعيل رابط التحميل.'
        : faq.id === 2
        ? 'لا يُعتبر الطلب مدفوعًا بمجرد رفع صورة الإيصال؛ بل يراجع مدير المتجر الحوالة ويتأكد من وصول المبلغ إلى الحساب البنكي، وفور اعتماد الدفع تتفعّل لك روابط التحميل المؤقتة والآمنة بصيغتي PDF وEPUB داخل صفحة تتبع الطلب.'
        : faq.answer;
    batch.set(doc(db, 'faqs', String(faq.id)), {
      id: faq.id,
      question: faq.question,
      answer: faqAnswer,
      sortOrder: faq.sortOrder,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  batch.set(doc(db, 'settings', 'public'), {
    ...DEFAULT_SEED_SETTINGS,
    paymentProvider: 'bank_transfer',
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'coupons', 'MATE10'), {
    id: 1,
    code: 'MATE10',
    discountType: 'percent',
    discountValue: 10,
    active: true,
    maxUses: null,
    usesCount: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(metaRef, {
    initialized: true,
    seededAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'settings/admin_meta');
  }
}

export interface AdminDashboardPayload {
  analytics: AdminAnalytics;
  books: Book[];
  deliverySources: Record<number, BookDeliverySource>;
  orders: AdminOrderRecord[];
  faqs: FaqItem[];
  coupons: AdminCoupon[];
  downloadLogs: AdminDownloadLog[];
  settings: StoreSettings;
  payment: {
    provider: 'bank_transfer';
    labelAr: string;
    emailConfigured: boolean;
  };
}

export async function fetchAdminDashboardFromFirebase(): Promise<AdminDashboardPayload> {
  await ensureInitialAdminSeedData();

  const [booksSnap, sourcesSnap, ordersSnap, faqsSnap, couponsSnap, logsSnap, settingsSnap] =
    await Promise.all([
      getDocs(collection(db, 'books')).catch((err) =>
        handleFirestoreError(err, OperationType.LIST, 'books')
      ),
      getDocs(collection(db, 'book_delivery_sources')).catch((err) =>
        handleFirestoreError(err, OperationType.LIST, 'book_delivery_sources')
      ),
      getDocs(collection(db, 'orders')).catch((err) =>
        handleFirestoreError(err, OperationType.LIST, 'orders')
      ),
      getDocs(query(collection(db, 'faqs'), orderBy('sortOrder', 'asc'))).catch((err) =>
        handleFirestoreError(err, OperationType.LIST, 'faqs')
      ),
      getDocs(collection(db, 'coupons')).catch((err) =>
        handleFirestoreError(err, OperationType.LIST, 'coupons')
      ),
      getDocs(collection(db, 'download_logs')).catch((err) =>
        handleFirestoreError(err, OperationType.LIST, 'download_logs')
      ),
      getDoc(doc(db, 'settings', 'public')).catch((err) =>
        handleFirestoreError(err, OperationType.GET, 'settings/public')
      ),
    ]);

  const settings = mapSettingsDoc(settingsSnap.exists() ? settingsSnap.data() : undefined);

  const books = booksSnap.docs
    .map((d) => mapBookDoc(d.data()))
    .sort((a, b) => Number(b.featured) - Number(a.featured) || a.id - b.id);

  const deliverySources: Record<number, BookDeliverySource> = {};
  for (const d of sourcesSnap.docs) {
    const data = d.data();
    const bookId = Number(data.bookId || d.id);
    deliverySources[bookId] = {
      bookId,
      pdfUrl: String(data.pdfUrl || ''),
      pdfFileName: String(data.pdfFileName || ''),
      pdfSizeBytes: Number(data.pdfSizeBytes ?? 0),
      epubUrl: String(data.epubUrl || ''),
      epubFileName: String(data.epubFileName || ''),
      epubSizeBytes: Number(data.epubSizeBytes ?? 0),
      updatedAt: toNullableIso(data.updatedAt) ?? undefined,
    };
  }

  const orders = ordersSnap.docs
    .map((d) => mapOrderDoc(d.data(), settings.currencies, []))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const couponUsesMap = new Map<string, number>();
  for (const o of orders) {
    if (o.couponCode) {
      couponUsesMap.set(o.couponCode, (couponUsesMap.get(o.couponCode) ?? 0) + 1);
    }
  }

  const coupons: AdminCoupon[] = couponsSnap.docs
    .map((d) => {
      const data = d.data();
      const code = String(data.code || d.id);
      return {
        id: Number(data.id ?? 0),
        code,
        discountType: data.discountType === 'fixed_sar' ? ('fixed_sar' as const) : ('percent' as const),
        discountValue: Number(data.discountValue ?? 0),
        active: Boolean(data.active),
        maxUses: data.maxUses === null || data.maxUses === undefined ? null : Number(data.maxUses),
        usesCount: Math.max(Number(data.usesCount ?? 0), couponUsesMap.get(code) ?? 0),
        createdAt: toIsoString(data.createdAt),
      };
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const faqs: FaqItem[] = faqsSnap.docs.map((d) => {
    const data = d.data();
    return {
      id: Number(data.id),
      question: String(data.question || ''),
      answer: String(data.answer || ''),
      sortOrder: Number(data.sortOrder ?? 1),
    };
  });

  const downloadLogs: AdminDownloadLog[] = logsSnap.docs
    .map((d, idx) => {
      const data = d.data();
      return {
        id: idx + 1,
        invoiceNumber: String(data.invoiceNumber || data.orderId || ''),
        customerEmail: String(data.customerEmail || ''),
        bookTitle: String(data.bookTitle || ''),
        format: String(data.format || 'pdf'),
        ipAddress: 'Firebase Auth',
        downloadedAt: toIsoString(data.downloadedAt),
      };
    })
    .sort((a, b) => Date.parse(b.downloadedAt) - Date.parse(a.downloadedAt))
    .slice(0, 100);

  const uniqueCustomers = new Set(orders.map((o) => o.customerUid || o.customerEmail));
  const analytics: AdminAnalytics = {
    totalRevenueSar: orders
      .filter((o) => o.status === 'paid')
      .reduce((sum, o) => sum + o.totalSar, 0),
    paidOrdersCount: orders.filter((o) => o.status === 'paid').length,
    awaitingTransferCount: orders.filter((o) => o.status === 'awaiting_transfer').length,
    pendingReviewCount: orders.filter((o) => o.status === 'receipt_submitted').length,
    rejectedOrdersCount: orders.filter((o) => o.status === 'rejected').length,
    totalDownloads: downloadLogs.length,
    activeBooksCount: books.filter((b) => b.active).length,
    totalCustomers: uniqueCustomers.size,
  };

  return {
    analytics,
    books,
    deliverySources,
    orders,
    faqs,
    coupons,
    downloadLogs,
    settings,
    payment: {
      provider: 'bank_transfer',
      labelAr: 'التحويل البنكي المباشر (يدوي)',
      emailConfigured: false,
    },
  };
}

export async function saveAdminBookInFirestore(
  existingBooks: Book[],
  payload: {
    id: number | null;
    title: string;
    subtitle: string;
    author: string;
    translator: string;
    description: string;
    priceSar: number;
    compareAtPriceSar: number | null;
    pagesCount: number;
    language: string;
    edition: string;
    featured: boolean;
    active: boolean;
    features: BookFeature[];
    chapters: BookChapter[];
  }
): Promise<void> {
  const isEdit = payload.id !== null;
  const bookId = isEdit
    ? (payload.id as number)
    : existingBooks.reduce((max, b) => Math.max(max, b.id), 0) + 1;

  const existing = existingBooks.find((b) => b.id === bookId);
  const docRef = doc(db, 'books', String(bookId));

  try {
    if (isEdit && existing) {
      await updateDoc(docRef, {
        slug: existing.slug || slugifyTitle(payload.title),
        title: payload.title.trim().slice(0, 200),
        subtitle: payload.subtitle.trim().slice(0, 300),
        author: payload.author.trim().slice(0, 150),
        translator: payload.translator.trim().slice(0, 150),
        description: payload.description.trim().slice(0, 4000),
        priceSar: Number(payload.priceSar),
        compareAtPriceSar: payload.compareAtPriceSar,
        pagesCount: Math.max(1, Math.round(payload.pagesCount || 200)),
        language: payload.language.trim() || 'العربية',
        edition: payload.edition.trim() || 'الإصدار الرقمي الفاخر',
        featured: Boolean(payload.featured),
        active: Boolean(payload.active),
        features: payload.features.slice(0, 12),
        chapters: payload.chapters.slice(0, 30),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(docRef, {
        id: bookId,
        slug: slugifyTitle(payload.title),
        title: payload.title.trim().slice(0, 200),
        subtitle: payload.subtitle.trim().slice(0, 300),
        author: payload.author.trim().slice(0, 150),
        translator: payload.translator.trim().slice(0, 150),
        description: payload.description.trim().slice(0, 4000),
        priceSar: Number(payload.priceSar),
        compareAtPriceSar: payload.compareAtPriceSar,
        pagesCount: Math.max(1, Math.round(payload.pagesCount || 200)),
        language: payload.language.trim() || 'العربية',
        edition: payload.edition.trim() || 'الإصدار الرقمي الفاخر',
        featured: Boolean(payload.featured),
        active: Boolean(payload.active),
        coverImageUrl: null,
        features: payload.features.slice(0, 12),
        chapters: payload.chapters.slice(0, 30),
        availableFormats: [],
        filesMeta: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `books/${bookId}`);
  }
}

export async function deleteAdminBookInFirestore(bookId: number): Promise<void> {
  try {
    await deleteDoc(doc(db, 'books', String(bookId)));
    await deleteDoc(doc(db, 'book_delivery_sources', String(bookId))).catch(() => {});
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `books/${bookId}`);
  }
}

export async function uploadBookCoverInFirestore(bookId: number, file: File): Promise<void> {
  const dataUrl = await prepareCoverForFirestore(file);
  try {
    await updateDoc(doc(db, 'books', String(bookId)), {
      coverImageUrl: dataUrl,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `books/${bookId}`);
  }
}

export async function saveBookDeliveryFormatInFirestore(
  book: Book,
  currentSource: BookDeliverySource | undefined,
  format: 'pdf' | 'epub',
  input: { url: string; fileName: string; sizeBytes?: number }
): Promise<void> {
  const cleanUrl = input.url.trim();
  if (!/^https?:\/\/.+/i.test(cleanUrl)) {
    throw new Error('يرجى إدخال رابط تحميل صحيح يبدأ بـ https:// (مثل Google Drive أو Cloudflare R2).');
  }

  const nextSource = {
    bookId: book.id,
    pdfUrl: format === 'pdf' ? cleanUrl : currentSource?.pdfUrl || null,
    pdfFileName:
      format === 'pdf'
        ? (input.fileName.trim() || `${book.slug || 'book'}.pdf`).slice(0, 200)
        : currentSource?.pdfFileName || null,
    pdfSizeBytes:
      format === 'pdf' ? Math.max(0, Number(input.sizeBytes ?? 0)) : currentSource?.pdfSizeBytes ?? 0,
    epubUrl: format === 'epub' ? cleanUrl : currentSource?.epubUrl || null,
    epubFileName:
      format === 'epub'
        ? (input.fileName.trim() || `${book.slug || 'book'}.epub`).slice(0, 200)
        : currentSource?.epubFileName || null,
    epubSizeBytes:
      format === 'epub'
        ? Math.max(0, Number(input.sizeBytes ?? 0))
        : currentSource?.epubSizeBytes ?? 0,
    updatedAt: serverTimestamp(),
  };

  const nextFormats: Array<'pdf' | 'epub'> = [];
  const nextFilesMeta: BookFileMeta[] = [];
  const nowIso = new Date().toISOString();

  if (nextSource.pdfUrl) {
    nextFormats.push('pdf');
    nextFilesMeta.push({
      format: 'pdf',
      originalName: nextSource.pdfFileName || 'book.pdf',
      sizeBytes: nextSource.pdfSizeBytes || 0,
      sha256: '',
      uploadedAt: nowIso,
    });
  }
  if (nextSource.epubUrl) {
    nextFormats.push('epub');
    nextFilesMeta.push({
      format: 'epub',
      originalName: nextSource.epubFileName || 'book.epub',
      sizeBytes: nextSource.epubSizeBytes || 0,
      sha256: '',
      uploadedAt: nowIso,
    });
  }

  const batch = writeBatch(db);
  batch.set(doc(db, 'book_delivery_sources', String(book.id)), nextSource);
  batch.update(doc(db, 'books', String(book.id)), {
    availableFormats: nextFormats,
    filesMeta: nextFilesMeta,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `book_delivery_sources/${book.id}`);
  }
}

export async function deleteBookDeliveryFormatInFirestore(
  book: Book,
  currentSource: BookDeliverySource | undefined,
  format: 'pdf' | 'epub'
): Promise<void> {
  const nextSource = {
    bookId: book.id,
    pdfUrl: format === 'pdf' ? null : currentSource?.pdfUrl || null,
    pdfFileName: format === 'pdf' ? null : currentSource?.pdfFileName || null,
    pdfSizeBytes: format === 'pdf' ? 0 : currentSource?.pdfSizeBytes ?? 0,
    epubUrl: format === 'epub' ? null : currentSource?.epubUrl || null,
    epubFileName: format === 'epub' ? null : currentSource?.epubFileName || null,
    epubSizeBytes: format === 'epub' ? 0 : currentSource?.epubSizeBytes ?? 0,
    updatedAt: serverTimestamp(),
  };

  const remainingMeta = (book.filesMeta || []).filter((f) => f.format !== format);
  const remainingFormats = remainingMeta.map((f) => f.format);

  const batch = writeBatch(db);
  batch.set(doc(db, 'book_delivery_sources', String(book.id)), nextSource);
  batch.update(doc(db, 'books', String(book.id)), {
    availableFormats: remainingFormats,
    filesMeta: remainingMeta,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `book_delivery_sources/${book.id}`);
  }
}

export async function fetchPrivateReceiptForAdmin(
  invoiceNumber: string
): Promise<{ dataUrl: string; mimeType: string }> {
  try {
    const snap = await getDoc(
      doc(db, 'orders', invoiceNumber, 'private_receipts', 'current')
    );
    if (!snap.exists()) {
      throw new Error('لم يتم العثور على صورة الإيصال لهذا الطلب.');
    }
    const data = snap.data();
    return {
      dataUrl: String(data.dataUrl),
      mimeType: String(data.mimeType || 'image/jpeg'),
    };
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.GET,
      `orders/${invoiceNumber}/private_receipts/current`
    );
  }
}

export async function approveTransferAndIssueGrantsInFirestore(
  order: AdminOrderRecord,
  verificationReference: string,
  settings: StoreSettings
): Promise<void> {
  const expiryMs = Math.max(1, settings.downloadLinkExpiryHours || 72) * 3600 * 1000;
  const expiresAt = Timestamp.fromMillis(Date.now() + expiryMs);
  const maxDownloads = Math.max(1, settings.maxDownloadsPerToken || 5);

  const batch = writeBatch(db);
  batch.update(doc(db, 'orders', order.invoiceNumber), {
    status: 'paid',
    paidAt: serverTimestamp(),
    verificationReference: verificationReference.trim().slice(0, 200) || null,
    rejectionReason: null,
    updatedAt: serverTimestamp(),
  });

  const uniqueBookIds = Array.from(new Set(order.items.map((i) => i.bookId)));
  for (const bookId of uniqueBookIds) {
    const item = order.items.find((i) => i.bookId === bookId);
    const sourceSnap = await getDoc(doc(db, 'book_delivery_sources', String(bookId)));
    const source = sourceSnap.exists() ? sourceSnap.data() : {};

    for (const fmt of ['pdf', 'epub'] as const) {
      const deliveryUrl = fmt === 'pdf' ? source.pdfUrl : source.epubUrl;
      const grantId = `${bookId}_${fmt}`;
      batch.set(doc(db, 'orders', order.invoiceNumber, 'download_grants', grantId), {
        orderId: order.invoiceNumber,
        customerUid: order.customerUid || '',
        bookId,
        bookTitle: item?.bookTitle || `كتاب #${bookId}`,
        format: fmt,
        deliveryUrl: deliveryUrl ? String(deliveryUrl) : null,
        maxDownloads,
        downloadsCount: 0,
        revoked: false,
        expiresAt,
        issuedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `orders/${order.invoiceNumber}`);
  }
}

export async function rejectTransferInFirestore(
  order: AdminOrderRecord,
  rejectionReason: string
): Promise<void> {
  try {
    await updateDoc(doc(db, 'orders', order.invoiceNumber), {
      status: 'rejected',
      rejectionReason: rejectionReason.trim().slice(0, 500),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `orders/${order.invoiceNumber}`);
  }
}

export async function reissueOrderGrantsInFirestore(
  order: AdminOrderRecord,
  settings: StoreSettings
): Promise<void> {
  const expiryMs = Math.max(1, settings.downloadLinkExpiryHours || 72) * 3600 * 1000;
  const expiresAt = Timestamp.fromMillis(Date.now() + expiryMs);
  const maxDownloads = Math.max(1, settings.maxDownloadsPerToken || 5);

  const batch = writeBatch(db);
  batch.update(doc(db, 'orders', order.invoiceNumber), {
    resendCount: increment(1),
    updatedAt: serverTimestamp(),
  });

  const uniqueBookIds = Array.from(new Set(order.items.map((i) => i.bookId)));
  for (const bookId of uniqueBookIds) {
    const item = order.items.find((i) => i.bookId === bookId);
    const sourceSnap = await getDoc(doc(db, 'book_delivery_sources', String(bookId)));
    const source = sourceSnap.exists() ? sourceSnap.data() : {};

    for (const fmt of ['pdf', 'epub'] as const) {
      const deliveryUrl = fmt === 'pdf' ? source.pdfUrl : source.epubUrl;
      const grantId = `${bookId}_${fmt}`;
      batch.set(doc(db, 'orders', order.invoiceNumber, 'download_grants', grantId), {
        orderId: order.invoiceNumber,
        customerUid: order.customerUid || '',
        bookId,
        bookTitle: item?.bookTitle || `كتاب #${bookId}`,
        format: fmt,
        deliveryUrl: deliveryUrl ? String(deliveryUrl) : null,
        maxDownloads,
        downloadsCount: 0,
        revoked: false,
        expiresAt,
        issuedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `orders/${order.invoiceNumber}/download_grants`);
  }
}

export async function revokeOrderGrantsInFirestore(order: AdminOrderRecord): Promise<void> {
  try {
    const grantsSnap = await getDocs(collection(db, 'orders', order.invoiceNumber, 'download_grants'));
    const batch = writeBatch(db);
    for (const d of grantsSnap.docs) {
      batch.update(d.ref, {
        revoked: true,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `orders/${order.invoiceNumber}/download_grants`);
  }
}

export async function createAdminCouponInFirestore(
  existingCoupons: AdminCoupon[],
  input: { code: string; discountType: 'percent' | 'fixed_sar'; discountValue: number }
): Promise<void> {
  const code = input.code.trim().toUpperCase();
  if (!/^[a-zA-Z0-9_\-]{2,40}$/.test(code)) {
    throw new Error('يجب أن يحتوي رمز الخصم على أحرف إنجليزية أو أرقام فقط (2-40 حرفًا).');
  }
  const nextId = existingCoupons.reduce((m, c) => Math.max(m, c.id), 0) + 1;
  try {
    await setDoc(doc(db, 'coupons', code), {
      id: nextId,
      code,
      discountType: input.discountType,
      discountValue: Number(input.discountValue),
      active: true,
      maxUses: null,
      usesCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `coupons/${code}`);
  }
}

export async function toggleAdminCouponInFirestore(coupon: AdminCoupon): Promise<void> {
  try {
    await updateDoc(doc(db, 'coupons', coupon.code), {
      active: !coupon.active,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `coupons/${coupon.code}`);
  }
}

export async function deleteAdminCouponInFirestore(code: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'coupons', code));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `coupons/${code}`);
  }
}

export async function addAdminFaqInFirestore(
  existingFaqs: FaqItem[],
  question: string,
  answer: string
): Promise<void> {
  const nextId = existingFaqs.reduce((m, f) => Math.max(m, f.id), 0) + 1;
  try {
    await setDoc(doc(db, 'faqs', String(nextId)), {
      id: nextId,
      question: question.trim().slice(0, 400),
      answer: answer.trim().slice(0, 2000),
      sortOrder: existingFaqs.length + 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `faqs/${nextId}`);
  }
}

export async function deleteAdminFaqInFirestore(faqId: number): Promise<void> {
  try {
    await deleteDoc(doc(db, 'faqs', String(faqId)));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `faqs/${faqId}`);
  }
}

export async function saveAdminSettingsInFirestore(settings: StoreSettings): Promise<void> {
  try {
    await setDoc(doc(db, 'settings', 'public'), {
      storeName: settings.storeName.trim().slice(0, 120),
      contactEmail: settings.contactEmail.trim().slice(0, 200),
      contactPhone: settings.contactPhone.trim().slice(0, 50),
      twitterHandle: settings.twitterHandle.trim().slice(0, 80),
      supportHours: settings.supportHours.trim().slice(0, 200),
      downloadLinkExpiryHours: Math.max(1, Math.round(settings.downloadLinkExpiryHours || 72)),
      maxDownloadsPerToken: Math.max(1, Math.round(settings.maxDownloadsPerToken || 5)),
      maxResendsPerOrder: Math.max(0, Math.round(settings.maxResendsPerOrder || 3)),
      bankAccount: {
        bankName: settings.bankAccount.bankName.trim().slice(0, 120),
        accountHolder: settings.bankAccount.accountHolder.trim().slice(0, 150),
        iban: settings.bankAccount.iban.trim().slice(0, 60),
        accountNumber: (settings.bankAccount.accountNumber || '').trim().slice(0, 60),
        transferNotes: (settings.bankAccount.transferNotes || '').trim().slice(0, 500),
      },
      currencies: settings.currencies,
      paymentProvider: 'bank_transfer',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'settings/public');
  }
}
