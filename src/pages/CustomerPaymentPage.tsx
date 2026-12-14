import { useState, useRef, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CreditCard, CheckCircle2, Hash, IndianRupee, User, Loader2, AlertCircle, XCircle, ScanLine, ArrowRight, Image as ImageIcon, CloudOff, CloudUpload } from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { evaluateQrPayment, logFraudIncident } from '../lib/fraudEngine';
import type { QRData } from '../types';

type Phase = 'entry' | 'loading' | 'paying' | 'success' | 'rejected' | 'pending_sync';
type RejectReason = 'invalid' | 'expired' | 'used' | 'fraud';

interface RejectionInfo {
  reason: RejectReason;
  title: string;
  riskScore: number;
  riskLevel: string;
  reasons: string[];
}

interface PendingSyncRecord {
  transactionId: string;
  orderId: string;
  amount: number;
  customerName: string;
  qrCodeId: string;
  qrToken: string;
  merchantUserId: string | null;
  timestamp: string;
  attemptCount: number;
}

const PENDING_SYNC_KEY = 'secureqr_pending_sync';

function getPendingSync(): PendingSyncRecord[] {
  try {
    const raw = localStorage.getItem(PENDING_SYNC_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function setPendingSync(records: PendingSyncRecord[]): void {
  localStorage.setItem(PENDING_SYNC_KEY, JSON.stringify(records));
}

function addPendingSync(record: PendingSyncRecord): void {
  const records = getPendingSync();
  records.push(record);
  setPendingSync(records);
}

function removePendingSync(transactionId: string): void {
  const records = getPendingSync().filter(r => r.transactionId !== transactionId);
  setPendingSync(records);
}

function updatePendingSync(transactionId: string, updates: Partial<PendingSyncRecord>): void {
  const records = getPendingSync().map(r =>
    r.transactionId === transactionId ? { ...r, ...updates } : r
  );
  setPendingSync(records);
}

interface PaymentResult {
  transactionId: string;
  merchantName: string;
  amount: number;
  orderId: string;
  customerName: string;
  date: string;
}

async function decodeQRFromFile(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);

  if ('BarcodeDetector' in window) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const detector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
    const barcodes = await detector.detect(bitmap);
    if (barcodes.length > 0) return barcodes[0].rawValue as string;
    throw new Error('No QR code found in image.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

  if (!(window as any).__jsQR) {
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Failed to load QR decoder.'));
      document.head.appendChild(s);
    });
  }
  const jsQR = (window as any).jsQR as (data: Uint8ClampedArray, width: number, height: number) => { data: string } | null;
  const code = jsQR(imageData.data, imageData.width, imageData.height);
  if (!code) throw new Error('No QR code found in image.');
  return code.data;
}

function generateTransactionId(): string {
  return `TXN-${Math.floor(90000 + Math.random() * 9999)}`;
}

export default function CustomerPaymentPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [tokenInput, setTokenInput] = useState('');
  const [phase, setPhase] = useState<Phase>('entry');
  const [rejection, setRejection] = useState<RejectionInfo | null>(null);
  const [qrData, setQrData] = useState<QRData | null>(null);
  const [merchantUserId, setMerchantUserId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [result, setResult] = useState<PaymentResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [decoding, setDecoding] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [pendingSyncTxId, setPendingSyncTxId] = useState<string | null>(null);
  const [syncRetriesLeft, setSyncRetriesLeft] = useState(0);
  const retryTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const attemptSync = useCallback(async (record: PendingSyncRecord): Promise<boolean> => {
    const { data: payResult, error: txError } = await supabase.rpc('complete_qr_payment', {
      p_token: record.qrToken,
      p_customer_name: record.customerName,
      p_transaction_id: record.transactionId,
    });

    if (txError) return false;
    if (!payResult?.success) {
      // QR was already paid, cancelled, or expired while offline — stop retrying
      removePendingSync(record.transactionId);
      return true;
    }

    removePendingSync(record.transactionId);
    return true;
  }, []);

  const startSyncRetry = useCallback((record: PendingSyncRecord) => {
    let delay = 15000;
    const factor = 1.5;
    const maxAttempts = 10;

    const retry = async () => {
      const current = getPendingSync().find(r => r.transactionId === record.transactionId);
      if (!current) return;

      const nextAttempt = current.attemptCount + 1;
      updatePendingSync(current.transactionId, { attemptCount: nextAttempt });
      setSyncRetriesLeft(Math.max(0, maxAttempts - nextAttempt));

      const success = await attemptSync(current);
      if (success) {
        if (retryTimerRef.current) { clearInterval(retryTimerRef.current); retryTimerRef.current = null; }
        removePendingSync(current.transactionId);
        setPendingSyncCount(0);
        setPendingSyncTxId(null);
        setResult({
          transactionId: current.transactionId,
          merchantName: '',
          amount: current.amount,
          orderId: current.orderId,
          customerName: current.customerName,
          date: new Date(current.timestamp).toLocaleString('en-US'),
        });
        setPhase('success');
        return;
      }

      if (nextAttempt >= maxAttempts) {
        if (retryTimerRef.current) { clearInterval(retryTimerRef.current); retryTimerRef.current = null; }
      } else {
        delay = Math.min(delay * factor, 120000);
      }
    };

    retryTimerRef.current = setInterval(retry, delay);
  }, [attemptSync]);

  // On mount: check for unsynced pending records
  useEffect(() => {
    const pending = getPendingSync();
    if (pending.length > 0) {
      setPendingSyncCount(pending.length);
      setPendingSyncTxId(pending[0].transactionId);
      setSyncRetriesLeft(10 - pending[0].attemptCount);
      setPhase('pending_sync');
      startSyncRetry(pending[0]);
    }

    return () => {
      if (retryTimerRef.current) { clearInterval(retryTimerRef.current); retryTimerRef.current = null; }
    };
  }, [startSyncRetry]);

  // Auto-load token from URL parameter
  useEffect(() => {
    const tokenFromUrl = searchParams.get('token');
    if (tokenFromUrl && tokenFromUrl.startsWith('TKN-') && phase === 'entry' && !tokenInput) {
      setTokenInput(tokenFromUrl);
      loadByToken(tokenFromUrl);
    }
  }, [searchParams]);

  // Update pending sync count when entering page
  useEffect(() => {
    if (phase === 'entry') {
      setPendingSyncCount(getPendingSync().length);
    }
  }, [phase]);

  const handleScanQrImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setDecoding(true);
    try {
      const decoded = (await decodeQRFromFile(file)).trim();
      if (!decoded.startsWith('TKN-')) {
        setError('That image does not contain a valid SecureQR payment token.');
        return;
      }
      setTokenInput(decoded);
      await loadByToken(decoded);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('No QR code found')) {
        setError('No QR code detected in that image. Try a clearer photo or type the token.');
      } else if (msg.includes('Failed to load')) {
        setError('QR decoder could not load. Check your internet or type the token.');
      } else {
        setError('Could not read a QR code. Try typing the token instead.');
      }
    } finally {
      setDecoding(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const loadByToken = async (override?: string) => {
    setError(null);
    setRejectReason(null);
    const token = (override ?? tokenInput).trim();
    if (!token) {
      setError('Please enter your payment token.');
      return;
    }

    setPhase('loading');

    let evaluation;
    try {
      evaluation = await evaluateQrPayment({ token });
    } catch {
      setError('Could not reach the payment service. Please try again.');
      setPhase('entry');
      return;
    }

    if (!evaluation.allowed) {
      const ruleCodes = evaluation.rules.map(r => r.code);
      const fraudType = ruleCodes.includes('duplicate_payment') ? 'Duplicate Payment'
        : ruleCodes.includes('invalid_token') ? 'Invalid Token'
        : ruleCodes.includes('expired_qr') ? 'Expired QR'
        : 'Payment Rejected';
      const rejectMap: Record<string, { reason: RejectReason; title: string }> = {
        invalid_token: { reason: 'invalid', title: 'Invalid Token' },
        duplicate_payment: { reason: 'used', title: 'QR Code Already Used' },
        expired_qr: { reason: 'expired', title: 'QR Code Expired' },
        cancelled_qr: { reason: 'fraud', title: 'QR Code Cancelled' },
        repeated_failures: { reason: 'fraud', title: 'Too Many Failed Attempts' },
      };
      const primary = ruleCodes.map(c => rejectMap[c]).find(Boolean) ?? { reason: 'fraud' as RejectReason, title: 'Payment Rejected' };

      try {
        await logFraudIncident({
          transactionId: token,
          fraudType,
          description: evaluation.rules.map(r => r.detail).join('; '),
          evaluation,
        });
      } catch {
        // Logging failure must not block the rejection UX
      }

      setRejection({
        reason: primary.reason,
        title: primary.title,
        riskScore: evaluation.riskScore,
        riskLevel: evaluation.riskLevel,
        reasons: evaluation.rules.map(r => r.detail),
      });
      setPhase('rejected');
      return;
    }

    const qr = evaluation.qr!;
    setQrData({
      id: qr.id,
      orderId: qr.order_id,
      token,
      merchantName: qr.merchant_name,
      amount: Number(qr.amount),
      expiryTime: '',
      used: false,
    });
    setMerchantUserId(qr.user_id);
    setPhase('paying');
  };

  const handlePay = async () => {
    if (!qrData) return;
    if (!customerName.trim()) {
      setError('Please enter your name to continue.');
      return;
    }

    const txId = generateTransactionId();
    const timestamp = new Date().toISOString();

    // Save to localStorage BEFORE attempting server insert
    const pendingRecord: PendingSyncRecord = {
      transactionId: txId,
      orderId: qrData.orderId,
      amount: qrData.amount,
      customerName: customerName.trim(),
      qrCodeId: qrData.id,
      qrToken: qrData.token,
      merchantUserId,
      timestamp,
      attemptCount: 0,
    };

    // Atomic server-side payment: re-validates the QR and claims it in one step
    const { data: payResult, error: payError } = await supabase.rpc('complete_qr_payment', {
      p_token: qrData.token,
      p_customer_name: customerName.trim(),
      p_transaction_id: txId,
    });

    if (payError || !payResult?.success) {
      if (payResult && !payResult.success && payResult.reason === 'duplicate_payment') {
        setRejection({
          reason: 'used',
          title: 'QR Code Already Used',
          riskScore: Number(payResult.risk_score ?? 35),
          riskLevel: (payResult.risk_level as string) ?? 'medium',
          reasons: ['QR code was already paid'],
        });
        setPhase('rejected');
        return;
      }
      // Server call failed (network) — save locally and enter pending sync mode
      addPendingSync(pendingRecord);
      setPendingSyncCount(1);
      setPendingSyncTxId(txId);
      setSyncRetriesLeft(10);
      setPhase('pending_sync');
      startSyncRetry(pendingRecord);
      return;
    }

    setResult({
      transactionId: txId,
      merchantName: qrData.merchantName,
      amount: qrData.amount,
      orderId: qrData.orderId,
      customerName: customerName.trim(),
      date: new Date().toLocaleString('en-US'),
    });
    setPhase('success');
  };

  const reset = () => {
    setTokenInput('');
    setQrData(null);
    setCustomerName('');
    setResult(null);
    setRejectReason(null);
    setRejection(null);
    setError(null);
    setPhase('entry');
    setSearchParams({});
  };

  return (
    <div className="min-h-screen bg-surface-950 grid-bg flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-6">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-cyber-green/20 border border-cyber-green/50 mb-3">
            <ScanLine className="w-6 h-6 text-cyber-green" />
          </div>
          <h1 className="text-xl font-bold text-white">SecureQR Payment</h1>
          <p className="text-xs text-gray-400 mt-1 font-mono">No login required — scan QR or paste token to pay</p>
        </div>

        <div className="bg-surface-900 border border-surface-600 rounded-xl p-6 space-y-4 card-glow">
          {pendingSyncCount > 0 && phase !== 'pending_sync' && phase !== 'success' && (
            <div className="flex items-center gap-2 bg-cyber-yellow/10 border border-cyber-yellow/40 text-cyber-yellow text-xs font-mono px-3 py-2 rounded-lg">
              <CloudOff className="w-3.5 h-3.5 flex-shrink-0" />
              <span>Pending Sync: {pendingSyncCount} record{pendingSyncCount > 1 ? 's' : ''} waiting to confirm</span>
            </div>
          )}

          {phase === 'entry' && (
            <>
              <div>
                <label className="block text-xs font-medium text-gray-400 mb-1.5">Payment Token</label>
                <div className="relative">
                  <Hash className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
                  <input
                    type="text"
                    value={tokenInput}
                    onChange={e => setTokenInput(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && loadByToken()}
                    placeholder="TKN-XXXXXXXXXXXXXXXX"
                    className="w-full bg-surface-800 border border-surface-600 rounded-lg pl-10 pr-4 py-3 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-cyber-green focus:ring-2 focus:ring-cyber-green/30 transition-all font-mono"
                  />
                </div>
                <p className="text-xs text-gray-600 mt-2 font-mono">
                  Paste the token your merchant gave you, or upload the QR image.
                </p>
              </div>

              <input ref={fileRef} type="file" accept="image/*" onChange={handleScanQrImage} className="hidden" />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={decoding}
                className="w-full bg-surface-800 hover:bg-surface-700 border border-surface-600 text-gray-300 hover:text-white py-2.5 rounded-lg text-sm transition-all duration-200 flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {decoding
                  ? <><Loader2 className="w-4 h-4 animate-spin" />Scanning QR...</>
                  : <><ImageIcon className="w-4 h-4" />Scan QR from Image</>
                }
              </button>

              {error && (
                <div className="flex items-start gap-2 bg-cyber-red/15 border border-cyber-red/50 text-cyber-red text-xs font-mono px-3 py-2 rounded-lg">
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                onClick={() => loadByToken()}
                className="w-full bg-gradient-to-r from-cyber-green to-cyber-green-dark hover:from-cyber-green-light hover:to-cyber-green text-surface-950 font-semibold py-3 rounded-lg text-sm transition-all duration-200 hover:shadow-lg hover:shadow-cyber-green/40 flex items-center justify-center gap-2"
              >
                Continue <ArrowRight className="w-4 h-4" />
              </button>
            </>
          )}

          {phase === 'loading' && (
            <div className="flex flex-col items-center justify-center py-10">
              <Loader2 className="w-8 h-8 border-2 border-cyber-green/30 border-t-cyber-green rounded-full animate-spin mb-3" />
              <p className="text-sm text-cyber-green font-mono">Verifying token...</p>
            </div>
          )}

          {phase === 'paying' && qrData && (
            <>
              <div className="space-y-3">
                <div className="flex items-center justify-between p-3 bg-surface-800 rounded-lg">
                  <div className="flex items-center gap-2">
                    <User className="w-3.5 h-3.5 text-gray-500" />
                    <span className="text-xs text-gray-400">Merchant</span>
                  </div>
                  <span className="text-sm text-white font-medium">{qrData.merchantName}</span>
                </div>
                <div className="flex items-center justify-between p-3 bg-surface-800 rounded-lg">
                  <div className="flex items-center gap-2">
                    <IndianRupee className="w-3.5 h-3.5 text-cyber-green" />
                    <span className="text-xs text-gray-400">Amount Due</span>
                  </div>
                  <span className="text-lg font-bold text-cyber-green font-mono">
                    ₹{qrData.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="flex items-center justify-between p-3 bg-surface-800 rounded-lg">
                  <div className="flex items-center gap-2">
                    <Hash className="w-3.5 h-3.5 text-cyber-blue" />
                    <span className="text-xs text-gray-400">Order ID</span>
                  </div>
                  <span className="text-sm font-mono text-cyber-blue">{qrData.orderId}</span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-400 mb-1.5">Your Name</label>
                <div className="relative">
                  <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
                  <input
                    type="text"
                    value={customerName}
                    onChange={e => setCustomerName(e.target.value)}
                    placeholder="Enter your full name"
                    className="w-full bg-surface-800 border border-surface-600 rounded-lg pl-10 pr-4 py-2.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-cyber-green focus:ring-2 focus:ring-cyber-green/30 transition-all"
                  />
                </div>
              </div>

              {error && (
                <div className="flex items-start gap-2 bg-cyber-red/10 border border-cyber-red/30 text-cyber-red text-xs font-mono px-3 py-2 rounded-lg">
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                onClick={handlePay}
                className="w-full bg-gradient-to-r from-cyber-green to-cyber-green-dark hover:from-cyber-green-light hover:to-cyber-green text-surface-950 font-semibold py-3 rounded-lg text-sm transition-all duration-200 hover:shadow-lg hover:shadow-cyber-green/40 flex items-center justify-center gap-2"
              >
                <CreditCard className="w-4 h-4" />
                Pay Now — ₹{qrData.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </button>
            </>
          )}

          {phase === 'success' && result && (
            <div className="text-center">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-cyber-green/20 border border-cyber-green/50 mb-4">
                <CheckCircle2 className="w-8 h-8 text-cyber-green" />
              </div>
              <h2 className="text-xl font-bold text-white mb-5">Payment Successful!</h2>

              <div className="space-y-3 text-left mb-5">
                <div className="flex items-center justify-between p-3 bg-surface-800 rounded-lg">
                  <span className="text-xs text-gray-400">Transaction ID</span>
                  <span className="text-sm font-mono text-cyber-blue">{result.transactionId}</span>
                </div>
                <div className="flex items-center justify-between p-3 bg-surface-800 rounded-lg">
                  <span className="text-xs text-gray-400">Merchant</span>
                  <span className="text-sm text-white">{result.merchantName}</span>
                </div>
                <div className="flex items-center justify-between p-3 bg-surface-800 rounded-lg">
                  <span className="text-xs text-gray-400">Amount Paid</span>
                  <span className="text-sm font-mono text-cyber-green">
                    ₹{result.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="flex items-center justify-between p-3 bg-surface-800 rounded-lg">
                  <span className="text-xs text-gray-400">Customer Name</span>
                  <span className="text-sm text-white">{result.customerName}</span>
                </div>
                <div className="flex items-center justify-between p-3 bg-surface-800 rounded-lg">
                  <span className="text-xs text-gray-400">Date & Time</span>
                  <span className="text-xs font-mono text-gray-300">{result.date}</span>
                </div>
              </div>

              <button onClick={reset} className="w-full bg-surface-700 hover:bg-surface-600 text-white font-medium py-2.5 rounded-lg text-sm transition-all duration-200">
                Done
              </button>
            </div>
          )}

          {phase === 'pending_sync' && (
            <div className="text-center">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-cyber-yellow/20 border border-cyber-yellow/50 mb-4">
                <CloudUpload className="w-8 h-8 text-cyber-yellow animate-pulse" />
              </div>
              <h2 className="text-lg font-bold text-white mb-4">Payment Recorded Locally</h2>

              {pendingSyncTxId && (
                <div className="flex items-center justify-between p-3 bg-surface-800 rounded-lg mb-4">
                  <span className="text-xs text-gray-400">Reference Number</span>
                  <span className="text-sm font-mono text-cyber-blue">{pendingSyncTxId}</span>
                </div>
              )}

              {syncRetriesLeft > 0 ? (
                <div className="flex items-center justify-center gap-2 text-xs text-cyber-yellow font-mono">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Retrying... {syncRetriesLeft} attempts left
                </div>
              ) : (
                <div className="bg-cyber-yellow/10 border border-cyber-yellow/40 rounded-lg p-3 text-left">
                  <p className="text-xs text-gray-400 font-mono">
                    Could not reach the server after multiple attempts. Keep your reference number.
                  </p>
                </div>
              )}


            </div>
          )}

          {phase === 'rejected' && rejection && (
            <div className="text-center">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-cyber-red/20 border border-cyber-red/50 mb-4">
                <XCircle className="w-8 h-8 text-cyber-red" />
              </div>
              <h2 className="text-xl font-bold text-white mb-1">{rejection.title}</h2>

              <div className="mt-4 p-3 bg-cyber-red/10 border border-cyber-red/30 rounded-lg text-left space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-400">Risk Score</span>
                  <span className={`text-xs font-mono font-bold ${rejection.riskLevel === 'high' ? 'text-cyber-red' : rejection.riskLevel === 'medium' ? 'text-cyber-yellow' : 'text-gray-300'}`}>
                    {rejection.riskScore}/100 ({rejection.riskLevel.toUpperCase()} RISK)
                  </span>
                </div>
                {rejection.reasons.map((r, i) => (
                  <p key={i} className="text-xs text-gray-400 font-mono">• {r}</p>
                ))}
              </div>

              <button onClick={reset} className="w-full bg-surface-700 hover:bg-surface-600 text-white font-medium py-2.5 rounded-lg text-sm transition-all duration-200 mt-4">
                Try Another Token
              </button>
            </div>
          )}
        </div>

      </div>
    </div>
  );
}
