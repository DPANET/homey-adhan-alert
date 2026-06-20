'use strict';

/**
 * Mock Homey harness — lets the REAL app logic (PrayerScheduler / AudioRouter /
 * HijriCalendar) run with zero dependency on the `homey` or `homey-api` SDKs.
 *
 * It captures every observable side-effect so tests can assert on them:
 *   - scheduled timers (homey.setTimeout) — NOT fired automatically; tests fire them
 *   - device.setCapabilityValue() calls   (volume_set / speaker_playing)
 *   - homey.api.realtime() calls
 *   - app.log / app.error lines
 */

// ── Controllable virtual timers ────────────────────────────────────────────────
// homey.setTimeout records the callback + delay instead of using the event loop,
// so a test can inspect WHAT got scheduled and fire it deterministically.
class VirtualTimers {
  constructor() { this.timers = []; this._seq = 1; }

  set(fn, ms) {
    const id = this._seq++;
    this.timers.push({ id, fn, ms, fired: false });
    return id;
  }

  clear(id) {
    this.timers = this.timers.filter(t => t.id !== id);
  }

  // All currently-scheduled (un-fired) timers, sorted by delay.
  pending() { return this.timers.filter(t => !t.fired).sort((a, b) => a.ms - b.ms); }

  // Fire one timer (by reference) and await its (possibly async) callback.
  async fire(timer) {
    timer.fired = true;
    await timer.fn();
  }

  // Fire a specific timer by the id returned from set().
  async fireById(id) {
    const t = this.timers.find(x => x.id === id && !x.fired);
    if (t) await this.fire(t);
    return !!t;
  }

  // Fire every pending timer except the midnight re-schedule (the very large one).
  // Returns the list that fired.
  async fireAllPrayerTimers(midnightThresholdMs = 12 * 3600 * 1000) {
    const toFire = this.pending().filter(t => t.ms < midnightThresholdMs);
    for (const t of toFire) await this.fire(t);
    return toFire;
  }

  reset() { this.timers = []; this._seq = 1; }
}

// ── Mock Flow trigger / condition / action cards ──────────────────────────────
class MockTriggerCard {
  constructor(id) {
    this.id = id;
    this._listeners = {};
    this._argumentValues = [];   // simulated Flow instances the user has created
    this.triggerCalls = [];      // every .trigger() invocation, with tokens + state
    this._runListener = null;
  }
  on(event, cb) { (this._listeners[event] = this._listeners[event] || []).push(cb); return this; }
  emit(event, ...a) { (this._listeners[event] || []).forEach(cb => cb(...a)); }
  registerRunListener(fn) { this._runListener = fn; return this; }
  setArgumentValues(arr) { this._argumentValues = arr; }
  async getArgumentValues() { return this._argumentValues; }
  async trigger(tokens, state) { this.triggerCalls.push({ tokens, state }); }
}

class MockSimpleCard {
  constructor(id) { this.id = id; this._runListener = null; this._autocompletes = {}; }
  registerRunListener(fn) { this._runListener = fn; return this; }
  registerArgumentAutocompleteListener(name, fn) { this._autocompletes[name] = fn; return this; }
  async run(args, state) { return this._runListener ? this._runListener(args, state) : true; }
}

// ── Mock devices (homey-api surface) ──────────────────────────────────────────
class MockDevice {
  constructor(id, name, capabilities) {
    this.id = id; this.name = name; this.capabilities = capabilities;
    this.capValues = {};
    this.setCalls = [];
  }
  async setCapabilityValue(cap, val) {
    this.capValues[cap] = val;
    this.setCalls.push({ cap, val });
  }
}

// ── The mock Homey object ─────────────────────────────────────────────────────
function createMockHomey(opts = {}) {
  const timers = new VirtualTimers();
  const settingsStore = { ...(opts.settings || {}) };
  const settingsListeners = [];
  const realtimeCalls = [];
  const logs = [];
  const errors = [];
  const devices = opts.devices || {};

  const triggerCards = {};
  const simpleCards = {};

  const homey = {
    // settings
    settings: {
      get: (k) => (k in settingsStore ? settingsStore[k] : undefined),
      set: (k, v) => { settingsStore[k] = v; settingsListeners.forEach(cb => cb(k)); },
      on: (event, cb) => { if (event === 'set') settingsListeners.push(cb); },
      _store: settingsStore,
    },
    // flow
    flow: {
      getTriggerCard: (id) => (triggerCards[id] = triggerCards[id] || new MockTriggerCard(id)),
      getConditionCard: (id) => (simpleCards[id] = simpleCards[id] || new MockSimpleCard(id)),
      getActionCard: (id) => (simpleCards[id] = simpleCards[id] || new MockSimpleCard(id)),
    },
    // geolocation
    geolocation: {
      getLatitude: () => (opts.geo ? opts.geo.lat : 24.45),
      getLongitude: () => (opts.geo ? opts.geo.lng : 54.37),
      on: () => {},
    },
    // clock
    clock: { getTimezone: () => opts.timezone || 'Asia/Dubai' },
    // timers
    setTimeout: (fn, ms) => timers.set(fn, ms),
    clearTimeout: (id) => timers.clear(id),
    // realtime api
    api: { realtime: async (event, payload) => { realtimeCalls.push({ event, payload }); } },
  };

  // homey.app surface (PrayerScheduler/AudioRouter reach through homey.app.*)
  homey.app = {
    log: (...a) => logs.push(a.join(' ')),
    error: (...a) => errors.push(a.join(' ')),
    homeyApi: { devices: { getDevices: async () => devices } },
    // audioRouter / scheduler are attached by the test after construction
  };

  // Expose capture buffers + helpers
  homey._test = {
    timers, settingsStore, realtimeCalls, logs, errors, devices,
    triggerCards, simpleCards,
  };

  return homey;
}

// ── Controllable-clock helpers ────────────────────────────────────────────────
// Overrides BOTH `new Date()` and `Date.now()` to read from a mutable `clock`
// object ({ now: epochMs }) so a test can ADVANCE time between scheduling a timer
// and firing it — essential for exercising freshness/sleep/early-fire paths.
// `new Date(ms)` / `new Date(str)` still construct real dates.
async function withClock(clock, fn) {
  const RealDate = Date;
  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) { super(clock.now); }
      else { super(...args); }
    }
    static now() { return clock.now; }
  }
  // eslint-disable-next-line no-global-assign
  global.Date = MockDate;
  try { return await fn(); }
  finally { global.Date = RealDate; }
}

// Frozen-clock convenience: a clock that never advances. `fn` receives the clock
// so callers that DO want to advance time can mutate `clock.now`.
async function withFrozenNow(epochMs, fn) {
  const clock = { now: epochMs };
  return withClock(clock, () => fn(clock));
}

module.exports = {
  createMockHomey, withFrozenNow, withClock,
  VirtualTimers, MockDevice, MockTriggerCard, MockSimpleCard,
};
