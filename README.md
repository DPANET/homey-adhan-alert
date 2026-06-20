# Adhan Alert

> Islamic prayer times, adhan audio, Quran recitation and adhkar for Homey Pro

[![Homey SDK](https://img.shields.io/badge/Homey_SDK-3-blue?style=flat-square)](https://apps.developer.homey.app)
[![Platform](https://img.shields.io/badge/platform-local-informational?style=flat-square)](https://homey.app)
[![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)

Adhan Alert is a Homey Pro app that calculates accurate Islamic prayer times for your location and plays audio through any speaker in your home — adhan, Quran recitation, or adhkar playlists. Fully integrated with Homey Flow for automation.

---

## Screenshots

<table>
<tr>
<td align="center" width="50%">

**Prayer Times Widget**

<img src="assets/screenshots/widget.svg" alt="Prayer Times Widget" width="100%" />

Live countdown to the next prayer, full day schedule, and Hijri date — right on your Homey dashboard.

</td>
<td align="center" width="50%">

**Settings — Prayer Times**

<img src="assets/screenshots/settings.svg" alt="Settings Page" width="100%" />

Today's times at a glance with per-prayer adjustment steppers and a 5-day preview.

</td>
</tr>
</table>

---

## Features

### 🕌 Prayer Times
- Accurate calculation using the [`adhan-extended`](https://github.com/msarhan/adhan-extended) library
- **12 calculation methods** — Dubai, Muslim World League, ISNA, Egyptian, Umm Al-Qura, Karachi, Kuwait, Qatar, Singapore, Moonsighting Committee, Tehran, Turkey (Diyanet)
- Madhab selection for Asr time: **Shafi / Maliki / Hanbali** or **Hanafi**
- High latitude rules: Middle of Night, Seventh of Night, Twilight Angle
- Per-prayer **±60 minute fine-tune adjustments**
- Live **5-day preview** with adjustments applied
- City search powered by **Google Places Autocomplete** or manual coordinate entry
- Hijri calendar display with automatic detection of Ramadan, Laylah Al-Qadr, Eid Al-Fitr, Eid Al-Adha

### 🔊 Audio
- **Full adhan** and **Short adhan** playback
- **Quran recitation** — 7 reciters with automatic CDN failover:
  - Mishary Al-Afasy
  - Abdul Basit
  - Maher Al-Muaiqly
  - Saud Al-Shuraim
  - Nasser Al-Qatami
  - Hani Ar-Rifai
  - Mohammed Al-Minshawi
- **Morning adhkar** playlist (after Fajr) — Ayatul Kursi, Al-Ikhlas
- **Evening adhkar** playlist (after Asr) — Al-Falaq, An-Nas
- Configurable delay before adhkar playback
- **Night mode** — automatic volume reduction during configurable quiet hours
- Per-prayer volume and reciter overrides
- Works with **any Homey-compatible speaker** (Sonos, Google Home, Amazon Echo, Chromecast, …) via the `audio_requested` Flow trigger

### 📐 Audio Zones
- Multiple independent zones — different rooms, different speakers, different content
- Per-zone: speaker, content type, volume, and surah number for Quran recitation
- **Silent (Flow only)** mode — trigger Flows without playing audio

### ⚡ Homey Flow Integration

| Card type | Card | Description |
|-----------|------|-------------|
| **Trigger** | `Prayer time` | Fires before or after any prayer |
| **Trigger** | `Audio requested` | Fires on every playback request with zone, URL, and prayer tokens |
| **Condition** | `It is Ramadan` | True during the month of Ramadan |
| **Condition** | `It is Laylah Al-Qadr` | True on the 27th of Ramadan |
| **Action** | `Play adhan on zone` | Plays Full or Short adhan on a zone |
| **Action** | `Play Quran on zone` | Plays a surah on a zone with reciter choice |
| **Action** | `Play adhkar on zone` | Immediately plays the morning or evening adhkar playlist |
| **Action** | `Stop audio on zone` | Stops playback and cancels any pending adhkar timers |

### 📊 Dashboard Widget
- **Prayer Times widget** — add to any Homey dashboard
- Left panel: next prayer name, time, and live countdown
- Right panel: full day schedule with passed / active / upcoming states
- Location, Hijri date, and overnight handling (shows tomorrow's Fajr after Isha)
- Refreshes every 60 seconds

### 🛡️ Reliability
- Rolling 3-day schedule horizon — survives Homey restarts and sleep
- Heartbeat reconciler every 30 minutes to self-heal missing timers
- Stale-event guard — skips audio if fired significantly late (device was asleep)
- Double-fire prevention via occurrence key tracking
- DST-safe scheduling using calendar-date stepping
- Optional **Sentry** error reporting (zero overhead when not configured)

---

## Requirements

- **Homey Pro** (2023 or later) running Homey firmware ≥ 8.1.0
- A Homey-compatible smart speaker (for audio playback)
- Internet access for audio CDN and Google Places city search

---

## Installation

### From the Homey App Store
> Coming soon — submit via `homey app publish` after testing.

### Sideload (Developer)

```bash
# 1. Clone the repo
git clone https://github.com/DPANET/homey-adhan-alert.git
cd homey-adhan-alert

# 2. Install dependencies
npm install

# 3. Create env.json with your secrets (gitignored)
cp env.json.example env.json   # or create manually — see below

# 4. Deploy to Homey Pro
npx homey app run
```

**`env.json`** (never commit this file — it is in `.gitignore`):

```json
{
  "GOOGLE_MAPS_KEY": "YOUR_GOOGLE_MAPS_API_KEY",
  "SENTRY_DSN": ""
}
```

Get a Google Maps API key at [console.cloud.google.com](https://console.cloud.google.com) → APIs & Services → Enable **Places API** → Credentials → Create API Key. Restrict it to the Places API for security.

---

## Configuration

Open the app settings in the Homey app or at **homey.local** → Apps → Adhan Alert → Settings.

### Tab 1 — Prayer Times

The main overview. Shows today's six prayer times in a live grid.

- **ADJ badge** appears on any prayer that has a non-zero adjustment
- **Fine-tune section** — use `−` / `+` steppers to offset any prayer by up to ±60 minutes
- **Preview** — reloads the 5-day forecast below with your current (unsaved) adjustments
- **Save** — persists adjustments and immediately re-schedules all timers

### Tab 2 — Location

- **City search** — type any city name, select from Google Places suggestions; coordinates, city and country fill automatically
- **Use Homey GPS** — toggle to use the location Homey already knows (requires `homey:manager:geolocation` permission)
- **Manual entry** — enter latitude, longitude, city, and country directly

### Tab 3 — Calculation

| Setting | Options |
|---------|---------|
| Method | Dubai · Muslim World League · ISNA · Egyptian · Umm Al-Qura · Karachi · Kuwait · Qatar · Singapore · Moonsighting Committee · Tehran · Turkey |
| Madhab | Shafi / Maliki / Hanbali · Hanafi |
| High latitude rule | None · Angle based · Middle of night · One-seventh of night |

> Saving recalculates the full schedule immediately.

### Tab 4 — Zones & Audio

Add one zone per room. Each zone maps a **speaker** to a **content type**:

| Content type | What plays |
|--------------|-----------|
| Full adhan | Standard adhan recording |
| Short adhan | Shorter adhan recording |
| Quran recitation | The surah number you specify, with the configured reciter |
| Morning adhkar | Ayatul Kursi + Al-Ikhlas, played after Fajr |
| Evening adhkar | Al-Falaq + An-Nas, played after Asr |
| Silent (Flow only) | No audio — only fires the `audio_requested` Flow trigger |

### Tab 5 — Per-Prayer

Override volume or reciter for individual prayers. Also sets the **Global reciter** used for all Quran zones unless overridden.

### Tab 6 — Advanced

- **Night mode** — reduce volume to a quiet level between configurable hours (e.g. 22:00–06:00)
- **Morning adhkar** — enable auto-play after Fajr with an optional delay in minutes
- **Evening adhkar** — enable auto-play after Asr with an optional delay in minutes
- **App enabled** toggle — pause all scheduling without uninstalling

---

## Flow Setup — Speaker Playback

Because Homey cannot directly push arbitrary URLs to third-party speaker apps, audio is delivered via a **Flow trigger**. Set this up once per zone:

1. Create a new Flow in Homey
2. **When** → `Audio requested` (Adhan Alert trigger)
3. Add a filter on the **Zone name** token to match your zone
4. **Then** → your speaker app's *"Play URL"* or *"Play stream"* action, using the **Audio URL** token as the URL

This works with Sonos, Google Home, Amazon Echo (via Alexa skill), Chromecast, and any speaker app that accepts a URL.

---

## Flow Examples

### Announce Fajr on the bedroom speaker
```
WHEN  Prayer time — [Before/After] [0] minutes [Fajr]
AND   (no condition)
THEN  (Adhan Alert handles playback automatically via the zone config)
```

### Turn on bedroom light at Fajr only during Ramadan
```
WHEN  Prayer time — 0 minutes Before Fajr
AND   It is Ramadan
THEN  Turn on Bedroom light
```

### Lower thermostat at night prayers
```
WHEN  Prayer time — 0 minutes After Isha
THEN  Set thermostat to 19°C
```

---

## Development

```bash
# Run the standalone test harness (no Homey SDK required)
cd test
npm install
npm test
```

The test suite exercises `PrayerScheduler` with a mocked Homey environment including a mutable clock, settings store, and Flow trigger simulation. It verifies the rolling-horizon reconciler, double-fire prevention, stale-event skipping, and DST-safe scheduling.

### Optional: Sentry error reporting

Set `SENTRY_DSN` in `env.json`. Requires `npm install @sentry/node@7`. All critical error boundaries automatically forward to Sentry with structured context labels.

---

## License

MIT © [dpanet](https://github.com/DPANET)
