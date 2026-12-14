export const SAMPLE_TANK_STEP_MS = 500;

export const initialSampleTanks = [
  { label: 'Water Tank', level: 76 },
  { label: 'Soap Tank A', level: 18 },
  { label: 'Soap Tank B', level: 63 },
];

/** @typedef {'drain' | 'refill'} TankAction */
/** @typedef {{ level: number, action: TankAction, startedAt: number }} TankRun */
/** @type {Map<string, TankRun>} */
const runs = new Map();
/** @type {Set<() => void>} */
const listeners = new Set();

let tanks = initialSampleTanks;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;

/** @param {number} from @param {TankAction} action @param {number} elapsedMs */
export function sampleTankLevel(from, action, elapsedMs) {
  const steps = 1 + Math.floor(elapsedMs / SAMPLE_TANK_STEP_MS);
  const level = from + (action === 'drain' ? -5 : 5) * steps;
  return Math.max(0, Math.min(100, level));
}

export function getSampleTanks() {
  return tanks;
}

/** @param {() => void} listener */
export function subscribeToSampleTanks(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function advanceTanks() {
  clearTimeout(timer);
  const now = performance.now();
  let nextStep = Infinity;
  const updated = tanks.map(tank => {
    const run = runs.get(tank.label);
    if (!run) return tank;

    const elapsed = now - run.startedAt;
    const level = sampleTankLevel(run.level, run.action, elapsed);
    if (level === (run.action === 'drain' ? 0 : 100)) {
      runs.delete(tank.label);
    } else {
      nextStep = Math.min(nextStep, SAMPLE_TANK_STEP_MS - elapsed % SAMPLE_TANK_STEP_MS);
    }
    return level === tank.level ? tank : { ...tank, level };
  });

  if (updated.some((tank, index) => tank !== tanks[index])) {
    tanks = updated;
    listeners.forEach(listener => listener());
  }
  if (Number.isFinite(nextStep)) timer = setTimeout(advanceTanks, Math.ceil(nextStep));
}

/** @param {string} label @param {TankAction} action */
export function startSampleTankRun(label, action) {
  advanceTanks();
  const tank = tanks.find(item => item.label === label);
  if (!tank || runs.get(label)?.action === action || tank.level === (action === 'drain' ? 0 : 100)) return;

  runs.set(label, { level: tank.level, action, startedAt: performance.now() });
  advanceTanks();
}
