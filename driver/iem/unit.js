// 3000 Series in-ear-monitor transmitter ATW-T3205: one channel, control port 17300.
//
// The unit uses four-letter command names, and every request ends with a space before
// the terminator:
//   gfreq O 0000 00 NC \r                 ->  gfreq 0000 00 NC 470125000
//   sfreq S 0000 00 NC 470125000 \r       ->  sfreq 0000 00 NC ACK
//   rdflp S 0000 00 NC ,1 \r              ->  rdflp 0000 00 NC ACK
//
// Tuning is by frequency (freq, in Hz, nine digits) or by a place in a frequency group
// (grch <group>,<channel>, both from 1 and without leading zeros in a set). Groups 1-18
// are fixed per band; groups 19-24 are the user's own, U1-U6, read with gced.
// Changes and meters arrive as "MD n<name> 0000 00 NC <data>" datagrams on the multicast
// group and port the unit reports (mlip, mlpt), and only while its notification switch
// (ntfi) is on; the audio meters (arlv) also need the level switch (lvln).
//
// Values are kept as the unit sends them; settings.js turns them into what a person reads.

import { readFileSync } from 'node:fs';
import { AtUnit, int } from '../common/unit.js';
import { quoted } from '../common/wire.js';
import { shownNetwork } from '../common/network.js';

export const PORT = 17300;
export const MODELS = Object.freeze({ t3205: { id: 't3205', name: 'ATW-T3205', wire: 'ATW-T3205', channels: 1 } });
export const NAME_WIDTH = 8;
export const METER_MAX = 16; // arlv levels are meter segments, 0–16
export const BANDS = JSON.parse(readFileSync(new URL('../data/iem-bands.json', import.meta.url), 'utf8'));
/** The fixed frequency groups of each band: per group, its channels' frequencies in kHz. */
export const PRESET_GROUPS = JSON.parse(readFileSync(new URL('../data/iem-groups.json', import.meta.url), 'utf8'));
export const PRESET_GROUP_COUNT = 18; // the fixed groups come first, whatever the band
export const USER_GROUPS = 6;
export const GROUP_CHANNELS = 30; // the most channels a group holds

// item -> [min, max]; one whole number each
export const ITEMS = Object.freeze({
  rflv: [0, 2], // RF power: 0 10 mW, 1 50 mW, 2 100 mW
  rfmd: [0, 2], // 0 stereo, 1 mono, 2 3000Link
  gain: [0, 30], // input sensitivity, dB + 9
  alck: [0, 1], // auto lock
  dial: [0, 1], // 0 default, 1 inverted
  brig: [0, 1], // display: 0 low, 1 high
  aces: [0, 1], // 0 free tuning, 1 group only
  dvid: [0, 255], // device ID
  ntfi: [0, 1], // notifications
  lvln: [0, 1], // audio level notifications
});
export const READ_ONLY = Object.freeze({
  rfpw: [0, 1], // RF output on
  lock: [0, 1], // panel locked
});
const ALL = { ...ITEMS, ...READ_ONLY };
const CHANNEL_ITEMS = ['rflv', 'gain', 'rfpw'];

// The 13 fields of `sync`, in wire order: what the unit hands to a receiver pack when
// the two are synced. 0 means "leave the pack's setting alone", except in the two
// equalizer levels, where every value is a level.
export const SYNC_FIELDS = Object.freeze([
  ['freq', 1], ['name', 1], ['rfMode', 1], ['audioMode', 4], ['balance', 31], ['gain', 4], ['lowEq', 4],
  ['lowEqLevel', 7], ['highEq', 4], ['highEqLevel', 7], ['limiter', 6], ['autoLock', 2], ['battery', 3],
]);

// Where the fields that depend on each other sit in the sync list.
const SYNC_RF_MODE = 2;
const SYNC_AUDIO_MODE = 3;
const SYNC_LOW_EQ = 6;
const SYNC_HIGH_EQ = 8;
/** The sync fields that are a level rather than a choice: they have no "leave alone" value. */
export const SYNC_LEVELS = Object.freeze([7, 9]);
const AUDIO_MODE_NAMES = ['', 'Stereo', 'Mix', 'Mono Balance', 'Dual Mono'];

const refusal = (message) => Object.assign(new Error(message), { refused: true });

const START_ITEMS = ['lvln', 'ntfi', 'rfpw', 'rflv', 'rfmd', 'gain', 'alck', 'dial', 'lock', 'brig', 'aces', 'dvid'];
const NOTE = 'iem:'; // marks the warnings this family keeps up to date

export class IemUnit extends AtUnit {
  constructor({ host, port = PORT, model }) {
    // the unit answers "busy" with NAK 90, which means ask again
    super({ host, port, model, link: { timeoutMs: 10_000, idleMs: 30_000, trailingSpace: true, retryNak: [90] } });
    this.dev = { model: model.name, band: '', firmware: '', mode: '', ip: {}, noticeAddress: '', noticePort: 0, power: null };
    this.v = {}; // item -> value
    this.ch = { name: '', freqKhz: null, group: null, channel: null, sync: null, left: null, right: null };
    this.userGroups = Array.from({ length: USER_GROUPS }, () => []); // per user group: a frequency in kHz or null per channel
    this.netDraft = {}; // address settings chosen but not yet sent
    this.restartToken = 'rrbot';
  }

  async start() {
    // "<model, 16 wide>","<band, 4 wide>","<firmware>","<mode>"
    const info = await this.get('info');
    const wire = info[0] ?? '';
    if (wire && wire !== this.model.wire) throw new Error(`the unit at ${this.host} is a ${wire}, not a ${this.model.name}`);
    this.dev.model = wire || this.model.name;
    this.dev.band = info[1] ?? '';
    this.dev.firmware = info[2] ?? '';
    this.dev.mode = info[3] ?? '';
    await this.readNetwork();
    await this.listenOn(this.dev.noticeAddress, this.dev.noticePort);
    for (const item of START_ITEMS) await this.readItem(item);
    this.applyFreq(await this.tryGet('freq'));
    this.applyGrch(await this.tryGet('grch'));
    this.applySync(await this.tryGet('sync'));
    for (let n = 1; n <= USER_GROUPS; n++) this.applyGced(await this.tryGet('gced', String(n).padStart(2, '0')));
    this.applyName(await this.tryGet('name'));
    this.noteNotifications();
    return { model: this.dev.model, firmware: this.dev.firmware };
  }

  async readNetwork() {
    // mode (0 auto, 1 static), address, mask, gateway, discovery allowed, MAC address
    const ip = await this.tryGet('ipnt');
    if (ip) this.dev.ip = { mode: int(ip[0], 0, 1), address: ip[1] ?? '', mask: ip[2] ?? '', gateway: ip[3] ?? '', discovery: int(ip[4], 0, 1), mac: ip[5] ?? '' };
    this.dev.noticeAddress = (await this.tryGet('mlip'))?.[0] ?? '';
    this.dev.noticePort = int((await this.tryGet('mlpt'))?.[0], 1, 65535) ?? 0;
  }

  async readItem(item) {
    this.applyItem(item, await this.tryGet(item));
  }

  /** The tuning limits of the band the unit reports, or null for a band this driver has no table for. */
  get band() {
    return BANDS[this.model.wire]?.[this.dev.band] ?? null;
  }

  /** Every frequency group, in the unit's numbering: the band's fixed ones, then the user's. */
  get groups() {
    const fixed = PRESET_GROUPS[this.model.wire]?.[this.dev.band]?.groups ?? [];
    // a band without a table still numbers its user groups after the fixed ones
    return [...Array.from({ length: PRESET_GROUP_COUNT }, (_, i) => fixed[i] ?? []), ...this.userGroups];
  }

  /** How many RF power levels this unit offers: a Japanese band has one, the CHN mode three, any other two. */
  get rfPowerLevels() {
    if (this.dev.band.includes('J')) return 1;
    return this.dev.mode === 'CHN' ? 3 : 2;
  }

  /** The audio modes a pack can be given with the unit's RF mode: stereo, or one of the mono kinds. */
  get syncAudioModes() {
    if (this.v.rfmd == null) return [1, 2, 3, 4];
    return this.v.rfmd === 0 ? [1, 2, 3] : [4, 3];
  }

  /** Where a frequency is in the groups: { group, channel } from 1, a preferred group first. */
  findInGroups(khz, first) {
    const groups = this.groups;
    for (const g of [first, ...groups.keys()]) {
      const i = g == null ? -1 : (groups[g] ?? []).indexOf(khz);
      if (i >= 0) return { group: g + 1, channel: i + 1 };
    }
    return null;
  }

  // -- applying what the unit says -------------------------------------------
  applyItem(item, p) {
    const range = ALL[item];
    const v = int(p?.[0], range[0], range[1]);
    if (v == null) return;
    this.v[item] = v;
    if (item === 'ntfi' || item === 'lvln') this.noteNotifications();
  }

  /** Frequency in Hz, nine digits. */
  applyFreq(p) {
    const hz = int(p?.[0], 1);
    if (hz != null) this.ch.freqKhz = Math.round(hz / 1000);
  }

  /** <group>,<channel>; 00 for a frequency that is not on a group plan. */
  applyGrch(p) {
    if (!p || p.length < 2) return;
    this.ch.group = int(p[0], 0) || null;
    this.ch.channel = int(p[1], 0) || null;
  }

  /** <user group, from 1>,<count>, then a frequency in Hz per channel; 000000000 is a channel with none. */
  applyGced(p) {
    const n = int(p?.[0], 1, USER_GROUPS);
    if (!n || p.length < 3) return;
    this.userGroups[n - 1] = p.slice(2, 2 + GROUP_CHANNELS).map((hz) => (int(hz, 1) == null ? null : Math.round(Number(hz) / 1000)));
  }

  applySync(p) {
    if (!p || p.length !== SYNC_FIELDS.length) return;
    const values = p.map((text, i) => int(text, 0, SYNC_FIELDS[i][1]));
    if (values.every((x) => x != null)) this.ch.sync = values;
  }

  applyName(p) {
    if (p) this.ch.name = p[0] ?? '';
  }

  /** <left>,<right>,<third field, not used>: meter segments. */
  applyLevels(p) {
    this.ch.left = int(p[0], 0, METER_MAX);
    this.ch.right = int(p[1], 0, METER_MAX);
  }

  /** Meters and outside changes need the unit's notification switches. */
  noteNotifications() {
    const own = [];
    if (this.v.ntfi === 0) own.push(`${NOTE}Notification is off on the transmitter, so meters and changes made at its panel will not show.`);
    else if (this.v.lvln === 0) own.push(`${NOTE}Level Notification is off on the transmitter, so its audio meters will not show.`);
    const kept = this.warnings.filter((w) => !w.startsWith(NOTE));
    this.warnings.length = 0;
    this.warnings.push(...kept, ...own);
    if (this.v.ntfi === 0 || this.v.lvln === 0) Object.assign(this.ch, { left: null, right: null });
  }

  onNotify(name, p) {
    if (name === 'arlv') {
      this.applyLevels(p);
      return this.metered();
    }
    if (Object.hasOwn(ALL, name)) {
      this.applyItem(name, p);
      // a change of user access may move the unit onto a group
      if (name === 'aces') this.readTuning().then(() => this.changed(), () => {});
    } else if (name === 'gced') this.applyGced(p);
    else if (name === 'freq') {
      this.applyFreq(p);
      // a frequency tuned directly leaves the group plan
      this.tryGet('grch').then((r) => (this.applyGrch(r), this.changed()), () => {});
    } else if (name === 'grch') {
      this.applyGrch(p);
      // the unit moves to the plan's frequency
      this.tryGet('freq').then((r) => (this.applyFreq(r), this.changed()), () => {});
    } else if (name === 'name') this.applyName(p);
    else if (name === 'sync') this.applySync(p);
    else if (name === 'stpw') this.dev.power = p[0] === '1'; // 1: powered
    else if (name === 'rbot') {
      // the unit is restarting: everything is read again once it is back
      return this.fail(Object.assign(new Error('the transmitter is restarting'), { unavailable: true }));
    } else return undefined;
    return this.changed();
  }

  ping() {
    return this.get('dvid');
  }

  // -- changes ----------------------------------------------------------------
  /** What the unit is tuned to now: its frequency, and its place in a group if it is on one. */
  async readTuning() {
    this.applyFreq(await this.tryGet('freq'));
    this.applyGrch(await this.tryGet('grch'));
  }

  async setItem(item, value) {
    await this.set(item, value);
    this.applyItem(item, [String(value)]);
    if (item === 'aces') await this.readTuning();
    // an audio mode that does not go with the new RF mode gives way to the one that does
    if (item === 'rfmd' && this.ch.sync?.[SYNC_RF_MODE] === 1 && !this.syncAudioModes.includes(this.ch.sync[SYNC_AUDIO_MODE])) {
      const next = [...this.ch.sync];
      next[SYNC_AUDIO_MODE] = this.syncAudioModes[0];
      await this.sendSync(next);
    }
    return this.status;
  }

  /** Tune to a frequency in kHz; one that a group holds is tuned as that group and channel. */
  async setFrequency(khz) {
    const at = this.findInGroups(khz, this.ch.group ? this.ch.group - 1 : null);
    if (at) return this.setGroupChannel(at.group, at.channel);
    await this.set('freq', String(khz * 1000).padStart(9, '0'));
    Object.assign(this.ch, { freqKhz: khz, group: null, channel: null });
    await this.readTuning();
    return this.status;
  }

  /** Tune to a place in a group; without a channel, the group's first that has a frequency. */
  async setGroupChannel(group, channel) {
    const list = this.groups[group - 1] ?? [];
    const slot = channel ?? list.findIndex((k) => k != null) + 1;
    const khz = list[slot - 1];
    if (!slot || khz == null) throw Object.assign(new Error(channel ? `this group has no channel ${String(channel).padStart(2, '0')}` : 'this group has no frequencies'), { refused: true });
    await this.set('grch', group, slot);
    Object.assign(this.ch, { freqKhz: khz, group, channel: slot });
    await this.readTuning();
    return this.status;
  }

  /** `srfpw <0|1>`: the RF output off or on. */
  async setRfOutput(on) {
    await this.set('rfpw', on);
    this.applyItem('rfpw', [String(on)]);
    // what the unit then says it is doing is what shows
    await this.readItem('rfpw');
    return this.status;
  }

  async sendSync(values) {
    await this.set('sync', ...values);
    this.ch.sync = [...values];
  }

  /**
   * Every item of the sync list at once. Sending switches on the three items that are
   * only sent or left alone; leaving alone clears every choice. Levels stay as they are.
   */
  async setSyncAll(send) {
    if (!this.ch.sync) throw refusal('the transmitter did not report its sync settings');
    const next = this.ch.sync.map((x, i) => (SYNC_LEVELS.includes(i) ? x : send ? (SYNC_FIELDS[i][1] === 1 ? 1 : x) : 0));
    if (send && !this.syncAudioModes.includes(next[SYNC_AUDIO_MODE])) next[SYNC_AUDIO_MODE] = this.syncAudioModes[0];
    await this.sendSync(next);
    return this.status;
  }

  /**
   * `sipnt <mode>,<address>,<mask>,<gateway>,<discovery>`: with mode 0 the three
   * addresses are empty; a static address may leave the gateway empty. The transmitter
   * takes the values into use when it restarts.
   */
  sendNetwork({ mode, address, mask, gateway }) {
    const discovery = this.dev.ip.discovery ?? 1;
    return this.set('ipnt', ...(mode === 1 ? [1, address, mask, gateway, discovery] : [0, '', '', '', discovery]));
  }

  async setName(name) {
    await this.set('name', quoted(name, NAME_WIDTH));
    this.ch.name = name.replace(/\s+$/, ''); // the unit pads the name, and reads back without the padding
    return this.status;
  }

  /**
   * Change one field of the sync list; the unit takes all 13 at once. Two pairs go
   * together: an audio mode is sent only with the RF mode and has to suit it, and the
   * two equalizer bands are sent or left alone as one.
   */
  async setSync(index, value) {
    if (!this.ch.sync) throw refusal('the transmitter did not report its sync settings');
    const next = [...this.ch.sync];
    if (index === SYNC_AUDIO_MODE) {
      const sent = next[SYNC_RF_MODE] === 1;
      if (!sent && value !== 0) throw refusal('set Sync RF Mode to Send first: an audio mode is only sent together with the RF mode');
      if (sent && !this.syncAudioModes.includes(value)) {
        throw refusal(`with this RF mode the audio mode is one of: ${this.syncAudioModes.map((m) => AUDIO_MODE_NAMES[m]).join(', ')}; set Sync RF Mode to No Change to leave it alone`);
      }
    }
    next[index] = value;
    if (index === SYNC_RF_MODE) next[SYNC_AUDIO_MODE] = value === 1 ? this.syncAudioModes[0] : 0;
    for (const [a, b] of [[SYNC_LOW_EQ, SYNC_HIGH_EQ], [SYNC_HIGH_EQ, SYNC_LOW_EQ]]) {
      if (index !== a) continue;
      if (value === 0) next[b] = 0;
      else if (next[b] === 0) next[b] = 1; // sent, with no frequency chosen
    }
    await this.sendSync(next);
    return this.status;
  }

  /** The display flashes. */
  async identify() {
    await this.req('dflp', '', 1);
    return this.status;
  }

  get status() {
    const { v, ch } = this;
    const device = { ...this.dev, ip: shownNetwork(this), netDraft: this.netDraft, host: this.host, limits: this.band };
    for (const item of Object.keys(ALL)) if (!CHANNEL_ITEMS.includes(item)) device[item] = v[item];
    const channel = { ...ch, txOn: v.rfpw == null ? true : v.rfpw === 1, bars: { left: ch.left, right: v.rfmd === 0 ? ch.right : null } };
    for (const item of CHANNEL_ITEMS) channel[item] = v[item];
    channel.rfmd = v.rfmd;
    return { device, channels: [channel] };
  }
}
