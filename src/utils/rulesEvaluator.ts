/**
 * Deterministic TypeScript mirror of firestore.rules security invariants
 * used by firestore.rules.test.ts to verify all "Dirty Dozen" attack payloads
 * and valid buyer/admin operations without requiring Firebase Emulator Java binaries.
 */

export interface MockAuthContext {
  uid: string;
  email: string;
  emailVerified: boolean;
}

export interface MockDbState {
  admins: Record<string, { role: string }>;
  books: Record<string, { id: number; active: boolean; priceSar: number }>;
  bookDeliverySources: Record<string, { bookId: number; pdfUrl?: string; epubUrl?: string }>;
  coupons: Record<
    string,
    { code: string; discountType: 'percent' | 'fixed_sar'; discountValue: number; active: boolean }
  >;
  orders: Record<string, Record<string, unknown>>;
  privateReceipts: Record<string, Record<string, unknown>>;
  downloadGrants: Record<string, Record<string, unknown>>;
}

export type RuleDecision = 'ALLOW' | 'PERMISSION_DENIED';

const BOOTSTRAP_ADMIN_EMAIL = 'amoal2030@gmail.com';
const ID_REGEX = /^[a-zA-Z0-9_\-]+$/;

export function isValidFirestoreId(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && ID_REGEX.test(id);
}

export function isVerifiedAuth(auth: MockAuthContext | null): auth is MockAuthContext {
  return auth !== null && auth.emailVerified === true;
}

export function isAdminContext(auth: MockAuthContext | null, db: MockDbState): boolean {
  if (!isVerifiedAuth(auth)) return false;
  return auth.email === BOOTSTRAP_ADMIN_EMAIL || Boolean(db.admins[auth.uid]);
}

const ORDER_ALLOWED_KEYS = new Set([
  'id',
  'invoiceNumber',
  'customerUid',
  'status',
  'customerName',
  'customerEmail',
  'customerPhone',
  'currency',
  'subtotalSar',
  'discountSar',
  'totalSar',
  'couponCode',
  'paymentProvider',
  'hasReceipt',
  'receiptUploadedAt',
  'receiptNote',
  'receiptOriginalName',
  'receiptMimeType',
  'rejectionReason',
  'verificationReference',
  'resendCount',
  'downloadEventsCount',
  'items',
  'paidAt',
  'createdAt',
  'updatedAt',
]);

const ORDER_REQUIRED_KEYS = [
  'id',
  'invoiceNumber',
  'customerUid',
  'status',
  'customerName',
  'customerEmail',
  'customerPhone',
  'currency',
  'subtotalSar',
  'discountSar',
  'totalSar',
  'paymentProvider',
  'hasReceipt',
  'resendCount',
  'downloadEventsCount',
  'items',
  'createdAt',
  'updatedAt',
];

export function evaluateOrderCreate(
  auth: MockAuthContext | null,
  db: MockDbState,
  orderId: string,
  payload: Record<string, unknown>
): RuleDecision {
  if (!isVerifiedAuth(auth)) return 'PERMISSION_DENIED';
  if (!isValidFirestoreId(orderId)) return 'PERMISSION_DENIED';

  const keys = Object.keys(payload);
  if (!ORDER_REQUIRED_KEYS.every((k) => keys.includes(k))) return 'PERMISSION_DENIED';
  if (!keys.every((k) => ORDER_ALLOWED_KEYS.has(k))) return 'PERMISSION_DENIED';

  if (payload.invoiceNumber !== orderId) return 'PERMISSION_DENIED';
  if (payload.customerUid !== auth.uid) return 'PERMISSION_DENIED';
  if (payload.status !== 'awaiting_transfer') return 'PERMISSION_DENIED';
  if (payload.hasReceipt !== false) return 'PERMISSION_DENIED';
  if (payload.paidAt !== undefined && payload.paidAt !== null) return 'PERMISSION_DENIED';
  if (payload.resendCount !== 0 || payload.downloadEventsCount !== 0) return 'PERMISSION_DENIED';
  if (payload.paymentProvider !== 'bank_transfer') return 'PERMISSION_DENIED';

  const items = payload.items as Array<Record<string, unknown>>;
  if (!Array.isArray(items) || items.length < 1 || items.length > 5) return 'PERMISSION_DENIED';

  let expectedSubtotal = 0;
  for (const item of items) {
    const book = db.books[String(item.bookId)];
    if (!book || !book.active) return 'PERMISSION_DENIED';
    const qty = Number(item.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) return 'PERMISSION_DENIED';
    if (Number(item.unitPriceSar) !== book.priceSar) return 'PERMISSION_DENIED';
    const lineTotal = Number(item.lineTotalSar);
    if (Math.abs(lineTotal - book.priceSar * qty) > 0.02) return 'PERMISSION_DENIED';
    expectedSubtotal += lineTotal;
  }

  const subtotalSar = Number(payload.subtotalSar);
  const discountSar = Number(payload.discountSar);
  const totalSar = Number(payload.totalSar);
  if (Math.abs(subtotalSar - expectedSubtotal) > 0.02) return 'PERMISSION_DENIED';

  if (payload.couponCode) {
    const coupon = db.coupons[String(payload.couponCode)];
    if (!coupon || !coupon.active) return 'PERMISSION_DENIED';
    const maxDiscount =
      coupon.discountType === 'percent'
        ? (subtotalSar * coupon.discountValue) / 100 + 0.05
        : coupon.discountValue + 0.02;
    if (discountSar > maxDiscount || discountSar < 0) return 'PERMISSION_DENIED';
  } else if (discountSar !== 0) {
    return 'PERMISSION_DENIED';
  }

  if (Math.abs(totalSar - (subtotalSar - discountSar)) > 0.02) return 'PERMISSION_DENIED';
  return 'ALLOW';
}

export function evaluateOrderGet(
  auth: MockAuthContext | null,
  db: MockDbState,
  orderId: string
): RuleDecision {
  if (!isValidFirestoreId(orderId)) return 'PERMISSION_DENIED';
  const order = db.orders[orderId];
  if (!order) return 'PERMISSION_DENIED';
  if (isAdminContext(auth, db)) return 'ALLOW';
  if (isVerifiedAuth(auth) && order.customerUid === auth.uid) return 'ALLOW';
  return 'PERMISSION_DENIED';
}

export function evaluateOrderUpdate(
  auth: MockAuthContext | null,
  db: MockDbState,
  orderId: string,
  nextData: Record<string, unknown>,
  options: { receiptExistsAfter?: boolean } = {}
): RuleDecision {
  if (!isVerifiedAuth(auth) || !isValidFirestoreId(orderId)) return 'PERMISSION_DENIED';
  const existing = db.orders[orderId];
  if (!existing) return 'PERMISSION_DENIED';

  const keys = Object.keys(nextData);
  if (!ORDER_REQUIRED_KEYS.every((k) => keys.includes(k))) return 'PERMISSION_DENIED';
  if (!keys.every((k) => ORDER_ALLOWED_KEYS.has(k))) return 'PERMISSION_DENIED';

  if (
    nextData.id !== existing.id ||
    nextData.invoiceNumber !== existing.invoiceNumber ||
    nextData.customerUid !== existing.customerUid ||
    nextData.createdAt !== existing.createdAt
  ) {
    return 'PERMISSION_DENIED';
  }

  if (isAdminContext(auth, db)) return 'ALLOW';

  if (existing.customerUid !== auth.uid) return 'PERMISSION_DENIED';
  if (existing.status === 'paid' || existing.status === 'refunded') return 'PERMISSION_DENIED';
  if (nextData.status !== 'receipt_submitted' || nextData.hasReceipt !== true) {
    return 'PERMISSION_DENIED';
  }
  if (
    nextData.subtotalSar !== existing.subtotalSar ||
    nextData.discountSar !== existing.discountSar ||
    nextData.totalSar !== existing.totalSar ||
    JSON.stringify(nextData.items) !== JSON.stringify(existing.items)
  ) {
    return 'PERMISSION_DENIED';
  }

  const allowedCustomerChanged = new Set([
    'status',
    'hasReceipt',
    'receiptUploadedAt',
    'receiptNote',
    'receiptOriginalName',
    'receiptMimeType',
    'rejectionReason',
    'updatedAt',
  ]);
  for (const key of keys) {
    if (JSON.stringify(nextData[key]) !== JSON.stringify(existing[key])) {
      if (!allowedCustomerChanged.has(key)) return 'PERMISSION_DENIED';
    }
  }

  if (!options.receiptExistsAfter) return 'PERMISSION_DENIED';
  return 'ALLOW';
}

export function evaluatePrivateReceiptGet(
  auth: MockAuthContext | null,
  db: MockDbState,
  orderId: string
): RuleDecision {
  if (!isValidFirestoreId(orderId)) return 'PERMISSION_DENIED';
  const order = db.orders[orderId];
  if (!order) return 'PERMISSION_DENIED';
  if (isAdminContext(auth, db)) return 'ALLOW';
  if (isVerifiedAuth(auth) && order.customerUid === auth.uid) return 'ALLOW';
  return 'PERMISSION_DENIED';
}

export function evaluateDownloadGrantCreate(
  auth: MockAuthContext | null,
  db: MockDbState,
  orderId: string
): RuleDecision {
  if (!isValidFirestoreId(orderId)) return 'PERMISSION_DENIED';
  return isAdminContext(auth, db) ? 'ALLOW' : 'PERMISSION_DENIED';
}

export function evaluateDeliverySourceGet(
  auth: MockAuthContext | null,
  db: MockDbState,
  bookId: string
): RuleDecision {
  if (!isValidFirestoreId(bookId)) return 'PERMISSION_DENIED';
  return isAdminContext(auth, db) ? 'ALLOW' : 'PERMISSION_DENIED';
}
