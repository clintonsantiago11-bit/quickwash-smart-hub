import { type SupplyItem } from '@/lib/dashboard';
import { SAMPLE_TANK_STEP_MS } from '@/lib/sample-tanks.mjs';

export function SupplyGauge({ supply, sample = false }: { supply: SupplyItem; sample?: boolean }) {
  const { label, level, color } = supply;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 text-xs font-bold uppercase tracking-wider">
        <span className="text-[var(--text-secondary)]">{label}</span>
        <span className="text-[var(--text-muted)]">{level === null ? '—' : `${level}%`}</span>
      </div>
      <div
        role={level === null ? undefined : 'meter'}
        aria-label={level === null ? undefined : label}
        aria-valuemin={level === null ? undefined : 0}
        aria-valuemax={level === null ? undefined : 100}
        aria-valuenow={level ?? undefined}
        className="h-2 w-full overflow-hidden rounded-full border border-[var(--border)] bg-[var(--bg-input)]"
      >
        <div
          className={`h-full rounded-full transition-[width] motion-reduce:transition-none ${sample ? 'ease-linear' : ''}`}
          style={{ width: `${level ?? 0}%`, backgroundColor: color, transitionDuration: `${sample ? SAMPLE_TANK_STEP_MS : 2500}ms` }}
        />
      </div>
    </div>
  );
}
