// The settings the UHF receivers offer, one table per unit. Which of them a unit has
// depends on its model and band (driver/data/uhf-bands.json).

import { X } from '../common/ids.js';
import { table, enumOf, indexOf, bad, refuse, num } from '../common/settings.js';
import { isIpv4 } from '../common/wire.js';
import { NAME_WIDTH, SQUELCH_MAX, fitFrequency, isSubnetMask } from './unit.js';

const OFF_ON = ['Off', 'On'];
const LOCK = ['Unlocked', 'Locked'];
const BRIGHTNESS = ['Low', 'High'];
const ACCESS = ['Free Tuning', 'Group Only'];
const RF_MODES = ['Normal', 'HD'];
const AF_METER = ['Receiver', 'Transmitter'];
const OUTPUT_TYPE = ['Mic', 'Line'];
// how the receiver gets its address: 0 from the network, 1 as set
const IP_MODES = ['Auto', 'Static'];
const NET_LABELS = { mode: 'IP Mode', address: 'IP Address', mask: 'Subnet Mask', gateway: 'Gateway' };
// squelch 0 is off; 1..16 are thresholds from -96 dBm in 2 dB steps
const SQUELCH = ['Off', ...Array.from({ length: SQUELCH_MAX }, (_, i) => `${-96 + 2 * i} dBm`)];
const BATTERY_TEXT = ['Low', '1 of 4', '2 of 4', '3 of 4', 'Full'];
// a name travels between double quotes in a comma-separated line
const NAME_CHARS = /^[\x20-\x7e]*$/;

// A unit shows one channel per receiver channel and then one per backup frequency. A
// setting that belongs to one kind is offered only on that kind.
const ROLES = ['Receiver', 'Backup'];
const RECEIVER_ONLY = { property: 'channelRole', in: [ROLES[0]] };
const BACKUP_ONLY = { property: 'channelRole', in: [ROLES[1]] };
const isBackup = (c) => c.role === 'backup';
// What a transmitter reports is shown only while one is linked; a backup channel never has one.
const LINK = ['Linked', 'Not Linked'];
const LINKED_ONLY = { property: 'txLink', in: [LINK[0]] };

const label = (list, v) => (v == null ? '' : list[v] ?? '');
const mhzText = (khz) => (khz / 1000).toFixed(3);

/** A band's name with the ranges it tunes: "DF1 (470.125–607.875 MHz, 657.100–662.900 MHz)". */
function bandText(name, features) {
  const ranges = (features?.rangesKhz ?? []).map(([lo, hi]) => `${mhzText(lo)}–${mhzText(hi)} MHz`);
  return name && ranges.length ? `${name} (${ranges.join(', ')})` : name ?? '';
}

/** The staged network values, as text. */
function pendingText(d) {
  const draft = d.netDraft ?? {};
  const parts = Object.keys(NET_LABELS).filter((k) => k in draft).map((k) => `${NET_LABELS[k]} ${k === 'mode' ? IP_MODES[draft.mode] : draft[k]}`);
  return parts.length ? parts.join(', ') : 'No Changes';
}
const signed = (n) => (n > 0 ? `+${n}` : String(n));

/** Transmitter gain: steps 0..15 are -10..+20 dB in 2 dB steps; other values mean "not reported". */
const txGainDb = (step) => (Number.isInteger(step) && step >= 0 && step <= 15 ? -10 + 2 * step : null);

/** Transmitter RF power: 0 is "not reported"; otherwise the step's place (mod 4) in the band's power list. */
function txPowerMw(features, step) {
  if (!step) return null;
  return features.txPowerMw?.[(step % 4) - 1] ?? null;
}

export function buildSettings(unit) {
  const { list, dev, chan } = table();
  const f = unit.band;
  // the receiver channel a channel number stands for, and whether it is that channel's backup
  const backupAt = (u, ch) => ch > u.receiverCount;
  const receiverOf = (u, ch) => (backupAt(u, ch) ? ch - u.receiverCount : ch);
  const noBackup = (u) => refuse(`the ${u.model.name} has no backup frequency in band ${u.dev.band || 'this band'}`);
  /** A setting of the receiver channels alone: not offered on a backup channel, and refused there. */
  const rx = (id, text, group, value, key, read, write, extra = {}) => chan(id, text, group, value, key, read, write && (async (u, v, ch) => {
    if (backupAt(u, ch)) throw refuse(`${text} is set on the receiver channel: channel ${ch} is the backup frequency of channel ${receiverOf(u, ch)}`);
    return write(u, v, ch);
  }), { visibleWhen: RECEIVER_ONLY, ...extra });
  const onOff = (v, what) => indexOf(OFF_ON, v, what);
  const info = (id, text, group, read) => dev(id, text, group, { type: 'string' }, X(id), read);

  // --- receiver --------------------------------------------------------------
  // the band's name alone stays on its own key for the card
  dev('band', 'Band', 'rf', { type: 'string' }, X('bandRange'), (d) => bandText(d.band, d.features));
  dev('antennaPower', 'Antenna Power', 'rf', enumOf(OFF_ON), X('antennaPower'), (d) => label(OFF_ON, d.common?.antennaPower), async (u, v) => u.setCommon('antennaPower', onOff(v, 'antenna power')));
  // 0 leaves tuning free; 1 keeps the receiver to its group table
  if (f.userAccess) dev('userAccess', 'User Access', 'rf', enumOf(ACCESS), X('userAccess'), (d) => label(ACCESS, d.common?.access), async (u, v) => u.setCommon('access', indexOf(ACCESS, v, 'user access')));
  dev('panelLock', 'Panel Lock', 'receiver', enumOf(LOCK), X('panelLock'), (d) => label(LOCK, d.common?.lock), async (u, v) => u.setCommon('lock', indexOf(LOCK, v, 'the panel lock')));
  dev('displayBrightness', 'Display Brightness', 'receiver', enumOf(BRIGHTNESS), X('displayBrightness'), (d) => label(BRIGHTNESS, d.common?.brightness), async (u, v) => u.setCommon('brightness', indexOf(BRIGHTNESS, v, 'the display brightness')));
  if (f.mixOut) dev('mixOut', 'Mix Out', 'mix', enumOf(OFF_ON), X('mixOut'), (d) => label(OFF_ON, d.mixOut), async (u, v) => u.setAudioBlock(1, { 1: onOff(v, 'mix out') }));

  dev('notification', 'Notification', 'network', enumOf(OFF_ON), X('notification'), (d) => (d.net ? label(OFF_ON, d.net.notification ? 1 : 0) : ''), async (u, v) => u.setNotifications({ notification: onOff(v, 'notification') === 1 }), {
    help: 'The receiver reports changes and meters only while this is on. A change takes effect when the receiver restarts.',
  });
  dev('levelNotification', 'Level Notification', 'network', enumOf(OFF_ON), X('levelNotification'), (d) => (d.net ? label(OFF_ON, d.net.levelNotification ? 1 : 0) : ''), async (u, v) => {
    const on = onOff(v, 'level notification') === 1;
    if (on && !u.dev.net?.notification) throw refuse('turn Notification on first: the receiver sends no meters without it');
    return u.setNotifications({ levelNotification: on });
  }, { help: 'The receiver sends its meters only while this is on. A change takes effect when the receiver restarts.' });
  // Address settings are staged: each shows what was chosen, and nothing is sent until
  // Apply sends them together and restarts the receiver.
  dev('ipMode', 'IP Mode', 'network', enumOf(IP_MODES), X('ipMode'), (d) => label(IP_MODES, d.net?.mode), async (u, v) => u.stageNetwork({ mode: indexOf(IP_MODES, v, 'the IP mode') }));
  const address = (id, text, field, what, valid, read) => dev(id, text, 'network', { type: 'string', maxLength: 15 }, X(id), read, async (u, v) => {
    const value = typeof v === 'string' ? v.trim() : '';
    if (!valid(value)) throw bad(what);
    if ((u.netDraft.mode ?? u.dev.net?.mode) !== 1) throw refuse('set IP Mode to Static first: in Auto the receiver takes its address from the network');
    return u.stageNetwork({ [field]: value });
  });
  // an address a receiver can have: not 0.x, loopback, multicast or reserved
  const isHost = (v) => isIpv4(v) && ![0, 127].includes(Number(v.split('.')[0])) && Number(v.split('.')[0]) < 224;
  address('ipAddress', 'IP Address', 'address', 'the IP address is four numbers from 0 to 255, such as 192.168.1.20, and not a multicast or loopback address', isHost, (d) => d.net?.address || d.host || '');
  address('subnetMask', 'Subnet Mask', 'mask', 'the subnet mask is four numbers such as 255.255.255.0: ones followed by zeros', isSubnetMask, (d) => d.net?.mask ?? '');
  address('gateway', 'Gateway', 'gateway', 'the gateway is four numbers from 0 to 255, such as 192.168.1.1', isIpv4, (d) => d.net?.gateway ?? '');
  info('networkPending', 'Staged Network Changes', 'network', pendingText);
  dev('applyNetwork', 'Apply Network Settings (Restarts The Unit)', 'network', { type: 'boolean' }, X('applyNetwork'), () => false, async (u, v) => {
    if (typeof v !== 'boolean') throw bad('apply takes true or false');
    if (!v) return u.stageNetwork(Object.fromEntries(Object.keys(u.netDraft).map((k) => [k, u.dev.net?.[k]]))); // off: drop what was staged
    if (!Object.keys(u.netDraft).length) throw refuse('no network changes are staged');
    return u.applyNetwork();
  }, { effects: ['deviceRestart'], help: 'Sends the staged IP mode, address, subnet mask and gateway together and restarts the receiver, which is when it takes them into use. If its address changes, add the receiver again at the new address.' });
  info('macAddress', 'MAC Address', 'network', (d) => d.net?.mac ?? '');
  info('notificationGroup', 'Notification Address', 'network', (d) => (d.net?.group ? `${d.net.group}:${d.net.port}` : ''));
  dev('deviceId', 'Device ID', 'system', { type: 'number', min: 0, max: 255, step: 1 }, X('deviceId'), (d) => d.net?.deviceId ?? 0);
  info('firmware', 'Firmware', 'system', (d) => d.versions?.firmware ?? '');
  info('mcuVersion', 'MCU Version', 'system', (d) => d.versions?.mcu ?? '');
  if (f.versions.includes('dsp')) info('dspVersion', 'DSP Version', 'system', (d) => d.versions?.dsp ?? '');
  if (f.versions.includes('fpga')) info('fpgaVersion', 'FPGA Version', 'system', (d) => d.versions?.fpga ?? '');
  if (f.dante) info('danteInstalled', 'Dante', 'system', (d) => (d.danteInstalled ? 'Installed' : 'Not Installed'));
  dev('identify', 'Identify', undefined, { type: 'boolean' }, X('identify'), () => false, async (u, v) => {
    if (typeof v !== 'boolean') throw bad('identify takes true or false');
    return u.identify(v);
  }, { role: 'identify' });

  // --- channel: tuning -------------------------------------------------------
  chan('channelName', 'Name', undefined, { type: 'string', maxLength: NAME_WIDTH }, 'channelName', (c) => c.name ?? '', async (u, v, ch) => {
    if (typeof v !== 'string') throw bad('the name is text');
    if (v.length > NAME_WIDTH || !NAME_CHARS.test(v) || /[",]/.test(v)) throw bad(`the name is up to ${NAME_WIDTH} plain characters, without quotes or commas`);
    if (backupAt(u, ch)) throw refuse(`channel ${ch} is the backup frequency of channel ${receiverOf(u, ch)}: its name is fixed`);
    return u.setChannelBlock(ch, { 1: v });
  });
  chan('channelRole', 'Channel Role', undefined, { type: 'string' }, X('channelRole'), (c) => ROLES[isBackup(c) ? 1 : 0]);
  // A place in a group: both read empty while the channel is tuned to a frequency that is
  // not one. Choosing either tunes the channel to the frequency the group holds there.
  // On a backup channel the three tuning settings are the backup's own group, channel and
  // frequency, kept in the receiver channel's settings.
  const places = Array.from({ length: unit.groupChannels }, (_, i) => String(i + 1));
  /** Refuses a place the group is known not to have; a group whose contents are not known is left to the receiver. */
  const checkPlace = (u, group, channel) => {
    const g = u.groups[group - 1];
    if (g?.khz && g.khz[channel - 1] == null) throw refuse(g.khz.some((k) => k != null) ? `group ${g.name} has no channel ${channel}` : `group ${g.name} is empty`);
  };
  chan('group', 'Group', 'rf', enumOf(f.groups), X('group'), (c) => (c.group ? f.groups[c.group - 1] ?? '' : ''), async (u, v, ch) => {
    const group = indexOf(f.groups, v, 'the group', 1);
    const khz = u.groups[group - 1]?.khz;
    // the same channel number where the new group has one, else its first channel
    const backup = backupAt(u, ch);
    if (backup && !f.backupFrequency) throw noBackup(u);
    let channel = (backup ? u.backupOf(receiverOf(u, ch)).channel : u.ch[ch - 1].channel) || 1;
    if (khz && khz[channel - 1] == null) channel = khz.findIndex((k) => k != null) + 1 || 1;
    checkPlace(u, group, channel);
    return backup ? u.setBackupPlace(receiverOf(u, ch), group, channel) : u.setGroupChannel(ch, group, channel);
  });
  chan('groupChannel', 'Channel', 'rf', enumOf(places), X('groupChannel'), (c) => (c.channel ? String(c.channel) : ''), async (u, v, ch) => {
    const n = num(v);
    if (!Number.isInteger(n) || n < 1 || n > places.length) throw bad(`the channel is a whole number from 1 to ${places.length}`);
    const backup = backupAt(u, ch);
    if (backup && !f.backupFrequency) throw noBackup(u);
    const group = backup ? u.backupOf(receiverOf(u, ch)).group : u.ch[ch - 1].group;
    if (!group) throw refuse('choose a group first');
    checkPlace(u, group, n);
    return backup ? u.setBackupPlace(receiverOf(u, ch), group, n) : u.setGroupChannel(ch, group, n);
  });
  const lo = f.rangesKhz.length ? f.rangesKhz[0][0] / 1000 : undefined;
  const hi = f.rangesKhz.length ? f.rangesKhz.at(-1)[1] / 1000 : undefined;
  chan('frequency', 'Frequency', 'rf', { type: 'number', min: lo, max: hi, step: f.stepKhz / 1000, unit: 'MHz' }, 'frequency', (c) => c.frequency ?? 0, async (u, v, ch) => {
    const value = num(v);
    if (!Number.isFinite(value) || value <= 0) throw bad('the frequency is a number in MHz');
    if (!backupAt(u, ch)) return u.setFrequency(ch, fitFrequency(u.band, value));
    // a backup frequency follows the band's limits and step as the channel's own does; the
    // backup's switch is a field of its own and is left as it stands
    if (!f.backupFrequency) throw noBackup(u);
    return u.setBackupFrequency(receiverOf(u, ch), fitFrequency(u.band, value));
  });
  chan('backupFor', 'Backup Frequency For', 'rf', { type: 'string' }, X('backupFor'), (c) => (isBackup(c) ? `Channel ${c.backupFor}${c.available ? '' : ' (Not Available In This Band)'}` : ''), undefined, { visibleWhen: BACKUP_ONLY });
  if (f.squelch) rx('squelch', 'Squelch', 'rf', enumOf(SQUELCH), X('squelch'), (c) => label(SQUELCH, c.squelch), async (u, v, ch) => u.setChannelBlock(ch, { 3: indexOf(SQUELCH, v, 'the squelch') }));
  if (f.rfMode) rx('channelRfMode', 'RF Mode', 'rf', enumOf(RF_MODES), X('channelRfMode'), (c) => label(RF_MODES, c.rfMode), async (u, v, ch) => u.setChannelBlock(ch, { 4: indexOf(RF_MODES, v, 'the RF mode') }));
  if (f.encryption) rx('encryption', 'AES-256 Encryption', 'rf', enumOf(OFF_ON), X('encryption'), (c) => label(OFF_ON, c.encryption), async (u, v, ch) => u.setChannelBlock(ch, { 2: onOff(v, 'encryption') }));
  if (f.backupFrequency) {
    // the switch is the receiver channel's; its backup channel shows and sets the same one
    chan('backupFrequencyOn', 'Backup Frequency', 'rf', enumOf(OFF_ON), X('backupFrequencyOn'), (c) => label(OFF_ON, c.backupOn), async (u, v, ch) => u.setChannelBlock(receiverOf(u, ch), { 6: onOff(v, 'the backup frequency') }));
    rx('backupFrequency', 'Backup Frequency Value', 'rf', { type: 'number', unit: 'MHz' }, X('backupFrequency'), (c) => c.backupFrequency ?? 0);
  }

  // --- channel: audio --------------------------------------------------------
  const ol = f.outputLevel;
  rx('outputLevel', 'Output Level', 'audio', { type: 'number', min: ol.minDb, max: ol.minDb + ol.stepDb * ol.maxIndex, step: ol.stepDb, unit: 'dB' }, X('outputLevel'), (c) => (c.outputLevel == null ? 0 : ol.minDb + ol.stepDb * c.outputLevel), async (u, v, ch) => {
    const db = num(v);
    if (!Number.isFinite(db)) throw bad('the output level is a number in dB');
    const index = Math.min(ol.maxIndex, Math.max(0, Math.round((db - ol.minDb) / ol.stepDb)));
    return u.setAudioBlock(ch, { 3: index });
  });
  if (f.outputType) rx('outputType', 'Output Type', 'audio', enumOf(OUTPUT_TYPE), X('outputType'), (c) => label(OUTPUT_TYPE, c.outputType), async (u, v, ch) => u.setAudioBlock(ch, { 2: indexOf(OUTPUT_TYPE, v, 'the output type') }));
  rx('channelAfMeter', 'AF Meter', 'audio', enumOf(AF_METER), X('channelAfMeter'), (c) => label(AF_METER, c.afMeter), async (u, v, ch) => u.setChannelBlock(ch, { 10: indexOf(AF_METER, v, 'the AF meter') }));
  rx('remoteMute', 'Mute', 'audio', enumOf(OFF_ON), X('remoteMute'), (c) => (c.remoteMute == null ? '' : label(OFF_ON, c.remoteMute ? 1 : 0)), async (u, v, ch) => u.setMute(ch, onOff(v, 'mute') === 1));
  // whether the output is muted for any cause; the receiver says so only in its level lines,
  // so the row is left out until one has arrived
  chan('muted', 'Output Mute', 'audio', { type: 'string' }, X('muted'), (c) => (c.muted == null ? '' : c.muted ? 'Muted' : 'Unmuted'), undefined, { visibleWhen: { property: 'muted', in: ['Muted', 'Unmuted'] } });

  // --- channel: what the transmitter reports ---------------------------------
  const tx = (id, text, read) => rx(id, text, 'transmitter', { type: 'string' }, X(id), (c) => (c.tx ? read(c.tx) : ''), undefined, { visibleWhen: LINKED_ONLY });
  rx('txLink', 'Link', 'transmitter', { type: 'string' }, X('txLink'), (c) => (isBackup(c) ? '' : LINK[c.txOn ? 0 : 1]));
  tx('txGainText', 'Gain', (t) => (txGainDb(t.gain) == null ? '' : `${signed(txGainDb(t.gain))} dB`));
  tx('txRfPower', 'RF Power', (t) => (txPowerMw(f, t.power) == null ? '' : `${txPowerMw(f, t.power)} mW`));
  tx('txHpf', 'High-Pass Filter', (t) => (t.hpf ? 'On' : 'Off'));
  tx('txLock', 'Lock', (t) => (t.lock ? 'Locked' : 'Unlocked'));
  tx('txMuted', 'Transmitter Mute', (t) => (t.mute ? 'Muted' : 'Unmuted'));
  tx('txBattery', 'Battery', (t) => (t.battery == null ? '' : BATTERY_TEXT[t.battery]));
  return list;
}

const per = (status, fn) => ({ channels: Object.fromEntries(status.channels.map((c, i) => [i + 1, fn(c)])) });

/** The card's meters, on the receiver's own scales (bars, not dBm or dB). */
export function reportMeterExtras(onState, status) {
  onState(X('rfBarA'), per(status, (c) => c.bars.rfA ?? null));
  onState(X('rfBarB'), per(status, (c) => c.bars.rfB ?? null));
  // the antenna the receiver is using; A while it names none
  onState(X('rfBar'), per(status, (c) => (c.antenna === 2 ? c.bars.rfB : c.bars.rfA) ?? null));
  onState(X('afBar'), per(status, (c) => c.bars.af ?? null));
  onState(X('antenna'), per(status, (c) => (c.antenna === 1 ? 'A' : c.antenna === 2 ? 'B' : '')));
  // the lamps above the RF bars: the antenna in use
  onState(X('antennaA'), per(status, (c) => (c.antenna === 1 ? 1 : 0)));
  onState(X('antennaB'), per(status, (c) => (c.antenna === 2 ? 1 : 0)));
}

/** Extension state the card shows, beyond the settings. */
export function reportExtras(onState, status) {
  const f = status.device.features ?? {};
  reportMeterExtras(onState, status);
  onState(X('band'), status.device.band ?? '');
  // the transmitter's battery, 0 to 4, as a percentage for the battery icon
  onState(X('batteryGauge'), per(status, (c) => (c.tx?.battery == null ? null : c.tx.battery * 25)));
  onState(X('batteryText'), per(status, (c) => (c.tx?.battery == null ? '' : BATTERY_TEXT[c.tx.battery])));
  // what a channel is, for the card: a backup channel draws no meters or cells of a receiver channel
  onState(X('backupForCell'), per(status, (c) => (isBackup(c) ? `For CH ${c.backupFor}` : '')));
  onState(X('backupStateCell'), per(status, (c) => (!isBackup(c) ? '' : !c.available ? 'N/A' : c.backupOn == null ? '' : OFF_ON[c.backupOn])));
  // the place in a group a receiver channel is tuned to, as "01 / 05"; empty when it is tuned to a frequency that is not one
  // how a receiver channel is tuned: to a place in a group, or to a frequency of its own
  onState(X('tuning'), per(status, (c) => (isBackup(c) ? '' : c.group && c.channel && f.groups?.[c.group - 1] ? 'Group' : 'Manual')));
  onState(X('groupChannelCell'), per(status, (c) => (isBackup(c) || !c.group || !c.channel || !f.groups?.[c.group - 1] ? '' : `${f.groups[c.group - 1]} / ${String(c.channel).padStart(2, '0')}`)));
  onState(X('txSummary'), per(status, (c) => {
    if (isBackup(c)) return '';
    if (!c.txOn) return 'No Transmitter';
    const gain = txGainDb(c.tx.gain);
    const mw = txPowerMw(f, c.tx.power);
    return [mw == null ? null : `${mw} mW`, gain == null ? null : `${signed(gain)} dB`].filter(Boolean).join(' · ') || 'Transmitter On';
  }));
  // short forms for the card's cells, which hold about eight characters
  onState(X('txPowerText'), per(status, (c) => {
    if (isBackup(c)) return '';
    if (!c.txOn) return 'No TX';
    const mw = txPowerMw(f, c.tx.power);
    return mw == null ? 'TX On' : `${mw} mW`;
  }));
  onState(X('txGainCell'), per(status, (c) => {
    const gain = c.txOn ? txGainDb(c.tx.gain) : null;
    return gain == null ? '' : `G: ${signed(gain)}`;
  }));
  onState(X('squelchCell'), per(status, (c) => (!f.squelch || c.squelch == null ? '' : c.squelch === 0 ? 'Sq: Off' : `Sq: ${-96 + 2 * (c.squelch - 1)}`)));
  onState(X('outputCell'), per(status, (c) => (c.outputLevel == null || !f.outputLevel ? '' : `O: ${f.outputLevel.minDb + f.outputLevel.stepDb * c.outputLevel}`)));
  onState(X('muteLamp'), per(status, (c) => (c.muted || (c.txOn && c.tx.mute) ? 1 : 0)));
  onState(X('lockLamp'), per(status, (c) => (c.txOn && c.tx.lock ? 1 : 0)));
  onState(X('hpfLamp'), per(status, (c) => (c.txOn && c.tx.hpf ? 1 : 0)));
}
