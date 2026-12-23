// The settings an ATW-T3205 offers.

import { X } from '../common/ids.js';
import { table, enumOf, indexOf, scaled, bad, refuse, num } from '../common/settings.js';
import { networkSettings } from '../common/network.js';
import { NAME_WIDTH, SYNC_FIELDS, SYNC_LEVELS, BANDS, GROUP_CHANNELS } from './unit.js';

const OFF_ON = ['Off', 'On'];
const RF_MODES = ['Stereo', 'Mono', '3000Link'];
const RF_POWER = ['Low (10 mW)', 'High (50 mW)', 'Max (100 mW)'];
const RF_POWER_SHORT = ['10 mW', '50 mW', '100 mW'];
const DIAL = ['Default', 'Invert'];
const BRIGHTNESS = ['Low', 'High'];
const ACCESS = ['Free Tuning', 'Group Only'];
// groups 1–24 as the unit's display names them: 18 preset groups, then 6 user groups
const GROUP_NAMES = [...Array.from({ length: 18 }, (_, i) => String(i + 1).padStart(2, '0')), 'U1', 'U2', 'U3', 'U4', 'U5', 'U6'];
const GROUP_PLACES = Array.from({ length: GROUP_CHANNELS }, (_, i) => String(i + 1).padStart(2, '0'));
const NAME_CHARS = /^[\x20-\x21\x23-\x7e]*$/; // printable ASCII; a double quote would end the parameter

// what a receiver pack is given when it is synced; the first entry leaves the pack as it is
const KEEP = 'No Change';
const BALANCE = [KEEP, ...Array.from({ length: 15 }, (_, i) => `L${15 - i}`), 'C', ...Array.from({ length: 15 }, (_, i) => `R${i + 1}`)];
const EQ_LEVELS = ['-9 dB', '-6 dB', '-3 dB', '0 dB', '+3 dB', '+6 dB', '+9 dB'];
const SYNC = [
  ['syncFrequency', 'Sync Frequency', [KEEP, 'Send']],
  ['syncName', 'Sync Name', [KEEP, 'Send']],
  ['syncRfMode', 'Sync RF Mode', [KEEP, 'Send']],
  ['syncAudioMode', 'Sync Audio Mode', [KEEP, 'Stereo', 'Mix', 'Mono Balance', 'Dual Mono']],
  ['syncBalance', 'Sync Balance', BALANCE],
  ['syncGain', 'Sync Gain', [KEEP, '-12 dB', '-6 dB', '0 dB', '+6 dB']],
  ['syncLowEq', 'Sync Low EQ', [KEEP, 'None', '80 Hz', '160 Hz', '320 Hz']],
  ['syncLowEqLevel', 'Sync Low EQ Level', EQ_LEVELS],
  ['syncHighEq', 'Sync High EQ', [KEEP, 'None', '10 kHz', '8 kHz', '6 kHz']],
  ['syncHighEqLevel', 'Sync High EQ Level', EQ_LEVELS],
  ['syncLimiter', 'Sync Limiter', [KEEP, 'Off', '-30 dB', '-24 dB', '-18 dB', '-12 dB', '-6 dB']],
  ['syncAutoLock', 'Sync Auto Lock', [KEEP, 'Off', 'On']],
  ['syncBattery', 'Sync Battery Type', [KEEP, 'Alkaline', 'Ni-MH', 'Lithium']],
];

// the sync items that are only sent or left alone, by their place in the list
const SYNC_SWITCHES = SYNC.map(([, , options], i) => (options.length === 2 ? i : -1)).filter((i) => i >= 0);
// the items that are a choice, of which the first leaves the pack as it is
const SYNC_CHOICES = SYNC.map((_, i) => i).filter((i) => !SYNC_LEVELS.includes(i));
const SYNC_ALL = ['Send', KEEP];

const label = (list, v) => (v == null ? '' : list[v] ?? '');
const mhzText = (khz) => (khz / 1000).toFixed(3);
/** A band's name with the range it tunes: "DF2 (470.125–607.875 MHz)". */
const bandText = (name, limits) => (name && limits ? `${name} (${mhzText(limits.minKhz)}–${mhzText(limits.maxKhz)} MHz)` : name ?? '');

/** The widest tuning range of any band, for a unit whose band is not in the table. */
function tuningRange(unit) {
  if (unit.band) return unit.band;
  const all = Object.values(BANDS[unit.model.wire] ?? {});
  return { minKhz: Math.min(...all.map((b) => b.minKhz)), maxKhz: Math.max(...all.map((b) => b.maxKhz)), stepKhz: all[0]?.stepKhz ?? 25 };
}

export function buildSettings(unit) {
  const { list, dev, chan } = table();
  const onOff = (v, what) => indexOf(OFF_ON, v, what);
  const range = tuningRange(unit);
  // the power levels this unit offers, and the one it is at now if that is beyond them
  const powers = RF_POWER.slice(0, Math.max(unit.rfPowerLevels, (unit.v.rflv ?? 0) + 1));
  // a refusal the driver makes itself reads as one; the unit's own keeps its code
  const tune = async (work) => {
    try {
      return await work();
    } catch (err) {
      if (err.refused && err.code == null) throw refuse(err.message);
      throw err;
    }
  };

  // --- channel ---------------------------------------------------------------
  chan('channelName', 'Name', undefined, { type: 'string', maxLength: NAME_WIDTH }, 'channelName', (c) => c.name ?? '', async (u, v) => {
    if (typeof v !== 'string') throw bad('the name is text');
    if (!NAME_CHARS.test(v) || v.length > NAME_WIDTH) throw bad(`the name is up to ${NAME_WIDTH} plain characters, without a double quote`);
    return u.setName(v);
  });
  // A place in a frequency group: the band's fixed groups 01-18, then the user's own U1-U6.
  // Choosing a group goes to its first channel that has a frequency.
  chan('group', 'Group', 'rf', enumOf(GROUP_NAMES), X('group'), (c) => (c.group ? GROUP_NAMES[c.group - 1] ?? '' : ''), async (u, v) => tune(() => u.setGroupChannel(indexOf(GROUP_NAMES, v, 'the group', 1), null)));
  chan('channelNumber', 'Channel', 'rf', enumOf(GROUP_PLACES), X('channelNumber'), (c) => (c.group && c.channel ? GROUP_PLACES[c.channel - 1] ?? '' : ''), async (u, v) => {
    const place = indexOf(GROUP_PLACES, v, 'the channel', 1);
    if (!u.ch.group) throw refuse('choose a Group first: this frequency is not from a group');
    return tune(() => u.setGroupChannel(u.ch.group, place));
  });
  chan('frequency', 'Frequency', 'rf', { type: 'number', min: range.minKhz / 1000, max: range.maxKhz / 1000, step: range.stepKhz / 1000, unit: 'MHz' }, 'frequency', (c) => (c.freqKhz == null ? 0 : c.freqKhz / 1000), async (u, v) => {
    const mhz = num(v);
    if (!Number.isFinite(mhz)) throw bad('the frequency is a number in MHz');
    const b = tuningRange(u);
    const khz = Math.round((mhz * 1000) / b.stepKhz) * b.stepKhz;
    return u.setFrequency(Math.min(b.maxKhz, Math.max(b.minKhz, khz)));
  });
  chan('groupChannel', 'Group / Channel', 'rf', { type: 'string' }, X('groupChannel'), (c) => (c.group && c.channel ? `${GROUP_NAMES[c.group - 1] ?? c.group} / ${String(c.channel).padStart(2, '0')}` : ''));
  chan('rfOutput', 'RF Output', 'rf', enumOf(OFF_ON), X('rfOutput'), (c) => label(OFF_ON, c.rfpw), async (u, v) => {
    const on = indexOf(OFF_ON, v, 'the RF output');
    try {
      return await u.setRfOutput(on);
    } catch (err) {
      if (err.refused) throw refuse(`the transmitter did not switch its RF output ${on ? 'on' : 'off'}; change it at the transmitter itself (${err.message})`);
      throw err;
    }
  });
  chan('rfPower', 'RF Power', 'rf', enumOf(powers), X('rfPower'), (c) => label(RF_POWER, c.rflv), async (u, v) => {
    const level = indexOf(RF_POWER, v, 'the RF power');
    // 100 mW exists only on units whose mode is CHN, and a Japanese band has 10 mW alone
    if (level >= u.rfPowerLevels) throw refuse(`this transmitter does not offer ${RF_POWER_SHORT[level]}`);
    return u.setItem('rflv', level);
  });
  chan('sensitivity', 'Input Sensitivity', 'audio', { type: 'number', min: -9, max: 21, step: 1, unit: 'dB' }, X('sensitivity'), (c) => (c.gain == null ? 0 : c.gain - 9), async (u, v) => u.setItem('gain', scaled(v, { offset: 9, min: 0, max: 30 }, 'the input sensitivity')));
  // Every item at once: Send switches on the items that are only sent or left alone, and
  // leaves the items that carry a value of their own as they are; No Change clears every
  // choice. It reads as the one that was last done, and as neither once items differ.
  chan('syncAll', 'All Items', 'rxSync', enumOf(SYNC_ALL), X('syncAll'), (c) => {
    if (!c.sync) return '';
    if (SYNC_CHOICES.every((i) => c.sync[i] === 0)) return KEEP;
    return SYNC_SWITCHES.every((i) => c.sync[i] === 1) ? 'Send' : '';
  }, async (u, v) => {
    const send = indexOf(SYNC_ALL, v, 'all items') === 0;
    return tune(() => u.setSyncAll(send));
  });
  SYNC.forEach(([id, text, options], i) => {
    const max = SYNC_FIELDS[i][1];
    chan(id, text, 'rxSync', enumOf(options), X(id), (c) => label(options, c.sync?.[i]), async (u, v) => {
      const raw = indexOf(options, v, text.toLowerCase());
      if (raw > max) throw bad(`${text.toLowerCase()} is out of range`);
      return tune(() => u.setSync(i, raw));
    });
  });

  // --- unit ------------------------------------------------------------------
  dev('rfMode', 'RF Mode', 'rf', enumOf(RF_MODES), X('rfMode'), (d) => label(RF_MODES, d.rfmd), async (u, v) => u.setItem('rfmd', indexOf(RF_MODES, v, 'the RF mode')));
  // the band's name alone stays on its own key for the card
  dev('band', 'Band', 'rf', { type: 'string' }, X('bandRange'), (d) => bandText(d.band, d.limits));
  dev('userAccess', 'User Access', 'rf', enumOf(ACCESS), X('userAccess'), (d) => label(ACCESS, d.aces), async (u, v) => u.setItem('aces', indexOf(ACCESS, v, 'user access')));
  dev('deviceId', 'Device ID', 'system', { type: 'number', min: 0, max: 255, step: 1 }, X('deviceId'), (d) => d.dvid ?? 0, async (u, v) => u.setItem('dvid', scaled(v, { min: 0, max: 255 }, 'the device ID')));
  dev('autoLock', 'Auto Lock', 'system', enumOf(OFF_ON), X('autoLock'), (d) => label(OFF_ON, d.alck), async (u, v) => u.setItem('alck', onOff(v, 'auto lock')));
  dev('panelLock', 'Panel Lock', 'system', { type: 'string' }, X('panelLock'), (d) => label(['Unlocked', 'Locked'], d.lock));
  dev('dial', 'Dial Direction', 'system', enumOf(DIAL), X('dial'), (d) => label(DIAL, d.dial), async (u, v) => u.setItem('dial', indexOf(DIAL, v, 'the dial direction')));
  dev('brightness', 'Display Brightness', 'system', enumOf(BRIGHTNESS), X('brightness'), (d) => label(BRIGHTNESS, d.brig), async (u, v) => u.setItem('brig', indexOf(BRIGHTNESS, v, 'the display brightness')));
  dev('powerStatus', 'Power', 'system', { type: 'string' }, X('powerStatus'), (d) => (d.power == null ? '' : d.power ? 'On' : 'Off'), undefined, { visibleWhen: { property: 'powerStatus', in: ['On', 'Off'] } }); // the unit says so only when it changes
  dev('notification', 'Notification', 'network', enumOf(OFF_ON), X('notification'), (d) => label(OFF_ON, d.ntfi), async (u, v) => u.setItem('ntfi', onOff(v, 'notification')), { help: 'The transmitter reports meters and panel changes only while this is on.' });
  dev('levelNotification', 'Level Notification', 'network', enumOf(OFF_ON), X('levelNotification'), (d) => label(OFF_ON, d.lvln), async (u, v) => u.setItem('lvln', onOff(v, 'level notification')), { help: 'The transmitter sends its audio meters only while this is on.' });
  const info = (id, text, group, read) => dev(id, text, group, { type: 'string' }, X(id), read);
  networkSettings(dev);
  info('macAddress', 'MAC Address', 'network', (d) => d.ip?.mac ?? '');
  info('notificationGroup', 'Notification Address', 'network', (d) => (d.noticeAddress ? `${d.noticeAddress}:${d.noticePort}` : ''));
  info('firmware', 'Firmware', 'system', (d) => d.firmware ?? '');
  dev('identify', 'Identify', undefined, { type: 'boolean' }, X('identify'), () => false, async (u, v) => {
    if (typeof v !== 'boolean') throw bad('identify takes true or false');
    return v ? u.identify() : u.status;
  }, { role: 'identify' });
  return list;
}

/** The card's meters: audio input level, left and right, in meter segments 0–16. */
export function reportMeterExtras(onState, status) {
  const per = (fn) => ({ channels: Object.fromEntries(status.channels.map((c, i) => [i + 1, fn(c)])) });
  onState(X('afBarLeft'), per((c) => c.bars.left ?? null));
  onState(X('afBarRight'), per((c) => c.bars.right ?? null));
}

/** Extension state the card shows, beyond the settings. */
export function reportExtras(onState, status) {
  const per = (fn) => ({ channels: Object.fromEntries(status.channels.map((c, i) => [i + 1, fn(c)])) });
  reportMeterExtras(onState, status);
  onState(X('txSummary'), per((c) => (c.rfpw === 0 ? 'RF Off' : [label(RF_MODES, c.rfmd), label(RF_POWER_SHORT, c.rflv)].filter(Boolean).join(' · '))));
  onState(X('band'), status.device.band ?? '');
  // short texts for the card's cells
  onState(X('rfModeText'), per((c) => label(RF_MODES, c.rfmd)));
  onState(X('rfPowerText'), per((c) => (c.rfpw === 0 ? 'RF Off' : label(RF_POWER_SHORT, c.rflv))));
  onState(X('rfOffLamp'), per((c) => (c.rfpw === 0 ? 1 : 0)));
  onState(X('lockLamp'), per(() => (status.device.lock === 1 ? 1 : 0)));
}
