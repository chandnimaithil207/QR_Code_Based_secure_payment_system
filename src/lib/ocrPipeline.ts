import { supabase } from './supabaseClient';
import { evaluateScreenshot, logFraudIncident, computeScreenshotHash } from './fraudEngine';
import type { FraudEvaluation } from './fraudEngine';

export interface OCRExtractResult {
  transactionId: string;
  amount: string;
  rawText: string;
}

export interface VerificationResult {
  transactionId: string;
  amount: string;
  date: string;
  customerName: string | null;
  verified: boolean;
  status: 'verified' | 'mismatch' | 'not_found' | 'manual_review';
  evaluation?: FraudEvaluation;
}

export function preprocessImage(imageDataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxSize = 1600;
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d')!;

      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);

      // Upscale small images for better OCR accuracy
      if (scale < 1) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
      }

      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/png'));
    };
    img.src = imageDataUrl;
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tesseractPromise: Promise<any> | null = null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadTesseract(): Promise<any> {
  if (tesseractPromise) return tesseractPromise;

  tesseractPromise = new Promise((resolve, reject) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((window as any).Tesseract) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      resolve((window as any).Tesseract);
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';
    script.onload = () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const Tesseract = (window as any).Tesseract;
      if (Tesseract) {
        resolve(Tesseract);
      } else {
        reject(new Error('Tesseract.js loaded but not found on window.'));
      }
    };
    script.onerror = () => reject(new Error('Failed to load OCR engine from CDN.'));
    document.head.appendChild(script);
  });

  return tesseractPromise;
}

export async function runOCR(
  imageDataUrl: string,
  onProgress?: (msg: string) => void
): Promise<string> {
  const Tesseract = await loadTesseract();

  onProgress?.('Loading OCR engine...');

  const processedImage = await preprocessImage(imageDataUrl);

  const worker = await Tesseract.createWorker('eng', 1, {
    logger: (m: { status: string; progress?: number }) => {
      if (m.status === 'recognizing text' && m.progress) {
        onProgress?.(`Analyzing: ${Math.round(m.progress * 100)}%`);
      } else if (m.status === 'loading language traineddata') {
        onProgress?.('Loading language model...');
      } else if (m.status === 'initializing tesseract') {
        onProgress?.('Initializing OCR...');
      }
    },
  });

  onProgress?.('Reading text from image...');

  const { data: { text } } = await worker.recognize(processedImage);
  await worker.terminate();

  return text;
}

// OCR commonly misreads individual characters. Fix the most frequent ones in IDs.
function fixOcrCharMistakes(s: string): string {
  return s
    .replace(/O/g, '0')
    .replace(/o/g, '0')
    .replace(/I/g, '1')
    .replace(/l/g, '1')
    .replace(/S/g, '5')
    .replace(/B/g, '8')
    .replace(/Z/g, '2')
    .replace(/G/g, '6');
}

export function extractTransactionDetails(text: string): OCRExtractResult {
  // Normalize whitespace around commas in numbers so digit-grouping regex works
  const normalizedText = text.replace(/(\d)\s*,\s*(\d)/g, '$1,$2');

  // Transaction ID patterns — try several, pick the best match
  const txnPatterns = [
    /TXN[-\s]?(\d{4,10})/i,
    /Transaction\s*(?:ID|No\.?|#)[:\s]*([A-Z0-9][\w-]{4,20})/i,
    /TXN([A-Z0-9-]{4,10})/i,
    /#[A-Z0-9]{5,10}/i,
    /ID[:\s]*([A-Z0-9-]{5,15})/i,
  ];

  let foundTxn = '';
  for (const pattern of txnPatterns) {
    const match = normalizedText.match(pattern);
    if (match) {
      const raw = match[0]
        .replace(/^(Transaction\s*(?:ID|No\.?|#)[:\s]*|ID[:\s]*)/i, '')
        .replace(/\s/g, '')
        .toUpperCase();
      // If it starts with TXN, keep the prefix; otherwise just the captured group
      if (raw.startsWith('TXN')) {
        foundTxn = raw;
      } else if (match[1]) {
        foundTxn = `TXN-${fixOcrCharMistakes(match[1])}`;
      } else {
        foundTxn = raw;
      }
      break;
    }
  }

  // Amounts often have digits misread as lookalike letters (O for 0, S for 5, etc.)
  // and may appear without a currency symbol, e.g. "Amount Paid 2699.00"
  const AMOUNT_CHARS = '[0-9OIlSBZGo,.]';
  const amountPatterns: Array<[RegExp, boolean]> = [
    // Labeled lines like "Amount Paid 2699.00" / "Total: Rs 15,000" — most reliable
    [new RegExp(`(?:amount(?:\\s*paid)?|total|paid)\\s*(?:[:₹$-]*)\\s*(${AMOUNT_CHARS}{2,15})`, 'i'), true],
    // Currency symbol / code prefixes
    [new RegExp(`₹\\s*(${AMOUNT_CHARS}{2,15})`), true],
    [new RegExp(`(?:rs|inr)\\.?\\s*(${AMOUNT_CHARS}{2,15})`, 'i'), true],
    // Bare decimal amount, e.g. "2699.00" — unlikely to be a date or ID
    [new RegExp(`(${AMOUNT_CHARS}?\\d[0-9,]*\\.\\d{2})(?!\\d)`), true],
    // Fallback: integer with comma-grouping, e.g. "15,000"
    [/(\d{1,3}(?:,\d{3})+)\b/, true],
  ];

  let foundAmount = '';
  for (const [pattern] of amountPatterns) {
    const match = normalizedText.match(pattern);
    if (match?.[1]) {
      // Convert lookalike letters to digits first, so "SZ99.OO" becomes "5699.00"
      const withDigits = fixOcrCharMistakes(match[1]).replace(/[^0-9.,]/g, '');
      // Treat a trailing ".NN" as the decimal part; everything else is a separator
      const decimalSplit = withDigits.match(/^(.*)\.(\d{2})$/);
      const cleaned = decimalSplit
        ? `${decimalSplit[1].replace(/[.,]/g, '')}.${decimalSplit[2]}`
        : withDigits.replace(/[.,]/g, '');
      if (cleaned && parseFloat(cleaned) > 0) {
        foundAmount = cleaned;
        break;
      }
    }
  }

  return {
    transactionId: foundTxn,
    amount: foundAmount ? `₹${foundAmount}` : '',
    rawText: text,
  };
}

export async function verifyAgainstDatabase(
  transactionId: string,
  submittedAmount: string,
  screenshotHash?: string | null
): Promise<VerificationResult> {
  const cleanAmount = submittedAmount.replace(/[₹$,\s]/g, '');
  const parsedAmount = parseFloat(cleanAmount);

  if (isNaN(parsedAmount)) {
    // OCR failure / unreadable amount is never auto-classified as fraud —
    // it requires manual review instead.
    return {
      transactionId: transactionId.trim(),
      amount: submittedAmount.trim(),
      date: new Date().toLocaleDateString('en-IN'),
      customerName: null,
      verified: false,
      status: 'manual_review',
    };
  }

  // Server-side evaluation: rules, risk score, and amounts come from the database
  const evaluation = await evaluateScreenshot({
    transactionId: transactionId.trim(),
    submittedAmount: parsedAmount,
    screenshotHash: screenshotHash ?? null,
  });

  if (!evaluation.found) {
    await logFraudIncident({
      transactionId: transactionId.trim(),
      fraudType: 'Fake Transaction ID',
      description: evaluation.rules.map(r => r.detail).join('; '),
      evaluation,
      source: 'screenshot',
      screenshotHash: screenshotHash ?? null,
    });

    await supabase.from('screenshot_verifications').insert({
      transaction_id: transactionId.trim(),
      submitted_amount: submittedAmount.trim(),
      matched: false,
      customer_name: null,
      screenshot_hash: screenshotHash ?? null,
    });

    return {
      transactionId: transactionId.trim(),
      amount: submittedAmount.trim(),
      date: new Date().toLocaleDateString('en-IN'),
      customerName: null,
      verified: false,
      status: 'not_found',
      evaluation,
    };
  }

  const action = evaluation.action;

  await supabase.from('screenshot_verifications').insert({
    transaction_id: transactionId.trim(),
    submitted_amount: submittedAmount.trim(),
    matched: action === 'verified',
    customer_name: evaluation.customerName ?? null,
    screenshot_hash: screenshotHash ?? null,
  });

  if (action !== 'verified') {
    await logFraudIncident({
      transactionId: transactionId.trim(),
      fraudType: 'Screenshot Mismatch',
      description: evaluation.rules.map(r => r.detail).join('; '),
      evaluation,
      userId: evaluation.ownerUserId ?? null,
      source: 'screenshot',
      screenshotHash: screenshotHash ?? null,
    });
  }

  return {
    transactionId,
    amount: evaluation.expectedAmount != null
      ? evaluation.expectedAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })
      : submittedAmount,
    date: new Date().toLocaleDateString('en-IN'),
    customerName: evaluation.customerName ?? null,
    verified: action === 'verified',
    status: action === 'verified' ? 'verified' : action === 'manual_review' ? 'manual_review' : 'mismatch',
    evaluation,
  };
}

export async function processImageForVerification(
  imageDataUrl: string,
  onProgress?: (msg: string) => void
): Promise<{ extracted: OCRExtractResult; verification: VerificationResult }> {
  onProgress?.('Preparing image...');

  const text = await runOCR(imageDataUrl, onProgress);

  onProgress?.('Extracting transaction details...');

  const extracted = extractTransactionDetails(text);

  onProgress?.('Hashing screenshot...');

  let hash: string | null = null;
  try {
    hash = await computeScreenshotHash(imageDataUrl);
  } catch {
    hash = null;
  }

  onProgress?.('');

  if (!extracted.transactionId || !extracted.amount) {
    // OCR extraction failure alone is NOT fraud — requires manual review
    return { extracted, verification: null as unknown as VerificationResult };
  }

  const verification = await verifyAgainstDatabase(extracted.transactionId, extracted.amount, hash);
  return { extracted, verification };
}
