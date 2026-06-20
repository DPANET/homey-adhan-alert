'use strict';

const adhan = require('adhan-extended');

const MULTIPLIER = { seconds: 1000, minutes: 60000, hours: 3600000 };

const CALC_METHODS = {
  Dubai:                  'Dubai',
  MuslimWorldLeague:      'MuslimWorldLeague',
  NorthAmerica:           'NorthAmerica',
  Egyptian:               'Egyptian',
  UmmAlQura:              'UmmAlQura',
  Karachi:                'Karachi',
  Kuwait:                 'Kuwait',
  Qatar:                  'Qatar',
  Singapore:              'Singapore',
  MoonsightingCommittee:  'MoonsightingCommittee',
  Tehran:                 'Tehran',
  Turkey:                 'Turkey',
};

const HIGH_LAT_RULES = {
  TwilightAngle:     adhan.HighLatitudeRule.TwilightAngle,
  MiddleOfTheNight:  adhan.HighLatitudeRule.MiddleOfTheNight,
  SeventhOfTheNight: adhan.HighLatitudeRule.SeventhOfTheNight,
};

const PRAYER_KEYS        = ['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'];
const PRAYER_KEYS_FLOW   = ['Fajr', 'Sunrise', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'];

// ── Rolling-horizon tuning ──────────────────────────────────────────────────
// Schedule occurrences for today + the next LOOKAHEAD_DAYS calendar days, so the
// schedule survives a full day (or more) of downtime/sleep without depending on
// a punctual midnight recompute. A periodic, ADDITIVE heartbeat keeps the window
// full and self-heals after the device wakes.
const LOOKAHEAD_DAYS        = 2;                 // today + 2 days
const RECONCILE_INTERVAL_MS = 30 * 60 * 1000;    // heartbeat cadence
const AUDIO_FRESHNESS_MS    = 120 * 1000;        // don't blast adhan if it fires this late
const FLOW_FRESHNESS_MS     = 300 * 1000;        // don't fire stale Flow reminders this late
const EARLY_TOLERANCE_MS    = 60 * 1000;         // timer that fires this early → re-arm (clock jump)
const FIRED_TTL_MS          = 3 * 24 * 3600 * 1000;
const FIRED_CAP             = 200;

class PrayerScheduler {
  constructor(homey) {
    this.homey = homey;

    // Occurrence maps: key → { id, prayer, fireAt, dayEpoch[, state] }.
    // These are the source of truth; the heartbeat reconciles against them and
    // is ADDITIVE — it never clears a future timer it didn't just create.
    this._audio = new Map();
    this._flows = new Map();

    this._heartbeat = null;   // recurring reconcile timer (tracked separately)
    this._debounce  = null;   // debounce handle for event-driven reschedules
    this._triggerCard = null;

    this._running = false;           // re-entrancy guard
    this._rerun = false;             // coalesces a request arriving mid-run
    this._pendingDestructive = false; // a coalesced request asked for a full rebuild

    this.lastRun = {
      enabled: true, horizonDays: LOOKAHEAD_DAYS, audio: [], flows: [], nextReconcileAt: 0,
    };
  }

  async init() {
    this._triggerCard   = this.homey.flow.getTriggerCard('prayer_before_after');
    this._triggerCardAt = this.homey.flow.getTriggerCard('prayer_at');
    // Flow set changed → rebuild (the computed Flow timers differ).
    this._triggerCard.on('update',   () => this._scheduleReschedule());
    this._triggerCardAt.on('update', () => this._scheduleReschedule());
    // Only location/calculation/advanced change the *schedule*; other keys
    // (zones, audio config) are read live at dispatch time, so they don't need
    // a reschedule. This keeps destructive rebuilds confined to awake moments.
    this.homey.settings.on('set', (key) => this._onSettingChanged(key));
    this.homey.geolocation.on('location', () => this._scheduleReschedule());
    await this.reschedule();
  }

  _onSettingChanged(key) {
    if (key === 'location' || key === 'calculation' || key === 'advanced' || key === 'adjustments') {
      this._scheduleReschedule();
    }
  }

  // Debounced, destructive entry point used by event listeners (bursty saves).
  _scheduleReschedule(delay = 500) {
    if (this._debounce) this.homey.clearTimeout(this._debounce);
    this._debounce = this.homey.setTimeout(() => {
      this._debounce = null;
      this.reschedule();
    }, delay);
  }

  // Public, awaitable, DESTRUCTIVE rebuild (init / API / settings change).
  reschedule() { return this._run(true); }

  // Heartbeat tick — ADDITIVE reconcile only.
  _heartbeatTick() { return this._run(false); }

  // Serialises overlapping runs so a late run can't clear timers a newer run
  // just created. A coalesced destructive request wins over an additive one.
  async _run(destructive) {
    if (this._running) {
      this._rerun = true;
      if (destructive) this._pendingDestructive = true;
      return;
    }
    this._running = true;
    try {
      do {
        this._rerun = false;
        let d = destructive || this._pendingDestructive;
        this._pendingDestructive = false;
        destructive = false;
        await this._reconcile(d);
      } while (this._rerun);
    } finally {
      this._running = false;
    }
  }

  async _reconcile(destructive) {
    if (this._heartbeat) { this.homey.clearTimeout(this._heartbeat); this._heartbeat = null; }

    const enabled = (this.homey.settings.get('advanced') || {}).appEnabled !== false;

    // Destructive rebuild wipes everything; additive keeps existing future timers.
    if (destructive) this._clearAll();

    if (!enabled) {
      if (!destructive) this._clearAll();   // make sure nothing stays scheduled
      this._snapshot(false);
      this._armHeartbeat();
      return;
    }

    const now    = Date.now();
    const params = this._buildParams();
    const coords = this._coords();
    const adj    = this.homey.settings.get('adjustments') || {};

    for (let off = 0; off <= LOOKAHEAD_DAYS; off++) {
      const dayStart = this._dayStart(off);     // local midnight + off days (DST-safe)
      const dayEpoch = dayStart.getTime();
      const pt = new adhan.PrayerTimes(coords, dayStart, params);
      const PRAYERS = {
        Fajr: pt.fajr, Sunrise: pt.sunrise,
        Dhuhr: pt.dhuhr, Asr: pt.asr, Maghrib: pt.maghrib, Isha: pt.isha,
      };

      // 1) AUDIO — one occurrence per prayer per day (no Sunrise for audio).
      for (const name of PRAYER_KEYS) {
        const t = PRAYERS[name];
        if (!t) continue;
        const fireAt = t.getTime() + (adj[name] || 0) * 60000;
        if (fireAt <= now) continue;
        const key = `${name}@${dayEpoch}`;
        if (this._audio.has(key) || this._firedHas(key)) continue;
        this._scheduleAudio(name, key, fireAt, dayEpoch);
      }

      // 2) FLOW TRIGGERS — "Before or After" card.
      let instancesBA = [];
      try { instancesBA = await this._triggerCard.getArgumentValues(); } catch (_) {}
      for (const args of instancesBA) {
        const concrete = args.prayer === 'Any' ? PRAYER_KEYS_FLOW : [args.prayer];
        for (const name of concrete) {
          const t = PRAYERS[name];
          if (!t) continue;
          const basePrayerMs = t.getTime() + (adj[name] || 0) * 60000;
          const offset = (args.number || 0) * (MULTIPLIER[args.durationType] || 60000);
          const fireAt = args.afterBefore === 'After' ? basePrayerMs + offset : basePrayerMs - offset;
          if (fireAt <= now) continue;
          const key = `${this._stateHash(args)}@${name}@${dayEpoch}`;
          if (this._flows.has(key) || this._firedHas(key)) continue;
          this._scheduleFlow('prayer_before_after', args, name, key, fireAt, dayEpoch);
        }
      }

      // 3) FLOW TRIGGERS — "At exact prayer time" card.
      let instancesAt = [];
      try { instancesAt = await this._triggerCardAt.getArgumentValues(); } catch (_) {}
      for (const args of instancesAt) {
        const concrete = args.prayer === 'Any' ? PRAYER_KEYS_FLOW : [args.prayer];
        for (const name of concrete) {
          const t = PRAYERS[name];
          if (!t) continue;
          const fireAt = t.getTime() + (adj[name] || 0) * 60000;
          if (fireAt <= now) continue;
          const key = `at|${args.prayer}@${name}@${dayEpoch}`;
          if (this._flows.has(key) || this._firedHas(key)) continue;
          this._scheduleFlow('prayer_at', args, name, key, fireAt, dayEpoch);
        }
      }
    }

    this._snapshot(true);
    this._armHeartbeat();
  }

  // ── Timer creation / firing ────────────────────────────────────────────────
  _scheduleAudio(name, key, fireAt, dayEpoch) {
    const delay = Math.max(0, fireAt - Date.now());
    const id = this.homey.setTimeout(() => this._fireAudio(name, key, fireAt, dayEpoch), delay);
    this._audio.set(key, { id, prayer: name, fireAt, dayEpoch });
  }

  async _fireAudio(name, key, fireAt, dayEpoch) {
    const now = Date.now();
    // Fired suspiciously early (system clock jumped back / timer misfire) → re-arm.
    if (now < fireAt - EARLY_TOLERANCE_MS) {
      this._audio.delete(key);
      this._scheduleAudio(name, key, fireAt, dayEpoch);
      return;
    }
    this._audio.delete(key);
    this._recordFired(key);
    const late = now - fireAt;
    if (late > this._audioFreshnessMs()) {
      this.homey.app.logger.warn(`PrayerScheduler: stale ${name} adhan skipped (${Math.round(late / 1000)}s late)`);
      return;
    }
    try { await this.homey.app.audioRouter.dispatch(name); }
    catch (e) { this.homey.app.logger.error('PrayerScheduler.fireAudio', e, { prayer: name }); }
  }

  _scheduleFlow(cardId, args, name, key, fireAt, dayEpoch) {
    const state = {
      cardId,
      afterBefore: args.afterBefore,
      prayer: args.prayer,
      number: args.number || 0,
      durationType: args.durationType,
    };
    const delay = Math.max(0, fireAt - Date.now());
    const id = this.homey.setTimeout(() => this._fireFlow(name, key, fireAt, dayEpoch, state), delay);
    this._flows.set(key, { id, prayer: name, fireAt, dayEpoch, state });
  }

  async _fireFlow(name, key, fireAt, dayEpoch, state) {
    const now = Date.now();
    if (now < fireAt - EARLY_TOLERANCE_MS) {
      this._flows.delete(key);
      const { cardId, ...args } = state;
      this._scheduleFlow(cardId, args, name, key, fireAt, dayEpoch);
      return;
    }
    this._flows.delete(key);
    this._recordFired(key);
    if (now - fireAt > FLOW_FRESHNESS_MS) {
      this.homey.app.logger.warn(`PrayerScheduler: stale ${name} flow trigger skipped`);
      return;
    }
    const alertTime = this._fmt(new Date(fireAt));
    const card = state.cardId === 'prayer_at' ? this._triggerCardAt : this._triggerCard;
    try {
      await card.trigger({ prayer_name: name, alert_time: alertTime }, state);
    } catch (e) {
      this.homey.app.logger.error('PrayerScheduler.fireFlow', e, { prayer: name });
    }
  }

  _armHeartbeat() {
    this._heartbeat = this.homey.setTimeout(() => this._heartbeatTick(), RECONCILE_INTERVAL_MS);
  }

  _clearAll() {
    for (const v of this._audio.values()) this.homey.clearTimeout(v.id);
    for (const v of this._flows.values()) this.homey.clearTimeout(v.id);
    this._audio.clear();
    this._flows.clear();
    // Cancel any in-flight adhkar follow-ups from a previous schedule.
    if (this.homey.app.audioRouter?.clearScheduled) {
      this.homey.app.audioRouter.clearScheduled();
    }
  }

  // ── Fired-occurrence persistence (defense-in-depth vs double-fire) ──────────
  // The `fireAt <= now` filter already prevents re-adding past occurrences, so
  // this is a secondary guard for the marginal case where a fresh recompute
  // yields a still-future fireAt for something we already fired (rounding / clock
  // adjustment). Pruned by age + cap so it can't grow unbounded.
  _firedKeys() {
    const v = this.homey.settings.get('firedOccurrences');
    return Array.isArray(v) ? v : [];
  }

  _firedHas(key) {
    return this._firedKeys().some(e => e && e.k === key);
  }

  _recordFired(key) {
    const now = Date.now();
    const cutoff = now - FIRED_TTL_MS;
    let list = this._firedKeys().filter(e => e && e.t > cutoff && e.k !== key);
    list.push({ k: key, t: now });
    if (list.length > FIRED_CAP) list = list.slice(-FIRED_CAP);
    this.homey.settings.set('firedOccurrences', list);
  }

  // ── Helpers ────────────────────────────────────────────────────────────────
  _snapshot(enabled) {
    const map = m => [...m.values()].map(v => ({
      prayer: v.prayer, fireAt: v.fireAt, dayEpoch: v.dayEpoch, id: v.id, args: v.state,
    }));
    this.lastRun = {
      enabled,
      horizonDays: LOOKAHEAD_DAYS,
      audio: map(this._audio),
      flows: map(this._flows),
      nextReconcileAt: Date.now() + RECONCILE_INTERVAL_MS,
    };
  }

  _audioFreshnessMs() {
    const adv = this.homey.settings.get('advanced') || {};
    const s = Number(adv.audioFreshnessSec);
    return Number.isFinite(s) && s > 0 ? s * 1000 : AUDIO_FRESHNESS_MS;
  }

  _stateHash(args) {
    return `${args.afterBefore}|${args.prayer}|${args.number || 0}|${args.durationType}`;
  }

  // Local midnight for (today + off days). Stepping by calendar date (not by
  // adding 24h in ms) keeps prayer-time computation correct across DST changes.
  _dayStart(off) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + off);
    return d;
  }

  _dayEpoch(off = 0) { return this._dayStart(off).getTime(); }

  _fmt(date) {
    return date.toLocaleTimeString('en-GB', {
      hour: '2-digit', minute: '2-digit',
      timeZone: this.homey.clock.getTimezone(),
    });
  }

  _buildParams() {
    const calc = this.homey.settings.get('calculation') || {};
    const methodKey = CALC_METHODS[calc.method] ? calc.method : 'Dubai';
    const params = adhan.CalculationMethod[methodKey]();
    params.madhab = calc.madhab === 'Hanafi' ? adhan.Madhab.Hanafi : adhan.Madhab.Shafi;
    if (calc.highLat && HIGH_LAT_RULES[calc.highLat]) {
      params.highLatitudeRule = HIGH_LAT_RULES[calc.highLat];
    }
    return params;
  }

  _coords() {
    const locSettings = this.homey.settings.get('location') || {};
    const useHomeyLoc = locSettings.useHomeyLoc !== false;
    const lat = useHomeyLoc
      ? this.homey.geolocation.getLatitude()
      : parseFloat(locSettings.lat || '24.45');
    const lng = useHomeyLoc
      ? this.homey.geolocation.getLongitude()
      : parseFloat(locSettings.lng || '54.37');
    return new adhan.Coordinates(lat, lng);
  }

  // Today's prayer times (API preview / diagnostics).
  getPrayerTimes() {
    return new adhan.PrayerTimes(this._coords(), new Date(), this._buildParams());
  }
}

module.exports = PrayerScheduler;
