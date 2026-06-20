'use strict';

const Homey           = require('homey');
const { HomeyAPI }    = require('homey-api');
const PrayerScheduler = require('./lib/PrayerScheduler');
const AudioRouter     = require('./lib/AudioRouter');
const HijriCalendar   = require('./lib/HijriCalendar');
const triggerMatches  = require('./lib/triggerMatch');
const Logger          = require('./lib/Logger');

class App extends Homey.App {
  async onInit() {
    this.logger = new Logger(this.homey);

    // homey-api: cross-app device access (requires "homey:manager:api" permission)
    this.homeyApi = await HomeyAPI.createAppAPI({ homey: this.homey });

    this.audioRouter = new AudioRouter(this.homey);
    this.scheduler   = new PrayerScheduler(this.homey);

    this._registerTriggers();
    this._registerConditions();
    this._registerActions();
    await this.scheduler.init();

    // Store Google Maps API key (from env.json) so the settings page can load Places Autocomplete
    const mapsKey = (this.homey.env || {}).GOOGLE_MAPS_KEY || '';
    if (mapsKey) this.homey.settings.set('googleMapsKey', mapsKey);

    this.logger.log('Adhan Alert started');
  }

  _registerTriggers() {
    // State-filtered run listener: each scheduled timer carries the exact Flow
    // args as `state`, so only the matching Flow instance runs.
    this.homey.flow.getTriggerCard('prayer_before_after')
      .registerRunListener(async (args, state) => triggerMatches(args, state));
  }

  _registerConditions() {
    const hijri = new HijriCalendar();

    this.homey.flow.getConditionCard('is_ramadan')
      .registerRunListener(() => hijri.isRamadan());

    this.homey.flow.getConditionCard('is_laylah_al_qadr')
      .registerRunListener(() => hijri.isLaylahAlQadr());
  }

  _registerActions() {
    this.homey.flow.getActionCard('play_adhan_on_zone')
      .registerRunListener(async (args) => {
        const zone = this._zoneById(args.zone?.id);
        if (!zone?.speakerId) throw new Error('Zone has no speaker configured');
        await this.audioRouter.playAdhan(zone, args.adhanType, zone.volume || 70);
      });

    this.homey.flow.getActionCard('play_quran_on_zone')
      .registerRunListener(async (args) => {
        const zone = this._zoneById(args.zone?.id);
        if (!zone?.speakerId) throw new Error('Zone has no speaker configured');
        await this.audioRouter.playQuran(zone, args.surahNumber, args.reciter?.id, zone.volume || 70);
      });

    this.homey.flow.getActionCard('stop_audio_on_zone')
      .registerRunListener(async (args) => {
        const zone = this._zoneById(args.zone?.id);
        await this.audioRouter.stopZone(zone);
      });

    this.homey.flow.getActionCard('play_adhkar_on_zone')
      .registerRunListener(async (args) => {
        const zone = this._zoneById(args.zone?.id);
        if (!zone?.speakerId) throw new Error('Zone has no speaker configured');
        await this.audioRouter.playAdhkar(zone, args.adhkarType);
      });

    // Zone autocomplete for all four action cards
    ['play_adhan_on_zone', 'play_quran_on_zone', 'stop_audio_on_zone', 'play_adhkar_on_zone'].forEach(cardId => {
      this.homey.flow.getActionCard(cardId)
        .registerArgumentAutocompleteListener('zone', async (query) => {
          const zones = this.homey.settings.get('zones') || [];
          return zones
            .filter(z => z.name.toLowerCase().includes(query.toLowerCase()))
            .map(z => ({ id: z.id, name: z.name }));
        });
    });

    // Reciter autocomplete for play_quran_on_zone
    this.homey.flow.getActionCard('play_quran_on_zone')
      .registerArgumentAutocompleteListener('reciter', async (query) => {
        return this.audioRouter.getReciterNames()
          .filter(n => n.toLowerCase().includes(query.toLowerCase()))
          .map(n => ({ id: n, name: n }));
      });
  }

  _zoneById(id) {
    const zones = this.homey.settings.get('zones') || [];
    return zones.find(z => z.id === id);
  }
}

module.exports = App;
