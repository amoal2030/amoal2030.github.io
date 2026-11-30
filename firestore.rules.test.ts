import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateDeliverySourceGet,
  evaluateDownloadGrantCreate,
  evaluateOrderCreate,
  evaluateOrderGet,
  evaluateOrderUpdate,
  evaluatePrivateReceiptGet,
  isAdminContext,
  isValidFirestoreId,
  type MockAuthContext,
  type MockDbState,
} from './src/utils/rulesEvaluator';

const BUYER_A: MockAuthContext = {
  uid: 'uid-buyer-a',
  email: 'buyerA@example.com',
  emailVerified: true,
};

const BUYER_B: MockAuthContext = {
  uid: 'uid-buyer-b',
  email: 'buyerB@example.com',
  emailVerified: true,
};

const ADMIN: MockAuthContext = {
  uid: 'uid-admin',
  email: 'amoal2030@gmail.com',
  emailVerified: true,
};

const SPOOFED_UNVERIFIED_ADMIN: MockAuthContext = {
  uid: 'uid-attacker',
  email: 'amoal2030@gmail.com',
  emailVerified: false,
};

function makeDb(): MockDbState {
  return {
    admins: {},
    books: {
      '1': { id: 1, active: true, priceSar: 49 },
    },
    bookDeliverySources: {
      '1': { bookId: 1, pdfUrl: 'https://private.example.com/fischer.pdf' },
    },
    coupons: {
      MATE10: { code: 'MATE10', discountType: 'percent', discountValue: 10, active: true },
    },
    orders: {
      'MP-20261130-AAAAAA': {
        id: 1,
        invoiceNumber: 'MP-20261130-AAAAAA',
        customerUid: BUYER_A.uid,
        status: 'awaiting_transfer',
        customerName: 'عبد الله',
        customerEmail: BUYER_A.email,
        customerPhone: '',
        currency: 'SAR',
        subtotalSar: 49,
        discountSar: 0,
        totalSar: 49,
        couponCode: null,
        paymentProvider: 'bank_transfer',
        hasReceipt: false,
        resendCount: 0,
        downloadEventsCount: 0,
        items: [
          {
            bookId: 1,
            bookTitle: 'فيشر يعلمك الشطرنج',
            quantity: 1,
            unitPriceSar: 49,
            lineTotalSar: 49,
          },
        ],
        createdAt: '2026-11-30T10:00:00Z',
        updatedAt: '2026-11-30T10:00:00Z',
      },
      'MP-20261130-PAID01': {
        id: 2,
        invoiceNumber: 'MP-20261130-PAID01',
        customerUid: BUYER_A.uid,
        status: 'paid',
        customerName: 'عبد الله',
        customerEmail: BUYER_A.email,
        customerPhone: '',
        currency: 'SAR',
        subtotalSar: 49,
        discountSar: 0,
        totalSar: 49,
        couponCode: null,
        paymentProvider: 'bank_transfer',
        hasReceipt: true,
        resendCount: 0,
        downloadEventsCount: 0,
        items: [
          {
            bookId: 1,
            bookTitle: 'فيشر يعلمك الشطرنج',
            quantity: 1,
            unitPriceSar: 49,
            lineTotalSar: 49,
          },
        ],
        createdAt: '2026-11-30T10:00:00Z',
        updatedAt: '2026-11-30T11:00:00Z',
      },
    },
    privateReceipts: {},
    downloadGrants: {},
  };
}

function makeValidOrderPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1001,
    invoiceNumber: 'MP-20261130-NEW001',
    customerUid: BUYER_A.uid,
    status: 'awaiting_transfer',
    customerName: 'سعد القحطاني',
    customerEmail: BUYER_A.email,
    customerPhone: '',
    currency: 'SAR',
    subtotalSar: 49,
    discountSar: 0,
    totalSar: 49,
    couponCode: null,
    paymentProvider: 'bank_transfer',
    hasReceipt: false,
    resendCount: 0,
    downloadEventsCount: 0,
    items: [
      {
        bookId: 1,
        bookTitle: 'فيشر يعلمك الشطرنج',
        quantity: 1,
        unitPriceSar: 49,
        lineTotalSar: 49,
      },
    ],
    createdAt: 'serverTimestamp',
    updatedAt: 'serverTimestamp',
    ...overrides,
  };
}

test('Dirty Dozen #1: Buyer cannot self-approve order on creation (status: paid)', () => {
  const db = makeDb();
  const payload = makeValidOrderPayload({ status: 'paid', paidAt: 'serverTimestamp' });
  assert.equal(
    evaluateOrderCreate(BUYER_A, db, 'MP-20261130-NEW001', payload),
    'PERMISSION_DENIED'
  );
});

test('Dirty Dozen #2: Buyer cannot elevate awaiting_transfer order to paid', () => {
  const db = makeDb();
  const existing = db.orders['MP-20261130-AAAAAA'];
  const next = { ...existing, status: 'paid', hasReceipt: true };
  assert.equal(
    evaluateOrderUpdate(BUYER_A, db, 'MP-20261130-AAAAAA', next, { receiptExistsAfter: true }),
    'PERMISSION_DENIED'
  );
});

test('Dirty Dozen #3: Buyer cannot spoof customerUid on order creation', () => {
  const db = makeDb();
  const payload = makeValidOrderPayload({ customerUid: BUYER_B.uid });
  assert.equal(
    evaluateOrderCreate(BUYER_A, db, 'MP-20261130-NEW001', payload),
    'PERMISSION_DENIED'
  );
});

test('Dirty Dozen #4: Buyer cannot tamper with book price or order total', () => {
  const db = makeDb();
  const tampered = makeValidOrderPayload({
    subtotalSar: 0,
    totalSar: 0,
    items: [
      {
        bookId: 1,
        bookTitle: 'فيشر يعلمك الشطرنج',
        quantity: 1,
        unitPriceSar: 0,
        lineTotalSar: 0,
      },
    ],
  });
  assert.equal(
    evaluateOrderCreate(BUYER_A, db, 'MP-20261130-NEW001', tampered),
    'PERMISSION_DENIED'
  );
});

test('Dirty Dozen #5: Shadow Ghost Field rejected on order creation', () => {
  const db = makeDb();
  const ghost = makeValidOrderPayload({ isAdminApproved: true });
  assert.equal(
    evaluateOrderCreate(BUYER_A, db, 'MP-20261130-NEW001', ghost),
    'PERMISSION_DENIED'
  );
});

test('Dirty Dozen #6: Cross-user PII read on order denied', () => {
  const db = makeDb();
  assert.equal(evaluateOrderGet(BUYER_B, db, 'MP-20261130-AAAAAA'), 'PERMISSION_DENIED');
  assert.equal(evaluateOrderGet(null, db, 'MP-20261130-AAAAAA'), 'PERMISSION_DENIED');
});

test('Dirty Dozen #7: Cross-user private receipt read denied', () => {
  const db = makeDb();
  assert.equal(evaluatePrivateReceiptGet(BUYER_B, db, 'MP-20261130-AAAAAA'), 'PERMISSION_DENIED');
  assert.equal(evaluatePrivateReceiptGet(BUYER_A, db, 'MP-20261130-AAAAAA'), 'ALLOW');
});

test('Dirty Dozen #8: Orphan status=receipt_submitted without private_receipts/current denied', () => {
  const db = makeDb();
  const existing = db.orders['MP-20261130-AAAAAA'];
  const next = {
    ...existing,
    status: 'receipt_submitted',
    hasReceipt: true,
    receiptUploadedAt: 'serverTimestamp',
    updatedAt: 'serverTimestamp',
  };
  assert.equal(
    evaluateOrderUpdate(BUYER_A, db, 'MP-20261130-AAAAAA', next, { receiptExistsAfter: false }),
    'PERMISSION_DENIED'
  );
});

test('Dirty Dozen #9: Terminal state lock blocks buyer update after order is paid', () => {
  const db = makeDb();
  const existing = db.orders['MP-20261130-PAID01'];
  const next = {
    ...existing,
    status: 'receipt_submitted',
    receiptNote: 'trying to tamper after payment',
  };
  assert.equal(
    evaluateOrderUpdate(BUYER_A, db, 'MP-20261130-PAID01', next, { receiptExistsAfter: true }),
    'PERMISSION_DENIED'
  );
});

test('Dirty Dozen #10: Buyer cannot forge download_grants directly', () => {
  const db = makeDb();
  assert.equal(evaluateDownloadGrantCreate(BUYER_A, db, 'MP-20261130-AAAAAA'), 'PERMISSION_DENIED');
  assert.equal(evaluateDownloadGrantCreate(ADMIN, db, 'MP-20261130-AAAAAA'), 'ALLOW');
});

test('Dirty Dozen #11: Customer cannot read private book_delivery_sources', () => {
  const db = makeDb();
  assert.equal(evaluateDeliverySourceGet(BUYER_A, db, '1'), 'PERMISSION_DENIED');
  assert.equal(evaluateDeliverySourceGet(null, db, '1'), 'PERMISSION_DENIED');
  assert.equal(evaluateDeliverySourceGet(ADMIN, db, '1'), 'ALLOW');
});

test('Dirty Dozen #12: Unverified email spoof & 1.5KB ID poisoning denied', () => {
  const db = makeDb();
  assert.equal(isAdminContext(SPOOFED_UNVERIFIED_ADMIN, db), false);
  assert.equal(isValidFirestoreId('A'.repeat(1500)), false);
  assert.equal(evaluateOrderGet(SPOOFED_UNVERIFIED_ADMIN, db, 'MP-20261130-AAAAAA'), 'PERMISSION_DENIED');
});

test('Valid buyer order creation with coupon and atomic receipt upload are allowed', () => {
  const db = makeDb();
  const validWithCoupon = makeValidOrderPayload({
    couponCode: 'MATE10',
    subtotalSar: 49,
    discountSar: 4.9,
    totalSar: 44.1,
  });
  assert.equal(evaluateOrderCreate(BUYER_A, db, 'MP-20261130-NEW001', validWithCoupon), 'ALLOW');

  const existing = db.orders['MP-20261130-AAAAAA'];
  const validReceiptUpdate = {
    ...existing,
    status: 'receipt_submitted',
    hasReceipt: true,
    receiptUploadedAt: 'serverTimestamp',
    receiptNote: 'حوالة من مصرف الراجحي',
    receiptOriginalName: 'receipt.jpg',
    receiptMimeType: 'image/jpeg',
    rejectionReason: null,
    updatedAt: 'serverTimestamp',
  };
  assert.equal(
    evaluateOrderUpdate(BUYER_A, db, 'MP-20261130-AAAAAA', validReceiptUpdate, {
      receiptExistsAfter: true,
    }),
    'ALLOW'
  );
});
