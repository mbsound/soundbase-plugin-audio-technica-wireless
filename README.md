# Audio-Technica Wireless

A SoundBase plugin for Audio-Technica networked wireless systems.

Monitoring and control in [SoundBase](https://soundbase.app) for:

| Series | Products | Channels | Control port |
|---|---|---|---|
| 5000 Series | ATW-R5220 | 2, and a backup frequency channel for each | TCP 17300 |
| 3000 Series | ATW-R3210N | 1, and its backup frequency channel | TCP 17300 |
| 3000 Digital | ATW-DR3120 | 2, and a backup frequency channel for each | TCP 17300 |
| 3000 Series In-Ear Monitor | ATW-T3205 | 1 | TCP 17300 |
| D50 Series | ATW-DR3240DAN, ATW-DR3240LK | 4 | TCP 17300 |
| D50 Series | ATW-DR3220LK | 2 | TCP 17300 |
| D50 Series chargers | ATW-CHG6, ATW-CHG7 | one card, a row per bay | TCP 17300 |
| System 20 PRO | ATW-R1440 | 4 | TCP 17200 |
| Engineered Sound Wireless | ESW-R4180, ESW-R4180DAN | 8 | TCP 17200 |
| Engineered Sound Wireless chargers | ESW-CHG4, ESW-CHG5 | one card, a row per bay | TCP 17200 |

Units are found on the network by SSDP, or added by IP address. Transmitters
are not network devices: they show on the channel of the receiver they are
linked to, or in the bay of the charger they sit in.

> **Status: untested on hardware.** Every model works against its simulator;
> **none has been tried on a real unit**, so nothing here is known to work on
> one. Reports from anyone with one of these units are very welcome (see
> *Reporting a problem*).

## Meters

These units report RF, audio and link quality as **bar steps**, not in dBm,
dB or percent, and the plugin does not convert them: the cards draw each meter
on the unit's own scale (for example 0–13 RF bars on an ATW-R5220, 0–7 on an
ATW-R1440, 0–5 quality bars on a D50 receiver). Transmitter batteries are a
percentage where the unit reports one (D50, Engineered Sound Wireless); the
other receivers report a battery in steps, drawn as quarters of the battery
icon.

Meters and changes made elsewhere arrive as notifications, which each unit
sends to a multicast group and port of its own (shown in its Network
settings). A unit sends meters only while its **Level Notification** setting
is on. Where the unit lets that be changed over its control port the plugin
offers the switch; on the D50 receivers it is in the receiver's own network
settings. The plugin warns when it is off, or when notifications do not reach
this computer.

## What it shows and changes

**ATW-R5220, ATW-R3210N, ATW-DR3120** — per channel: RF bars for both
antennas, audio, the antenna in use, mute, group and channel, and the
transmitter's gain, RF power, lock, high-pass filter and battery. Changes
name, frequency, group and channel, squelch, output level, AF meter source
and remote mute; for the unit, antenna power, panel lock, display brightness
and the notification switches (those two take effect when the unit next
restarts).

*Backup frequency.* After its own channels the receiver shows one more channel
for each channel's backup frequency: channels 3 and 4 on a two-channel
receiver, channel 2 on the ATW-R3210N. A backup channel has no meters; its
card reads BACKUP FREQUENCY, says which channel it stands behind and whether
the backup is switched on. Tuning it (by frequency, by group and channel, or
by linking it to a frequency in the coordination workspace) stores that
frequency as the channel's backup; the **Backup Frequency** switch turns it on
and off. Where the unit's band has no backup frequency the backup channel
says so and takes no frequency.

**ATW-T3205** — audio input meters, RF output state and power, group and
channel. Changes name, frequency, group and channel, the **RF Output** switch,
RF power, RF mode, input sensitivity, brightness, dial direction, auto lock,
the notification switches, and the values the transmitter hands to a receiver
pack at its next sync.

**ATW-DR3240DAN / DR3240LK / DR3220LK** — per channel: RF bars A and B, audio,
link quality, mute, group and channel, and the linked transmitter's model, ID,
battery percent and remaining time, gain, high-pass filter and RF power.
Changes name, frequency, group and channel, RF mode, levels, output type, mix,
equalizer and compressor, LED colour and channel mute; for the unit, name, ID,
diversity, antenna power, limiter, auto lock and more.

**ATW-R1440** — per channel: RF and audio bars, the linked transmitter's
model, ID, battery and mute. Changes volume, output level, high-pass filter,
mix, the four-band equalizer and the compressor with their presets, and the
transmitter's gain, input, mute switch, LED, battery type and power-off timer.

**ESW-R4180 / ESW-R4180DAN** — per channel: RF and audio bars, mute, the linked
transmitter's model, name and battery. Changes channel name, volume, high-pass
filter, AF meter point, RF mode and power, and the transmitter's gains.

**Chargers (ATW-CHG6 / ATW-CHG7, ESW-CHG4 / ESW-CHG5)** — one card per
charger, with a row for each bay the charger reports (up to eight where
chargers are chained; a bay that is not there has no row). A row is a dot, the
charge, and the hours and minutes to full. The dot follows the charge: red
under 50%, flashing red from 50%, flashing green from 90%, green when full,
yellow for a charging error, unlit for an empty bay. The charger's settings
have a section per bay with what is docked there — charge, time to full,
battery health, cycles, temperature and errors — and the docked transmitter's
own settings (name, gain, mute behaviour, colours and, by model, ID, RF mode
and power, polar pattern or battery alert).

**Group and channel.** Where a unit keeps frequency groups, **Group** and
**Channel** tune a channel to a place in one. The lists are the unit's own:
groups and their frequencies are read from it, and a place that holds no
frequency is refused. Both read empty while a channel is tuned to a frequency
that is not in a group.

**Network settings.** IP Mode, IP Address, Subnet Mask and Gateway are staged:
choosing one sends nothing. **Staged Network Changes** lists what is waiting,
and **Apply Network Settings** sends them together and restarts the unit,
which is when it takes them into use (switching Apply off instead drops what
was staged). A unit whose address changes has to be removed and added again
at the new address. This is offered on every model except the D50 receivers.

Identify flashes a unit, and where the unit can, a transmitter.

### Not in this version

- The **ATW-CHG3N** charger.
- The **ESW-R4180LK**, which is reached through an ATDM mixer rather than
  directly.
- **RF scanning**.
- **Firmware update**, and factory reset.
- **Network settings of the D50 receivers** (ATW-DR3240DAN, ATW-DR3240LK,
  ATW-DR3220LK), their Dante addresses and their Level Notification switch:
  these are changed on the receiver.
- Pairing and link configuration on System 20 PRO and Engineered Sound
  Wireless.

## Installing

From a release zip: unzip it into SoundBase Desktop's `plugins` folder and
restart SoundBase, or install it from the Lab.

From source:

```sh
npm ci
npm test
npm run pack:release   # dist/audio-technica-<version>.zip
```

## Settings

- **Find Devices Automatically** — search the network each time the device
  picker is open.
- **Simulate Devices** — adds one simulated unit of every model, for trying the
  plugin with no hardware.

## Reporting a problem

Open an issue with the model, its firmware version, what you did and what
happened, and the plugin log
(`~/Library/Application Support/SoundBase Desktop/pluginLogs/audio-technica.log`).

## License

MIT
