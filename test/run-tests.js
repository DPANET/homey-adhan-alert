'use strict';

/**
 * Standalone simulation of the Quran & Adhan Hub logic — NO Homey SDK.
 * Loads the REAL PrayerScheduler / AudioRouter / HijriCalendar / triggerMatch
 * and drives them through a mocked Homey (mockHomey.js) under a controllable clock.
 *
 * Run:  NODE_PATH=./node_modules node run-tests.js
 */

const path = require('path');
const LIB = path.join(__dirname, '..', 'lib');
const PrayerScheduler = require(path.join(LIB, 'PrayerScheduler'));
const AudioRouter     = require(path.join(LIB, 'AudioRouter'));
const HijriCalendar   = require(path.join(LIB, 'HijriCalendar'));
const triggerMatches  = require(path.join(LIB, 'triggerMatch'));
const { createMockHomey, withFrozenNow, MockDevice } = require('./mockHomey');

// ── tiny assert framework ─────────────────────────────────────────────────────
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; failures.push(name); console.log(`  \x1b[31m✗ ${name}\x1b[0m ${detail ? '— ' + detail : ''}`); }
}
function section(t) { console.log(`\n\x1b[1m\x1b[36m${t}\x1b[0m`); }
function note(t) { console.log(`  \x1b[90m• ${t}\x1b[0m`); }

// Dubai is UTC+4 year-round → local wall time (h:m) on 2026-06-20.
const dubaiLocal = (h, m = 0) => Date.UTC(2026, 5, 20, h - 4, m);
const PRAYER_NAMES = ['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'];

function makeSpeaker(id) { return new MockDevice(id, 'Speaker ' + id, ['volume_set', 'speaker_playing']); }

// Build a fresh, fully-wired environment for one scenario.
function makeEnv({ settings = {}, instances = [], devices = {}, geo, timezone } = {}) {
  const homey = createMockHomey({ settings, devices, geo, timezone });
  const audioRouter = new AudioRouter(homey);
  const scheduler = new PrayerScheduler(homey);
  homey.app.audioRouter = audioRouter;
  homey.app.scheduler = scheduler;
  const card = homey.flow.getTriggerCard('prayer_before_after');
  card.setArgumentValues(instances);
  scheduler._triggerCard = card;   // init() normally assigns this
  return { homey, audioRouter, scheduler, t: homey._test };
}
const audioEvents = t => t.realtimeCalls.filter(r => r.event === 'play_audio');
const audioReqTrigs = t => (t.triggerCards['audio_requested']?.triggerCalls || []);

// occurrence-window helpers
const onDay = (s, arr, off) => arr.filter(x => x.dayEpoch === s._dayEpoch(off));
const findOcc = (arr, prayer, dayEpoch) => arr.find(a => a.prayer === prayer && a.dayEpoch === dayEpoch);

async function main() {
  // ============================================================================
  section('1. Scheduler — 2-day rolling window (today + 2 days)');
  // ============================================================================

  // A: single "After Fajr by 5min" → 1 flow/day; audio = 5/day across 3 days
  await withFrozenNow(dubaiLocal(3, 0), async () => {
    const { scheduler } = makeEnv({
      instances: [{ afterBefore: 'After', prayer: 'Fajr', number: 5, durationType: 'minutes' }],
    });
    await scheduler.reschedule();
    check('A. audio scheduled for all 3 days (5×3 = 15)', scheduler.lastRun.audio.length === 15);
    check('A. today has 5 audio occurrences', onDay(scheduler, scheduler.lastRun.audio, 0).length === 5);
    check('A. 1 flow timer per day (3 total)', scheduler.lastRun.flows.length === 3);
    check('A. exactly 1 Fajr flow today', onDay(scheduler, scheduler.lastRun.flows, 0).length === 1);
    const pt = scheduler.getPrayerTimes();
    const todayFlow = findOcc(scheduler.lastRun.flows, 'Fajr', scheduler._dayEpoch(0));
    const todayAudio = findOcc(scheduler.lastRun.audio, 'Fajr', scheduler._dayEpoch(0));
    check('A. today flow fireAt = Fajr + 5min',
      Math.abs(todayFlow.fireAt - (pt.fajr.getTime() + 5 * 60000)) < 1000);
    check('A. today audio fireAt = exact Fajr time (no offset)',
      Math.abs(todayAudio.fireAt - pt.fajr.getTime()) < 1000);
  });

  // B: "Any" before 10min → 5 flows/day (15 total), each = prayer − 10min
  await withFrozenNow(dubaiLocal(3, 0), async () => {
    const { scheduler } = makeEnv({
      instances: [{ afterBefore: 'Before', prayer: 'Any', number: 10, durationType: 'minutes' }],
    });
    await scheduler.reschedule();
    check('B. "Any" before 10min → 5 flow timers/day (15 total)', scheduler.lastRun.flows.length === 15);
    check('B. today has 5 flow occurrences', onDay(scheduler, scheduler.lastRun.flows, 0).length === 5);
    const pt = scheduler.getPrayerTimes();
    const today = onDay(scheduler, scheduler.lastRun.flows, 0);
    const expected = PRAYER_NAMES.map(n => pt[n.toLowerCase()].getTime() - 10 * 60000).sort();
    const actual = today.map(f => f.fireAt).sort();
    check('B. every today flow fireAt = prayerTime − 10min', expected.every((e, i) => Math.abs(e - actual[i]) < 1000));
  });

  // C: now 23:30 — today's prayers all passed → today empty, but next 2 days full
  await withFrozenNow(dubaiLocal(23, 30), async () => {
    const { scheduler } = makeEnv({
      instances: [{ afterBefore: 'Before', prayer: 'Any', number: 0, durationType: 'minutes' }],
    });
    await scheduler.reschedule();
    check('C. after Isha: today has 0 audio + 0 flows',
      onDay(scheduler, scheduler.lastRun.audio, 0).length === 0
      && onDay(scheduler, scheduler.lastRun.flows, 0).length === 0);
    check('C. but tomorrow + day-after still scheduled (10 audio)',
      scheduler.lastRun.audio.length === 10);
    check('C. day+1 and day+2 each have 5 audio',
      onDay(scheduler, scheduler.lastRun.audio, 1).length === 5
      && onDay(scheduler, scheduler.lastRun.audio, 2).length === 5);
  });

  // E: "Before Fajr by 600min" lands before now each day → those flows skipped
  await withFrozenNow(dubaiLocal(3, 0), async () => {
    const { scheduler } = makeEnv({
      instances: [{ afterBefore: 'Before', prayer: 'Fajr', number: 600, durationType: 'minutes' }],
    });
    await scheduler.reschedule();
    // Today's Fajr−600min is in the past; tomorrow's/day-after's are future.
    check('E. today negative-offset flow is skipped', onDay(scheduler, scheduler.lastRun.flows, 0).length === 0);
    check('E. audio still scheduled (15 across 3 days)', scheduler.lastRun.audio.length === 15);
  });

  // F: invalid method + durationType fall back gracefully
  await withFrozenNow(dubaiLocal(3, 0), async () => {
    let threw = false, run = null;
    try {
      const { scheduler } = makeEnv({
        settings: { calculation: { method: 'Nonsense', madhab: 'Wat' } },
        instances: [{ afterBefore: 'After', prayer: 'Fajr', number: 1, durationType: 'fortnights' }],
      });
      await scheduler.reschedule();
      run = scheduler.lastRun;
    } catch (e) { threw = true; }
    check('F. invalid method/madhab/durationType does not throw', !threw);
    check('F. Fajr flow still scheduled (method→Dubai, unit→minutes)', !!run && run.flows.length === 3);
  });

  // ============================================================================
  section('2. Audio decoupled from Flows + de-duplicated');
  // ============================================================================

  // single flow + zone: firing the Fajr audio timer dispatches exactly once
  await withFrozenNow(dubaiLocal(3, 0), async (clock) => {
    const env = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'Living', speakerId: 'sp1', contentType: 'Full adhan', volume: 70, enabled: true }] },
      devices: { sp1: makeSpeaker('sp1') },
      instances: [{ afterBefore: 'After', prayer: 'Fajr', number: 1, durationType: 'minutes' }],
    });
    await env.scheduler.reschedule();
    const fajrAudio = findOcc(env.scheduler.lastRun.audio, 'Fajr', env.scheduler._dayEpoch(0));
    const fajrFlow  = findOcc(env.scheduler.lastRun.flows, 'Fajr', env.scheduler._dayEpoch(0));
    clock.now = fajrAudio.fireAt;
    await env.t.timers.fireById(fajrAudio.id);
    clock.now = fajrFlow.fireAt;
    await env.t.timers.fireById(fajrFlow.id);
    const card = env.t.triggerCards['prayer_before_after'];
    check('G. firing the flow timer calls trigger() once with state', card.triggerCalls.length === 1
      && !!card.triggerCalls[0].state);
    check('G. trigger token prayer_name = Fajr', card.triggerCalls[0].tokens.prayer_name === 'Fajr');
    check('G. firing the Fajr audio timer dispatches once', audioEvents(env.t).length === 1);
  });

  // two IDENTICAL Flows on Fajr → deduped to ONE timer/day; audio still ONE/day
  await withFrozenNow(dubaiLocal(3, 0), async (clock) => {
    const env = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'Living', speakerId: 'sp1', contentType: 'Full adhan', volume: 70, enabled: true }] },
      devices: { sp1: makeSpeaker('sp1') },
      instances: [
        { afterBefore: 'After', prayer: 'Fajr', number: 1, durationType: 'minutes' },
        { afterBefore: 'After', prayer: 'Fajr', number: 1, durationType: 'minutes' },
      ],
    });
    await env.scheduler.reschedule();
    note('Identical Flow instances share one timer; Homey fans the single fire out to both Flows');
    check('H. two identical Flows on Fajr → ONE Fajr flow timer today (deduped)',
      onDay(env.scheduler, env.scheduler.lastRun.flows, 0).length === 1);
    check('H. two Flows on Fajr → still ONE Fajr audio timer today',
      onDay(env.scheduler, env.scheduler.lastRun.audio, 0).filter(a => a.prayer === 'Fajr').length === 1);
    const fajrAudio = findOcc(env.scheduler.lastRun.audio, 'Fajr', env.scheduler._dayEpoch(0));
    clock.now = fajrAudio.fireAt;
    await env.t.timers.fireById(fajrAudio.id);
    check('H. adhan dispatched exactly ONCE for Fajr', audioEvents(env.t).length === 1);
  });

  // ============================================================================
  section('3. Real playback path via audio_requested Flow trigger');
  // ============================================================================
  await withFrozenNow(dubaiLocal(12, 0), async () => {
    const sp = makeSpeaker('sp1');
    const env = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'Living', speakerId: 'sp1', contentType: 'Full adhan', volume: 70, enabled: true }] },
      devices: { sp1: sp },
    });
    await env.audioRouter.dispatch('Dhuhr');
    const trig = audioReqTrigs(env.t);
    check('I. dispatch fires the audio_requested Flow trigger', trig.length === 1);
    check('I. trigger carries a real adhan URL', /azan1\.mp3$/.test(trig[0]?.tokens?.audio_url || ''));
    check('I. trigger carries zone + prayer + volume tokens',
      trig[0].tokens.zone_name === 'Living' && trig[0].tokens.prayer_name === 'Dhuhr' && trig[0].tokens.volume === 70);
    check('I. best-effort device control still happens (speaker_playing)', sp.capValues.speaker_playing === true);
  });

  // ============================================================================
  section('4. appEnabled is honored (scheduler + dispatch)');
  // ============================================================================
  await withFrozenNow(dubaiLocal(3, 0), async () => {
    const env = makeEnv({
      settings: {
        advanced: { appEnabled: false },
        zones: [{ id: 'z1', name: 'Living', speakerId: 'sp1', contentType: 'Full adhan', volume: 70, enabled: true }],
      },
      devices: { sp1: makeSpeaker('sp1') },
      instances: [{ afterBefore: 'After', prayer: 'Fajr', number: 1, durationType: 'minutes' }],
    });
    await env.scheduler.reschedule();
    check('J. disabled app schedules NO audio and NO flows',
      env.scheduler._audio.size === 0 && env.scheduler._flows.size === 0);
    check('J. lastRun records enabled=false', env.scheduler.lastRun.enabled === false);
    check('J. heartbeat still armed so it can resume when re-enabled', env.scheduler._heartbeat !== null);
    await env.audioRouter.dispatch('Fajr');   // even if a stray timer fired
    check('J. dispatch() is a no-op while disabled', audioEvents(env.t).length === 0);
  });

  // ============================================================================
  section('5. Volume precedence: per-prayer → per-zone → default');
  // ============================================================================
  await withFrozenNow(dubaiLocal(12, 0), async () => {
    let sp = makeSpeaker('sp1');
    let env = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'L', speakerId: 'sp1', contentType: 'Full adhan', volume: 90, enabled: true }],
        prayerAudio: { Fajr: { volume: 55 } } },
      devices: { sp1: sp },
    });
    await env.audioRouter.dispatch('Fajr');
    check('K. per-prayer volume (55) overrides zone volume (90) → 0.55', sp.capValues.volume_set === 0.55);

    sp = makeSpeaker('sp1');
    env = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'L', speakerId: 'sp1', contentType: 'Full adhan', volume: 90, enabled: true }] },
      devices: { sp1: sp },
    });
    await env.audioRouter.dispatch('Fajr');
    check('K. no per-prayer volume → zone volume (90) → 0.90', sp.capValues.volume_set === 0.9);

    sp = makeSpeaker('sp1');
    env = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'L', speakerId: 'sp1', contentType: 'Full adhan', enabled: true }] },
      devices: { sp1: sp },
    });
    await env.audioRouter.dispatch('Fajr');
    check('K. neither set → default 70 → 0.70', sp.capValues.volume_set === 0.7);
  });

  // ============================================================================
  section('6. AudioRouter — routing, Quran, silent, skips, crash-safety');
  // ============================================================================
  await withFrozenNow(dubaiLocal(12, 0), async () => {
    let env = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'L', speakerId: 'sp1', contentType: 'Full adhan', enabled: true }],
        prayerAudio: { Fajr: { adhanType: 'Silent (Flow only)' } } },
      devices: { sp1: makeSpeaker('sp1') },
    });
    await env.audioRouter.dispatch('Fajr');
    check('L. "Silent (Flow only)" suppresses all audio',
      audioEvents(env.t).length === 0 && audioReqTrigs(env.t).length === 0);

    env = makeEnv({
      settings: { zones: [
        { id: 'z1', name: 'Off', speakerId: 'sp1', contentType: 'Full adhan', enabled: false },
        { id: 'z2', name: 'NoSpk', speakerId: '', contentType: 'Full adhan', enabled: true },
      ] },
    });
    await env.audioRouter.dispatch('Dhuhr');
    check('M. disabled zone and speaker-less zone skipped', audioEvents(env.t).length === 0);

    let threw = false; env = null;
    try {
      env = makeEnv({
        settings: { zones: [{ id: 'z1', name: 'Ghost', speakerId: 'missing', contentType: 'Full adhan', volume: 70, enabled: true }] },
      });
      await env.audioRouter.dispatch('Dhuhr');
    } catch (e) { threw = true; }
    check('N. missing device does not crash dispatch', !threw);
    check('N. audio_requested still fires (decoupled from device)', audioReqTrigs(env.t).length === 1);

    const sp = makeSpeaker('sp1');
    env = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'Study', speakerId: 'sp1', contentType: 'Quran recitation', surahNumber: 67, volume: 60, enabled: true }],
        audioConfig: { globalReciter: 'Abdul Basit' } },
      devices: { sp1: sp },
    });
    env.audioRouter._reachable = async () => true;
    await env.audioRouter.dispatch('Maghrib');
    const trig = audioReqTrigs(env.t)[0];
    check('O. Quran builds surah-067 URL for chosen reciter', /basit\/067\.mp3$/.test(trig?.tokens?.audio_url || ''));
    check('O. Quran content_type + speaker_playing set', trig.tokens.content_type === 'Quran recitation' && sp.capValues.speaker_playing === true);
  });

  // ============================================================================
  section('7. Adhkar: morning/evening playlists, cancellable timers');
  // ============================================================================
  await withFrozenNow(dubaiLocal(4, 30), async () => {
    const env = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'Bed', speakerId: 'sp1', contentType: 'Morning adhkar', volume: 50, enabled: true }],
        morningAdhkar: { enabled: true, delayMin: 0 } },
      devices: { sp1: makeSpeaker('sp1') },
    });
    await env.audioRouter.dispatch('Fajr');
    check('P. morning adhkar on Fajr schedules 2 follow-up timers', env.t.timers.pending().length === 2);
    env.audioRouter.clearScheduled();
    check('P. clearScheduled() cancels them', env.t.timers.pending().length === 0);

    const env2 = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'Bed', speakerId: 'sp1', contentType: 'Morning adhkar', volume: 50, enabled: true }],
        morningAdhkar: { enabled: true, delayMin: 0 } },
      devices: { sp1: makeSpeaker('sp1') },
    });
    await env2.audioRouter.dispatch('Dhuhr');
    check('P. morning adhkar does nothing on Dhuhr', env2.t.timers.pending().length === 0);
  });

  await withFrozenNow(dubaiLocal(15, 50), async () => {
    const env = makeEnv({
      settings: { zones: [{ id: 'z1', name: 'Den', speakerId: 'sp1', contentType: 'Evening adhkar', volume: 50, enabled: true }],
        eveningAdhkar: { enabled: true, delayMin: 0 } },
      devices: { sp1: makeSpeaker('sp1') },
    });
    await env.audioRouter.dispatch('Asr');
    check('P. evening adhkar on Asr schedules 2 timers', env.t.timers.pending().length === 2);
    await env.t.timers.fire(env.t.timers.pending()[0]);
    const url = audioReqTrigs(env.t)[0]?.tokens?.audio_url || '';
    check('P. evening playlist differs from morning (Al-Falaq 113)', /113001\.mp3$/.test(url));
  });

  // ============================================================================
  section('8. AudioRouter — night-mode volume resolution');
  // ============================================================================
  const cfg = { nightMode: true, quietStart: '22:00', quietEnd: '06:00', quietVol: 25 };
  await withFrozenNow(dubaiLocal(23, 0), async () => {
    check('Q. 23:00 inside quiet window → 25', makeEnv().audioRouter._resolveVolume(70, cfg) === 25);
  });
  await withFrozenNow(dubaiLocal(5, 0), async () => {
    check('Q. 05:00 inside overnight window → 25', makeEnv().audioRouter._resolveVolume(70, cfg) === 25);
  });
  await withFrozenNow(dubaiLocal(12, 0), async () => {
    check('Q. 12:00 outside window → 70', makeEnv().audioRouter._resolveVolume(70, cfg) === 70);
  });
  await withFrozenNow(dubaiLocal(12, 0), async () => {
    check('Q. nightMode off → 70', makeEnv().audioRouter._resolveVolume(70, { nightMode: false }) === 70);
  });

  // ============================================================================
  section('9. triggerMatches() state filtering predicate');
  // ============================================================================
  const base = { afterBefore: 'Before', prayer: 'Fajr', number: 10, durationType: 'minutes' };
  check('R. identical args/state → match', triggerMatches(base, { ...base }) === true);
  check('R. different prayer → no match', triggerMatches(base, { ...base, prayer: 'Isha' }) === false);
  check('R. different offset → no match', triggerMatches(base, { ...base, number: 5 }) === false);
  check('R. different unit → no match', triggerMatches(base, { ...base, durationType: 'hours' }) === false);
  check('R. different before/after → no match', triggerMatches(base, { ...base, afterBefore: 'After' }) === false);
  check('R. number 0 vs "0" coerced equal', triggerMatches({ ...base, number: 0 }, { ...base, number: '0' }) === true);

  // ============================================================================
  section('10. HijriCalendar — Islamic-date predicates');
  // ============================================================================
  const hc = (month, date) => {
    const c = new HijriCalendar();
    c._h = () => ({ getMonth: () => month, getDate: () => date, getFullYear: () => 1447 });
    return c;
  };
  check('S. month 9 → isRamadan', hc(9, 15).isRamadan() === true);
  check('S. month 9 not Shawwal/DhulHijjah', hc(9, 15).isShawwal() === false && hc(9, 15).isDhulHijjah() === false);
  check('T. Ramadan 27th → Laylah al-Qadr', hc(9, 27).isLaylahAlQadr() === true);
  check('T. Ramadan 28th → not Laylah', hc(9, 28).isLaylahAlQadr() === false);
  check('T. Shawwal 27th → not Laylah', hc(10, 27).isLaylahAlQadr() === false);
  check('U. Shawwal 1st → Eid al-Fitr', hc(10, 1).isEidAlFitr() === true);
  check('U. Dhul-Hijjah 10th → Eid al-Adha', hc(12, 10).isEidAlAdha() === true);
  check('U. Shawwal 2nd → not Eid al-Fitr', hc(10, 2).isEidAlFitr() === false);

  // ============================================================================
  section('11. Robustness — midnight boundary, sleep, freshness, drift, idempotency');
  // ============================================================================

  const zone = { id: 'z1', name: 'Living', speakerId: 'sp1', contentType: 'Full adhan', volume: 70, enabled: true };

  // V: THE HEADLINE — tomorrow's Fajr is scheduled a day ahead and fires across
  //    the midnight boundary WITHOUT any destructive recompute. This is the case
  //    the old single-day scheduler could drop.
  await withFrozenNow(dubaiLocal(23, 30), async (clock) => {
    const env = makeEnv({
      settings: { zones: [zone] }, devices: { sp1: makeSpeaker('sp1') },
      instances: [{ afterBefore: 'After', prayer: 'Fajr', number: 0, durationType: 'minutes' }],
    });
    await env.scheduler.reschedule();
    const tomFajr = findOcc(env.scheduler.lastRun.audio, 'Fajr', env.scheduler._dayEpoch(1));
    check('V. tomorrow Fajr is scheduled while today is 23:30', !!tomFajr);
    // Simulate the device simply reaching tomorrow's Fajr (no midnight recompute ran).
    clock.now = tomFajr.fireAt;
    await env.t.timers.fireById(tomFajr.id);
    check('V. Fajr fires across the midnight boundary (adhan dispatched once)', audioEvents(env.t).length === 1);
  });

  // W: Freshness — a timer delayed past the window (device slept) suppresses the
  //    adhan instead of blasting it at the wrong time.
  await withFrozenNow(dubaiLocal(3, 0), async (clock) => {
    const env = makeEnv({ settings: { zones: [zone] }, devices: { sp1: makeSpeaker('sp1') } });
    await env.scheduler.reschedule();
    const fajr = findOcc(env.scheduler.lastRun.audio, 'Fajr', env.scheduler._dayEpoch(0));
    clock.now = fajr.fireAt + 200 * 1000;   // 200s late (> 120s freshness)
    await env.t.timers.fireById(fajr.id);
    check('W. stale adhan (200s late) is suppressed', audioEvents(env.t).length === 0);
    check('W. staleness is logged', env.t.logs.some(l => /Stale Fajr adhan/.test(l)));
  });

  // X: On-time-ish fire (within freshness) still plays.
  await withFrozenNow(dubaiLocal(3, 0), async (clock) => {
    const env = makeEnv({ settings: { zones: [zone] }, devices: { sp1: makeSpeaker('sp1') } });
    await env.scheduler.reschedule();
    const fajr = findOcc(env.scheduler.lastRun.audio, 'Fajr', env.scheduler._dayEpoch(0));
    clock.now = fajr.fireAt + 30 * 1000;    // 30s late (< 120s freshness)
    await env.t.timers.fireById(fajr.id);
    check('X. fire within freshness window plays adhan', audioEvents(env.t).length === 1);
  });

  // Y: Early-fire guard — a timer that fires well before its target (clock jumped
  //    backward) re-arms instead of dispatching early.
  await withFrozenNow(dubaiLocal(3, 0), async (clock) => {
    const env = makeEnv({ settings: { zones: [zone] }, devices: { sp1: makeSpeaker('sp1') } });
    await env.scheduler.reschedule();
    const fajr = findOcc(env.scheduler.lastRun.audio, 'Fajr', env.scheduler._dayEpoch(0));
    clock.now = fajr.fireAt - 300 * 1000;   // 5 min early
    await env.t.timers.fireById(fajr.id);
    check('Y. early fire does NOT dispatch', audioEvents(env.t).length === 0);
    const stillThere = [...env.scheduler._audio.values()]
      .some(a => a.prayer === 'Fajr' && a.dayEpoch === env.scheduler._dayEpoch(0));
    check('Y. occurrence is re-armed (still scheduled)', stillThere);
  });

  // Z: Idempotent heartbeat — an additive reconcile creates NO duplicate timers.
  await withFrozenNow(dubaiLocal(3, 0), async (clock) => {
    const env = makeEnv({ settings: { zones: [zone] }, devices: { sp1: makeSpeaker('sp1') } });
    await env.scheduler.reschedule();
    const sizeBefore = env.scheduler._audio.size;
    const idsBefore = [...env.scheduler._audio.values()].map(v => v.id).sort();
    clock.now += 60 * 1000;                 // +1 min, before any prayer
    await env.t.timers.fireById(env.scheduler._heartbeat);   // run the heartbeat
    const idsAfter = [...env.scheduler._audio.values()].map(v => v.id).sort();
    check('Z. heartbeat adds no duplicate audio timers', env.scheduler._audio.size === sizeBefore);
    check('Z. existing timers are untouched (same ids)', JSON.stringify(idsBefore) === JSON.stringify(idsAfter));
  });

  // AA: Persistence — a fired occurrence key (still future) is not re-scheduled.
  await withFrozenNow(dubaiLocal(3, 0), async () => {
    const env = makeEnv({ settings: { zones: [zone] }, devices: { sp1: makeSpeaker('sp1') } });
    const firedKey = `Fajr@${env.scheduler._dayEpoch(1)}`;   // tomorrow's Fajr
    env.homey.settings.set('firedOccurrences', [{ k: firedKey, t: Date.now() }]);
    await env.scheduler.reschedule();
    const tomFajr = findOcc(env.scheduler.lastRun.audio, 'Fajr', env.scheduler._dayEpoch(1));
    check('AA. recorded-fired occurrence is skipped on reschedule', !tomFajr);
    const tomDhuhr = findOcc(env.scheduler.lastRun.audio, 'Dhuhr', env.scheduler._dayEpoch(1));
    check('AA. other occurrences on that day still scheduled', !!tomDhuhr);
  });

  // BB: Settings routing — only time-affecting keys trigger a (debounced) rebuild.
  await withFrozenNow(dubaiLocal(3, 0), async () => {
    const env = makeEnv();
    env.scheduler._onSettingChanged('zones');
    check('BB. zone/audio change does NOT schedule a rebuild', env.scheduler._debounce === null);
    env.scheduler._onSettingChanged('location');
    check('BB. location change DOES schedule a rebuild', env.scheduler._debounce !== null);
  });

  // ── summary ──────────────────────────────────────────────────────────────────
  console.log(`\n\x1b[1m${'─'.repeat(60)}\x1b[0m`);
  console.log(`\x1b[1mRESULTS:\x1b[0m \x1b[32m${pass} passed\x1b[0m, ` +
    (fail ? `\x1b[31m${fail} failed\x1b[0m` : `\x1b[32m0 failed\x1b[0m`));
  if (fail) { console.log('\x1b[31mFailed:\x1b[0m ' + failures.join('; ')); process.exitCode = 1; }
}

main().catch(e => { console.error('HARNESS ERROR:', e); process.exit(2); });
