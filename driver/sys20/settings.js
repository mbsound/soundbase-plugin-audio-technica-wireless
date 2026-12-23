// The settings an ATW-R1440 offers, one table per unit.

import { readFileSync } from 'node:fs';
import { X } from '../common/ids.js';
import { table, enumOf, indexOf, scaled, bad, refuse, num } from '../common/settings.js';
import { networkSettings } from '../common/network.js';
import { BANDS, NAME_WIDTH } from './unit.js';

const EQ = JSON.parse(readFileSync(new URL('../data/sys20-eq.json', import.meta.url), 'utf8'));
const OFF_ON = ['Off', 'On'];
const RF_MODES = ['Standard', 'HD'];
const OUTPUT_MIX = ['Discrete', 'Mix'];
const LINE_MIC = ['Line', 'Mic'];
const PRE_POST = ['Pre', 'Post'];
const DIAL = ['Default', 'Invert'];
const RATIOS = ['1.4:1', '2:1', '4:1', '6:1', '10:1', '∞:1'];
const ATTACKS = ['0 ms', '0.25 ms', '0.5 ms', '1 ms', '2 ms', '4 ms', '8 ms', '16 ms', '32 ms', '100 ms'];
const RELEASES = ['50 ms', '100 ms', '200 ms', '400 ms', '800 ms', '1000 ms', '2000 ms'];
const BAND_TYPES = ['Filter', 'Shelf', 'PEQ'];
const Q_LABELS = EQ.q.map(String);
const TX_INPUT = ['Mic', 'Inst'];
const TX_BATTERY = ['Alkaline', 'NiMH', 'Lithium'];
const TX_TIMEOUT = ['Off', '1 min', '10 min', '60 min'];
const MUTE_MODES_TABLE = ['Toggle, Default Mute', 'Toggle, Default Unmute', 'Touch To Talk', 'Touch To Mute', 'Disabled'];
const MUTE_MODES_BODY = ['Enabled', 'Disabled'];
const LED_BODY = ['Off', 'On'];
const LED_TABLE = ['Standard', 'Conference'];
const NAME_CHARS = /^[A-Z_+\-.#&0-9 ]*$/;
const BATTERY_TEXT = ['Empty', '1 of 4', '2 of 4', '3 of 4', 'Full'];

// the transmitter's shape decides what some of its settings offer: the boundary and
// desk-stand types (T1406, T1407) against the body-pack and handheld (T1401, T1402)
const txType = (c) => /^ATW-T(140\d)$/.exec(c.txModel ?? '')?.[1] ?? '';
const isTable = (c) => txType(c) === '1406' || txType(c) === '1407';
const isBody = (c) => txType(c) === '1401' || txType(c) === '1402';
const shaped = (c, table, body) => (isTable(c) ? table : isBody(c) ? body : null);
const label = (list, v) => (v == null || !list ? '' : list[v] ?? '');
// a name for each preset that no other has, so that a choice names one preset
const presetLabels = (names) => names.map((n, i) => (!n ? `Preset ${i + 1}` : names.indexOf(n) !== names.lastIndexOf(n) ? `${n} (${i + 1})` : n));
const nearest = (list, value) => list.reduce((best, x, i) => (Math.abs(x - value) < Math.abs(list[best] - value) ? i : best), 0);

export function buildSettings(unit) {
  const { list, dev, chan } = table();
  const onOff = (v, what) => indexOf(OFF_ON, v, what);

  // --- unit ------------------------------------------------------------------
  dev('deviceName', 'Name', undefined, { type: 'string', maxLength: NAME_WIDTH }, 'deviceName', (d) => d.name ?? '', async (u, v) => {
    if (typeof v !== 'string') throw bad('the name is text');
    const name = v.toUpperCase();
    if (!NAME_CHARS.test(name) || name.length > NAME_WIDTH) throw bad(`the name is up to ${NAME_WIDTH} of: A-Z 0-9 space _ + - . # &`);
    return u.setName(name);
  });
  dev('deviceId', 'Device ID', 'system', { type: 'number', min: 0, max: 999, step: 1 }, X('deviceId'), (d) => d.mydeviceid ?? 0, async (u, v) => u.setDevice('mydeviceid', scaled(v, { min: 0, max: 999 }, 'the device ID')));
  dev('rfMode', 'RF Mode', 'rf', enumOf(RF_MODES), X('rfMode'), (d) => label(RF_MODES, d.hdmode == null ? null : d.hdmode - 1), async (u, v) => u.setDevice('hdmode', indexOf(RF_MODES, v, 'the RF mode', 1)), { help: 'Changing the RF mode loses the pairing.' });
  dev('system20Id', 'System 20 ID', 'rf', { type: 'string' }, X('system20Id'), (d) => d.system20Id ?? '');
  dev('multiTx', 'Multi Transmitter', 'rf', enumOf(OFF_ON), X('multiTx'), (d) => label(OFF_ON, d.multitx), async (u, v) => u.setDevice('multitx', onOff(v, 'multi transmitter')));
  dev('receiverUnit', 'Receiver Unit', 'rf', { type: 'string' }, X('receiverUnit'), (d) => (d.receiverLinked == null ? '' : d.receiverLinked ? (d.versionMismatch ? 'Connected, Version Mismatch' : 'Connected') : 'Not Connected'));
  dev('autoLock', 'Auto Lock', 'receiver', enumOf(OFF_ON), X('autoLock'), (d) => label(OFF_ON, d.autolock), async (u, v) => u.setDevice('autolock', onOff(v, 'auto lock')));
  dev('panelLock', 'Panel Lock', 'receiver', { type: 'string' }, X('panelLock'), (d) => label(['Unlocked', 'Locked'], d.lock));
  dev('dial', 'Dial Direction', 'receiver', enumOf(DIAL), X('dial'), (d) => label(DIAL, d.dial), async (u, v) => u.setDevice('dial', indexOf(DIAL, v, 'the dial direction')));
  dev('afMeter', 'AF Meter', 'audio', enumOf(PRE_POST), X('afMeter'), (d) => label(PRE_POST, d.afmeter), async (u, v) => u.setDevice('afmeter', indexOf(PRE_POST, v, 'the AF meter')));
  dev('outputMix', 'Output Mix', 'mix', enumOf(OUTPUT_MIX), X('outputMix'), (d) => label(OUTPUT_MIX, d.mixout), async (u, v) => u.setDevice('mixout', indexOf(OUTPUT_MIX, v, 'the output mix')));
  dev('mixOutputType', 'Mix Output Level', 'mix', enumOf(LINE_MIC), X('mixOutputType'), (d) => label(LINE_MIC, d.mixoutputtype), async (u, v) => u.setDevice('mixoutputtype', indexOf(LINE_MIC, v, 'the mix output level')));
  dev('limiter', 'Limiter', 'mix', { type: 'number', min: -60, max: 0, step: 1, unit: 'dB' }, X('limiter'), (d) => (d.limiter == null ? 0 : d.limiter - 60), async (u, v) => u.setDevice('limiter', scaled(v, { offset: 60, min: 0, max: 60 }, 'the limiter')));
  dev('levelNotification', 'Level Notification', 'network', enumOf(OFF_ON), X('levelNotification'), (d) => label(OFF_ON, d.noticelevel), async (u, v) => u.setDevice('noticelevel', onOff(v, 'level notification')));
  const info = (id, text, group, read) => dev(id, text, group, { type: 'string' }, X(id), read);
  networkSettings(dev);
  info('macAddress', 'MAC Address', 'network', (d) => d.ip?.mac ?? '');
  info('notificationGroup', 'Notification Address', 'network', (d) => (d.noticeAddress ? `${d.noticeAddress}:${d.noticePort}` : ''));
  info('firmware', 'Firmware', 'system', (d) => d.firmware ?? '');
  dev('identify', 'Identify', undefined, { type: 'boolean' }, X('identify'), () => false, async (u, v) => {
    if (typeof v !== 'boolean') throw bad('identify takes true or false');
    return v ? u.identify() : u.status;
  }, { role: 'identify' });

  // --- channel: audio --------------------------------------------------------
  chan('outputType', 'Output Level', 'audio', enumOf(LINE_MIC), X('outputType'), (c) => label(LINE_MIC, c.choutputtype), async (u, v, ch) => u.setChannel('choutputtype', ch, indexOf(LINE_MIC, v, 'the output level')));
  chan('volume', 'Volume', 'audio', { type: 'number', min: -20, max: 20, step: 1, unit: 'dB' }, X('volume'), (c) => (c.chvolume == null ? 0 : c.chvolume - 20), async (u, v, ch) => u.setChannel('chvolume', ch, scaled(v, { offset: 20, min: 0, max: 40 }, 'the volume')));
  chan('hpf', 'High-Pass Filter', 'audio', enumOf(OFF_ON), X('hpf'), (c) => label(OFF_ON, c.chhpf), async (u, v, ch) => u.setChannel('chhpf', ch, onOff(v, 'the high-pass filter')));
  chan('muted', 'Channel Mute', 'audio', { type: 'string' }, X('muted'), (c) => label(['Unmuted', 'Muted'], c.chmute));
  chan('inMix', 'In Mix', 'mix', enumOf(OFF_ON), X('inMix'), (c) => label(OFF_ON, c.chmixout), async (u, v, ch) => u.setChannel('chmixout', ch, onOff(v, 'in mix')));
  chan('mixLevel', 'Mix Level', 'mix', { type: 'number', min: -30, max: 10, step: 1, unit: 'dB' }, X('mixLevel'), (c) => (c.mixoutvolume == null ? 0 : c.mixoutvolume - 30), async (u, v, ch) => u.setChannel('mixoutvolume', ch, scaled(v, { offset: 30, min: 0, max: 40 }, 'the mix level')));

  // --- channel: equalizer ----------------------------------------------------
  // the lists are fixed when the unit opens, so what is read is always one of the choices;
  // presets are numbered from 1 on the wire, and a channel that has recalled none reports 0
  const eqNames = presetLabels(unit.eqPresetNames);
  const compNames = presetLabels(unit.compPresetNames);
  const lastPreset = (names, v) => (v ? label(names, v - 1) : '');
  chan('eqEnable', 'EQ', 'eq', enumOf(OFF_ON), X('eqEnable'), (c) => label(OFF_ON, c.eqenable), async (u, v, ch) => u.setChannel('eqenable', ch, onOff(v, 'the EQ')));
  chan('eqPreset', 'EQ Preset', 'eq', enumOf(eqNames), X('eqPreset'), (c) => lastPreset(eqNames, c.eqlastpreset), async (u, v, ch) => u.recallPreset('eq', ch, indexOf(eqNames, v, 'the EQ preset', 1)));
  for (let b = 1; b <= BANDS; b++) {
    const band = (c) => c.bands?.[b - 1] ?? {};
    const name = `Band ${b}`;
    chan(`eq${b}On`, `${name}`, 'eq', enumOf(OFF_ON), X(`eq${b}On`), (c) => label(OFF_ON, band(c).eqband), async (u, v, ch) => u.setBand('eqband', ch, b, onOff(v, name)));
    // only the outer bands change shape
    if (b === 1 || b === BANDS) chan(`eq${b}Type`, `${name} Type`, 'eq', enumOf(BAND_TYPES), X(`eq${b}Type`), (c) => label(BAND_TYPES, band(c).eqbandtype), async (u, v, ch) => u.setBand('eqbandtype', ch, b, indexOf(BAND_TYPES, v, `${name} type`)));
    chan(`eq${b}Freq`, `${name} Frequency`, 'eq', { type: 'number', min: EQ.freq[0], max: EQ.freq.at(-1), step: 0.1, unit: 'Hz' }, X(`eq${b}Freq`), (c) => (band(c).eqbandfreq == null ? 0 : EQ.freq[band(c).eqbandfreq]), async (u, v, ch) => {
      const hz = num(v);
      if (!Number.isFinite(hz)) throw bad('the frequency is a number in Hz');
      return u.setBand('eqbandfreq', ch, b, nearest(EQ.freq, hz));
    });
    chan(`eq${b}Gain`, `${name} Gain`, 'eq', { type: 'number', min: -18, max: 18, step: 0.5, unit: 'dB' }, X(`eq${b}Gain`), (c) => (band(c).eqbandgain == null ? 0 : (band(c).eqbandgain - 36) / 2), async (u, v, ch) => u.setBand('eqbandgain', ch, b, scaled(v, { offset: 36, step: 0.5, min: 0, max: 72 }, `${name} gain`)));
    chan(`eq${b}Q`, `${name} Q`, 'eq', enumOf(Q_LABELS), X(`eq${b}Q`), (c) => label(Q_LABELS, band(c).eqbandq), async (u, v, ch) => u.setBand('eqbandq', ch, b, indexOf(Q_LABELS, String(v), `${name} Q`)));
  }

  // --- channel: compressor ---------------------------------------------------
  chan('compEnable', 'Compressor', 'compressor', enumOf(OFF_ON), X('compEnable'), (c) => label(OFF_ON, c.compenable), async (u, v, ch) => u.setChannel('compenable', ch, onOff(v, 'the compressor')));
  chan('compPreset', 'Compressor Preset', 'compressor', enumOf(compNames), X('compPreset'), (c) => lastPreset(compNames, c.complastpreset), async (u, v, ch) => u.recallPreset('comp', ch, indexOf(compNames, v, 'the compressor preset', 1)));
  chan('compThreshold', 'Threshold', 'compressor', { type: 'number', min: -60, max: 0, step: 1, unit: 'dB' }, X('compThreshold'), (c) => (c.compthreshold == null ? 0 : c.compthreshold - 60), async (u, v, ch) => u.setChannel('compthreshold', ch, scaled(v, { offset: 60, min: 0, max: 60 }, 'the threshold')));
  chan('compRatio', 'Ratio', 'compressor', enumOf(RATIOS), X('compRatio'), (c) => label(RATIOS, c.compratio), async (u, v, ch) => u.setChannel('compratio', ch, indexOf(RATIOS, v, 'the ratio')));
  chan('compAttack', 'Attack', 'compressor', enumOf(ATTACKS), X('compAttack'), (c) => label(ATTACKS, c.compattack), async (u, v, ch) => u.setChannel('compattack', ch, indexOf(ATTACKS, v, 'the attack')));
  chan('compRelease', 'Release', 'compressor', enumOf(RELEASES), X('compRelease'), (c) => label(RELEASES, c.comprelease), async (u, v, ch) => u.setChannel('comprelease', ch, indexOf(RELEASES, v, 'the release')));
  chan('compGain', 'Make-Up Gain', 'compressor', { type: 'number', min: -10, max: 10, step: 1, unit: 'dB' }, X('compGain'), (c) => (c.compgain == null ? 0 : c.compgain - 10), async (u, v, ch) => u.setChannel('compgain', ch, scaled(v, { offset: 10, min: 0, max: 20 }, 'the make-up gain')));

  // --- channel: the linked transmitter --------------------------------------
  const linked = (u, ch) => {
    if (!u.ch[ch - 1].linked) throw bad('no transmitter is linked to this channel');
  };
  const txInfo = (id, text, read) => chan(id, text, 'transmitter', { type: 'string' }, X(id), read);
  txInfo('txLink', 'Link', (c) => (c.linked ? 'Linked' : 'Not Linked'));
  txInfo('txModel', 'Model', (c) => c.txModel ?? '');
  chan('txDeviceId', 'Transmitter ID', 'transmitter', { type: 'string', maxLength: 2 }, X('txDeviceId'), (c) => c.txDeviceId ?? '', async (u, v, ch) => {
    linked(u, ch);
    const id = String(v ?? '').toUpperCase();
    if (!/^[A-Z0-9]{2}$/.test(id)) throw bad('the transmitter ID is two letters or digits');
    return u.setTxDeviceId(ch, id);
  });
  chan('txGain', 'Gain', 'transmitter', { type: 'number', min: -10, max: 20, step: 2, unit: 'dB' }, X('txGain'), (c) => (c.txmicgain == null ? 0 : (c.txmicgain - 5) * 2), async (u, v, ch) => {
    linked(u, ch);
    return u.setChannel('txmicgain', ch, scaled(v, { offset: 5, step: 2, min: 0, max: 15 }, 'the gain'));
  });
  // what a transmitter type offers; a type that has not been read is not written to
  const forType = (u, ch, table, body, what) => {
    linked(u, ch);
    const list = shaped(u.ch[ch - 1], table, body);
    if (!list) throw refuse(`the transmitter's model has not been read, so ${what} cannot be set; switch the transmitter off and on to read it again`);
    return list;
  };
  // only the body-pack has an input switch
  chan('txInput', 'Input', 'transmitter', enumOf(TX_INPUT), X('txInput'), (c) => (txType(c) && txType(c) !== '1401' ? '' : label(TX_INPUT, c.txinput)), async (u, v, ch) => {
    linked(u, ch);
    if (txType(u.ch[ch - 1]) && txType(u.ch[ch - 1]) !== '1401') throw refuse('only the ATW-T1401 has an input setting');
    return u.setChannel('txinput', ch, indexOf(TX_INPUT, v, 'the input'));
  });
  // the mute switch and LED choices depend on the transmitter's shape
  const muteModes = [...new Set([...MUTE_MODES_TABLE, ...MUTE_MODES_BODY])];
  chan('txMuteMode', 'Mute Switch', 'transmitter', enumOf(muteModes), X('txMuteMode'), (c) => label(shaped(c, MUTE_MODES_TABLE, MUTE_MODES_BODY), c.txmutemode), async (u, v, ch) => {
    const modes = forType(u, ch, MUTE_MODES_TABLE, MUTE_MODES_BODY, 'the mute switch');
    return u.setChannel('txmutemode', ch, indexOf(modes, v, 'the mute switch'));
  });
  txInfo('txMuted', 'Transmitter Mute', (c) => (c.linked ? label(['Unmuted', 'Muted'], c.txmute) : ''));
  const leds = [...new Set([...LED_BODY, ...LED_TABLE])];
  chan('txLed', 'LED', 'transmitter', enumOf(leds), X('txLed'), (c) => label(shaped(c, LED_TABLE, LED_BODY), c.txled), async (u, v, ch) => {
    return u.setChannel('txled', ch, indexOf(forType(u, ch, LED_TABLE, LED_BODY, 'the LED'), v, 'the LED'));
  });
  // only the body-pack and the handheld take batteries of a chosen type
  chan('txBatteryType', 'Battery Type', 'transmitter', enumOf(TX_BATTERY), X('txBatteryType'), (c) => (isTable(c) ? '' : label(TX_BATTERY, c.txbattery)), async (u, v, ch) => {
    linked(u, ch);
    if (isTable(u.ch[ch - 1])) throw refuse('only the ATW-T1401 and ATW-T1402 have a battery type setting');
    return u.setChannel('txbattery', ch, indexOf(TX_BATTERY, v, 'the battery type'));
  });
  chan('txTimeout', 'Power-Off Timer', 'transmitter', enumOf(TX_TIMEOUT), X('txTimeout'), (c) => label(TX_TIMEOUT, c.txtimeout), async (u, v, ch) => {
    linked(u, ch);
    return u.setChannel('txtimeout', ch, indexOf(TX_TIMEOUT, v, 'the power-off timer'));
  });
  txInfo('txFirmware', 'Transmitter Firmware', (c) => c.txVersion?.[0] ?? '');
  txInfo('txPaired', 'Paired Transmitters', (c) => (c.paired ?? []).map((p) => p.txId).filter(Boolean).join(', '));
  chan('txIdentify', 'Identify Transmitter', 'transmitter', { type: 'boolean' }, X('txIdentify'), () => false, async (u, v, ch) => {
    if (typeof v !== 'boolean') throw bad('identify takes true or false');
    if (!v) return u.status;
    linked(u, ch);
    return u.identifyTransmitter(ch);
  });
  return list;
}

/** The card's meters, on the receiver's own scales. */
export function reportMeterExtras(onState, status) {
  const per = (fn) => ({ channels: Object.fromEntries(status.channels.map((c, i) => [i + 1, fn(c)])) });
  onState(X('rfBar'), per((c) => c.bars.rf ?? null));
  onState(X('afBar'), per((c) => c.bars.af ?? null));
}

/** Extension state the card shows, beyond the settings. */
export function reportExtras(onState, status) {
  const per = (fn) => ({ channels: Object.fromEntries(status.channels.map((c, i) => [i + 1, fn(c)])) });
  reportMeterExtras(onState, status);
  // the transmitter reports five battery steps (0-4); the gauge shows them as quarters
  onState(X('batteryGauge'), per((c) => (c.bars.battery == null ? null : c.bars.battery * 25)));
  onState(X('batteryText'), per((c) => (!c.linked ? '' : c.usb === 1 ? 'Charging' : c.usb === 2 ? 'Charge Error' : c.battery == null ? '' : BATTERY_TEXT[c.battery])));
  onState(X('txSummary'), per((c) => (c.linked ? [c.txModel, c.txDeviceId].filter(Boolean).join(' · ') : 'No Transmitter')));
  // short forms for the card's cells, which hold about eight characters
  onState(X('txModelCell'), per((c) => (c.linked ? String(c.txModel ?? '').replace(/^ATW-/, '') || 'TX On' : 'No TX')));
  onState(X('txIdCell'), per((c) => (c.linked && c.txDeviceId ? `ID ${c.txDeviceId}` : '')));
  onState(X('muteLamp'), per((c) => (c.linked && (c.txmute === 1 || c.chmute === 1) ? 1 : 0)));
}
