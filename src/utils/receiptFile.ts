export type AllowedReceiptMime =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'application/pdf';

export type AllowedCoverMime = 'image/jpeg' | 'image/png' | 'image/webp';

export const MAX_FIRESTORE_RECEIPT_DATA_URL_LENGTH = 720_000;
export const MAX_FIRESTORE_PDF_RECEIPT_BYTES = 420 * 1024;
export const MAX_FIRESTORE_COVER_DATA_URL_LENGTH = 550_000;

export function detectMimeFromMagicBytes(bytes: Uint8Array): AllowedReceiptMime | null {
  if (bytes.length < 4) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  // PDF: %PDF-
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return 'application/pdf';
  }

  return null;
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return dataUrl.length;
  const base64 = dataUrl.slice(commaIdx + 1);
  return Math.ceil((base64.length * 3) / 4);
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('تعذر قراءة الملف.'));
      }
    };
    reader.onerror = () => reject(new Error('تعذر قراءة الملف المحدد.'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('تعذر معالجة الصورة المختارة.'));
    img.src = src;
  });
}

async function compressImageDataUrl(
  file: File,
  maxDimension: number,
  maxDataUrlLength: number
): Promise<{ dataUrl: string; mimeType: AllowedCoverMime; sizeBytes: number }> {
  const rawDataUrl = await readFileAsDataUrl(file);
  if (rawDataUrl.length <= maxDataUrlLength && file.size <= 350 * 1024) {
    const detected = await file
      .slice(0, 16)
      .arrayBuffer()
      .then((buf) => detectMimeFromMagicBytes(new Uint8Array(buf)));
    const mimeType: AllowedCoverMime =
      detected === 'image/png' || detected === 'image/webp' ? detected : 'image/jpeg';
    return {
      dataUrl: rawDataUrl,
      mimeType,
      sizeBytes: estimateDataUrlBytes(rawDataUrl),
    };
  }

  const img = await loadImageElement(rawDataUrl);
  const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const width = Math.max(1, Math.round((img.naturalWidth || maxDimension) * scale));
  const height = Math.max(1, Math.round((img.naturalHeight || maxDimension) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('المتصفح لا يدعم ضغط الصور حاليًا.');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const qualities = [0.82, 0.7, 0.58, 0.45, 0.35];
  for (const q of qualities) {
    const candidate = canvas.toDataURL('image/jpeg', q);
    if (candidate.length <= maxDataUrlLength) {
      return {
        dataUrl: candidate,
        mimeType: 'image/jpeg',
        sizeBytes: estimateDataUrlBytes(candidate),
      };
    }
  }

  // Final smaller resize pass for ultra-large camera photos
  const fallbackScale = 0.6;
  canvas.width = Math.max(1, Math.round(width * fallbackScale));
  canvas.height = Math.max(1, Math.round(height * fallbackScale));
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const smallest = canvas.toDataURL('image/jpeg', 0.45);
  if (smallest.length > maxDataUrlLength) {
    throw new Error('حجم الصورة كبير جدًا حتى بعد الضغط؛ يرجى اختيار صورة أصغر أو أوضح.');
  }

  return {
    dataUrl: smallest,
    mimeType: 'image/jpeg',
    sizeBytes: estimateDataUrlBytes(smallest),
  };
}

export interface PreparedReceiptUpload {
  originalName: string;
  mimeType: AllowedReceiptMime;
  sizeBytes: number;
  dataUrl: string;
}

export async function prepareReceiptForFirestore(file: File): Promise<PreparedReceiptUpload> {
  if (file.size === 0) {
    throw new Error('الملف المحدد فارغ.');
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('حجم الملف يتجاوز 10 ميجابايت.');
  }

  const headerBuf = await file.slice(0, 16).arrayBuffer();
  const detectedMime = detectMimeFromMagicBytes(new Uint8Array(headerBuf));
  if (!detectedMime) {
    throw new Error('صيغة الملف غير مدعومة أو تالفة. المسموح: JPG, PNG, WebP, أو PDF صغير.');
  }

  const safeName = (file.name || 'receipt').slice(0, 180);

  if (detectedMime === 'application/pdf') {
    if (file.size > MAX_FIRESTORE_PDF_RECEIPT_BYTES) {
      throw new Error(
        'ملف PDF يتجاوز 420 KB؛ يرجى رفع لقطة شاشة لإيصال التحويل بصيغة JPG أو PNG ليتم ضغطها وحفظها تلقائيًا.'
      );
    }
    const dataUrl = await readFileAsDataUrl(file);
    if (dataUrl.length > MAX_FIRESTORE_RECEIPT_DATA_URL_LENGTH) {
      throw new Error('حجم ملف PDF كبير جدًا للحفظ المباشر؛ يرجى رفع صورة الإيصال JPG أو PNG.');
    }
    return {
      originalName: safeName,
      mimeType: 'application/pdf',
      sizeBytes: file.size,
      dataUrl,
    };
  }

  const compressed = await compressImageDataUrl(file, 1400, MAX_FIRESTORE_RECEIPT_DATA_URL_LENGTH);
  return {
    originalName: safeName,
    mimeType: compressed.mimeType,
    sizeBytes: compressed.sizeBytes,
    dataUrl: compressed.dataUrl,
  };
}

export async function prepareCoverForFirestore(file: File): Promise<string> {
  if (file.size === 0 || file.size > 8 * 1024 * 1024) {
    throw new Error('حجم صورة الغلاف غير صالح (الحد الأقصى 8 MB).');
  }
  const headerBuf = await file.slice(0, 16).arrayBuffer();
  const detectedMime = detectMimeFromMagicBytes(new Uint8Array(headerBuf));
  if (!detectedMime || detectedMime === 'application/pdf') {
    throw new Error('يرجى اختيار صورة غلاف صالحة بصيغة JPG أو PNG أو WebP.');
  }
  const compressed = await compressImageDataUrl(file, 960, MAX_FIRESTORE_COVER_DATA_URL_LENGTH);
  return compressed.dataUrl;
}
