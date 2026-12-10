"use client";

import Link from 'next/link';
import Header from '@/components/Header';
import { AlertTriangle, CheckCircle, Info } from 'lucide-react';
import { useState, useEffect } from 'react';
import { api } from '@/lib/api';
import { inDemoMode } from '@/lib/demo-data.mjs';
import { alertTitle } from '@/lib/alertTitle';
import { usePolling } from '@/lib/usePolling';

interface AlertItem {
  id: number;
  device: string;
  type: string;
  severity: string;
  message: string;
  status: 'active' | 'resolved';
  time: string;
  acknowledged_at?: string | null;
  acknowledged_by?: string | null;
  resolved_at?: string | null;
  resolved_by?: string | null;
}

export default function AlertsPage() {
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [canResolve, setCanResolve] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [actionError, setActionError] = useState('');
  const activeCount = alerts.filter(alert => alert.status === 'active').length;
  const resolvedCount = alerts.filter(alert => alert.status === 'resolved').length;

  const fetchAlerts = async () => {
    try {
      const data = await api.getAlerts();
      setAlerts(data);
      setLoadState('ready');
    } catch {
      setLoadState('error');
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchAlerts();
    void api.getProfile().then(user => {
      setCanResolve(!inDemoMode() && (user.role === 'admin' || user.role === 'manager'));
    }).catch(() => setCanResolve(false));
  }, []);

  usePolling(() => void fetchAlerts(), { everyMs: 10000, jitterMs: 2000 });


  const updateAlert = async (id: number, action: 'acknowledge' | 'resolve') => {
    setPending(id);
    setActionError('');
    try {
      if (inDemoMode()) return;
      if (action === 'acknowledge') await api.acknowledgeAlert(id);
      else await api.resolveAlert(id);
      await fetchAlerts();
    } catch {
      setActionError(`The alert could not be ${action === 'resolve' ? 'resolved' : 'acknowledged'}. Try again.`);
    } finally {
      setPending(null);
    }
  };
  return (
    <>
      <Header title="Alert Management" subtitle="System warnings and hardware logs" />
      <main className="flex-1 p-3 sm:p-4 md:p-6 space-y-6 max-w-[1600px] mx-auto w-full">
        
        {/* Alert KPIs */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="card p-5 flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-[var(--border)] flex items-center justify-center shrink-0">
              <AlertTriangle className={activeCount > 0 ? 'text-[var(--danger)]' : 'text-[var(--text-muted)]'} size={24} />
            </div>
            <div>
              <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-widest font-mono">Active Issues</p>
              <h3 className="text-xl font-bold font-ui" style={{color: activeCount > 0 ? 'var(--danger)' : 'var(--text-muted)'}}>{loadState === 'ready' ? `${activeCount} Active` : '—'}</h3>
            </div>
          </div>
          <div className="card p-5 flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-[var(--border)] flex items-center justify-center shrink-0">
              <CheckCircle className={resolvedCount > 0 ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'} size={24} />
            </div>
            <div>
              <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-widest font-mono">Recently Resolved</p>
              <h3 className="text-xl font-bold font-ui" style={{color: resolvedCount > 0 ? 'var(--accent)' : 'var(--text-muted)'}}>{loadState === 'ready' ? `${resolvedCount} Incidents` : '—'}</h3>
            </div>
          </div>
        </div>

        <div className="card p-4 sm:p-6">
          <div className="flex justify-between items-center mb-6">
            <h3 className="font-bold font-ui text-sm sm:text-base uppercase tracking-wider opacity-70">Recent Incidents</h3>
          </div>
          {actionError && <p role="alert" className="mb-4 text-[var(--danger)]">{actionError}</p>}
          {loadState === 'loading' && <p role="status">Loading incidents…</p>}
          {loadState === 'error' && <p role="status">Could not refresh incidents. Retrying automatically.</p>}
          {loadState === 'ready' && alerts.length === 0 && <p>No incidents to show.</p>}
          <div className="space-y-4 lg:space-y-6">
            {alerts.map(alert => (
              <div key={alert.id} id={`alert-${alert.id}`} className="p-4 sm:p-5 rounded-xl flex flex-col sm:flex-row items-start gap-4 transition-all hover:shadow-lg" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                <div className="shrink-0">
                  {alert.severity === 'critical' ? <AlertTriangle size={22} style={{ color: 'var(--danger)' }} /> : 
                   alert.severity === 'warning' ? <AlertTriangle size={22} style={{ color: 'var(--warning)' }} /> : 
                   <Info size={22} style={{ color: 'var(--info)' }} />}
                </div>
                 
                <div className="flex-1 min-w-0 w-full space-y-1">
                  <div className="flex flex-wrap justify-between items-start gap-2">
                    <h4 className="font-bold text-sm lg:text-base tracking-tight uppercase font-ui" style={{ color: 'var(--text-primary)' }}>
                      {alertTitle(alert.type)}
                    </h4>
                    <span className="inline-flex items-center text-[10px] lg:text-xs font-bold px-2 py-0.5 rounded bg-[var(--bg-hover)] text-[var(--text-muted)] font-mono">
                      {alert.time}
                    </span>
                  </div>
                  <p className="text-xs lg:text-sm leading-relaxed max-w-2xl" style={{ color: 'var(--text-secondary)' }}>
                    {alert.message}
                  </p>
                  <div className="flex items-center gap-3 pt-2">
                    <Link href={alert.device ? `/devices/${encodeURIComponent(alert.device)}` : '/devices'} className="inline-flex min-h-11 items-center text-sm underline">
                      {alert.device ? `View device · ${alert.device}` : 'View devices'}
                    </Link>
                  </div>
                </div>

                <div className="w-full sm:w-auto mt-4 sm:mt-0 shrink-0 flex justify-end items-center">
                  {alert.status === 'resolved' ? (
                    <span className="badge badge-online">
                      <CheckCircle size={12} className="mr-2"/> Resolved{alert.resolved_by ? ` by ${alert.resolved_by}` : ''}
                    </span>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      {alert.acknowledged_at ? (
                        <span className="text-sm">Acknowledged{alert.acknowledged_by ? ` by ${alert.acknowledged_by}` : ''}</span>
                      ) : (
                        <button type="button" disabled={pending !== null || loadState !== 'ready' || inDemoMode()} onClick={() => updateAlert(alert.id, 'acknowledge')} className="btn btn-ghost min-h-11 px-4">
                          Acknowledge
                        </button>
                      )}
                      {canResolve && (
                        <button type="button" disabled={pending !== null || loadState !== 'ready'} onClick={() => updateAlert(alert.id, 'resolve')} className="btn btn-ghost min-h-11 px-4">
                          Mark resolved
                        </button>
                      )}
                      {pending === alert.id && <span role="status">Saving…</span>}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </main>
    </>
  );
}
