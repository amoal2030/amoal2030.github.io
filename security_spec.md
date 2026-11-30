# Security Specification & Payload-First Verification Plan (MATE PAGE)

## 1. Data Invariants
1. **Default-Deny Net**: All unspecified paths are denied by `match /{document=**} { allow read, write: if false; }`.
2. **Verified Authentication**: Every customer and admin write requires `request.auth != null && request.auth.token.email_verified == true`.
3. **Admin Identity**: Admin status is verified via `admins/{uid}` or `request.auth.token.email == 'amoal2030@gmail.com' && request.auth.token.email_verified == true`. Never trusts client custom claims or unverified emails.
4. **Order Ownership & Status Integrity**:
   - Customers can only create orders for themselves (`customerUid == request.auth.uid`) with initial `status == 'awaiting_transfer'`, `hasReceipt == false`, `paidAt == null`, `downloadEventsCount == 0`, `resendCount == 0`.
   - Customers can never mark an order `paid` or `refunded`, cannot alter prices/items after creation, and cannot update orders once `status` reaches terminal states (`paid` or `refunded`).
   - Customers can only read (`get` or `list`) their own orders (`resource.data.customerUid == request.auth.uid`).
5. **Private Receipts Isolation & Atomicity**:
   - Receipt files (`orders/{orderId}/private_receipts/current`) can only be read/written by the parent order's `customerUid` (via Master Gate `get()`) or an Admin.
   - Customer receipt submission (`orders/{orderId}` status -> `'receipt_submitted'`) MUST atomically create/update `private_receipts/current` (`existsAfter(...)`), and vice versa is rejected if parent order is already `paid` or `refunded`.
   - Receipt `dataUrl` is size-bounded (`<= 750000` bytes) and `mimeType` is strictly allowlisted (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`).
6. **Private Book Delivery & Download Grants Isolation**:
   - `book_delivery_sources/{bookId}` is strictly Admin-only (`read, write`). Customers and public users can never read source URLs from catalog documents.
   - `orders/{orderId}/download_grants/{grantId}` can only be created/deleted/reissued/revoked by Admin.
   - Customers can only read grants for their own order AND when parent order `status == 'paid'` AND `revoked == false`.
   - Customers can only increment `downloadsCount` by `+1` while `!revoked && downloadsCount < maxDownloads && request.time < expiresAt`.
7. **Coupons Anti-Scraping**: Public/customer `list` on `/coupons` is forbidden; exact-code `get` is permitted for active coupons; mutations are Admin-only.

## 2. The "Dirty Dozen" Attack Payloads
1. **Self-Approve Order (`orders` create with `status: 'paid'`)**: Buyer attempts to create an order directly in `paid` status. Must return `PERMISSION_DENIED`.
2. **Buyer Elevates Own Order Status (`orders` update `status -> 'paid'`)**: Buyer updates their `awaiting_transfer` order to `paid`. Must return `PERMISSION_DENIED`.
3. **Spoof Other Customer UID on Order Create (`orders` create with `customerUid != auth.uid`)**: Authenticated buyer attempts to file an order under another user's UID. Must return `PERMISSION_DENIED`.
4. **Price Tampering on Receipt Upload (`orders` update changing `totalSar: 0`)**: Buyer changes `totalSar` alongside submitting a receipt. Must return `PERMISSION_DENIED`.
5. **Shadow Ghost Field Injection (`orders` create with `isAdminApproved: true`)**: Attacker adds unexpected field to order payload. Must return `PERMISSION_DENIED`.
6. **Cross-User Order PII Read (`orders` get/list owned by user A while signed in as user B)**: User B tries to read User A's invoice containing email/phone. Must return `PERMISSION_DENIED`.
7. **Cross-User Private Receipt Read (`orders/{id}/private_receipts/current` get as non-owner)**: Non-owner tries to read uploaded receipt image. Must return `PERMISSION_DENIED`.
8. **Orphan Status Update Without Receipt Document (`orders` update `status -> 'receipt_submitted'` without `private_receipts/current`)**: Buyer tries to skip uploading receipt image. Must return `PERMISSION_DENIED`.
9. **Post-Payment / Terminal State Mutability (`orders` update on `paid` order by customer)**: Buyer tries to alter receipt note or status after order is `paid`. Must return `PERMISSION_DENIED`.
10. **Unauthorized Download Grant Forgery (`orders/{id}/download_grants/g1` create by customer)**: Buyer tries to issue themselves a download grant with a fake URL. Must return `PERMISSION_DENIED`.
11. **Customer Reads Private Book Delivery Source (`book_delivery_sources/1` get by customer)**: Buyer tries to read raw PDF/EPUB link directly from catalog delivery sources. Must return `PERMISSION_DENIED`.
12. **Unverified Admin Email Spoof (`email == 'amoal2030@gmail.com'`, `email_verified: false`) & Oversized ID Poisoning (1.5KB doc ID)**: Unverified token or invalid long doc ID attempts admin write or ID poisoning. Must return `PERMISSION_DENIED`.
