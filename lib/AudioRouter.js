'use strict';

const https = require('https');

const FALLBACK_RECITERS = {
  'Mishary Al-Afasy':     { mp3quran: 'https://server8.mp3quran.net/afs/',   everyayah: 'Alafasy_128kbps'             },
  'Abdul Basit':          { mp3quran: 'https://server7.mp3quran.net/basit/',  everyayah: 'Abdul_Basit_Murattal_192kbps'},
  'Maher Al-Muaiqly':     { mp3quran: 'https://server12.mp3quran.net/maher/', everyayah: 'Maher_AlMuaiqly_64kbps'      },
  'Saud Al-Shuraim':      { mp3quran: 'https://server7.mp3quran.net/shur/',   everyayah: null                          },
  'Nasser Al-Qatami':     { mp3quran: 'https://server6.mp3quran.net/qtm/',    everyayah: null                          },
  'Hani Ar-Rifai':        { mp3quran: 'https://server8.mp3quran.net/hani/',   everyayah: null                          },
  'Mohammed Al-Minshawi': { mp3quran: 'https://server10.mp3quran.net/minsh/', everyayah: null                          },
};

// Default adhan recordings — overridable later; users can also map their own in
// the speaker-app Flow that reacts to the `audio_requested` trigger.
const ADHAN_URLS = {
  'Full adhan':  'https://www.islamcan.com/audio/adhan/azan1.mp3',
  'Short adhan': 'https://www.islamcan.com/audio/adhan/azan2.mp3',
};

// Verse-by-verse adhkar playlists (everyayah.com).
const ADHKAR = {
  morning: [
    'https://everyayah.com/data/Alafasy_128kbps/002255.mp3', // Ayatul Kursi
    'https://everyayah.com/data/Alafasy_128kbps/112001.mp3', // Al-Ikhlas
  ],
  evening: [
    'https://everyayah.com/data/Alafasy_128kbps/113001.mp3', // Al-Falaq
    'https://everyayah.com/data/Alafasy_128kbps/114001.mp3', // An-Nas
  ],
};

class AudioRouter {
  constructor(homey) {
    this.homey = homey;
    this._adhkarTimers = [];   // follow-up plays; cancellable on reschedule
  }

  _enabled() {
    return (this.homey.settings.get('advanced') || {}).appEnabled !== false;
  }

  // Cancel any pending adhkar follow-up timers (called by the scheduler on reschedule).
  clearScheduled() {
    this._adhkarTimers.forEach(h => this.homey.clearTimeout(h));
    this._adhkarTimers = [];
  }

  async dispatch(prayerName) {
    if (!this._enabled()) return;

    const zones       = this.homey.settings.get('zones')       || [];
    const prayerAudio = this.homey.settings.get('prayerAudio') || {};
    const audioConfig = this.homey.settings.get('audioConfig') || {};
    const pCfg = prayerAudio[prayerName] || {};
    if (pCfg.adhanType === 'Silent (Flow only)') return;

    for (const zone of zones) {
      if (!zone.enabled || !zone.speakerId) continue;
      try {
        await this._dispatchToZone(zone, prayerName, pCfg, audioConfig);
      } catch (e) {
        this.homey.app.logger.error(`AudioRouter.dispatch[${zone.name}]`, e);
      }
    }
  }

  async _dispatchToZone(zone, prayerName, pCfg, audioConfig) {
    // Precedence: per-prayer override → per-zone → default.
    const baseVol = pCfg.volume ?? zone.volume ?? 70;
    const vol = this._resolveVolume(baseVol, audioConfig);

    switch (zone.contentType) {
      case 'Full adhan':
      case 'Short adhan': {
        const url = ADHAN_URLS[zone.contentType] || ADHAN_URLS['Full adhan'];
        await this._requestPlayback(zone, { type: zone.contentType, url, prayer: prayerName, volume: vol });
        break;
      }
      case 'Quran recitation': {
        const url = await this._buildQuranUrl(
          zone.surahNumber || 1,
          pCfg.reciter || audioConfig.globalReciter,
        );
        await this._requestPlayback(zone, { type: 'Quran recitation', url, prayer: prayerName, volume: vol });
        break;
      }
      case 'Morning adhkar':
        if (prayerName === 'Fajr') await this._playAdhkar(zone, audioConfig, 'morning');
        break;
      case 'Evening adhkar':
        if (prayerName === 'Asr') await this._playAdhkar(zone, audioConfig, 'evening');
        break;
    }
  }

  /**
   * Single playback path. Cross-app speakers (Sonos/Google/Alexa) cannot be made
   * to load an arbitrary URL via `setCapabilityValue`, so the real mechanism is
   * the `audio_requested` Flow trigger: the user wires it once per zone to their
   * speaker app's "play a URL/stream" action, filtering on the Zone tag. We also
   * best-effort set volume + resume on speakers that expose those capabilities,
   * and emit a realtime event for the settings live view.
   */
  async _requestPlayback(zone, { type, url, prayer, volume }) {
    await this._setVolume(zone.speakerId, volume);

    const devices = await this.homey.app.homeyApi.devices.getDevices();
    const device = devices[zone.speakerId];
    if (device?.capabilities?.includes('speaker_playing')) {
      try { await device.setCapabilityValue('speaker_playing', true); }
      catch (e) { this.homey.app.logger.warn('speaker_playing resume rejected:', e.message); }
    }

    try {
      await this.homey.flow.getTriggerCard('audio_requested').trigger({
        zone_name: zone.name || '',
        speaker_id: zone.speakerId || '',
        content_type: type,
        audio_url: url || '',
        prayer_name: prayer || '',
        volume: volume ?? 0,
      });
    } catch (e) {
      this.homey.app.logger.error('AudioRouter.trigger[audio_requested]', e);
    }

    await this.homey.api.realtime('play_audio', {
      zoneId: zone.id, speakerId: zone.speakerId, type, url, prayer, volume,
    });
  }

  async _setVolume(speakerId, volume) {
    const devices = await this.homey.app.homeyApi.devices.getDevices();
    const device = devices[speakerId];
    if (!device) return;
    if (device.capabilities?.includes('volume_set')) {
      await device.setCapabilityValue('volume_set', volume / 100);
    }
  }

  async _buildQuranUrl(surahNumber, reciterName) {
    const surah = String(surahNumber || 1).padStart(3, '0');
    const reciter = FALLBACK_RECITERS[reciterName] || FALLBACK_RECITERS['Mishary Al-Afasy'];
    const primary = `${reciter.mp3quran}${surah}.mp3`;
    if (await this._reachable(primary)) return primary;
    return `https://download.quranicaudio.com/quran/mishaari_raashid_al_3afaasee/${surah}.mp3`;
  }

  // Called by the scheduler — checks the enabled flag and applies the config delay.
  async _playAdhkar(zone, audioConfig, type) {
    const cfgKey = type === 'morning' ? 'morningAdhkar' : 'eveningAdhkar';
    const cfg = this.homey.settings.get(cfgKey) || {};
    if (!cfg.enabled) return;
    this._scheduleAdhkarPlaylist(zone, audioConfig, type, (cfg.delayMin || 0) * 60000);
  }

  // Queues every adhkar track 3 min apart. Shared by auto-dispatch and manual action.
  _scheduleAdhkarPlaylist(zone, audioConfig, type, initialDelayMs = 0) {
    const playlist   = ADHKAR[type] || ADHKAR.morning;
    const prayerName = type === 'morning' ? 'Fajr' : 'Asr';
    let offset = initialDelayMs;
    for (const url of playlist) {
      const vol = this._resolveVolume(zone.volume ?? 50, audioConfig);
      const h = this.homey.setTimeout(
        () => this._requestPlayback(zone, { type: `${type} adhkar`, url, prayer: prayerName, volume: vol })
          .catch(e => this.homey.app.logger.error('AudioRouter.adhkar', e)),
        offset,
      );
      this._adhkarTimers.push(h);
      offset += 3 * 60000;
    }
  }

  _resolveVolume(prayerVol, audioConfig) {
    if (!audioConfig.nightMode) return prayerVol;
    const now = new Date();
    const curr = now.getHours() * 60 + now.getMinutes();
    const [sh, sm] = (audioConfig.quietStart || '22:00').split(':').map(Number);
    const [eh, em] = (audioConfig.quietEnd   || '06:00').split(':').map(Number);
    const qs = sh * 60 + sm;
    const qe = eh * 60 + em;
    const inQuiet = qs > qe ? curr >= qs || curr < qe : curr >= qs && curr < qe;
    return inQuiet ? (audioConfig.quietVol ?? 25) : prayerVol;
  }

  _reachable(url) {
    return new Promise(resolve => {
      const req = https.request(url, { method: 'HEAD' }, r => resolve(r.statusCode < 400));
      req.on('error', () => resolve(false));
      req.setTimeout(3000, () => { req.destroy(); resolve(false); });
      req.end();
    });
  }

  getReciterNames() {
    return Object.keys(FALLBACK_RECITERS);
  }

  // ── Public helpers for the manual Flow action cards ──────────────────────────

  async playAdhan(zone, type, volume) {
    const audioConfig = this.homey.settings.get('audioConfig') || {};
    const vol = this._resolveVolume(volume ?? zone.volume ?? 70, audioConfig);
    const url = ADHAN_URLS[type] || ADHAN_URLS['Full adhan'];
    await this._requestPlayback(zone, { type, url, prayer: 'manual', volume: vol });
  }

  async playQuran(zone, surahNumber, reciterName, volume) {
    const audioConfig = this.homey.settings.get('audioConfig') || {};
    const vol = this._resolveVolume(volume ?? zone.volume ?? 70, audioConfig);
    const url = await this._buildQuranUrl(surahNumber, reciterName);
    await this._requestPlayback(zone, { type: 'Quran recitation', url, prayer: 'manual', volume: vol });
  }

  // Manual adhkar action — skips the enabled gate (explicit Flow = always play).
  async playAdhkar(zone, type) {
    const audioConfig = this.homey.settings.get('audioConfig') || {};
    this._scheduleAdhkarPlaylist(zone, audioConfig, type, 0);
  }

  async stopZone(zone) {
    if (!zone?.speakerId) return;
    this.clearScheduled();   // cancel any pending adhkar timers
    const devices = await this.homey.app.homeyApi.devices.getDevices();
    const device = devices[zone.speakerId];
    if (device?.capabilities?.includes('speaker_playing')) {
      await device.setCapabilityValue('speaker_playing', false);
    }
  }
}

module.exports = AudioRouter;
