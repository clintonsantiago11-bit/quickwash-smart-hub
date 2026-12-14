export const SAMPLE_TANK_STEP_MS = 500;
export const SAMPLE_TANK_FULL_DELAY_MS = 5000;

export const initialSampleTanks = [
  { label: 'Water Tank', level: 76 },
  { label: 'Soap Tank A', level: 18 },
  { label: 'Soap Tank B', level: 63 },
];

/** @typedef {'drain' | 'refill'} TankAction */
/** @typedef {{ level: number, target: number, startsAt: number }} TankRun */
/** @type {Map<string, TankRun>} */
const runs = new Map();
/** @type {Set<() => void>} */
const listeners = new Set();

let tanks = initialSampleTanks;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;

/** @param {number} from @param {number} target @param {number} elapsedMs */
export function sampleTankLevel(from, target, elapsedMs) {
  const steps = Math.max(0, 1 + Math.floor(elapsedMs / SAMPLE_TANK_STEP_MS));
  return from + Math.sign(target - from) * Math.min(Math.abs(target - from), 5 * steps);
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

    const elapsed = now - run.startsAt;
    if (elapsed < 0) {
      nextStep = Math.min(nextStep, -elapsed);
      return tank;
    }

    const level = sampleTankLevel(run.level, run.target, elapsed);
    if (level === run.target) {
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

/** @param {string} label @param {TankAction} action @param {number} [amount] */
export function startSampleTankRun(label, action, amount = 100) {
  advanceTanks();
  const tank = tanks.find(item => item.label === label);
  if (!tank) return;

  const target = Math.max(0, Math.min(100, tank.level + (action === 'drain' ? -amount : amount)));
  if (tank.level === target || runs.get(label)?.target === target) return;

  const delay = amount === 100 ? SAMPLE_TANK_FULL_DELAY_MS : 0;
  runs.set(label, { level: tank.level, target, startsAt: performance.now() + delay });
  advanceTanks();
}
