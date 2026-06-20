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

    // Store Google Maps API key so the settings page can load Places Autocomplete.
    // homey app run injects env.json as JSON in process.env.APP_ENV; homey app install uses this.homey.env.
    const appEnv = process.env.APP_ENV ? JSON.parse(process.env.APP_ENV) : (this.homey.env || {});
    const mapsKey = appEnv.GOOGLE_MAPS_KEY || '';
    if (mapsKey) this.homey.settings.set('googleMapsKey', mapsKey);

    this.logger.log('Adhan Alert started');
  }

  _registerTriggers() {
    // State-filtered run listener: each scheduled timer carries the exact Flow
    // args as `state`, so only the matching Flow instance runs.
    this.homey.flow.getTriggerCard('prayer_before_after')
      .registerRunListener(async (args, state) => triggerMatches(args, state));
    this.homey.flow.getTriggerCard('prayer_at')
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
        const group = this._groupById(args.zone?.id);
        if (!group?.speakers?.length) throw new Error('Speaker group has no speakers configured');
        await this.audioRouter.playAdhan(group, args.adhanType, group.volume || 70);
      });

    this.homey.flow.getActionCard('play_quran_on_zone')
      .registerRunListener(async (args) => {
        const group = this._groupById(args.zone?.id);
        if (!group?.speakers?.length) throw new Error('Speaker group has no speakers configured');
        await this.audioRouter.playQuran(group, args.surahNumber, args.reciter?.id, group.volume || 70);
      });

    this.homey.flow.getActionCard('stop_audio_on_zone')
      .registerRunListener(async (args) => {
        const group = this._groupById(args.zone?.id);
        if (group) await this.audioRouter.stopGroup(group);
      });

    this.homey.flow.getActionCard('play_adhkar_on_zone')
      .registerRunListener(async (args) => {
        const group = this._groupById(args.zone?.id);
        if (!group?.speakers?.length) throw new Error('Speaker group has no speakers configured');
        await this.audioRouter.playAdhkar(group, args.adhkarType);
      });

    ['play_adhan_on_zone', 'play_quran_on_zone', 'stop_audio_on_zone', 'play_adhkar_on_zone'].forEach(cardId => {
      this.homey.flow.getActionCard(cardId)
        .registerArgumentAutocompleteListener('zone', async (query) => {
          const groups = this.homey.settings.get('speakerGroups') || [];
          return groups
            .filter(g => g.name.toLowerCase().includes(query.toLowerCase()))
            .map(g => ({ id: g.id, name: g.name }));
        });
    });

    this.homey.flow.getActionCard('play_quran_on_zone')
      .registerArgumentAutocompleteListener('reciter', async (query) => {
        return this.audioRouter.getReciterNames()
          .filter(n => n.toLowerCase().includes(query.toLowerCase()))
          .map(n => ({ id: n, name: n }));
      });
  }

  _groupById(id) {
    const groups = this.homey.settings.get('speakerGroups') || [];
    return groups.find(g => g.id === id);
  }
}

module.exports = App;
