"use client";

import Link from 'next/link';
import Header from '@/components/Header';
import { Cpu, Wifi, Activity, RefreshCw } from 'lucide-react';
import { useState, useEffect } from 'react';
import { api } from '@/lib/api';
import { inDemoMode } from '@/lib/demo-data.mjs';
import { usePolling } from '@/lib/usePolling';

interface DeviceItem {
  id: string;
  name: string;
  type: string;
  ip: string | null;
  status: string;
  lastPing: string;
}

export default function DevicesPage() {
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const onlineCount = devices.filter(device => device.status === 'online').length;
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');

  // Device commands are role-gated server-side (role:admin,manager on
  // /devices/{device}/command). Hiding the button for a technician saves them
  // clicking into a 403 they cannot act on.
  const [canCommand, setCanCommand] = useState(false);
  const [commandError, setCommandError] = useState('');
  const [commandNotice, setCommandNotice] = useState('');

  const fetchDevices = async () => {
    try {
      const data = await api.getDevices();
      setDevices(data);
      setLoaded(true);
      setLoadError('');
    } catch {
      console.warn('Devices backend unavailable');
      setLoadError('Could not refresh devices. Check the connection or try again.');
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchDevices();
  }, []);

  // Pauses while the tab is hidden, and jitters so several terminals do not
  // poll in lockstep. The API is the smallest thing in the stack.
  usePolling(() => void fetchDevices(), { everyMs: 15000, jitterMs: 3000 });


// The signed-in role decides whether the controls are shown at all. Reading
  // the profile is one extra request, but it is the only way the UI knows what
  // the API will allow before the operator clicks.
  useEffect(() => {
    api
      .getProfile()
      .then((user) => setCanCommand(!inDemoMode() && (user.role === 'admin' || user.role === 'manager')))
      .catch(() => setCanCommand(false));
  }, []);

  const handleRestart = async (deviceId: string) => {
    setSendingId(deviceId);
    setCommandError('');
    setCommandNotice('');
    try {
      await api.sendCommand(deviceId, 'reset_jam');
      setCommandNotice('Command sent. Check the device to confirm.');
    } catch (err) {
      console.warn('Failed to send command:', err);
      const status = (err as { status?: number })?.status;
      // A 502 means the command was published to MQTT but the broker would not
      // confirm it, so it may or may not have reached the hardware. Saying
      // "failed" would be a lie in the other direction, so both are reported as
      // "not confirmed".
      setCommandError(
        status === 502
          ? 'The command could not be confirmed. The hardware may not have received it.'
          : 'The command could not be sent.',
      );
    }
    setSendingId(null);
  };

return (
    <>
      <Header title="Device Fleet" subtitle="Manage IoT hardware nodes" />
      <main className="flex-1 p-3 sm:p-4 md:p-6 space-y-6 max-w-[1600px] mx-auto w-full">

        {loadError && (
          <div className="card p-4 flex items-center gap-3" role="alert" style={{ borderColor: 'rgba(239,68,68,0.5)' }}>
            <p className="text-sm" style={{ color: 'var(--danger)' }}>{loadError}{loaded && ' Showing last known devices.'}</p>
            <button onClick={fetchDevices} className="btn btn-ghost min-h-11 px-4 underline">Retry</button>
          </div>
        )}

        {commandNotice && <p role="status">{commandNotice}</p>}
        {commandError && (
          <div className="card p-4 flex items-center gap-3" role="alert" style={{ borderColor: 'rgba(239,68,68,0.5)' }}>
            <p className="text-sm" style={{ color: 'var(--danger)' }}>{commandError}</p>
          </div>
        )}

        {!loaded && !loadError && <p role="status">Loading devices…</p>}
        {loaded && !loadError && devices.length === 0 && <p>No devices registered.</p>}

        {/* Device KPIs */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="card p-5 flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-[var(--accent-glow)] flex items-center justify-center shrink-0">
              <Cpu className="text-[var(--accent)]" size={24} />
            </div>
            <div>
              <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-widest font-mono">Total Nodes</p>
              <h3 className="text-xl font-bold font-ui">{loaded ? `${devices.length} Devices` : '—'}</h3>
            </div>
          </div>
          <div className="card p-5 flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-[var(--border)] flex items-center justify-center shrink-0">
              <Wifi className="text-[var(--text-muted)]" size={24} />
            </div>
            <div>
              <p className="text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-widest font-mono">Status</p>
              <h3 className="text-xl font-bold font-ui" style={{color: onlineCount > 0 ? 'var(--accent)' : 'var(--text-muted)'}}>{loaded && !loadError ? `${onlineCount} Online` : '—'}</h3>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 lg:gap-6">
          {devices.map(device => (
            <div key={device.id} id={device.id} className="card relative overflow-hidden group p-4 sm:p-6 flex flex-col justify-between">
              <div>
                <div className="flex justify-between items-start gap-3 mb-4">
                  <div className="min-w-0 flex-1">
                    <h3 className="font-bold text-base sm:text-lg truncate uppercase tracking-tight font-ui">{device.name}</h3>
                    <p className="text-[10px] sm:text-xs truncate opacity-60" style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{device.id}</p>
                  </div>
                  <span className={`badge shrink-0 px-3 py-1 text-[10px] sm:text-xs font-bold uppercase tracking-wider ${device.status === 'online' ? 'badge-online' : 'badge-offline'}`}>
                    {loadError ? 'Status unavailable' : device.status === 'online' ? 'Online' : 'Offline'}
                  </span>
                </div>
                
                <div className="space-y-2 sm:space-y-3 mt-4 sm:mt-6" style={{ fontFamily: 'var(--font-mono)' }}>
                  <div className="flex justify-between text-[11px] sm:text-xs lg:text-sm">
                    <span style={{ color: 'var(--text-muted)' }}>TYPE</span>
                    <span style={{ color: 'var(--accent)' }} className="font-bold">{device.type}</span>
                  </div>
                  <div className="flex justify-between text-[11px] sm:text-xs lg:text-sm">
                    <span style={{ color: 'var(--text-muted)' }}>IP ADDR</span>
                    <span className="truncate ml-4 text-[var(--text-primary)]">{device.ip || '--'}</span>
                  </div>
                  <div className="flex justify-between text-[11px] sm:text-xs lg:text-sm">
                    <span style={{ color: 'var(--text-muted)' }}>LAST PING</span>
                    <span className="text-[var(--text-primary)]">{device.lastPing}</span>
                  </div>
                </div>
              </div>

<div className="mt-8 pt-4 flex gap-2 sm:gap-3" style={{ borderTop: '1px solid var(--border)' }}>
                <Link href={`/devices/${encodeURIComponent(device.id)}`} className="btn btn-ghost min-h-11 px-3">Diagnostics</Link>
                {canCommand ? (
                  <button
                    onClick={() => handleRestart(device.id)}
                    disabled={sendingId !== null || !!loadError || device.status !== 'online'}
                    className="btn btn-ghost flex-1 py-2 text-[10px] sm:text-xs lg:text-sm font-bold uppercase tracking-wider flex items-center justify-center gap-2 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    <RefreshCw size={14} className={sendingId === device.id ? 'animate-spin' : ''} /> <span>{sendingId === device.id ? 'Sending' : 'Reset Jam'}</span>
                  </button>
                ) : (
                  // Replaced rather than disabled: a greyed-out control with no
                  // explanation reads as a broken page.
                  <p className="flex-1 text-[10px] sm:text-xs opacity-50 text-center py-2 uppercase tracking-wider">
                    Resetting a jam needs an admin or manager account
                  </p>
                )}
                <button className="btn btn-ghost flex-1 py-2 text-[10px] sm:text-xs lg:text-sm font-bold uppercase tracking-wider flex items-center justify-center gap-2 hover:bg-[var(--bg-hover)]">
                  <Activity size={14} /> <span>Logs</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </main>
    </>
  );
}
