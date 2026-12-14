"use client";

import Header from '@/components/Header';
import { 
  TrendingUp, 
  Waves, 
  Cpu, 
  AlertTriangle, 
  Zap,
  Play,
  Square,
  RotateCcw
} from 'lucide-react';
import { useState, useEffect, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { refreshState } from '@/lib/refresh-state';
import { api } from '@/lib/api';
import { inDemoMode } from '@/lib/demo-data.mjs';
import { socketService } from '@/lib/socket';
import {
  naekUsage,
  type NaekActivity,
  normalizeSupplies,
  resolveBayStatus,
  stepTankLevel,
  type BayStatus,
  type SupplyItem,
} from '@/lib/dashboard';

const NAEK_DEVICE_ID = 'naek_carwash_1';
const BAY_DEVICE_ID = 'esp32_bay_1';
const subscribeToSampleMode = () => () => {};
const sampleModeOnServer = () => false;

interface DeviceItem {
  id: string;
  name: string;
  type: string;
  ip: string | null;
  status: string;
  uptime: string;
  lastPing: string;
}

interface BayCycleState {
  progress: number;
  currentCycle: string;
  cycleType: string;
}

const defaultCycle: BayCycleState = { progress: 0, currentCycle: '—', cycleType: '—' };

interface StatCard {
  label: string;
  value: string;
  change?: string;
  subValue?: string;
  icon: typeof TrendingUp;
  color: string;
}

const STAT_ICONS: Record<string, { icon: typeof TrendingUp; color: string }> = {
  "Today's Revenue": { icon: TrendingUp, color: 'var(--text-muted)' },
  'Washes Today': { icon: Waves, color: 'var(--text-muted)' },
  'Devices Online': { icon: Cpu, color: 'var(--text-muted)' },
  'Active Alerts': { icon: AlertTriangle, color: 'var(--text-muted)' },
};

export default function DashboardPage() {
  const [stats, setStats] = useState<StatCard[]>([
    { label: "Today's Revenue", value: '—', icon: TrendingUp, color: "var(--text-muted)" },
    { label: 'Washes Today', value: '—', icon: Waves, color: "var(--text-muted)" },
    { label: 'Devices Online', value: '—', icon: Cpu, color: "var(--text-muted)" },
    { label: 'Active Alerts', value: '—', icon: AlertTriangle, color: "var(--text-muted)" },
  ]);

  const [supplies, setSupplies] = useState<SupplyItem[]>(() => normalizeSupplies(undefined));
  const sampleMode = useSyncExternalStore(subscribeToSampleMode, inDemoMode, sampleModeOnServer);
  const [sampleTankLevels, setSampleTankLevels] = useState<Record<string, number>>({});

  const [flowRate, setFlowRate] = useState<number | null>(null);
  const [temperature, setTemperature] = useState<number | null>(null);
  const [esp32Status, setEsp32Status] = useState<BayStatus | null>(null);
  const [naekOnline, setNaekOnline] = useState(false);
  const [naekActivity, setNaekActivity] = useState<NaekActivity | null>(null);
  const [activityClock, setActivityClock] = useState(0);
  const [controllerOnline, setControllerOnline] = useState(false);
  const [cycle, setCycle] = useState<BayCycleState>(defaultCycle);
  const [bayName, setBayName] = useState('');
  const [attention, setAttention] = useState<{ id: number; device: string; severity: string; message: string }[]>([]);
  const [levelsAt, setLevelsAt] = useState<number | null>(null);
  const [flowAt, setFlowAt] = useState<number | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [devicesKnown, setDevicesKnown] = useState(false);
  const [devicesFailed, setDevicesFailed] = useState(false);
  const [canCommand, setCanCommand] = useState(false);
  const [commandFeedback, setCommandFeedback] = useState('');
  const [sendingCommand, setSendingCommand] = useState(false);

  useEffect(() => {
    const fetchDashboard = async () => {
      try {
        const data = await api.getDashboardStats();
        setStats(data.stats.map((s: StatCard) => ({
          ...s,
          icon: STAT_ICONS[s.label]?.icon ?? TrendingUp,
          color: STAT_ICONS[s.label]?.color ?? 'var(--text-muted)',
        })));
        setAttention(data.attention ?? []);
        const activity: NaekActivity | null = data.naek_activity ?? null;
        const seen = Date.parse(activity?.last_seen_at ?? '');
        if (activity && Number.isFinite(seen)) {
          setNaekActivity(previous => seen >= (Date.parse(previous?.last_seen_at ?? '') || 0) ? activity : previous);
        }
        setActivityClock(Date.now());
        setSupplies(normalizeSupplies(data.supplies));
        setFlowRate(data.flow_rate);
        setTemperature(data.temperature);
        const levelsTime = data.levels_recorded_at ? Date.parse(data.levels_recorded_at) : null;
        const flowTime = data.flow_recorded_at ? Date.parse(data.flow_recorded_at) : null;
        setLevelsAt(previous => levelsTime === null ? previous : levelsTime);
        setFlowAt(previous => flowTime === null ? previous : flowTime);
        setLastUpdated(Date.now());
        setRefreshFailed(false);
      } catch {
        setRefreshFailed(true);
      }
    };
    const fetchDevices = async () => {
      try {
        const devices = await api.getDevices();
        setDevicesKnown(true);
        setDevicesFailed(false);
        const online = devices.filter((d: DeviceItem) => d.status === 'online').length;
        setStats(prev => prev.map(s =>
          s.label === 'Devices Online'
            ? { ...s, value: String(online), subValue: `/ ${devices.length}` }
            : s
        ));
        // The NAEK 3-in-1 timer is the machine that actually runs the wash,
        // so its heartbeat decides whether the bay card reads online.
        const naekDevice = devices.find((d: DeviceItem) => d.id === NAEK_DEVICE_ID);
        setNaekOnline(naekDevice?.status === 'online');

        const bayDevice = devices.find((d: DeviceItem) => d.id === BAY_DEVICE_ID);
        if (bayDevice) setBayName(bayDevice.name || 'Main Wash Bay');
        setControllerOnline(bayDevice?.status === 'online');
        if (bayDevice?.status !== 'online') setEsp32Status(null);
      } catch {
        setDevicesFailed(true);
      }
    };
    fetchDashboard();
    fetchDevices();
    void api.getProfile().then(user => {
      setCanCommand(!inDemoMode() && (user.role === 'admin' || user.role === 'manager'));
    }).catch(() => setCanCommand(false));

    // Poll only while the tab is actually being looked at, and jitter the
    // first interval so a room full of terminals does not hit the API in
    // lockstep. A hidden tab has nobody reading it, and every poll is a
    // request the small API instance has to answer for nothing.
    const POLL_MS = 10000;
    const JITTER_MS = 4000;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = () => {
      if (timer) clearTimeout(timer);
      const hidden = typeof document !== 'undefined' && document.hidden;
      const delay = hidden ? POLL_MS : POLL_MS + Math.random() * JITTER_MS;
      timer = setTimeout(async () => {
        if (!document.hidden) {
          fetchDashboard();
          fetchDevices();
        }
        schedule();
      }, delay);
    };

    const onVisibility = () => {
      // Come back to a fresh reading rather than waiting out the timer.
      if (!document.hidden) {
        fetchDashboard();
        fetchDevices();
      }
      schedule();
    };

    schedule();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Live bay telemetry over Socket.IO (every 3s from the bridge)
  useEffect(() => {
    socketService.connect();
    const unsub = socketService.onHardwareUpdate((msg) => {
      if (!msg?.topic) return;
      const parts = msg.topic.split('/');
      const category = parts[2];
      const deviceId = parts[3];

      if (deviceId !== BAY_DEVICE_ID) return;

      if (category === 'status') {
        setControllerOnline(true);
        const d = msg.data as Record<string, unknown>;
        const rawStatus = String(d.status ?? 'available');
        setEsp32Status(rawStatus === 'error' ? 'error' : rawStatus === 'active' ? 'active' : 'available');
        setCycle(prev => ({
          progress: typeof d.progress === 'number' ? Math.min(100, Math.max(0, d.progress)) : prev.progress,
          currentCycle: typeof d.currentCycle === 'string' && d.currentCycle ? d.currentCycle : prev.currentCycle,
          cycleType: typeof d.type === 'string' && d.type ? d.type : prev.cycleType,
        }));
      } else if (category === 'sensor' && msg.topic.includes('/levels')) {
        setLevelsAt(Date.now());
        const d = msg.data as Record<string, unknown>;
        setSupplies(normalizeSupplies([
          { label: 'Water Tank', level: d.water },
          { label: 'Soap Tank A', level: d.soap_a },
          { label: 'Soap Tank B', level: d.soap_b },
        ]));
      } else if (category === 'sensor' && msg.topic.includes('/flow_temp')) {
        setFlowAt(Date.now());
        const d = msg.data as Record<string, unknown>;
        setFlowRate(d.flow_lpm != null ? Number(d.flow_lpm) : null);
        setTemperature(d.temp_c != null ? Number(d.temp_c) : null);
      }
    });
    return () => unsub();
  }, []);

  // NAEK 3-in-1 timer: a snapshot proves the machine answered, and a sale
  // event names the cycle it just ran.
  useEffect(() => {
    socketService.connect();
    const unsub = socketService.onNaekUpdate((payload) => {
      if (payload?.snapshot) {
        setNaekOnline(true);
        setBayName((prev) => prev || 'NAEK 3-in-1 Carwash Timer');
      }
      if (!payload.snapshot) return;
      const received = Date.parse(payload.timestamp);
      if (!Number.isFinite(received)) return;
      const reported = payload.snapshot.activity;
      setNaekActivity(previous => previous && Date.parse(previous.last_seen_at ?? '') > received ? previous : {
        credits: payload.snapshot.credits,
        last_seen_at: payload.timestamp,
        activity_until: reported ? new Date(received + reported.seconds * 1000).toISOString() : null,
        active_product: reported?.product ?? null,
      });
      setActivityClock(Date.now());
    });
    return () => unsub();
  }, []);

  const sendBayCommand = async (action: string) => {
    setSendingCommand(true);
    setCommandFeedback('');
    try {
      await api.sendCommand(BAY_DEVICE_ID, action);
      setCommandFeedback('Command sent. Check bay activity to confirm.');
    } catch {
      setCommandFeedback('Could not confirm the command. Check the bay before retrying.');
    } finally {
      setSendingCommand(false);
    }
  };

  useEffect(() => {
    if (!naekActivity?.activity_until) return;
    const delay = Date.parse(naekActivity.activity_until) - Date.now();
    if (delay <= 0) return;
    const timer = setTimeout(() => setActivityClock(Date.now()), delay + 50);
    return () => clearTimeout(timer);
  }, [naekActivity]);

  const naekInUse = naekUsage(naekActivity, activityClock);
  const usesNaekStatus = naekOnline && !!naekInUse && esp32Status !== 'active' && esp32Status !== 'error';
  const { status: bayStatus, hasStatus, online: bayOnline } = resolveBayStatus({ esp32Status, naekOnline, naekBusy: !!naekInUse });

  const readingStatus = (recordedAt: number | null) => {
    if (recordedAt === null) return 'No reading timestamp available';
    const stale = lastUpdated !== null && lastUpdated - recordedAt > 90_000;
    return `${stale ? 'Stale · ' : ''}Last reading ${new Date(recordedAt).toLocaleTimeString()}`;
  };
  const freshness = refreshState(lastUpdated, refreshFailed);
  const activeAlerts = Number(stats.find(stat => stat.label === 'Active Alerts')?.value);
  const deviceStatus = devicesFailed ? 'Status unavailable' : !devicesKnown ? 'Checking status' : bayOnline ? 'Online' : 'Offline';
  const statusLabel =
    !hasStatus ? '—' :
    usesNaekStatus ? 'In use' :
    bayStatus === 'active' ? 'Active' :
    bayStatus === 'error' ? 'Jam Detected' : 'Available';
  const statusColor =
    bayStatus === 'active' ? 'var(--success)' :
    bayStatus === 'error' ? 'var(--danger)' : 'var(--text-muted)';

  const controlAction =
    esp32Status === 'error' ? 'reset_jam' :
    esp32Status === 'active' ? 'emergency_stop' : 'trigger_wash';
  const controlLabel =
    esp32Status === 'error' ? 'Reset Jam' :
    esp32Status === 'active' ? 'Stop Wash' : 'Start Wash';
  const ControlIcon =
    esp32Status === 'error' ? RotateCcw :
    esp32Status === 'active' ? Square : Play;

  return (
    <>
      <Header title="Dashboard" subtitle="Real-time facility overview" />
      
      <main className="flex-1 p-3 sm:p-4 md:p-6 space-y-6 w-full max-w-[1600px] mx-auto overflow-x-hidden animate-fade-in">
        
        <section className="card flex flex-wrap items-center justify-between gap-3 p-4" aria-label="Facility status">
          <div>
            <h2 className="font-semibold">Facility status</h2>
            <p className="text-sm text-[var(--text-muted)]" role="status">
              {freshness === 'loading' && 'Checking facility data…'}
              {freshness === 'unavailable' && 'Facility data unavailable. Retrying automatically.'}
              {freshness === 'stale' && 'Refresh failed. Showing last known readings. '}
              {lastUpdated !== null && <>Summary refreshed <time dateTime={new Date(lastUpdated).toISOString()}>{new Date(lastUpdated).toLocaleTimeString()}</time>.</>}
            </p>
          </div>
          <Link href="/alerts" className="btn btn-ghost min-h-11 px-4 py-2">
            {freshness === 'current' && activeAlerts > 0 ? `Review ${activeAlerts} active ${activeAlerts === 1 ? 'alert' : 'alerts'}` : 'View alerts'}
          </Link>
        </section>

        {attention.length > 0 && (
          <section className="card p-4" aria-labelledby="attention-heading">
            <h2 id="attention-heading" className="font-semibold">Needs attention</h2>
            {freshness === 'stale' && <p className="text-sm text-[var(--text-muted)]">Showing last known alerts.</p>}
            <ul className="mt-2 divide-y divide-[var(--border)]">
              {attention.map(alert => (
                <li key={alert.id}>
                  <Link href={`/alerts#alert-${alert.id}`} className="block min-h-11 py-3">
                    <span className={alert.severity === 'critical' ? 'font-semibold text-[var(--danger)]' : 'font-semibold'}>{alert.device}</span>
                    <span className="ml-2 text-sm capitalize text-[var(--text-muted)]">{alert.severity}</span>
                    <span className="block text-sm">{alert.message}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Tiered Grid for Stats */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-6">
          {stats.map((stat, i) => (
            <div key={i} className="card p-5 group hover:scale-[1.02]">
              <div className="flex justify-between items-start mb-4">
                <p className="text-[10px] font-black uppercase tracking-[0.2em] text-[var(--text-muted)]">
                  {stat.label}
                </p>
                <div 
                  className="p-2 rounded-xl transition-transform group-hover:rotate-12"
                  style={{ background: `${stat.color}20`, color: stat.color }}
                >
                  <stat.icon size={20} />
                </div>
              </div>
              <div className="flex items-baseline gap-2">
                <h3 className="text-2xl sm:text-3xl font-bold font-ui tracking-tight">{stat.value}</h3>
                {stat.subValue && <span className="text-sm font-medium text-[var(--text-muted)] font-mono">{stat.subValue}</span>}
              </div>
              {stat.change && (
                <p className="text-[10px] font-bold mt-2 flex items-center gap-1" style={{ color: stat.color }}>
                  <TrendingUp size={12} /> {stat.change}
                </p>
              )}
            </div>
          ))}
        </div>

        {/* Main Content Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          
          {/* Main Bay Control (Left 2 Columns on Desktop) */}
          <div className="lg:col-span-2 space-y-6">
            <div className="card overflow-hidden">
              <div className="p-4 sm:p-6 border-b border-[var(--border)] flex justify-between items-center bg-[var(--bg-base)]">
                <h3 className="font-bold font-display flex items-center gap-2">
                  <Waves size={18} className="text-[var(--accent)]" />
                  Main Wash Bay Status
                </h3>
                <span className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest" style={{ color: bayOnline ? 'var(--success)' : 'var(--text-muted)' }}>
                  <span className={`w-1.5 h-1.5 rounded-full ${bayOnline ? 'bg-[var(--success)] animate-pulse' : 'bg-[var(--text-muted)]'}`} />
                  {deviceStatus}
                </span>
              </div>
              
              <div className="p-6 sm:p-10 flex flex-col items-center text-center">
                <div 
                  className="w-24 h-24 sm:w-32 sm:h-32 rounded-full flex items-center justify-center mb-8"
                  style={{
                    background: bayStatus === 'active'
                      ? `conic-gradient(var(--accent) ${cycle.progress * 3.6}deg, var(--bg-input) 0deg)`
                      : 'var(--bg-input)',
                    border: `4px solid ${bayStatus === 'error' ? 'var(--danger)' : 'var(--border)'}`,
                    transition: 'all 0.5s ease',
                  }}
                >
                   <div className="w-16 h-16 sm:w-24 sm:h-24 rounded-full bg-[var(--bg-elevated)] flex items-center justify-center" style={{ border: '4px solid var(--border)' }}>
                     {bayStatus === 'error' ? (
                       <AlertTriangle size={32} style={{ color: 'var(--danger)' }} />
                     ) : (
                       <Waves size={32} style={{ color: bayStatus === 'active' ? 'var(--accent)' : 'var(--text-muted)' }} />
                     )}
                   </div>
                </div>
                
                <div className="space-y-2 mb-10">
                  <h4 className="text-3xl sm:text-4xl font-bold font-ui uppercase tracking-tight" style={{ color: bayOnline ? 'var(--text-primary)' : 'var(--text-muted)' }}>{bayName || '—'}</h4>
                  <div className="flex items-center justify-center gap-2">
                    <AlertTriangle size={16} style={{ color: statusColor }} />
                    <span className="text-sm font-bold uppercase tracking-widest" style={{ color: statusColor }}>{statusLabel}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 w-full max-w-md">
                  <div className="p-4 rounded-2xl bg-[var(--bg-input)] border border-[var(--border)]">
                    <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase mb-1">Selected Cycle</p>
                    <p className="font-bold text-[var(--text-primary)]">{usesNaekStatus ? naekInUse.product ?? 'Waiting for a wash choice' : cycle.currentCycle}</p>
                  </div>
                  <div className="p-4 rounded-2xl bg-[var(--bg-input)] border border-[var(--border)]">
                    <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase mb-1">Wash Type</p>
                    <p className="font-bold text-[var(--text-primary)]">{usesNaekStatus ? 'NAEK timer' : cycle.cycleType}</p>
                  </div>
                  <div className="p-4 rounded-2xl bg-[var(--bg-input)] border border-[var(--border)]">
                    <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase mb-1">Progress</p>
                    <p className="font-bold font-mono" style={{ color: bayStatus === 'active' ? 'var(--accent)' : 'var(--text-primary)' }}>
                      {esp32Status === 'active' ? `${Math.round(cycle.progress)}%` : '—'}
                    </p>
                  </div>
                </div>

                <button
                  onClick={() => sendBayCommand(controlAction)}
                  disabled={!canCommand || devicesFailed || !controllerOnline || usesNaekStatus || sendingCommand}
                  className="btn btn-primary w-full max-w-md mt-8 py-4 sm:py-5 flex items-center justify-center gap-3 text-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                  style={!bayOnline ? { background: 'var(--border)', color: 'var(--text-muted)', boxShadow: 'none' } : undefined}
                >
                  <ControlIcon size={20} fill="currentColor" />
                  {sendingCommand ? 'Sending…' : usesNaekStatus ? naekInUse.label : !controllerOnline ? 'Wash controls offline' : !canCommand ? 'Admin or manager required' : controlLabel}
                </button>
                {commandFeedback && <p role="status" className="mt-2 text-sm">{commandFeedback}</p>}
              </div>
            </div>
          </div>

          {/* Supply Levels (Right Column) */}
          <div className="space-y-6">
            <div className="card p-6">
              <h3 className="font-bold font-display flex items-center gap-2 mb-8">
                <Zap size={18} className="text-[var(--accent)]" />
                Supply Levels
              </h3>
              
              <p className="mb-6 text-sm text-[var(--text-muted)]">{readingStatus(levelsAt)}</p>
              <div className="space-y-8">
                {supplies.map(supply => {
                  const level = sampleMode ? sampleTankLevels[supply.label] ?? supply.level : supply.level;
                  return <div key={supply.label} className="space-y-3">
                    <div className="flex justify-between items-center text-xs font-bold uppercase tracking-wider">
                      <span className="text-[var(--text-secondary)]">{supply.label}</span>
                      <span aria-live={sampleMode ? 'polite' : 'off'} className="text-[var(--text-muted)]">
                        {level === null ? '—' : `${level}%`}
                      </span>
                    </div>
                    <div role={level === null ? undefined : 'meter'} aria-label={supply.label} aria-valuemin={0}
                      aria-valuemax={100} aria-valuenow={level ?? undefined}
                      className="h-2 w-full bg-[var(--bg-input)] rounded-full overflow-hidden border border-[var(--border)]">
                      <div className="h-full rounded-full transition-[width] duration-[2500ms] motion-reduce:transition-none"
                        style={{ width: `${level ?? 0}%`, backgroundColor: supply.color }} />
                    </div>
                    {sampleMode && level !== null && <div className="grid grid-cols-2 gap-2">
                      {(['drain', 'refill'] as const).map(action => (
                        <button key={action} type="button" className="btn btn-ghost min-h-11 px-2 text-xs disabled:opacity-40"
                          aria-label={`${action === 'drain' ? 'Drain' : 'Refill'} ${supply.label} by 5%`}
                          disabled={action === 'drain' ? level === 0 : level === 100}
                          onClick={() => setSampleTankLevels(current => ({
                            ...current,
                            [supply.label]: stepTankLevel(current[supply.label] ?? level, action),
                          }))}>
                          {action === 'drain' ? 'Drain 5%' : 'Refill 5%'}
                        </button>
                      ))}
                    </div>}
                  </div>;
                })}
              </div>

              <div className="mt-12 pt-8 border-t border-[var(--border)] grid grid-cols-2 gap-4">
                <p className="col-span-2 text-sm text-[var(--text-muted)]">{readingStatus(flowAt)}</p>
                <div className="text-center">
                  <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase mb-1 font-mono tracking-widest opacity-70">Water Flow</p>
                  <p className="text-xl font-bold font-ui tracking-tight" style={{color: flowRate !== null && flowRate > 0 ? 'var(--accent)' : 'var(--text-muted)'}}>{flowRate === null ? '—' : `${flowRate.toFixed(1)}`} {flowRate !== null && <span className="text-xs font-medium">L/min</span>}</p>
                </div>
                <div className="text-center">
                  <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase mb-1 font-mono tracking-widest opacity-70">Temperature</p>
                  <p className="text-xl font-bold font-ui tracking-tight" style={{color: temperature !== null && temperature > 0 ? 'var(--accent)' : 'var(--text-muted)'}}>{temperature === null ? '—' : `${temperature.toFixed(1)}`} {temperature !== null && <span className="text-xs font-medium">°C</span>}</p>
                </div>
              </div>
            </div>
          </div>

        </div>
      </main>

      <style jsx>{`
        @keyframes spin-slow {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        .animate-spin-slow {
          animation: spin-slow 8s linear infinite;
        }
      `}</style>
    </>
  );
}