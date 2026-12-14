import { useState, useEffect, useCallback } from 'react';
import { Copy, KeyRound, Clock, Bug, Loader2, AlertCircle, ScanLine, ShieldAlert, ShieldX, Eye, Check, XCircle, Ban } from 'lucide-react';
import StatCard from '../components/StatCard';
import { supabase } from '../lib/supabaseClient';
import { formatINR } from '../lib/currency';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, BarChart, Bar, XAxis, YAxis } from 'recharts';

interface FraudRule {
  code: string;
  points: number;
  detail: string;
}

interface FraudLogRow {
  id: string;
  transaction_id: string;
  fraud_type: string;
  description: string;
  created_at: string;
  risk_score: number;
  risk_level: string;
  triggered_rules: FraudRule[];
  action_taken: string;
  status: string;
  expected_amount: number | null;
  submitted_amount: number | null;
  source: string;
  is_simulation: boolean;
}

const fraudTypeColors: Record<string, string> = {
  'Duplicate Payment': 'text-cyber-blue bg-cyber-blue/20',
  'Invalid Token': 'text-cyber-red bg-cyber-red/20',
  'Expired QR': 'text-cyber-yellow bg-cyber-yellow/20',
  'Tampering': 'text-cyber-purple bg-cyber-purple/20',
  'Screenshot Mismatch': 'text-cyber-red bg-cyber-red/20',
  'Fake Transaction ID': 'text-cyber-red bg-cyber-red/20',
  'Payment Rejected': 'text-cyber-purple bg-cyber-purple/20',
};

const chartColorMap: Record<string, string> = {
  'Duplicate Payment': '#00e5ff',
  'Invalid Token': '#ff4477',
  'Expired QR': '#ffd700',
  'Tampering': '#dd55ff',
  'Screenshot Mismatch': '#ff6b6b',
  'Fake Transaction ID': '#ff4477',
  'Payment Rejected': '#dd55ff',
};

const riskLevelColors: Record<string, string> = {
  high: 'bg-cyber-red/20 text-cyber-red border-cyber-red/40',
  medium: 'bg-cyber-yellow/20 text-cyber-yellow border-cyber-yellow/40',
  low: 'bg-gray-600/20 text-gray-400 border-gray-600/40',
};

const statusConfig: Record<string, { label: string; cls: string }> = {
  open: { label: 'Open', cls: 'bg-cyber-red/20 text-cyber-red' },
  reviewed: { label: 'Reviewed', cls: 'bg-cyber-blue/20 text-cyber-blue' },
  resolved: { label: 'Resolved', cls: 'bg-cyber-green/20 text-cyber-green' },
  false_positive: { label: 'False Positive', cls: 'bg-gray-600/20 text-gray-400' },
};

const filterTabs = ['All', 'open', 'reviewed', 'resolved', 'false_positive'] as const;

export default function FraudMonitoringPage() {
  const [logs, setLogs] = useState<FraudLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<(typeof filterTabs)[number]>('All');
  const [selected, setSelected] = useState<FraudLogRow | null>(null);
  const [statusUpdating, setStatusUpdating] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    const { data, error: queryError } = await supabase
      .from('fraud_logs')
      .select('id, transaction_id, fraud_type, description, created_at, risk_score, risk_level, triggered_rules, action_taken, status, expected_amount, submitted_amount, source, is_simulation')
      .order('created_at', { ascending: false });

    if (queryError) {
      setError(queryError.message);
      setLogs([]);
    } else {
      setLogs((data ?? []) as FraudLogRow[]);
      setError(null);
    }
    if (!silent) setLoading(false);
  }, []);

  useEffect(() => {
    load();

    const channel = supabase
      .channel('fraud-logs-live')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'fraud_logs' }, () => {
        load(true);
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [load]);

  const updateStatus = async (log: FraudLogRow, status: string) => {
    setStatusUpdating(true);
    await supabase.from('fraud_logs').update({ status }).eq('id', log.id);
    setStatusUpdating(false);
    setSelected({ ...log, status });
    load(true);
  };

  const genuine = logs.filter(l => !l.is_simulation);
  const counts = genuine.reduce<Record<string, number>>((acc, log) => {
    acc[log.fraud_type] = (acc[log.fraud_type] ?? 0) + 1;
    return acc;
  }, {});

  const highRisk = genuine.filter(l => l.risk_level === 'high').length;
  const mediumRisk = genuine.filter(l => l.risk_level === 'medium').length;
  const blocked = genuine.filter(l => l.action_taken === 'blocked').length;

  const pieData = Object.entries(counts)
    .map(([name, value]) => ({ name, value, color: chartColorMap[name] ?? '#666' }))
    .sort((a, b) => b.value - a.value);

  const riskBuckets = ['0-29', '30-59', '60-100'];
  const riskDistribution = riskBuckets.map(bucket => {
    const [min, max] = bucket.split('-').map(Number);
    return {
      range: bucket,
      count: genuine.filter(l => l.risk_score >= min && l.risk_score <= max).length,
    };
  });

  const filtered = activeFilter === 'All'
    ? genuine
    : genuine.filter(l => l.status === activeFilter);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl lg:text-2xl font-bold text-white">Fraud Monitoring</h1>
        <p className="text-sm text-gray-500 mt-1 font-mono">Real-time fraud risk scoring and investigation</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 lg:gap-4">
        <StatCard title="Suspicious Attempts" value={genuine.length} icon={<ShieldAlert className="w-4 h-4" />} color="red" />
        <StatCard title="High Risk" value={highRisk} icon={<ShieldX className="w-4 h-4" />} color="red" />
        <StatCard title="Medium Risk" value={mediumRisk} icon={<AlertCircle className="w-4 h-4" />} color="yellow" />
        <StatCard title="Blocked" value={blocked} icon={<Ban className="w-4 h-4" />} color="red" />
        <StatCard title="Screenshot Mismatches" value={counts['Screenshot Mismatch'] ?? 0} icon={<ScanLine className="w-4 h-4" />} color="red" />
      </div>

      <div className="grid lg:grid-cols-3 gap-6">
        <div className="bg-surface-900 border border-surface-600 rounded-xl p-5 card-glow">
          <h2 className="text-sm font-semibold text-white mb-4">Fraud Type Distribution</h2>
          {pieData.length > 0 ? (
            <>
              <div className="h-52">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={80} innerRadius={50} strokeWidth={0}>
                      {pieData.map((entry, i) => <Cell key={i} fill={entry.color} />)}
                    </Pie>
                    <Tooltip contentStyle={{ background: '#1a1a24', border: '1px solid #2e2e40', borderRadius: 8, fontSize: 12 }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="grid grid-cols-2 gap-2 mt-2">
                {pieData.map(d => (
                  <div key={d.name} className="flex items-center gap-2 text-xs">
                    <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: d.color }} />
                    <span className="text-gray-400">{d.name}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="h-52 flex items-center justify-center text-gray-600 text-xs font-mono">
              No fraud incidents recorded
            </div>
          )}
        </div>

        <div className="bg-surface-900 border border-surface-600 rounded-xl p-5 card-glow">
          <h2 className="text-sm font-semibold text-white mb-4">Risk Score Distribution</h2>
          {genuine.length > 0 ? (
            <div className="h-52">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={riskDistribution}>
                  <XAxis dataKey="range" tick={{ fill: '#888', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: '#888', fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
                  <Tooltip contentStyle={{ background: '#1e1e2a', border: '1px solid #3a3a4e', borderRadius: 8, fontSize: 12 }} labelStyle={{ color: '#ccc' }} />
                  <Bar dataKey="count" name="Incidents">
                    {riskDistribution.map((_, i) => (
                      <Cell key={i} fill={['#00ff88', '#ffd700', '#ff4477'][i]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-52 flex items-center justify-center text-gray-600 text-xs font-mono">
              No incidents to chart
            </div>
          )}
          <p className="text-[10px] text-gray-600 font-mono mt-1 text-center">Green = Low · Yellow = Medium · Red = High risk</p>
        </div>

        <div className="bg-surface-900 border border-surface-600 rounded-xl p-5 card-glow">
          <h2 className="text-sm font-semibold text-white mb-4">Recent Incidents</h2>
          <div className="space-y-2 max-h-64 overflow-auto">
            {genuine.slice(0, 6).map(log => (
              <button
                key={log.id}
                onClick={() => setSelected(log)}
                className="w-full text-left p-2.5 bg-surface-800 rounded-lg hover:bg-surface-700 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono text-cyber-blue truncate">{log.transaction_id}</span>
                  <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${riskLevelColors[log.risk_level]}`}>
                    {log.risk_score}
                  </span>
                </div>
                <p className="text-[11px] text-gray-400 mt-1 truncate">{log.description}</p>
              </button>
            ))}
            {genuine.length === 0 && (
              <p className="text-gray-600 text-xs font-mono text-center py-8">No incidents yet</p>
            )}
          </div>
        </div>
      </div>

      {/* Incident table */}
      <div className="bg-surface-900 border border-surface-600 rounded-xl overflow-hidden card-glow">
        <div className="flex items-center justify-between p-4 border-b border-surface-600 flex-wrap gap-2">
          <h2 className="text-sm font-semibold text-white">Fraud Logs</h2>
          <div className="flex items-center gap-2 flex-wrap">
            {filterTabs.map(tab => {
              const count = tab === 'All' ? genuine.length : genuine.filter(l => l.status === tab).length;
              return (
                <button
                  key={tab}
                  onClick={() => setActiveFilter(tab)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
                    activeFilter === tab
                      ? 'bg-cyber-green/20 text-cyber-green border border-cyber-green/40'
                      : 'bg-surface-800 text-gray-400 border border-surface-600 hover:text-white'
                  }`}
                >
                  {tab === 'All' ? 'All' : statusConfig[tab].label} ({count})
                </button>
              );
            })}
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="w-6 h-6 border-2 border-cyber-red/30 border-t-cyber-red rounded-full animate-spin" />
          </div>
        ) : error ? (
          <div className="p-4 m-4 bg-cyber-red/15 border border-cyber-red/50 text-cyber-red text-xs font-mono rounded-lg flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
            <span>{error}</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-surface-700">
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Transaction ID</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Type</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Risk</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Action</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Time</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider"></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(log => (
                  <tr key={log.id} className="border-b border-surface-800 hover:bg-surface-800/50 transition-colors">
                    <td className="px-4 py-3 font-mono text-cyber-blue">{log.transaction_id}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${fraudTypeColors[log.fraud_type] || 'text-gray-400 bg-surface-700'}`}>
                        {log.fraud_type}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`text-xs font-mono px-2 py-0.5 rounded border ${riskLevelColors[log.risk_level]}`}>
                        {log.risk_score} {log.risk_level.toUpperCase()}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs font-mono text-gray-400">
                      {log.action_taken === 'blocked' ? 'Blocked' : log.action_taken === 'manual_review' ? 'Review' : 'Logged'}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${statusConfig[log.status]?.cls ?? 'bg-surface-700 text-gray-400'}`}>
                        {statusConfig[log.status]?.label ?? log.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-gray-500 font-mono text-xs">
                      {new Date(log.created_at).toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        onClick={() => setSelected(log)}
                        title="Open investigation panel"
                        className="p-1.5 rounded-lg bg-cyber-blue/15 border border-cyber-blue/40 text-cyber-blue hover:bg-cyber-blue/25 transition-all"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={7} className="text-center py-8 text-gray-600">
                      No fraud incidents in this view.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Investigation panel */}
      {selected && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4" onClick={() => setSelected(null)}>
          <div className="bg-surface-900 border border-surface-600 rounded-xl p-6 max-w-lg w-full max-h-[85vh] overflow-auto" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-cyber-red" />
                Incident Investigation
              </h3>
              <button onClick={() => setSelected(null)} className="text-gray-500 hover:text-white text-lg leading-none">×</button>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between p-2.5 bg-surface-800 rounded-lg">
                <span className="text-xs text-gray-400">Transaction ID</span>
                <span className="text-xs font-mono text-cyber-blue">{selected.transaction_id}</span>
              </div>
              <div className="flex items-center justify-between p-2.5 bg-surface-800 rounded-lg">
                <span className="text-xs text-gray-400">Fraud Type</span>
                <span className="text-xs text-white">{selected.fraud_type}</span>
              </div>
              {selected.expected_amount != null && (
                <div className="flex items-center justify-between p-2.5 bg-surface-800 rounded-lg">
                  <span className="text-xs text-gray-400">Expected Amount</span>
                  <span className="text-xs font-mono text-cyber-green">{formatINR(selected.expected_amount)}</span>
                </div>
              )}
              {selected.submitted_amount != null && (
                <div className="flex items-center justify-between p-2.5 bg-surface-800 rounded-lg">
                  <span className="text-xs text-gray-400">Extracted Amount</span>
                  <span className="text-xs font-mono text-cyber-red">{formatINR(selected.submitted_amount)}</span>
                </div>
              )}
              <div className="flex items-center justify-between p-2.5 bg-surface-800 rounded-lg">
                <span className="text-xs text-gray-400">Risk Score</span>
                <span className={`text-xs font-mono font-bold border px-2 py-0.5 rounded ${riskLevelColors[selected.risk_level]}`}>
                  {selected.risk_score}/100 — {selected.risk_level.toUpperCase()}
                </span>
              </div>
              <div className="flex items-center justify-between p-2.5 bg-surface-800 rounded-lg">
                <span className="text-xs text-gray-400">Action Taken</span>
                <span className="text-xs font-mono text-gray-300">
                  {selected.action_taken === 'blocked' ? 'Payment Blocked' : selected.action_taken === 'manual_review' ? 'Manual Review' : 'Logged'}
                </span>
              </div>

              <div className="p-2.5 bg-surface-800 rounded-lg">
                <p className="text-xs text-gray-400 mb-2">Triggered Rules</p>
                <div className="space-y-1.5">
                  {(selected.triggered_rules ?? []).map((rule, i) => (
                    <div key={i} className="flex items-start justify-between gap-2">
                      <span className="text-xs text-gray-300 font-mono">• {rule.detail}</span>
                      <span className="text-xs font-mono text-cyber-red shrink-0">+{rule.points}</span>
                    </div>
                  ))}
                  {(selected.triggered_rules ?? []).length === 0 && (
                    <p className="text-xs text-gray-600 font-mono">No structured rules (legacy incident)</p>
                  )}
                </div>
              </div>

              <div className="p-2.5 bg-surface-800 rounded-lg">
                <p className="text-xs text-gray-400 mb-1">Evidence</p>
                <p className="text-xs text-gray-300">{selected.description}</p>
              </div>
            </div>

            <p className="text-[10px] text-gray-600 font-mono mt-3 mb-2">Mark incident status (evidence is never deleted):</p>
            <div className="grid grid-cols-3 gap-2">
              <button
                onClick={() => updateStatus(selected, 'reviewed')}
                disabled={statusUpdating}
                className="bg-cyber-blue/15 border border-cyber-blue/40 text-cyber-blue py-2 rounded-lg text-xs font-medium hover:bg-cyber-blue/25 transition-all flex items-center justify-center gap-1 disabled:opacity-50"
              >
                <Eye className="w-3 h-3" /> Reviewed
              </button>
              <button
                onClick={() => updateStatus(selected, 'resolved')}
                disabled={statusUpdating}
                className="bg-cyber-green/15 border border-cyber-green/40 text-cyber-green py-2 rounded-lg text-xs font-medium hover:bg-cyber-green/25 transition-all flex items-center justify-center gap-1 disabled:opacity-50"
              >
                <Check className="w-3 h-3" /> Resolved
              </button>
              <button
                onClick={() => updateStatus(selected, 'false_positive')}
                disabled={statusUpdating}
                className="bg-gray-600/20 border border-gray-600/40 text-gray-300 py-2 rounded-lg text-xs font-medium hover:bg-gray-600/30 transition-all flex items-center justify-center gap-1 disabled:opacity-50"
              >
                <XCircle className="w-3 h-3" /> False Positive
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
