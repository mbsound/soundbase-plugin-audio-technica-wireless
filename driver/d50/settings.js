// The settings the D50 Series units offer: one table per receiver, one per charger.

import { readFileSync } from 'node:fs';
import { X } from '../common/ids.js';
import { table, enumOf, indexOf, scaled, bad, refuse, num } from '../common/settings.js';
import { networkSettings } from '../common/network.js';
import { EQ_BANDS, NAME_WIDTH, NAME_CHARS } from './unit.js';
import { DOCK_ADAPTER, txHas } from './charger.js';

// the equalizer's frequency and Q steps are the ones the System 20 PRO receiver uses
const EQ = JSON.parse(readFileSync(new URL('../data/sys20-eq.json', import.meta.url), 'utf8'));
const OFF_ON = ['Off', 'On'];
const RF_MODES = ['Standard', 'HD'];
const DIVERSITY = ['Normal', 'Robust'];
const ACCESS = ['Free', 'User Group'];
const DIAL = ['Default', 'Invert'];
const AF_METER = ['Pre', 'Post (Analog)', 'Post (Digital)'];
const DISCRETE_MIX = ['Discrete', 'Mix'];
const DANTE_OUT = ['Mix', 'Ch4 Sub Out'];
const SIDETRACK = ['Disable', 'Enable'];
const LINE_MIC = ['Line', 'Mic'];
const ENCRYPTION = ['Off', 'AES256', 'PIN'];
// a channel's LED colour is 1–7 in this order; a transmitter's colours are 0–7
const LED_COLOURS = ['Red', 'Green', 'Blue', 'Cyan', 'Pink', 'Yellow', 'White'];
const TX_COLOURS = [...LED_COLOURS, 'Off'];
const RF_POWER = ['Off', '1 mW', '10 mW', '20 mW'];
const RATIOS = ['1.4:1', '2:1', '4:1', '6:1', '10:1', '∞:1'];
const ATTACKS = ['0 ms', '0.25 ms', '0.5 ms', '1 ms', '2 ms', '4 ms', '8 ms', '16 ms', '32 ms', '100 ms'];
const RELEASES = ['50 ms', '100 ms', '200 ms', '400 ms', '800 ms', '1000 ms', '2000 ms'];
const BAND_TYPES = ['Filter', 'Shelf', 'PEQ'];
const Q_LABELS = EQ.q.map(String);
const TX_INPUT = ['Mic', 'Inst'];
const TX_SENSITIVITY = ['0 dB', '+10 dB'];
const MUTE_DEFAULT = ['Unmute', 'Mute'];
// the mute control's choices depend on the transmitter's shape
const MUTE_MODES_BUTTON = ['Mute', 'Mute On Lock', 'RF Off', 'Sidetrack', 'Disable'];
const MUTE_MODES_TOUCH = ['Toggle', 'Touch To Talk', 'Touch To Mute', 'Disable'];
const MUTE_MODES = [...new Set([...MUTE_MODES_BUTTON, ...MUTE_MODES_TOUCH])];

const label = (list, v) => (v == null ? '' : list[v] ?? '');
const nearest = (list, value) => list.reduce((best, x, i) => (Math.abs(x - value) < Math.abs(list[best] - value) ? i : best), 0);
const muteModes = (c) => (c.txModel === 'ATW-DT3207' ? MUTE_MODES_TOUCH : MUTE_MODES_BUTTON);
/** HHMM as h:mm; `blank` is the value the unit sends while it has no figure. */
const hoursMinutes = (text, blank) => (!/^\d{4}$/.test(text ?? '') || text === blank ? '' : `${Number(text.slice(0, 2))}:${text.slice(2)}`);
const onOff = (v, what) => indexOf(OFF_ON, v, what);
const two = (n) => String(n).padStart(2, '0');
/** A band's name with the range it tunes: "DF2 (470.125–607.875 MHz)". */
const bandText = (name, limits) => (name && limits ? `${name} (${(limits.min / 1000).toFixed(3)}–${(limits.max / 1000).toFixed(3)} MHz)` : name ?? '');

function checkedName(v) {
  if (typeof v !== 'string') throw bad('the name is text');
  if (!NAME_CHARS.test(v) || v.length > NAME_WIDTH) throw bad(`the name is up to ${NAME_WIDTH} of: A-Z a-z 0-9 space _ + - . # &`);
  return v;
}

function common(t) {
  const info = (id, text, group, read) => t.dev(id, text, group, { type: 'string' }, X(id), read);
  t.dev('deviceName', 'Name', undefined, { type: 'string', maxLength: NAME_WIDTH }, 'deviceName', (d) => d.name ?? '', async (u, v) => u.setName(checkedName(v)));
  t.dev('deviceId', 'Device ID', 'system', { type: 'number', min: 0, max: 999, step: 1 }, X('deviceId'), (d) => d.mydeviceid ?? 0, async (u, v) => u.setDevice('mydeviceid', scaled(v, { min: 0, max: 999 }, 'the device ID')));
  info('notificationGroup', 'Notification Address', 'network', (d) => (d.noticeAddress ? `${d.noticeAddress}:${d.noticePort}` : ''));
  info('firmware', 'Firmware', 'system', (d) => d.firmware ?? '');
  t.dev('identify', 'Identify', undefined, { type: 'boolean' }, X('identify'), () => false, async (u, v) => {
    if (typeof v !== 'boolean') throw bad('identify takes true or false');
    return v ? u.identify() : u.status;
  }, { role: 'identify' });
  return info;
}

// ---------------------------------------------------------------------------
// Receivers
// ---------------------------------------------------------------------------

function receiverSettings(unit) {
  const t = table();
  const { dev, chan } = t;
  const info = common(t);
  const n = unit.channelCount;
  const devEnum = (id, text, group, options, item) => dev(id, text, group, enumOf(options), X(id), (d) => label(options, d[item]), async (u, v) => u.setDevice(item, indexOf(options, v, text)));

  // the band's name alone stays on its own key for the card
  dev('band', 'Band', 'rf', { type: 'string' }, X('bandRange'), (d) => bandText(d.band, d.bandLimits));
  info('modCode', 'Mod Code', 'system', (d) => d.modCode ?? '');
  info('serialNumber', 'Serial Number', 'system', (d) => d.serial ?? '');
  devEnum('diversity', 'RX Diversity', 'rf', DIVERSITY, 'diversity');
  devEnum('antennaPower', 'Antenna Power', 'rf', OFF_ON, 'antpower');
  devEnum('freqAccess', 'Access', 'rf', ACCESS, 'freqaccess');
  devEnum('autoLock', 'Auto Lock', 'receiver', OFF_ON, 'autolock');
  devEnum('dial', 'Control Dial', 'receiver', DIAL, 'controldial');
  devEnum('afMeter', 'AF Meter', 'audio', AF_METER, 'afmeter');
  devEnum('xlrOutput', `XLR Ch ${n} Output`, 'mix', DISCRETE_MIX, 'xlrchmixout');
  if (unit.model.dante) {
    devEnum('danteOutput', 'Dante Ch 8 Output', 'mix', DANTE_OUT, 'dantechmixout');
    info('danteDeviceName', 'Dante Device Name', 'network', (d) => d.danteDeviceName ?? '');
  }
  dev('limiter', 'Mix Limiter', 'mix', { type: 'number', min: -60, max: 0, step: 1, unit: 'dB' }, X('limiter'), (d) => (d.mixlimiter == null ? 0 : d.mixlimiter - 60), async (u, v) => u.setDevice('mixlimiter', scaled(v, { offset: 60, min: 0, max: 60 }, 'the mix limiter')));
  devEnum('sidetrack', 'Sidetrack', 'mix', SIDETRACK, 'sidetracksetting');

  // --- channel: RF -----------------------------------------------------------
  chan('channelName', 'Name', undefined, { type: 'string', maxLength: NAME_WIDTH }, 'channelName', (c) => c.name ?? '', async (u, v, ch) => u.setChannelName(ch, checkedName(v)));
  const b = unit.band;
  const mhz = b ? { type: 'number', min: b.min / 1000, max: b.max / 1000, step: b.step / 1000, unit: 'MHz' } : { type: 'number', unit: 'MHz' };
  // A place in one of the receiver's frequency groups, where it reported them. Choosing a
  // group goes to the group's first channel that has a frequency.
  if (b && unit.plan.some(Boolean)) {
    const slots = Math.max(...unit.plan.filter(Boolean).map((g) => g.khz.length));
    const places = Array.from({ length: slots }, (_, i) => two(i + 1));
    chan('group', 'Group', 'rf', enumOf([...b.groups]), X('group'), (c) => (c.group ? b.groups[c.group - 1] ?? '' : ''), async (u, v, ch) => u.setGroupChannel(ch, indexOf(b.groups, v, 'the group', 1), null));
    chan('channelNumber', 'Channel', 'rf', enumOf(places), X('channelNumber'), (c) => (c.group && c.groupChannel ? two(c.groupChannel) : ''), async (u, v, ch) => {
      const place = indexOf(places, v, 'the channel', 1);
      const group = u.ch[ch - 1].group;
      if (!group) throw refuse('choose a Group first: this frequency is not from a group');
      return u.setGroupChannel(ch, group, place);
    });
  }
  chan('frequency', 'Frequency', 'rf', mhz, 'frequency', (c) => (c.freqKHz ? c.freqKHz / 1000 : 0), async (u, v, ch) => {
    const limits = u.band;
    if (!limits) throw refuse(`the limits of this receiver's band (${u.dev.band || 'not reported'}) are not known, so its frequency cannot be set from here`);
    const f = num(v);
    if (!Number.isFinite(f)) throw bad('the frequency is a number in MHz');
    // onto the band's grid, inside the band
    const steps = Math.round((Math.round(f * 1000) - limits.min) / limits.step);
    const khz = Math.min(limits.max, Math.max(limits.min, limits.min + steps * limits.step));
    return u.setFrequency(ch, khz);
  });
  chan('groupChannel', 'Group / Channel', 'rf', { type: 'string' }, X('groupChannel'), (c, st) => {
    if (!c.group || !c.groupChannel) return '';
    const name = st.device.bandLimits?.groups[c.group - 1] ?? two(c.group);
    return `${name} / ${two(c.groupChannel)}`;
  });
  chan('backupFrequency', 'Backup Frequency', 'rf', { type: 'string' }, X('backupFrequency'), (c) => (c.backupKHz ? `${(c.backupKHz / 1000).toFixed(3)} MHz` : ''));
  chan('channelRfMode', 'RF Mode', 'rf', enumOf(RF_MODES), X('channelRfMode'), (c) => label(RF_MODES, c.chrfmode), async (u, v, ch) => u.setChannel('chrfmode', ch, indexOf(RF_MODES, v, 'the RF mode')));
  chan('encryption', 'Encryption', 'rf', { type: 'string' }, X('encryption'), (c) => label(ENCRYPTION, c.security));
  chan('ledColor', 'LED Color', 'receiver', enumOf(LED_COLOURS), X('ledColor'), (c) => (c.chled == null ? '' : LED_COLOURS[c.chled - 1] ?? ''), async (u, v, ch) => u.setChannel('chled', ch, indexOf(LED_COLOURS, v, 'the LED color', 1)));

  // --- channel: audio --------------------------------------------------------
  const level = (id, text, item) => chan(id, text, 'audio', { type: 'number', min: -20, max: 20, step: 1, unit: 'dB' }, X(id), (c) => (c[item] == null ? 0 : c[item] - 60), async (u, v, ch) => u.setChannel(item, ch, scaled(v, { offset: 60, min: 40, max: 80 }, text)));
  chan('channelMute', 'Mute', 'audio', enumOf(OFF_ON), X('channelMute'), (c) => label(OFF_ON, c.inputchmute), async (u, v, ch) => u.setChannel('inputchmute', ch, onOff(v, 'mute')));
  level('analogLevel', 'Analog Level', 'analoglevel');
  chan('outputType', 'Analog Line / Mic', 'audio', enumOf(LINE_MIC), X('outputType'), (c) => label(LINE_MIC, c.analoginputlinemic), async (u, v, ch) => u.setChannel('analoginputlinemic', ch, indexOf(LINE_MIC, v, 'line or mic')));
  level('digitalLevel', 'Digital Level', 'digitallevel');
  chan('inMix', 'In Mix', 'mix', enumOf(OFF_ON), X('inMix'), (c) => label(OFF_ON, c.chmixout), async (u, v, ch) => u.setChannel('chmixout', ch, onOff(v, 'in mix')));
  chan('mixLevel', 'Mix Level', 'mix', { type: 'number', min: -30, max: 10, step: 1, unit: 'dB' }, X('mixLevel'), (c) => (c.chmixlevel == null ? 0 : c.chmixlevel - 60), async (u, v, ch) => u.setChannel('chmixlevel', ch, scaled(v, { offset: 60, min: 30, max: 70 }, 'the mix level')));

  // --- channel: equalizer ----------------------------------------------------
  chan('eqEnable', 'EQ', 'eq', enumOf(OFF_ON), X('eqEnable'), (c) => label(OFF_ON, c.eqenable), async (u, v, ch) => u.setChannel('eqenable', ch, onOff(v, 'the EQ')));
  for (let band = 1; band <= EQ_BANDS; band++) {
    const of = (c) => c.bands?.[band - 1] ?? {};
    const name = `Band ${band}`;
    chan(`eq${band}On`, name, 'eq', enumOf(OFF_ON), X(`eq${band}On`), (c) => label(OFF_ON, of(c).eqband), async (u, v, ch) => u.setBand('eqband', ch, band, onOff(v, name)));
    // only the outer bands change shape
    if (band === 1 || band === EQ_BANDS) chan(`eq${band}Type`, `${name} Type`, 'eq', enumOf(BAND_TYPES), X(`eq${band}Type`), (c) => label(BAND_TYPES, of(c).eqbandtype), async (u, v, ch) => u.setBand('eqbandtype', ch, band, indexOf(BAND_TYPES, v, `${name} type`)));
    chan(`eq${band}Freq`, `${name} Frequency`, 'eq', { type: 'number', min: EQ.freq[0], max: EQ.freq.at(-1), step: 0.1, unit: 'Hz' }, X(`eq${band}Freq`), (c) => (of(c).eqbandfreq == null ? 0 : EQ.freq[of(c).eqbandfreq]), async (u, v, ch) => {
      const hz = num(v);
      if (!Number.isFinite(hz)) throw bad('the frequency is a number in Hz');
      return u.setBand('eqbandfreq', ch, band, nearest(EQ.freq, hz));
    });
    chan(`eq${band}Gain`, `${name} Gain`, 'eq', { type: 'number', min: -18, max: 18, step: 0.5, unit: 'dB' }, X(`eq${band}Gain`), (c) => (of(c).eqbandgain == null ? 0 : (of(c).eqbandgain - 36) / 2), async (u, v, ch) => u.setBand('eqbandgain', ch, band, scaled(v, { offset: 36, step: 0.5, min: 0, max: 72 }, `${name} gain`)));
    chan(`eq${band}Q`, `${name} Q`, 'eq', enumOf(Q_LABELS), X(`eq${band}Q`), (c) => label(Q_LABELS, of(c).eqbandq), async (u, v, ch) => u.setBand('eqbandq', ch, band, indexOf(Q_LABELS, String(v), `${name} Q`)));
  }

  // --- channel: compressor ---------------------------------------------------
  const compEnum = (id, text, options, item) => chan(id, text, 'compressor', enumOf(options), X(id), (c) => label(options, c[item]), async (u, v, ch) => u.setChannel(item, ch, indexOf(options, v, text)));
  compEnum('compEnable', 'Compressor', OFF_ON, 'compenable');
  chan('compThreshold', 'Threshold', 'compressor', { type: 'number', min: -60, max: 0, step: 1, unit: 'dB' }, X('compThreshold'), (c) => (c.compthreshold == null ? 0 : c.compthreshold - 60), async (u, v, ch) => u.setChannel('compthreshold', ch, scaled(v, { offset: 60, min: 0, max: 60 }, 'the threshold')));
  compEnum('compRatio', 'Ratio', RATIOS, 'compratio');
  compEnum('compAttack', 'Attack', ATTACKS, 'compattack');
  compEnum('compRelease', 'Release', RELEASES, 'comprelease');
  chan('compGain', 'Make-Up Gain', 'compressor', { type: 'number', min: -10, max: 10, step: 1, unit: 'dB' }, X('compGain'), (c) => (c.compgain == null ? 0 : c.compgain - 10), async (u, v, ch) => u.setChannel('compgain', ch, scaled(v, { offset: 10, min: 0, max: 20 }, 'the make-up gain')));

  // --- channel: the linked transmitter (it reports; it cannot be set from here) ---
  const tx = (id, text, value, read) => chan(id, text, 'transmitter', value, X(id), (c) => (c.linked ? read(c) : value.type === 'number' ? 0 : ''));
  const text = { type: 'string' };
  chan('txLink', 'Link', 'transmitter', text, X('txLink'), (c) => (c.linked ? 'Linked' : 'Not Linked'));
  tx('txModel', 'Model', text, (c) => c.txModel ?? '');
  tx('txDeviceId', 'Transmitter ID', { type: 'number', min: 0, max: 999, step: 1 }, (c) => c.txdeviceid ?? 0);
  tx('txGain', 'Gain', { type: 'number', min: -10, max: 20, step: 2, unit: 'dB' }, (c) => (c.txmicgain == null ? 0 : c.txmicgain - 60));
  tx('txHpf', 'High-Pass Filter', enumOf(OFF_ON), (c) => label(OFF_ON, c.txhpf));
  tx('txRfPower', 'RF Power', enumOf(RF_POWER), (c) => label(RF_POWER, c.txRfPower));
  tx('txMuted', 'Transmitter Mute', text, (c) => (c.txMuted == null ? '' : c.txMuted ? 'Muted' : 'Unmuted'));
  tx('txLedColor', 'Transmitter LED', text, (c) => label(TX_COLOURS, c.txledcolor));
  tx('batteryLife', 'Battery Life', text, (c) => (c.usbCharging ? '' : hoursMinutes(c.batteryLife, '9999')));
  return t.list;
}

/** A receiver channel is muted at its input, or at the output its AF meter follows. */
const receiverMuted = (c, d) => c.inputchmute === 1 || (d.afmeter === 1 && c.outputanalogchmute === 1) || (d.afmeter === 2 && c.outputdigitalchmute === 1);

// ---------------------------------------------------------------------------
// Chargers
// ---------------------------------------------------------------------------

function portStatus(c) {
  if (!c.present) return 'Not Fitted';
  if (!c.occupied) return 'Empty';
  if (c.error) return `Error ${c.error.toString(16).toUpperCase().padStart(4, '0')}`;
  return c.battery == null ? 'Docked' : `${c.battery}%`;
}

function chargerSettings(unit) {
  const t = table();
  const { dev, chan } = t;
  const info = common(t);
  // the LED switch is stored the other way round: 1 is off
  dev('chargerLeds', 'LEDs', 'charger', enumOf(OFF_ON), X('chargerLeds'), (d) => (d.ledoff == null ? '' : OFF_ON[1 - d.ledoff]), async (u, v) => u.setDevice('ledoff', 1 - onOff(v, 'the LEDs')));
  if (unit.model.id === 'chg6') dev('chargerSound', 'Sound', 'charger', enumOf(OFF_ON), X('chargerSound'), (d) => label(OFF_ON, d.chgalert), async (u, v) => u.setDevice('chgalert', onOff(v, 'the sound')));
  dev('chainedUnits', 'Units Joined', 'charger', { type: 'number', min: 1, max: unit.model.maxUnits, step: 1 }, X('chainedUnits'), (d) => d.units ?? 1);
  info('serialNumber', 'Serial Number', 'system', (d) => (d.serials ?? []).slice(0, d.units ?? 1).filter(Boolean).join(', '));
  networkSettings(dev);
  info('macAddress', 'MAC Address', 'network', (d) => d.ip?.mac ?? '');

  // a write needs a transmitter in the port that has the item
  const docked = (u, ch, item) => {
    const port = u.ports[ch - 1];
    if (ch > u.dev.ports) throw bad('this port is not fitted');
    if (!port.occupied) throw bad('no transmitter is in this port');
    if (port.txModel === DOCK_ADAPTER || (item && !txHas(port.txModel, item))) throw bad(`the ${port.txModel} does not have this setting`);
    return port;
  };
  const isTx = (c) => c.occupied && c.txModel !== DOCK_ADAPTER;
  const text = { type: 'string' };
  const number = (unitName, min, max) => ({ type: 'number', min, max, step: 1, ...(unitName ? { unit: unitName } : {}) });
  const fact = (id, label_, value, read) => chan(id, label_, 'charger', value, X(id), (c) => (c.occupied ? read(c) : value.type === 'number' ? 0 : ''));
  const txEnum = (id, label_, options, item, optionsOf = () => options) => chan(id, label_, 'transmitter', enumOf(options), X(id), (c) => (isTx(c) ? label(optionsOf(c), c[item]) : ''), async (u, v, ch) => u.setTx(item, ch, indexOf(optionsOf(docked(u, ch, item)), v, label_)));

  chan('channelName', 'Name', undefined, { type: 'string', maxLength: NAME_WIDTH }, 'channelName', (c) => (isTx(c) ? c.txName ?? '' : ''), async (u, v, ch) => {
    docked(u, ch);
    return u.setTxName(ch, checkedName(v));
  });
  chan('frequency', 'Frequency', 'transmitter', { type: 'number', unit: 'MHz' }, 'frequency', (c) => (isTx(c) && c.txFreqKHz ? c.txFreqKHz / 1000 : 0));
  chan('portStatus', 'Port', 'charger', text, X('portStatus'), portStatus);
  fact('chargePercent', 'Charge', number('%', 0, 100), (c) => c.battery ?? 0);
  fact('timeToFull', 'Time To Full', text, (c) => hoursMinutes(c.timeToFull, '9959'));
  fact('batteryCycles', 'Charge Cycles', number('', 0, 9999), (c) => c.cycles ?? 0);
  fact('batteryHealth', 'Battery Health', number('%', 0, 100), (c) => c.health ?? 0);
  fact('batteryTemperature', 'Battery Temperature', number('°C', -40, 99), (c) => c.temperature ?? 0);
  fact('chargeError', 'Charge Error', text, (c) => (c.error ? c.error.toString(16).toUpperCase().padStart(4, '0') : ''));

  chan('txModel', 'Model', 'transmitter', text, X('txModel'), (c) => c.txModel ?? '');
  chan('txSerial', 'Serial Number', 'transmitter', text, X('txSerial'), (c) => c.txSerial ?? '');
  chan('txDeviceId', 'Transmitter ID', 'transmitter', number('', 0, 999), X('txDeviceId'), (c) => (isTx(c) ? c.txdeviceid ?? 0 : 0), async (u, v, ch) => {
    docked(u, ch);
    return u.setTx('txdeviceid', ch, scaled(v, { min: 0, max: 999 }, 'the transmitter ID'));
  });
  chan('txGain', 'Gain', 'transmitter', { type: 'number', min: -10, max: 20, step: 2, unit: 'dB' }, X('txGain'), (c) => (isTx(c) && c.txmicgain != null ? c.txmicgain - 60 : 0), async (u, v, ch) => {
    docked(u, ch);
    return u.setTx('txmicgain', ch, 2 * scaled(v, { offset: 30, step: 2, min: 25, max: 40 }, 'the gain'));
  });
  txEnum('txSensitivity', 'Sensitivity', TX_SENSITIVITY, 'txsensitivity');
  txEnum('txInput', 'Input', TX_INPUT, 'txmicinst');
  txEnum('txHpf', 'High-Pass Filter', OFF_ON, 'txhpf');
  txEnum('txRfMode', 'RF Mode', RF_MODES, 'txrfmode');
  chan('txRfPower', 'RF Power', 'transmitter', enumOf(RF_POWER), X('txRfPower'), (c) => (isTx(c) ? label(RF_POWER, c.txRfPower) : ''), async (u, v, ch) => {
    const port = docked(u, ch);
    const power = indexOf(RF_POWER, v, 'the RF power');
    if (port.txrfmode === 1 && power > 1) throw bad('in HD mode the RF power is Off or 1 mW');
    if (port.txBand === 'HH1' && power > 2) throw bad('this band has no 20 mW setting');
    return u.setTxRfPower(ch, power);
  });
  txEnum('txAutoLock', 'Auto Lock', OFF_ON, 'txautolock');
  txEnum('txFreqAccess', 'Access', ACCESS, 'txfreqaccess');
  txEnum('txMuteMode', 'Mute Control', MUTE_MODES, 'txmutemode', muteModes);
  txEnum('txMuteDefault', 'Default Mute', MUTE_DEFAULT, 'txmutedefault');
  txEnum('txUnmuteColor', 'Unmuted Color', TX_COLOURS, 'txunmutecolor');
  txEnum('txMuteColor', 'Muted Color', TX_COLOURS, 'txmutecolor');
  chan('txIdentify', 'Identify Transmitter', 'transmitter', { type: 'boolean' }, X('txIdentify'), () => false, async (u, v, ch) => {
    if (typeof v !== 'boolean') throw bad('identify takes true or false');
    if (!v) return u.status;
    docked(u, ch);
    return u.identifyTransmitter(ch);
  });
  return t.list;
}

export const buildSettings = (unit) => (unit.model.charger ? chargerSettings(unit) : receiverSettings(unit));

const per = (status, fn) => ({ channels: Object.fromEntries(status.channels.map((c, i) => [i + 1, fn(c)])) });

/** The receiver card's meters, on the receiver's own scales (bars, not dB). */
export function reportMeterExtras(onState, status) {
  if (status.device.kind !== 'receiver') return;
  onState(X('rfBar'), per(status, (c) => c.bars.rfA));
  onState(X('rfBarB'), per(status, (c) => c.bars.rfB));
  onState(X('afBar'), per(status, (c) => c.bars.af));
  // a quality of 6 is not a sixth step: it marks interference
  onState(X('qualityBar'), per(status, (c) => Math.min(c.bars.quality, 5)));
  onState(X('interferenceLamp'), per(status, (c) => (c.bars.quality === 6 ? 1 : 0)));
  onState(X('mixAfBar'), status.device.mixAf ?? 0);
}

/** Extension state the cards show, beyond the settings. */
export function reportExtras(onState, status) {
  const d = status.device;
  if (d.kind === 'receiver') {
    reportMeterExtras(onState, status);
    onState(X('band'), d.band ?? '');
    // link quality 0–5; 6 marks interference
    onState(X('qualityText'), per(status, (c) => (!c.linked ? '' : c.bars.quality === 6 ? 'Interference' : `${Math.min(c.bars.quality, 5)} of 5`)));
    onState(X('batteryText'), per(status, (c) => (!c.linked ? '' : c.usbCharging ? 'Charging' : c.battery == null ? '' : c.battery === 0 ? 'Low' : `${c.battery}%`)));
    onState(X('chargingLamp'), per(status, (c) => (c.linked && c.usbCharging ? 1 : 0)));
    // short forms for the card's cells, which hold about eight characters
    onState(X('txModelCell'), per(status, (c) => (c.linked ? String(c.txModel ?? '').replace(/^ATW-/, '') || 'TX On' : 'No TX')));
    onState(X('batteryLifeCell'), per(status, (c) => {
      const life = c.linked && !c.usbCharging ? hoursMinutes(c.batteryLife, '9999') : '';
      return c.linked && c.usbCharging ? 'Charging' : life ? `B: ${life}` : '';
    }));
    onState(X('txSummary'), per(status, (c) => (c.linked ? [c.txModel, c.txdeviceid == null ? '' : `ID ${c.txdeviceid}`].filter(Boolean).join(' · ') : 'No Transmitter')));
    onState(X('muteLamp'), per(status, (c) => (receiverMuted(c, d) || (c.linked && c.txMuted) ? 1 : 0)));
    onState(X('statusLed'), per(status, (c) => (c.statusLed == null ? '' : LED_COLOURS[c.statusLed - 1] ?? '')));
    return;
  }
  onState(X('txSummary'), per(status, (c) => (!c.present ? '' : c.occupied ? [c.txModel, c.txModel === DOCK_ADAPTER ? '' : c.txName].filter(Boolean).join(' · ') : 'Empty')));
  onState(X('occupiedLamp'), per(status, (c) => (c.occupied ? 1 : 0)));
  onState(X('errorLamp'), per(status, (c) => (c.occupied && c.error ? 1 : 0)));
}
