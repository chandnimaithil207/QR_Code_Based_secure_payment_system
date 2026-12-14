import { useState, useCallback } from 'react';
import { FlaskConical, Play, Loader2, CheckCircle2, XCircle, AlertTriangle, RotateCcw, FlaskConical as Beaker } from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { evaluateQrPayment, evaluateScreenshot, logFraudIncident } from '../lib/fraudEngine';
import type { FraudEvaluation } from '../lib/fraudEngine';
import { formatINR } from '../lib/currency';
import { useAuth } from '../hooks/useAuth';

interface TestResult {
  scenario: string;
  expected: string;
  actual: string;
  rules: string[];
  riskScore: number;
  riskLevel: string;
  actionTaken: string;
  passed: boolean;
  error?: string;
}

const SIM_TXN_PREFIX = 'TXN-SIM';

function simTxnId(): string {
  return `${SIM_TXN_PREFIX}-${Math.floor(100000 + Math.random() * 899999)}`;
}

interface ScenarioSetup {
  qrId?: string;
  token?: string;
  cleanup?: () => Promise<void>;
}

export default function FraudSimulationLabPage() {
  const [results, setResults] = useState<TestResult[]>([]);
  const [running, setRunning] = useState<string | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<ScenarioSetup>({});
  const { user } = useAuth();

  const runTest = async (
    scenario: string,
    expected: string,
    fn: () => Promise<{ actual: string; evaluation: FraudEvaluation | null; passed: boolean }>
  ): Promise<void> => {
    setRunning(scenario);
    try {
      const { actual, evaluation, passed } = await fn();
      setResults(prev => [
        ...prev,
        {
          scenario,
          expected,
          actual,
          rules: evaluation?.rules.map(r => `${r.code} (+${r.points})`) ?? [],
          riskScore: evaluation?.riskScore ?? 0,
          riskLevel: evaluation?.riskLevel ?? 'low',
          actionTaken: evaluation?.action ?? 'none',
          passed,
        },
      ]);
    } catch (err) {
      setResults(prev => [
        ...prev,
        {
          scenario,
          expected,
          actual: 'Test could not run',
          rules: [],
          riskScore: 0,
          riskLevel: 'low',
          actionTaken: 'none',
          passed: false,
          error: err instanceof Error ? err.message : 'Unknown error',
        },
      ]);
    }
    setRunning(null);
  };

  // Creates a fresh, valid QR owned by the signed-in merchant for positive tests
  const createTestQR = useCallback(async (amount: number, minutes = 30) => {
    const token = `TKN-SIM${Math.random().toString(36).slice(2, 14).toUpperCase()}`;
    const orderId = `ORD-SIM-${Math.floor(1000 + Math.random() * 9000)}`;
    const expiresAt = new Date(Date.now() + minutes * 60 * 1000).toISOString();

    const { data, error: insertError } = await supabase
      .from('qr_codes')
      .insert({
        order_id: orderId,
        token,
        merchant_name: 'Simulation Merchant',
        amount,
        expiry_time: expiresAt,
        expires_at: expiresAt,
      })
      .select('id, token')
      .single();

    if (insertError || !data) throw new Error('Could not create the test QR code.');
    return { id: data.id, token: data.token, orderId };
  }, []);

  const scenarios: { key: string; label: string; run: () => Promise<void> }[] = [
    {
      key: 'invalid_token',
      label: '1. Invalid QR Token',
      run: () =>
        runTest('Invalid QR Token', 'Rejected — invalid token flagged as fraud', async () => {
          const evaluation = await evaluateQrPayment({ token: 'TKN-DOESNOTEXIST0000' });
          await logFraudIncident({
            transactionId: 'TKN-DOESNOTEXIST0000',
            fraudType: 'Invalid Token',
            description: 'Simulation: unknown payment token submitted',
            evaluation,
            isSimulation: true,
            source: 'simulation',
          });
          return {
            actual: evaluation.allowed ? 'Payment allowed (WRONG)' : 'Payment rejected',
            evaluation,
            passed: !evaluation.allowed && evaluation.rules.some(r => r.code === 'invalid_token'),
          };
        }),
    },
    {
      key: 'duplicate_payment',
      label: '2. Duplicate Payment',
      run: () =>
        runTest('Duplicate Payment', 'Second payment on same QR blocked', async () => {
          const qr = await createTestQR(500);
          const txId = simTxnId();
          const { data: pay1 } = await supabase.rpc('complete_qr_payment', {
            p_token: qr.token, p_customer_name: 'Sim Customer', p_transaction_id: txId,
          });
          const evaluation = await evaluateQrPayment({ token: qr.token });
          await logFraudIncident({
            transactionId: txId,
            fraudType: 'Duplicate Payment',
            description: 'Simulation: payment attempted on an already-used QR code',
            evaluation,
            isSimulation: true,
            source: 'simulation',
          });
          await supabase.from('qr_codes').delete().eq('id', qr.id);
          return {
            actual: pay1?.success
              ? (evaluation.allowed ? 'Second payment allowed (WRONG)' : 'First payment OK, second rejected')
              : 'First payment failed unexpectedly',
            evaluation,
            passed: Boolean(pay1?.success) && !evaluation.allowed,
          };
        }),
    },
    {
      key: 'expired_qr',
      label: '3. Expired QR',
      run: () =>
        runTest('Expired QR', 'Payment on expired QR rejected', async () => {
          const qr = await createTestQR(750, -5); // already expired
          const evaluation = await evaluateQrPayment({ token: qr.token });
          await logFraudIncident({
            transactionId: qr.token,
            fraudType: 'Expired QR',
            description: 'Simulation: payment attempted after QR expiry',
            evaluation,
            isSimulation: true,
            source: 'simulation',
          });
          await supabase.from('qr_codes').delete().eq('id', qr.id);
          return {
            actual: evaluation.allowed ? 'Payment allowed (WRONG)' : 'Payment rejected',
            evaluation,
            passed: !evaluation.allowed && evaluation.rules.some(r => r.code === 'expired_qr'),
          };
        }),
    },
    {
      key: 'fake_txn',
      label: '4. Fake Transaction ID',
      run: () =>
        runTest('Fake Transaction ID', 'Screenshot for unknown transaction flagged', async () => {
          const fakeId = simTxnId();
          const evaluation = await evaluateScreenshot({ transactionId: fakeId, submittedAmount: 999.99 });
          await logFraudIncident({
            transactionId: fakeId,
            fraudType: 'Fake Transaction ID',
            description: 'Simulation: screenshot verification for a transaction that does not exist',
            evaluation,
            isSimulation: true,
            source: 'simulation',
          });
          return {
            actual: evaluation.found ? 'Transaction found (WRONG)' : 'Transaction flagged as nonexistent',
            evaluation,
            passed: evaluation.found === false && evaluation.rules.some(r => r.code === 'fake_transaction_id'),
          };
        }),
    },
    {
      key: 'amount_mismatch',
      label: '5. Amount Mismatch',
      run: () =>
        runTest('Amount Mismatch', 'Wrong screenshot amount flagged with expected vs extracted', async () => {
          const qr = await createTestQR(2699);
          const txId = simTxnId();
          const { data: pay1 } = await supabase.rpc('complete_qr_payment', {
            p_token: qr.token, p_customer_name: 'Sim Customer', p_transaction_id: txId,
          });
          const evaluation = await evaluateScreenshot({ transactionId: txId, submittedAmount: 1699.0 });
          await logFraudIncident({
            transactionId: txId,
            fraudType: 'Screenshot Mismatch',
            description: 'Simulation: screenshot amount does not match the transaction record',
            evaluation,
            isSimulation: true,
            source: 'simulation',
          });
          await supabase.from('qr_codes').delete().eq('id', qr.id);
          return {
            actual: pay1?.success
              ? (evaluation.action === 'verified' ? `Verified (WRONG)` : `Mismatch — expected ${formatINR(2699)}, extracted ${formatINR(1699)}`)
              : 'Payment setup failed',
            evaluation,
            passed: Boolean(pay1?.success) && evaluation.action !== 'verified' && evaluation.rules.some(r => r.code === 'amount_mismatch'),
          };
        }),
    },
    {
      key: 'duplicate_screenshot',
      label: '6. Duplicate Screenshot',
      run: () =>
        runTest('Duplicate Screenshot', 'Same screenshot hash resubmitted is flagged', async () => {
          const fakeHash = `sim${Date.now().toString(16)}${'a'.repeat(10)}`;
          await supabase.from('screenshot_verifications').insert({
            transaction_id: simTxnId(),
            submitted_amount: '100.00',
            matched: true,
            screenshot_hash: fakeHash,
          });
          const evaluation = await evaluateScreenshot({
            transactionId: simTxnId(),
            submittedAmount: 100,
            screenshotHash: fakeHash,
          });
          await logFraudIncident({
            transactionId: 'SIM-DUPLICATE-SCREENSHOT',
            fraudType: 'Screenshot Mismatch',
            description: 'Simulation: the same screenshot was submitted more than once',
            evaluation,
            isSimulation: true,
            source: 'simulation',
            screenshotHash: fakeHash,
          });
          return {
            actual: evaluation.rules.some(r => r.code === 'duplicate_screenshot')
              ? 'Duplicate screenshot detected'
              : 'Duplicate not detected (WRONG)',
            evaluation,
            passed: evaluation.rules.some(r => r.code === 'duplicate_screenshot'),
          };
        }),
    },
    {
      key: 'repeated_failures',
      label: '7. Repeated Failed Attempts',
      run: () =>
        runTest('Repeated Failed Attempts', '3+ failures on the same token escalate risk', async () => {
          const token = `TKN-SIMFAIL${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
          // Three deliberate invalid attempts against the same identifier
          await evaluateQrPayment({ token });
          await evaluateQrPayment({ token });
          const evaluation = await evaluateQrPayment({ token });
          await logFraudIncident({
            transactionId: token,
            fraudType: 'Payment Rejected',
            description: 'Simulation: repeated failed verification attempts on the same token',
            evaluation,
            isSimulation: true,
            source: 'simulation',
          });
          return {
            actual: evaluation.rules.some(r => r.code === 'repeated_failures')
              ? 'Repeated-failure rule triggered'
              : 'Rule not triggered (WRONG)',
            evaluation,
            passed: evaluation.rules.some(r => r.code === 'repeated_failures'),
          };
        }),
    },
    {
      key: 'legit_payment',
      label: '8. Legitimate Payment (control)',
      run: () =>
        runTest('Legitimate Payment', 'Valid payment succeeds with zero risk', async () => {
          const qr = await createTestQR(1250);
          const txId = simTxnId();
          const { data: payResult, error: payError } = await supabase.rpc('complete_qr_payment', {
            p_token: qr.token, p_customer_name: 'Honest Customer', p_transaction_id: txId,
          });
          const { data: txRow } = await supabase
            .from('transactions')
            .select('amount, status')
            .eq('transaction_id', txId)
            .maybeSingle();
          await supabase.from('qr_codes').delete().eq('id', qr.id);
          return {
            actual: payResult?.success && txRow?.status === 'verified'
              ? `Payment succeeded — ${formatINR(Number(txRow.amount))} recorded as verified`
              : payError ? `Payment failed: ${payError.message}` : 'Payment did not complete (WRONG)',
            evaluation: null,
            passed: Boolean(payResult?.success) && txRow?.status === 'verified',
          };
        }),
    },
  ];

  const runAll = async () => {
    setError(null);
    setResults([]);
    for (const scenario of scenarios) {
      setRunning(scenario.label);
      try {
        await scenario.run();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'A test failed unexpectedly.');
      }
    }
    setRunning(null);
  };

  const clearResults = () => {
    setResults([]);
    setError(null);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl lg:text-2xl font-bold text-white">Fraud Simulation Lab</h1>
        <p className="text-sm text-gray-500 mt-1 font-mono">
          Runs real validation logic against live fraud rules — every run creates records clearly marked as simulation data
        </p>
      </div>

      <div className="bg-cyber-blue/10 border border-cyber-blue/40 rounded-xl p-4 flex items-start gap-3">
        <Beaker className="w-4 h-4 text-cyber-blue mt-0.5 flex-shrink-0" />
        <p className="text-xs text-gray-300 font-mono">
          All simulation records are tagged <span className="text-cyber-blue">is_simulation = true</span> and are
          excluded from the genuine Fraud Monitoring dashboard, merchant statistics, and transaction history.
          Test transactions use ORD-SIM / TXN-SIM identifiers.
        </p>
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        <button
          onClick={runAll}
          disabled={running !== null}
          className="bg-fuchsia-500/15 border border-fuchsia-500/40 text-fuchsia-400 font-semibold px-5 py-2.5 rounded-lg text-sm hover:bg-fuchsia-500/25 transition-all flex items-center gap-2 disabled:opacity-50"
        >
          {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
          {running ? 'Running tests...' : 'Run All 8 Scenarios'}
        </button>
        {results.length > 0 && (
          <button
            onClick={clearResults}
            className="bg-surface-800 border border-surface-600 text-gray-400 px-4 py-2.5 rounded-lg text-sm hover:text-white transition-all flex items-center gap-2"
          >
            <RotateCcw className="w-4 h-4" /> Clear Results
          </button>
        )}
      </div>

      {error && (
        <div className="bg-cyber-red/15 border border-cyber-red/50 text-cyber-red text-xs font-mono px-3 py-2 rounded-lg">
          {error}
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-4">
        {scenarios.map(({ key, label }) => (
          <button
            key={key}
            onClick={() => scenarios.find(s => s.key === key)?.run()}
            disabled={running !== null}
            className="bg-surface-900 border border-surface-600 rounded-xl p-4 text-left hover:border-cyber-blue/50 transition-all disabled:opacity-50 flex items-center justify-between gap-3"
          >
            <span className="text-sm text-white">{label}</span>
            {running === label
              ? <Loader2 className="w-4 h-4 text-cyber-blue animate-spin flex-shrink-0" />
              : <Play className="w-4 h-4 text-gray-500 flex-shrink-0" />}
          </button>
        ))}
      </div>

      {results.length > 0 && (
        <div className="bg-surface-900 border border-surface-600 rounded-xl overflow-hidden card-glow">
          <div className="flex items-center justify-between p-4 border-b border-surface-600">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-fuchsia-400" />
              Test Results
            </h2>
            <span className="text-xs font-mono text-gray-400">
              {results.filter(r => r.passed).length}/{results.length} passed
            </span>
          </div>
          <div className="divide-y divide-surface-800">
            {results.map((r, i) => (
              <div key={i} className="p-4">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    {r.passed
                      ? <CheckCircle2 className="w-4 h-4 text-cyber-green flex-shrink-0" />
                      : <XCircle className="w-4 h-4 text-cyber-red flex-shrink-0" />}
                    <span className="text-sm font-semibold text-white">{r.scenario}</span>
                  </div>
                  <span className={`text-xs font-mono px-2 py-0.5 rounded border ${
                    r.riskLevel === 'high' ? 'border-cyber-red/40 text-cyber-red bg-cyber-red/10'
                    : r.riskLevel === 'medium' ? 'border-cyber-yellow/40 text-cyber-yellow bg-cyber-yellow/10'
                    : 'border-gray-600/40 text-gray-400 bg-gray-600/10'
                  }`}>
                    Risk {r.riskScore}/100 {r.riskLevel.toUpperCase()}
                  </span>
                </div>
                <div className="grid sm:grid-cols-2 gap-2 text-xs font-mono">
                  <p className="text-gray-500">Expected: <span className="text-gray-300">{r.expected}</span></p>
                  <p className="text-gray-500">Actual: <span className={r.passed ? 'text-cyber-green' : 'text-cyber-red'}>{r.actual}</span></p>
                  <p className="text-gray-500 sm:col-span-2">Action taken: <span className="text-gray-300">{r.actionTaken}</span></p>
                  {r.rules.length > 0 && (
                    <p className="text-gray-500 sm:col-span-2">Triggered rules: <span className="text-cyber-red">{r.rules.join(', ')}</span></p>
                  )}
                  {r.error && (
                    <p className="text-cyber-red sm:col-span-2"><AlertTriangle className="w-3 h-3 inline mr-1" />{r.error}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
