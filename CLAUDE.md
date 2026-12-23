# Working on this plugin with Claude

Context for Claude Code and any other coding agent working in this repository.

## What this repository is

A **SoundBase plugin**: a small service that provides devices to SoundBase over
a versioned HTTP contract. SoundBase spawns it as a child process and
supervises it. This one provides Audio-Technica networked wireless systems as
monitored devices with settings (the ChannelMonitoring and PropertyControl
modules).

```
soundbase-plugin.json   identity, products, card layouts, state keys, config fields
main.js                 shell bootstrap — never edit
adapter.js              turns any family's sessions into SoundBase state
driver/families.js      the families the adapter serves
driver/products.js      each model's catalog entry and card; `npm run build:manifest` writes them into the manifest
driver/common/          the line format (wire.js), the control connection (link.js), notifications (notify.js),
                        discovery (ssdp.js), the base unit (unit.js), settings-table helpers (settings.js),
                        staged network settings (network.js), charger rows (bays.js), ids, log
driver/uhf/             ATW-R5220, ATW-R3210N, ATW-DR3120: five-letter commands, TCP 17300
driver/iem/             ATW-T3205: four-letter commands, TCP 17300
driver/d50/             ATW-DR3240DAN/LK, ATW-DR3220LK and the ATW-CHG6/CHG7 chargers, TCP 17300
driver/sys20/           ATW-R1440, TCP 17200
driver/esw/             ESW-R4180(DAN) and the ESW-CHG4/CHG5 chargers, TCP 17200
driver/data/            band tables, frequency-group tables and equalizer value tables
driver/fake/            one simulator per family; the tests and "Simulate Devices" use them
__tests__/              the shared parts alone (common); drivers against the simulators; the adapter
                        alone (resilience); the adapter through the shell (plugin)
docs/                   the general SoundBase plugin guide set (not specific to this plugin)
scripts/                doctor, smoke, validate-manifest, build-manifest, sync-state-keys, bump-version, pack-release
```

Every unit speaks the same line format: `<token> <S|O> <serial> <unit> <cont> <params>\r`,
answered by `<token> <serial> <unit> <cont> <data | ACK | NAK nn>\r`, with changes
and meters sent as `MD n<name> …` UDP datagrams to a multicast group the unit
reports. A control connection is opened for a request and closed when quiet.

Each family folder has the same shape. `family.js` is what the adapter sees:
`{ id, name, port, models, createUnit, simulate, buildSettings, reportExtras, reportMeterExtras }`,
and `bayView` where the family has chargers. A unit extends `AtUnit`
(`driver/common/unit.js`): `start()`, `onNotify()`, `ping()`, `status`.
`status` is `{ device, channels[] }`. Settings are tables built per unit when
it opens (`driver/common/settings.js`). What a unit wants the user to know goes
in `unit.warnings`, at any time: the adapter shows the list whenever it changes.

How some things are shown:

- **Backup frequencies** (5000 Series, 3000 Series, 3000 Digital). The unit
  reports one channel per receiver channel and then one per backup frequency
  (`channelRole` says which a channel is). One card layout draws both, each
  node hidden on the other kind by `visibleWhen`. A backup channel has no
  meters; tuning it stores the receiver channel's backup frequency.
- **Chargers** are one card with a row per bay. The family's unit still reports
  one `status.channels` entry per bay; `driver/common/bays.js` turns those into
  the card's rows (`x.audio-technica.rows`, reported on channels 0 and 1) and
  files every per-bay setting under a "Bay n" section at device scope, all on
  one state key with a `path`. A bay the unit does not report has no row. The
  adapter turns `x.audio-technica.blink` over twice a second while a dot
  flashes, and stops when the charger closes or is lost.
- **Group and channel.** Where a unit keeps frequency groups, `group` and
  `groupChannel` settings tune a channel to a place in one. The groups are read
  from the unit; a place it reports as empty is refused before anything is sent.
- **Network settings** (`driver/common/network.js`): IP mode, address, mask and
  gateway are a draft on the unit object. Nothing is sent until Apply, which
  sends them in one command, restarts the unit and lets the session go. The D50
  receivers do not offer them.
- **Card cells** hold about eight characters; longer text belongs in the
  `detail` region or in settings.

**Nothing here has run against real hardware yet.** The simulators are the
only thing the tests prove the drivers against, so keep each simulator as
strict as its driver's assumptions, and change both together.

## Invariants — do not violate these without being asked

- **Never edit `main.js`.** Device logic belongs in `adapter.js` and `driver/`.
- **Never implement HTTP, routing, SSE or auth.** `@soundbase/plugin-shell` owns all of it.
- **Device ids are stable across restarts**: `net:<host>`, `sim:<model>`.
- **Meters are the unit's own bar steps.** These units report no dBm or dB; do
  not convert bar steps into either, or into percent. Bars go out as extension
  keys with the unit's scale; `meters.rf1`/`meters.af` stay unset. The one
  agreed exception: a battery reported in steps 0–4 is drawn as quarters of the
  battery icon. `battery` (the core key) carries a percentage only where the
  unit reports one.
- **Capabilities are what the model does**: `name` and `frequency` only where
  the channel's name or frequency can be changed, `battery` only with a real
  percentage. `__tests__/resilience.test.js` holds every model to this.
- **Only show what the unit reports and the wire format defines.** A field
  whose meaning is not known stays unparsed.
- **Clamp, do not reject**, where the hardware has a range. Reject with a clear
  message what is not a value at all.
- **Every product the adapter announces is declared in the manifest**, every
  card row binds a key that model reports, and every `x.audio-technica.*` key
  is declared with one scope. `npm run build:manifest` then `npm run state-keys`
  rewrite both; `npm test` checks them.
- **A unit must never throw from a socket handler or leave a promise unhandled.**
- **One request at a time per control connection**, and the connection is closed
  when quiet (`driver/common/link.js`). A refusal (NAK) is an answer; only no
  answer, or no connection, means the unit is gone.
- **Labels are Title Case.**
- **No tick labels on card meters.** Look at a changed card layout in SoundBase
  before releasing it.
- **No model or tool names in commits, and nothing in this repository about how
  a protocol was learned.** Describe what the wire format is, not where it came from.

## Verifying a change

```sh
npm run doctor    # is the plugin well-formed at all?
npm test          # state-key check, drivers, adapter, adapter through the real shell
npm run manifest  # the manifest the host will refuse or accept
npm run smoke     # boots as a child process and handshakes
```

## Adding a family or model

1. A folder under `driver/` with `family.js`, and a simulator under `driver/fake/`.
2. Add it to `driver/families.js` and its models to `driver/products.js`.
3. `npm run build:manifest && npm run state-keys`.
4. Tests: the driver against its simulator; `__tests__/resilience.test.js` and
   `__tests__/plugin.test.js` cover every model in the manifest by themselves
   (card binds, cell widths, capabilities, wrong kinds of value, Title Case).
