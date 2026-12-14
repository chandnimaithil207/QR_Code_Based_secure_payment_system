import { supabase } from './supabaseClient';

export interface FraudRule {
  code: string;
  points: number;
  detail: string;
}

export interface FraudEvaluation {
  allowed: boolean;
  action: 'allow' | 'block' | 'manual_review' | 'verified';
  rules: FraudRule[];
  riskScore: number;
  riskLevel: 'low' | 'medium' | 'high';
  qr?: {
    id: string;
    order_id: string;
    merchant_name: string;
    amount: number;
    user_id: string;
  } | null;
  found?: boolean;
  expectedAmount?: number | null;
  extractedAmount?: number | null;
  transactionStatus?: string | null;
  customerName?: string | null;
  ownerUserId?: string | null;
}

function normalizeEvaluation(raw: Record<string, unknown>): FraudEvaluation {
  return {
    allowed: Boolean(raw.allowed),
    action: (raw.action as FraudEvaluation['action']) ?? 'block',
    rules: Array.isArray(raw.rules) ? (raw.rules as FraudRule[]) : [],
    riskScore: Number(raw.risk_score ?? 0),
    riskLevel: (raw.risk_level as FraudEvaluation['riskLevel']) ?? 'low',
    qr: (raw.qr as FraudEvaluation['qr']) ?? null,
    found: raw.found === undefined ? undefined : Boolean(raw.found),
    expectedAmount: raw.expected_amount === undefined ? undefined : Number(raw.expected_amount),
    extractedAmount: raw.extracted_amount === undefined ? undefined : Number(raw.extracted_amount),
    transactionStatus: (raw.transaction_status as string | null) ?? null,
    customerName: (raw.customer_name as string | null) ?? null,
    ownerUserId: (raw.owner_user_id as string | null) ?? null,
  };
}

export async function evaluateQrPayment(opts: {
  token: string;
  source?: string;
  screenshotHash?: string | null;
  customerName?: string | null;
}): Promise<FraudEvaluation> {
  const { data, error } = await supabase.rpc('evaluate_qr_payment_risk', {
    p_token: opts.token,
    p_source: opts.source ?? 'payment',
    p_screenshot_hash: opts.screenshotHash ?? null,
    p_customer_name: opts.customerName ?? null,
  });

  if (error) throw new Error('Could not reach the fraud validation service.');
  return normalizeEvaluation((data ?? {}) as Record<string, unknown>);
}

export async function evaluateScreenshot(opts: {
  transactionId: string;
  submittedAmount: number;
  merchantName?: string | null;
  screenshotHash?: string | null;
  source?: string;
}): Promise<FraudEvaluation> {
  const { data, error } = await supabase.rpc('evaluate_screenshot_verification', {
    p_transaction_id: opts.transactionId,
    p_submitted_amount: opts.submittedAmount,
    p_merchant_name: opts.merchantName ?? null,
    p_screenshot_hash: opts.screenshotHash ?? null,
    p_source: opts.source ?? 'screenshot',
  });

  if (error) throw new Error('Could not reach the fraud validation service.');
  return normalizeEvaluation((data ?? {}) as Record<string, unknown>);
}

export interface LogFraudIncidentInput {
  transactionId: string;
  fraudType: string;
  description: string;
  evaluation: FraudEvaluation;
  userId?: string | null;
  isSimulation?: boolean;
  source?: string;
  screenshotHash?: string | null;
}

export async function logFraudIncident(input: LogFraudIncidentInput): Promise<void> {
  const insert: Record<string, unknown> = {
    transaction_id: input.transactionId,
    fraud_type: input.fraudType,
    description: input.description,
    risk_score: input.evaluation.riskScore,
    risk_level: input.evaluation.riskLevel,
    triggered_rules: input.evaluation.rules,
    action_taken: input.evaluation.action === 'block' ? 'blocked' : input.evaluation.action === 'manual_review' ? 'manual_review' : 'logged',
    is_simulation: input.isSimulation ?? false,
    source: input.source ?? 'payment',
    screenshot_hash: input.screenshotHash ?? null,
    expected_amount: input.evaluation.expectedAmount ?? null,
    submitted_amount: input.evaluation.extractedAmount ?? null,
  };
  if (input.userId) insert.user_id = input.userId;

  const { error } = await supabase.from('fraud_logs').insert(insert);
  if (error) throw new Error('Could not record the fraud incident.');
}

// 8-char perceptual hash (64-bit) computed from a downscaled grayscale image.
// Small differences in the image still produce the same or a near-identical hash.
export async function computeScreenshotHash(imageDataUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const size = 8;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas not supported.'));
        return;
      }
      ctx.drawImage(img, 0, 0, size, size);
      const { data } = ctx.getImageData(0, 0, size, size);

      const grays: number[] = [];
      for (let i = 0; i < data.length; i += 4) {
        grays.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      }
      const avg = grays.reduce((a, b) => a + b, 0) / grays.length;

      let hash = '';
      for (let i = 0; i < grays.length; i++) {
        hash += grays[i] >= avg ? '1' : '0';
      }
      // Encode 64 bits as 16 hex chars
      let hex = '';
      for (let i = 0; i < 64; i += 4) {
        hex += parseInt(hash.slice(i, i + 4), 2).toString(16);
      }
      resolve(hex);
    };
    img.onerror = () => reject(new Error('Could not read the screenshot image.'));
    img.src = imageDataUrl;
  });
}

export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) return 64;
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) dist++;
  }
  return dist;
}
