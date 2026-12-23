// The settings the Engineered Sound Wireless receivers and chargers offer, one table per unit.

import { X } from '../common/ids.js';
import { table, enumOf, indexOf, scaled, bad } from '../common/settings.js';
import { networkSettings } from '../common/network.js';
import { NAME_WIDTH, TX_KINDS } from './unit.js';

const OFF_ON = ['Off', 'On'];
const RF_MODES = ['Standard', 'HD'];
const RF_POWERS = ['Max', 'High', 'Mid', 'Low', 'Min'];
const HPF = ['Off', '80 Hz', '120 Hz', '160 Hz'];
const PRE_POST = ['Pre', 'Post'];
const MUTED = ['Unmuted', 'Muted'];
const POLAR = ['Omni', 'Cardioid'];
const MUTE_SWITCH = ['Enabled', 'Disabled'];
const MUTE_MODES = ['Toggle', 'Touch To Talk', 'Touch To Mute'];
const MUTE_DEFAULT = ['Unmuted', 'Muted'];
const COLORS = ['Off', 'Red', 'Green', 'Yellow', 'Blue', 'Pink', 'Cyan', 'White'];
const BATTERY_ALERT = ['Off', '60 min', '90 min', '120 min'];
const LINK_BUTTON = ['Enabled', 'Locked', 'Disabled'];
// text the units take: printable ASCII; the double quote would end the parameter
const TEXT = /^[\x20\x21\x23-\x7e]*$/;

const label = (list, v) => (v == null ? '' : list[v] ?? '');
const gainDb = (v) => (v == null ? 0 : 3 * v - 12);
const GAIN = { type: 'number', min: -9, max: 21, step: 3, unit: 'dB' };
const toGain = (v, what) => scaled(v, { offset: 4, step: 3, min: 1, max: 11 }, what);

/** The last digit of a transmitter's model (ESW-T4101, T4102, T4106, T4107): not every model has every setting. */
const txDigit = (model) => /T410([1267])/.exec(model ?? '')?.[1] ?? '';
const hasInternalMic = (model) => txDigit(model) === '1';
const hasPolar = (model) => txDigit(model) === '6';
const hasMuteSetup = (model) => txDigit(model) === '6' || txDigit(model) === '7';

function text(v, what) {
  if (typeof v !== 'string') throw bad(`${what} is text`);
  const s = v.replace(/\s+$/, '');
  if (!TEXT.test(s) || s.length > NAME_WIDTH) throw bad(`${what} is up to ${NAME_WIDTH} plain characters, without double quotes`);
  return s;
}

export const duration = (minutes) => (minutes == null ? '' : minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min` : `${minutes} min`);

/** The settings every unit of the family has. */
function common({ dev }, { levelNotification }) {
  const onOff = (v, what) => indexOf(OFF_ON, v, what);
  dev('deviceName', 'Name', undefined, { type: 'string', maxLength: NAME_WIDTH }, 'deviceName', (d) => d.name ?? '', async (u, v) => u.setName(text(v, 'the name')));
  dev('locationName', 'Location', 'system', { type: 'string', maxLength: NAME_WIDTH }, X('locationName'), (d) => d.location ?? '', async (u, v) => u.setLocation(text(v, 'the location')));
  dev('deviceId', 'Device ID', 'system', { type: 'number', min: 0, max: 255, step: 1 }, X('deviceId'), (d) => d.mydeviceid ?? 0, async (u, v) => u.setDevice('mydeviceid', scaled(v, { min: 0, max: 255 }, 'the device ID')));
  dev('ledOff', 'LEDs', 'system', enumOf(['On', 'Off']), X('ledOff'), (d) => label(['On', 'Off'], d.ledoff), async (u, v) => u.setDevice('ledoff', indexOf(['On', 'Off'], v, 'the LEDs')));
  if (levelNotification) dev('levelNotification', 'Level Notification', 'network', enumOf(OFF_ON), X('levelNotification'), (d) => label(OFF_ON, d.noticelevel), async (u, v) => u.setDevice('noticelevel', onOff(v, 'level notification')), { help: 'The receiver sends its meters only while this is on.' });
  const info = (id, textLabel, group, read) => dev(id, textLabel, group, { type: 'string' }, X(id), read);
  networkSettings(dev);
  info('macAddress', 'MAC Address', 'network', (d) => d.ip?.mac ?? '');
  info('notificationGroup', 'Notification Address', 'network', (d) => (d.noticeAddress ? `${d.noticeAddress}:${d.noticePort}` : ''));
  info('firmware', 'Firmware', 'system', (d) => d.firmware ?? '');
  dev('identify', 'Identify', undefined, { type: 'boolean' }, X('identify'), () => false, async (u, v) => {
    if (typeof v !== 'boolean') throw bad('identify takes true or false');
    return v ? u.identify() : u.status;
  }, { role: 'identify' });
  return info;
}

function identifyTransmitter(chan, present, missing) {
  chan('txIdentify', 'Identify Transmitter', 'transmitter', { type: 'boolean' }, X('txIdentify'), () => false, async (u, v, n) => {
    if (typeof v !== 'boolean') throw bad('identify takes true or false');
    if (!v) return u.status;
    if (!present(u, n)) throw bad(missing);
    return u.identifyTransmitter(n);
  });
}

// ---------------------------------------------------------------------------
// Receivers
// ---------------------------------------------------------------------------

function receiverSettings(unit) {
  const t = table();
  const { list, dev, chan } = t;
  const info = common(t, { levelNotification: true });

  // --- unit ------------------------------------------------------------------
  dev('rfMode', 'RF Mode', 'rf', enumOf(RF_MODES), X('rfMode'), (d) => label(RF_MODES, d.hdmode == null ? null : d.hdmode - 1), async (u, v) => u.setDevice('hdmode', indexOf(RF_MODES, v, 'the RF mode', 1)));
  // which power steps exist, and their numbers, depend on the receiver's region
  dev('rfPower', 'RF Power', 'rf', enumOf(RF_POWERS), X('unitRfPower'), (d) => d.powerTable?.[d.rfpower] ?? '', async (u, v) => {
    const steps = u.status.device.powerTable;
    if (!steps) throw bad('this receiver\'s region has no RF power steps');
    const entry = Object.entries(steps).find(([, name]) => name === v);
    if (!entry) throw bad(`the RF power must be one of: ${Object.values(steps).join(', ')}`);
    return u.setDevice('rfpower', Number(entry[0]));
  });
  info('dectId', 'DECT ID', 'rf', (d) => d.dectId ?? '');
  info('dectMode', 'DECT Region Code', 'rf', (d) => (d.mode == null ? '' : d.mode.toString(16).toUpperCase().padStart(2, '0')));
  info('mixOutput', 'Mix Output', 'mix', (d) => label(OFF_ON, d.mixout));
  if (unit.model.dante) {
    const dante = (id, textLabel, read) => info(id, textLabel, 'network', (d) => read(d.dante ?? {}) ?? '');
    dante('danteName', 'Dante Device Name', (n) => n.name);
    dante('danteModel', 'Dante Model', (n) => n.model);
    dante('danteIpAddress', 'Dante IP Address', (n) => n.address);
    dante('danteSubnetMask', 'Dante Subnet Mask', (n) => n.mask);
    dante('danteGateway', 'Dante Gateway', (n) => n.gateway);
    dante('danteMacAddress', 'Dante MAC Address', (n) => n.mac);
    dante('danteFirmware', 'Dante Firmware', (n) => n.firmware);
    dante('danteHardware', 'Dante Hardware Version', (n) => n.hardware);
  }

  // --- channel ---------------------------------------------------------------
  chan('channelName', 'Channel Name', undefined, { type: 'string', maxLength: NAME_WIDTH }, 'channelName', (c) => c.name ?? '', async (u, v, ch) => u.setChannelName(ch, text(v, 'the channel name')));
  chan('muted', 'Channel Mute', 'audio', enumOf(MUTED), X('muted'), (c) => label(MUTED, c.chmute), async (u, v, ch) => u.setChannel('chmute', ch, indexOf(MUTED, v, 'the channel mute')));
  chan('volume', 'Volume', 'audio', { type: 'number', min: -30, max: 10, step: 1, unit: 'dB' }, X('volume'), (c) => (c.chvolume == null ? 0 : c.chvolume - 30), async (u, v, ch) => u.setChannel('chvolume', ch, scaled(v, { offset: 30, min: 0, max: 40 }, 'the volume')));
  chan('hpf', 'High-Pass Filter', 'audio', enumOf(HPF), X('hpf'), (c) => label(HPF, c.chhpf), async (u, v, ch) => u.setChannel('chhpf', ch, indexOf(HPF, v, 'the high-pass filter')));
  chan('afMeterPoint', 'AF Meter', 'audio', enumOf(PRE_POST), X('afMeterPoint'), (c) => label(PRE_POST, c.chafmetersetting), async (u, v, ch) => u.setChannel('chafmetersetting', ch, indexOf(PRE_POST, v, 'the AF meter')));
  chan('inMix', 'In Mix', 'mix', { type: 'string' }, X('inMix'), (c) => label(OFF_ON, c.chmixout));
  if (unit.model.dante) chan('danteLabel', 'Dante Channel Label', 'network', { type: 'string' }, X('danteLabel'), (c) => c.danteLabel ?? '');

  // --- channel: the linked transmitter (only its gains can be set from the receiver) ---
  const linked = (u, ch) => {
    if (!u.ch[ch - 1].linked) throw bad('no transmitter is linked to this channel');
  };
  const txInfo = (id, textLabel, read) => chan(id, textLabel, 'transmitter', { type: 'string' }, X(id), (c) => (c.linked ? read(c) ?? '' : ''));
  chan('txLink', 'Link', 'transmitter', { type: 'string' }, X('txLink'), (c) => (c.linked ? 'Linked' : 'Not Linked'));
  txInfo('txModel', 'Model', (c) => label(TX_KINDS, c.txkind));
  txInfo('txName', 'Transmitter Name', (c) => c.txName);
  txInfo('txLocation', 'Transmitter Location', (c) => c.txLocation);
  txInfo('txDectId', 'Transmitter DECT ID', (c) => c.txId);
  txInfo('txExternalMic', 'External Microphone', (c) => label(['Not Connected', 'Connected'], c.externalMic));
  chan('txGain', 'Gain', 'transmitter', GAIN, X('txGain'), (c) => gainDb(c.txmicgain), async (u, v, ch) => {
    linked(u, ch);
    return u.setChannel('txmicgain', ch, toGain(v, 'the gain'));
  });
  chan('txIntGain', 'Internal Microphone Gain', 'transmitter', GAIN, X('txIntGain'), (c) => gainDb(c.txintmicgain), async (u, v, ch) => {
    linked(u, ch);
    if (!hasInternalMic(TX_KINDS[u.ch[ch - 1].txkind])) throw bad('only the ESW-T4101 has an internal microphone gain');
    return u.setChannel('txintmicgain', ch, toGain(v, 'the internal microphone gain'));
  });
  txInfo('txPolar', 'Polar Pattern', (c) => (hasPolar(TX_KINDS[c.txkind]) ? label(POLAR, c.txmicpolar) : ''));
  txInfo('txMuteSwitch', 'Mute Switch', (c) => label(MUTE_SWITCH, c.txmutedisable));
  txInfo('txMuteMode', 'Mute Mode', (c) => (hasMuteSetup(TX_KINDS[c.txkind]) ? label(MUTE_MODES, c.txmutemode) : ''));
  txInfo('txMuteDefault', 'Default Mute', (c) => (hasMuteSetup(TX_KINDS[c.txkind]) ? label(MUTE_DEFAULT, c.txmutedefault) : ''));
  txInfo('txMuted', 'Transmitter Mute', (c) => label(MUTED, c.txMute));
  txInfo('batteryTime', 'Battery Time Left', (c) => duration(c.battery?.minutes));
  identifyTransmitter(chan, (u, ch) => u.ch[ch - 1].linked, 'no transmitter is linked to this channel');
  return list;
}

// ---------------------------------------------------------------------------
// Chargers
// ---------------------------------------------------------------------------

function chargerSettings() {
  const t = table();
  const { list, dev, chan } = t;
  const info = common(t, { levelNotification: false });

  // --- unit ------------------------------------------------------------------
  info('chargerBodies', 'Chargers', 'charger', (d) => (d.bodies ?? []).map((b) => b.name).join(' + '));
  info('chargerPorts', 'Ports', 'charger', (d) => (d.portCount == null ? '' : String(d.portCount)));
  dev('linkButton', 'Link Button', 'charger', enumOf(LINK_BUTTON), X('linkButton'), (d) => label(LINK_BUTTON, d.chglinkbtnlock), async (u, v) => u.setDevice('chglinkbtnlock', indexOf(LINK_BUTTON, v, 'the link button')));
  info('linkedReceiverId', 'Receiver DECT ID', 'charger', (d) => (d.linkId && !/^0+$/.test(d.linkId) ? d.linkId : ''));

  // --- port ------------------------------------------------------------------
  const docked = (u, n) => {
    if (!u.status.channels[n - 1].txOn) throw bad('no transmitter is in this port');
  };
  const model = (u, n) => u.port_[n - 1].txModel;
  const txInfo = (id, textLabel, group, read) => chan(id, textLabel, group, { type: 'string' }, X(id), (c) => (c.txOn ? read(c) ?? '' : ''));
  const number = (id, textLabel, read, unit = '') => txInfo(id, textLabel, 'charger', (c) => (read(c.battery ?? {}) == null ? '' : `${read(c.battery)}${unit}`));
  chan('portState', 'Port', 'charger', { type: 'string' }, X('portState'), (c) => (!c.fitted ? 'Not Fitted' : c.docked ? 'Occupied' : 'Empty'));
  chan('assignedChannel', 'Receiver Channel', 'charger', { type: 'string' }, X('assignedChannel'), (c) => (!c.fitted || c.chgportch == null ? '' : c.chgportch === 0 ? 'None' : String(c.chgportch)));
  number('batteryCycles', 'Battery Cycles', (b) => b.cycles);
  number('batteryHealth', 'Battery Health', (b) => b.health);
  number('batteryTemperature', 'Battery Temperature', (b) => b.temperature, ' °C');
  txInfo('batteryTimeToFull', 'Time To Full Charge', 'charger', (c) => (c.battery?.percent === 100 ? '' : duration(c.battery?.minutesToFull)));
  txInfo('batteryError', 'Battery Error Code', 'charger', (c) => c.battery?.error);

  // the transmitter in the port: everything here is set through the charger
  chan('channelName', 'Transmitter Name', undefined, { type: 'string', maxLength: NAME_WIDTH }, 'channelName', (c) => (c.txOn ? c.txName ?? '' : ''), async (u, v, n) => {
    docked(u, n);
    return u.setTransmitterName(n, text(v, 'the transmitter name'));
  });
  txInfo('txModel', 'Model', 'transmitter', (c) => c.txModel);
  txInfo('txFirmware', 'Transmitter Firmware', 'transmitter', (c) => c.txVersion);
  txInfo('txLocation', 'Transmitter Location', 'transmitter', (c) => c.txLocation);
  txInfo('txDectId', 'Transmitter DECT ID', 'transmitter', (c) => c.txId);
  const txEnum = (id, textLabel, options, item, fits, unfit) => chan(id, textLabel, 'transmitter', enumOf(options), X(id), (c) => (c.txOn && (!fits || fits(c.txModel)) ? label(options, c[item]) : ''), async (u, v, n) => {
    docked(u, n);
    if (fits && !fits(model(u, n))) throw bad(unfit);
    return u.setPort(item, n, indexOf(options, v, textLabel.toLowerCase()));
  });
  chan('txGain', 'Gain', 'transmitter', GAIN, X('txGain'), (c) => gainDb(c.txmicgain), async (u, v, n) => {
    docked(u, n);
    return u.setPort('txmicgain', n, toGain(v, 'the gain'));
  });
  chan('txIntGain', 'Internal Microphone Gain', 'transmitter', GAIN, X('txIntGain'), (c) => gainDb(c.txintmicgain), async (u, v, n) => {
    docked(u, n);
    if (!hasInternalMic(model(u, n))) throw bad('only the ESW-T4101 has an internal microphone gain');
    return u.setPort('txintmicgain', n, toGain(v, 'the internal microphone gain'));
  });
  txEnum('txPolar', 'Polar Pattern', POLAR, 'txmicpolar', hasPolar, 'only the ESW-T4106 has a polar pattern setting');
  txInfo('txMuteSwitch', 'Mute Switch', 'transmitter', (c) => label(MUTE_SWITCH, c.txmutedisable));
  const muteOnly = 'only the ESW-T4106 and ESW-T4107 have this mute setting';
  txEnum('txMuteMode', 'Mute Mode', MUTE_MODES, 'txmutemode', hasMuteSetup, muteOnly);
  txEnum('txMuteDefault', 'Default Mute', MUTE_DEFAULT, 'txmutedefault', hasMuteSetup, muteOnly);
  txEnum('txMuteColor', 'Muted Color', COLORS, 'txmutecolor', hasMuteSetup, muteOnly);
  txEnum('txUnmuteColor', 'Unmuted Color', COLORS, 'txunmutecolor', hasMuteSetup, muteOnly);
  txEnum('txBatteryAlert', 'Battery Alert', BATTERY_ALERT, 'txbattalert');
  identifyTransmitter(chan, (u, n) => u.status.channels[n - 1].txOn, 'no transmitter is in this port');
  return list;
}

export const buildSettings = (unit) => (unit.model.kind === 'charger' ? chargerSettings(unit) : receiverSettings(unit));

const per = (status, fn) => ({ channels: Object.fromEntries(status.channels.map((c, i) => [i + 1, fn(c)])) });
const isCharger = (status) => status.device?.kind === 'charger';

/** The receiver card's meters, on the receiver's own scales: RF 0-13, AF 0-16. */
export function reportMeterExtras(onState, status) {
  if (isCharger(status)) return;
  onState(X('rfBar'), per(status, (c) => c.bars?.rf ?? null));
  onState(X('afBar'), per(status, (c) => c.bars?.af ?? null));
  onState(X('mixAfBar'), status.device.mixAf ?? null);
}

function receiverBattery(c) {
  if (!c.linked || !c.battery) return '';
  if (c.battery.fault) return 'Battery Error';
  if (c.battery.charging) return 'Charging';
  return duration(c.battery.minutes);
}

function chargerBattery(c) {
  if (!c.txOn || !c.battery) return '';
  if (c.battery.percent === 100) return 'Full';
  return c.battery.minutesToFull == null ? 'Charging' : `${duration(c.battery.minutesToFull)} To Full`;
}

/** Extension state the card shows, beyond the settings. */
export function reportExtras(onState, status) {
  reportMeterExtras(onState, status);
  if (isCharger(status)) {
    onState(X('batteryText'), per(status, chargerBattery));
    onState(X('txSummary'), per(status, (c) => (!c.fitted ? 'Not Fitted' : c.docked ? [c.txModel, c.txName].filter(Boolean).join(' · ') || 'Transmitter' : 'Empty')));
    return;
  }
  onState(X('batteryText'), per(status, receiverBattery));
  // short forms for the card's cells, which hold about eight characters
  onState(X('txModelCell'), per(status, (c) => (c.linked ? String(TX_KINDS[c.txkind] ?? '').replace(/^ESW-/, '') || 'TX On' : 'No TX')));
  onState(X('batteryLifeCell'), per(status, (c) => {
    if (!c.linked || !c.battery) return '';
    if (c.battery.fault) return 'Batt Err';
    if (c.battery.charging) return 'Charging';
    const m = c.battery.minutes;
    return Number.isFinite(m) ? `B: ${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : '';
  }));
  onState(X('txSummary'), per(status, (c) => (c.linked ? [TX_KINDS[c.txkind], c.txName].filter(Boolean).join(' · ') || 'Transmitter' : 'No Transmitter')));
  onState(X('muteLamp'), per(status, (c) => (c.chmute === 1 || (c.linked && c.txMute === 1) ? 1 : 0)));
}
