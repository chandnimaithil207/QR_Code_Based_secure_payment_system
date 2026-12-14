import { useEffect, useState, useCallback } from 'react';
import { ShieldAlert, X } from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { useAuth } from '../hooks/useAuth';
import type { FraudRule } from '../lib/fraudEngine';

interface LiveAlert {
  id: string;
  transaction_id: string;
  fraud_type: string;
  description: string;
  risk_score: number;
  risk_level: string;
}

export default function FraudAlertBanner() {
  const [alert, setAlert] = useState<LiveAlert | null>(null);
  const [lastAlertId, setLastAlertId] = useState<string | null>(null);
  const { user } = useAuth();

  const handleInsert = useCallback((payload: { new: unknown }) => {
    const row = payload.new as unknown as LiveAlert & { user_id?: string | null; is_simulation?: boolean };
    // Guard against duplicate notifications from repeated subscriptions
    setLastAlertId(prev => {
      if (prev === row.id) return prev;
      setAlert(row);
      return row.id;
    });
  }, []);

  useEffect(() => {
    if (!user?.id) return;

    const channel = supabase
      .channel('fraud-alert-banner')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'fraud_logs',
          filter: `user_id=eq.${user.id}`,
        },
        handleInsert
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user?.id, handleInsert]);

  if (!alert) return null;

  const isSimulation = (alert as LiveAlert & { is_simulation?: boolean }).is_simulation;
  const levelColor =
    alert.risk_level === 'high' ? 'border-cyber-red/60 bg-cyber-red/15 text-cyber-red'
    : alert.risk_level === 'medium' ? 'border-cyber-yellow/60 bg-cyber-yellow/10 text-cyber-yellow'
    : 'border-gray-600 bg-surface-800 text-gray-300';

  return (
    <div className={`sticky top-14 z-20 mx-4 lg:mx-6 mt-3 rounded-xl border px-4 py-3 flex items-start gap-3 ${levelColor}`} role="alert">
      <ShieldAlert className="w-4 h-4 mt-0.5 flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-xs font-bold font-mono uppercase tracking-wider">
          Live Fraud Alert — {alert.fraud_type} ({alert.risk_score}/100 {alert.risk_level.toUpperCase()})
        </p>
        <p className="text-xs text-gray-300 mt-0.5 font-mono truncate">
          {alert.transaction_id}: {alert.description}
        </p>
        {isSimulation && (
          <p className="text-[10px] text-gray-500 font-mono mt-0.5">Simulation Lab test data — not a real incident</p>
        )}
      </div>
      <button
        onClick={() => setAlert(null)}
        className="text-gray-500 hover:text-white transition-colors"
        aria-label="Dismiss alert"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
