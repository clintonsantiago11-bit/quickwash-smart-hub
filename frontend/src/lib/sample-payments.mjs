export const SAMPLE_PAYMENT_DELAY_MS = 5000;
export const SAMPLE_CYCLE_PRICES = Object.freeze({ Wash: 20, Soap: 30, Dry: 50 });

const storageKey = 'quickwash.sample-payments';
/** @typedef {keyof typeof SAMPLE_CYCLE_PRICES} Cycle */
/** @typedef {{ id: string, cycle: Cycle, availableAt: number }} SamplePayment */

/** @type {SamplePayment[] | undefined} */
let payments;
/** @type {Set<() => void>} */
const listeners = new Set();
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;

function getPayments() {
  if (typeof window === 'undefined') return [];
  if (!payments) {
    try {
      const stored = JSON.parse(window.sessionStorage.getItem(storageKey) ?? '[]');
      payments = Array.isArray(stored) ? stored : [];
    } catch {
      payments = [];
    }
  }
  return payments ?? [];
}

/** @param {number} now */
export function getReadySamplePayments(now) {
  return getPayments().filter(payment => payment.availableAt <= now).reverse();
}

function scheduleNextPayment() {
  clearTimeout(timer);
  if (!listeners.size) return;

  const now = Date.now();
  const next = getPayments().find(payment => payment.availableAt > now);
  if (!next) return;

  timer = setTimeout(() => {
    scheduleNextPayment();
    listeners.forEach(listener => listener());
  }, next.availableAt - now);
}

/** @param {() => void} listener */
export function subscribeToSamplePayments(listener) {
  listeners.add(listener);
  scheduleNextPayment();
  return () => {
    listeners.delete(listener);
    scheduleNextPayment();
  };
}

/** @param {Cycle} cycle */
export function queueSamplePayment(cycle) {
  const history = getPayments();
  const now = Date.now();
  const payment = {
    id: `TXN-${now}-${history.length + 1}`,
    cycle,
    availableAt: now + SAMPLE_PAYMENT_DELAY_MS,
  };
  payments = [...history, payment];
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(payments));
  } catch {
    // Keep the queue usable if the browser has disabled session storage writes.
  }
  scheduleNextPayment();
  return payment;
}
