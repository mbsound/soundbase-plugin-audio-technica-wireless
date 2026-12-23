// UHF receivers ATW-R5220 (5000 Series), ATW-R3210N (3000 Series) and ATW-DR3120
// (3000 Digital): control port 17300.
//
// Every command name is five letters with its type letter in front (g get, s set,
// r request, n notification). A request ends with a space before the terminator:
//   gprrx O 0000 00 NC 1 \r        ->  gprrx 0000 00 NC 1,470125000,1,1\r
//   sprcm S 0000 00 NC 1,1,0,0 \r  ->  sprcm 0000 00 NC ACK\r
// The unit expects one request at a time, answers within two seconds, and is content
// with a connection that is opened per burst of requests and dropped after five quiet
// seconds. Settings travel in blocks: a set carries every field of its block, so one
// field is changed by sending the block back with that field replaced.
//
// Blocks (positions from 0):
//   prmi  model, band, ...                                  (read only)
//   netw  IP mode, IP address, subnet mask, gateway, MAC, discovery, notification,
//         level notification, notification group, notification port, NTP on, NTP server,
//         NTP port, time zone, DST on, DST start, DST end, device ID
//         (a set carries the same list without the MAC address)
//   veri  firmware, MCU, DSP, FPGA, ...
//   prcm  antenna power, display brightness, receiver lock, user access
//   prrx  channel, frequency in Hz, group, channel within the group
//   prch  channel, "name    ", AES-256, squelch, RF mode, PIN, backup on, backup frequency
//         in Hz, backup group, backup channel, AF meter source
//   prad  channel, mix out, output type, output level
//   prgr  group, (one value this driver does not use), enabled, number of channels, then
//         one frequency in Hz per channel (nothing above zero where a place is empty)
//   arlv  count, then 29 values per channel (meters and transmitter status)
//
// A channel is tuned either to a frequency ("1,470125000,,") or to a place in a group
// ("1,,3,5": the third group's fifth channel); groups and channels count from 1. Preset
// groups hold the same frequencies on every receiver of a band
// (driver/data/uhf-groups.json); the others are kept on the receiver. Every group is read
// from the receiver, and what it reports for a group is what this driver goes by.
//
// A channel's backup frequency travels in its prch block. With a frequency of its own the
// backup is "<on>,470125000,," ; taken from a group it carries the place as well,
// "<on>,470125000,3,5", the frequency being the one the group holds there. A block with
// no frequency but a place ("<on>,,3,5") means that place's frequency, and one with
// neither, or with -1, means no backup is set. The switch and the frequency are separate
// fields: a frequency is kept while the switch is off.
//
// SoundBase sees one channel per receiver channel and, after those, one per backup
// frequency: on a two-channel receiver channel 3 is the backup of channel 1 and channel 4
// the backup of channel 2.
//
// The network block is stored when it is set and taken into use when the receiver next
// starts; "rrbot" with no parameters restarts it.

import { readFileSync } from 'node:fs';
import { AtUnit, int } from '../common/unit.js';
import { quoted, isIpv4 } from '../common/wire.js';
import { LinkError } from '../common/link.js';

export const PORT = 17300;
export const NAME_WIDTH = 8;
export const MODELS = Object.freeze({
  // `receivers` is the unit's own channel count; `channels` adds a backup channel for each
  r5220: { id: 'r5220', name: 'ATW-R5220', wire: 'ATW-R5220', receivers: 2, channels: 4 },
  r3210n: { id: 'r3210n', name: 'ATW-R3210N', wire: 'ATW-R3210N', receivers: 1, channels: 2 },
  dr3120: { id: 'dr3120', name: 'ATW-DR3120', wire: 'ATW-DR3120', receivers: 2, channels: 4 },
});

/** Per model and band: tuning step and ranges, group names, and which settings the unit has. */
export const BANDS = JSON.parse(readFileSync(new URL('../data/uhf-bands.json', import.meta.url), 'utf8'));

/** Per model and band: how many channels a group can hold, and each group's name, whether it is kept on the receiver, and its preset frequencies in kHz. */
export const GROUPS = JSON.parse(readFileSync(new URL('../data/uhf-groups.json', import.meta.url), 'utf8'));

export const LINK = Object.freeze({ timeoutMs: 2000, retries: 1, idleMs: 5000, matchToken: false, trailingSpace: true });
export const LEVEL_FIELDS = 29; // values per channel in a level line
export const SQUELCH_MAX = 16;
export const GROUP_CHANNEL_MAX = 60;
const NETW_FIELDS = 18;
const MAC_FIELD = 4;

/** A frequency field: Hz as a whole number; anything else means "none". */
const mhz = (text) => {
  const hz = Number(text);
  return text !== '' && text != null && Number.isFinite(hz) && hz > 0 ? hz / 1e6 : null;
};
const flag = (text) => (text === '1' ? 1 : 0);

/** A subnet mask: ones, then zeros, and not all zeros. */
export function isSubnetMask(text) {
  if (!isIpv4(text)) return false;
  const n = String(text).trim().split('.').reduce((acc, part) => acc * 256 + Number(part), 0);
  if (n === 0) return false;
  const zeros = 2 ** 32 - n;
  return Number.isInteger(Math.log2(zeros));
}

/** What a level line says besides its meters, as one comparable text. */
const facts = (l) => (l ? [l.muted, l.remoteMute, l.txMute, l.txPresent, l.txLock, l.txHpf, l.txPower, l.txGain, l.battery].join() : '');

/** The nearest frequency (MHz) a band allows; unchanged when the band's limits are not known. */
export function fitFrequency(band, value) {
  if (!band?.rangesKhz?.length) return value;
  const step = band.stepKhz;
  let khz = Math.round((value * 1000) / step) * step;
  let best = null;
  for (const [lo, hi] of band.rangesKhz) {
    const c = Math.min(hi, Math.max(lo, khz));
    if (best == null || Math.abs(c - khz) < Math.abs(best - khz)) best = c;
  }
  khz = best;
  return khz / 1000;
}

export class UhfUnit extends AtUnit {
  constructor({ host, port = PORT, model }) {
    super({ host, port, model, link: { ...LINK } });
    this.dev = { model: model.name, band: '', firmware: '', versions: {}, net: null, common: null, mixOut: null, danteInstalled: false };
    this.band = null;
    this.netw = null; // the network block as the unit sent it
    this.netDraft = {}; // network values chosen but not yet sent: mode, address, mask, gateway
    this.groups = []; // per group: { name, editable, khz: [per channel, null where empty] | null when not known }
    this.groupChannels = GROUP_CHANNEL_MAX;
    this.receiverCount = model.receivers;
    this.ch = Array.from({ length: model.receivers }, () => ({ prch: null, prad: null, name: '', frequency: null, group: 0, channel: 0, level: null, flags: null }));
    this.writes = Promise.resolve(); // block writes, one after another
  }

  /**
   * Run one block write after those already asked for. A set carries its whole block, so
   * each is built from the block as it stands when its turn comes: two changes made
   * together must not each send the other's field back as it was.
   */
  serial(fn) {
    const run = this.writes.then(() => fn());
    this.writes = run.catch(() => {});
    return run;
  }

  async start() {
    const info = (await this.send('gprmi')).params;
    const wire = info[0] ?? '';
    if (wire !== this.model.wire) throw new Error(`the unit at ${this.host} is a ${wire || 'unit of another kind'}, not a ${this.model.name}`);
    this.dev.model = wire;
    this.dev.band = info[1] ?? '';
    this.band = BANDS[wire]?.[this.dev.band] ?? null;
    if (!this.band) {
      // settings follow the model's first band; only the tuning limits are left open
      this.band = { ...Object.values(BANDS[wire])[0], rangesKhz: [] };
      this.warnings.push(`Band ${this.dev.band || '(none reported)'} is not one this plugin knows for the ${this.model.name}: frequencies are sent without checking them against the band.`);
    }
    const plan = GROUPS[wire]?.[this.dev.band];
    this.groupChannels = plan?.channels ?? GROUP_CHANNEL_MAX;
    this.groups = this.band.groups.map((name, i) => {
      const g = plan?.groups[i];
      return { name, editable: g ? g.userEditable : true, khz: g && !g.userEditable ? g.channelsKhz : null };
    });
    await this.readNetwork();
    await this.listenOn(this.dev.net?.group, this.dev.net?.port);
    if (this.dev.net && !this.dev.net.notification) this.warnings.push('Notification is off on this receiver: meters and changes made at the receiver will not show.');
    else if (this.dev.net && !this.dev.net.levelNotification) this.warnings.push('Level Notification is off on this receiver: meters, battery and transmitter status will not show.');
    await this.readAll();
    return { model: this.dev.model, firmware: this.dev.firmware };
  }

  /** Everything but the network block. */
  async readAll() {
    if (this.band.dante) this.dev.danteInstalled = (await this.tryGet5('gdant'))?.[0] === '1';
    const v = await this.tryGet5('gveri');
    if (v) {
      this.dev.versions = { firmware: v[0] ?? '', mcu: v[1] ?? '', dsp: v[2] ?? '', fpga: v[3] ?? '' };
      this.dev.firmware = v[0] ?? '';
    }
    this.applyCommon(await this.tryGet5('gprcm'));
    for (const i of this.groups.keys()) this.applyGroup(await this.tryGet5('gprgr', i + 1));
    for (let c = 1; c <= this.receiverCount; c++) await this.readChannel(c);
  }

  async readChannel(c) {
    this.applyChannel(await this.tryGet5('gprch', c));
    this.applyReceive(await this.tryGet5('gprrx', c));
    this.applyAudio(await this.tryGet5('gprad', c));
  }

  async readNetwork() {
    const p = await this.tryGet5('gnetw');
    if (!p || p.length < NETW_FIELDS) return;
    this.netw = p.slice(0, NETW_FIELDS);
    this.dev.net = {
      mode: int(p[0], 0, 1),
      address: p[1],
      mask: p[2],
      gateway: p[3],
      mac: p[4],
      notification: p[6] === '1',
      levelNotification: p[7] === '1',
      group: p[8],
      port: int(p[9], 1, 65535) ?? 0,
      deviceId: int(p[17], 0, 255),
    };
  }

  /** A get by its full name whose refusal is not an error: resolves the parameters, or null. */
  async tryGet5(token, ...params) {
    try {
      return (await this.send(token, params)).params;
    } catch (err) {
      if (err.unavailable) throw err;
      return null;
    }
  }

  // -- applying what the unit says -------------------------------------------
  channelOf(text) {
    const c = int(text, 1, this.receiverCount);
    return c ? this.ch[c - 1] : null;
  }

  applyCommon(p) {
    if (!p || p.length < 4) return;
    this.dev.common = { antennaPower: flag(p[0]), brightness: flag(p[1]), lock: flag(p[2]), access: flag(p[3]) };
  }

  applyChannel(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length < 11) return;
    ch.prch = p.slice(0, 11);
    ch.name = p[1];
  }

  applyReceive(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length < 4) return;
    ch.group = int(p[2], 1, this.band.groups.length) ?? 0;
    ch.channel = int(p[3], 1, GROUP_CHANNEL_MAX) ?? 0;
    // a block that names a place and no frequency means the frequency the group holds there
    ch.frequency = mhz(p[1]) ?? (ch.group && ch.channel ? this.groupFrequency(ch.group, ch.channel) : null);
  }

  /**
   * A group as the receiver reports it: its channels' frequencies. For a preset group the
   * band's own list stands until the receiver reports one with a frequency in it.
   */
  applyGroup(p) {
    const n = int(p?.[0], 1, this.groups.length);
    const count = int(p?.[3], 0, GROUP_CHANNEL_MAX);
    const g = n ? this.groups[n - 1] : null;
    if (!g || count == null || p.length < 4 + count) return;
    const khz = p.slice(4, 4 + count).map((text) => {
      const hz = Number(text);
      return text !== '' && Number.isFinite(hz) && hz > 0 ? Math.round(hz / 1000) : null;
    });
    while (khz.length && khz.at(-1) == null) khz.pop();
    if (!g.editable && !khz.length) return;
    g.khz = khz;
  }

  /** The frequency (MHz) at a place in a group, or null when the group has none there or is not known. */
  groupFrequency(group, channel) {
    const khz = this.groups[group - 1]?.khz?.[channel - 1];
    return khz == null ? null : khz / 1000;
  }

  /** The place { group, channel } that holds a frequency (MHz); the group in use is looked at first. */
  placeOf(value, current = 0) {
    const khz = Math.round(value * 1000);
    const order = [current - 1, ...this.groups.keys()].filter((i) => i >= 0);
    for (const i of order) {
      const at = this.groups[i]?.khz?.indexOf(khz) ?? -1;
      if (at >= 0) return { group: i + 1, channel: at + 1 };
    }
    return null;
  }

  applyAudio(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length < 4) return;
    ch.prad = p.slice(0, 4);
    this.dev.mixOut = flag(p[1]);
  }

  /**
   * A level line: <count>, then per channel
   *   1 channel, 2 transmitter audio level, 3 receiver audio level, 4 antenna A bars,
   *   6 antenna B bars, 8 antenna in use (1 A, 2 B), 9-11 squelch mutes, 12-14 further
   *   mute causes (14 is a mute asked for over the network), 15 monitor mode,
   *   16 output mute, 18 transmitter muted, 19-20 transmitter data present,
   *   21 transmitter locked, 22 transmitter high-pass, 23 transmitter RF power step,
   *   24 transmitter gain step, 26 battery level
   * (positions count from 1 within a channel's 29 values).
   */
  applyLevels(p) {
    const n = int(p[0], 1, this.receiverCount);
    if (!n || p.length < 1 + n * LEVEL_FIELDS) return false;
    for (let i = 0; i < n; i++) {
      const f = [null, ...p.slice(1 + i * LEVEL_FIELDS, 1 + (i + 1) * LEVEL_FIELDS)];
      const ch = this.channelOf(f[1]);
      if (!ch) continue;
      const before = facts(ch.level);
      const muted = [9, 10, 11, 12, 13, 14, 15, 16].some((k) => f[k] === '1');
      ch.level = {
        // a muted output shows no audio
        tx: muted ? 0 : int(f[2], 0, 16) ?? 0,
        rx: muted ? 0 : int(f[3], 0, 16) ?? 0,
        rfA: int(f[4], 0, 99) ?? 0,
        rfB: int(f[6], 0, 99) ?? 0,
        antenna: int(f[8], 0, 2) ?? 0,
        muted,
        remoteMute: f[14] === '1',
        txMute: f[18] === '1',
        txPresent: (int(f[19]) ?? 0) !== 0 && (int(f[20]) ?? 0) !== 0,
        txLock: f[21] === '1',
        txHpf: f[22] === '1',
        txPower: int(f[23], 0) ?? 0,
        txGain: int(f[24], 0),
        battery: int(f[26], 0, 4),
      };
      if (facts(ch.level) !== before) this.changed(); // more than the meters moved
    }
    return true;
  }

  /** A mute status line: channel, then the seven mute causes a level line carries at 9-15. */
  applyMuteStatus(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch?.level || p.length < 8) return;
    const muted = p.slice(1, 8).some((v) => v === '1');
    ch.level.remoteMute = p[6] === '1';
    if (muted) Object.assign(ch.level, { muted: true, tx: 0, rx: 0 });
  }

  onNotify(name, p) {
    if (name === 'arlv') {
      if (this.applyLevels(p)) this.metered();
      return undefined;
    }
    if (name === 'prch') this.applyChannel(p);
    else if (name === 'prrx') this.applyReceive(p);
    else if (name === 'prad') this.applyAudio(p);
    else if (name === 'prcm') this.applyCommon(p);
    else if (name === 'prgr') this.applyGroup(p);
    else if (name === 'stmt') this.applyMuteStatus(p);
    else if (name === 'bumd') {
      // the receiver moved a channel to or from its backup frequency
      this.reread(async () => {
        for (let c = 1; c <= this.receiverCount; c++) await this.readChannel(c);
      });
      return undefined;
    } else if (name === 'rbot') {
      // the receiver has restarted
      this.reread(async () => {
        await this.readNetwork();
        await this.readAll();
      });
      return undefined;
    } else return undefined;
    return this.changed();
  }

  reread(fn) {
    fn().then(
      () => this.changed(),
      () => {},
    );
  }

  ping() {
    return this.send('gstch');
  }

  // -- changes ----------------------------------------------------------------
  /** Replace fields of a channel's settings block; `patch` maps position -> value. */
  setChannelBlock(c, patch) {
    return this.serial(async () => {
      const ch = this.ch[c - 1];
      if (!ch.prch) throw new Error('the channel settings have not been read from the receiver; reconnect the receiver and try again');
      const f = [...ch.prch];
      for (const [i, v] of Object.entries(patch)) f[i] = String(v);
      // a backup field that holds no frequency, group or channel goes out empty
      const backup = Number(f[7]) > 0 ? f[7] : '';
      const place = (text) => (int(text, 1) ? String(int(text, 1)) : '');
      await this.send('sprch', [c, quoted(f[1], NAME_WIDTH), f[2], f[3], f[4], /^\d{4}$/.test(f[5]) ? f[5] : '0000', f[6] === '1' ? '1' : '0', backup, place(f[8]), place(f[9]), f[10]]);
      // the receiver may have reported the block anew while the set was on its way: only
      // the fields this set changed are laid over what is held now
      const now = [...(ch.prch ?? f)];
      for (const i of Object.keys(patch)) now[i] = f[i];
      now[0] = String(c);
      ch.prch = now;
      ch.name = now[1];
      return this.status;
    });
  }

  /** Tune a channel to a frequency (MHz); one that a group holds is tuned as that place in the group. */
  async setFrequency(c, value) {
    const ch = this.ch[c - 1];
    const place = this.placeOf(value, ch.group);
    if (place) {
      // the receiver's own group table decides what that place holds: if it is not this
      // frequency, or the receiver has nothing there, the frequency itself is sent
      try {
        await this.setGroupChannel(c, place.group, place.channel);
        if (ch.frequency != null && Math.round(ch.frequency * 1000) === Math.round(value * 1000)) return this.status;
      } catch (err) {
        if (err.unavailable) throw err;
      }
    }
    await this.send('sprrx', [c, Math.round(value * 1e6), '', '']);
    Object.assign(ch, { frequency: value, group: 0, channel: 0 });
    this.applyReceive(await this.tryGet5('gprrx', c));
    return this.status;
  }

  /** Tune a channel to a place in a group. */
  async setGroupChannel(c, group, channel) {
    await this.send('sprrx', [c, '', group, channel]);
    const ch = this.ch[c - 1];
    Object.assign(ch, { group, channel, frequency: this.groupFrequency(group, channel) ?? ch.frequency });
    this.applyReceive(await this.tryGet5('gprrx', c));
    return this.status;
  }

  /** A channel's backup as its block says it: { frequency (MHz or null), group, channel } with 0 for no place. */
  backupOf(c) {
    const f = this.ch[c - 1]?.prch ?? [];
    const group = int(f[8], 1, this.groups.length) ?? 0;
    const channel = int(f[9], 1, GROUP_CHANNEL_MAX) ?? 0;
    // without a frequency of its own, the backup is the frequency its place in the group holds
    const frequency = mhz(f[7]) ?? (group && channel ? this.groupFrequency(group, channel) : null);
    return { frequency, group: group && channel ? group : 0, channel: group && channel ? channel : 0 };
  }

  /** Set a channel's backup frequency (MHz); one that a group holds is set as that place in the group. */
  async setBackupFrequency(c, value) {
    const place = this.placeOf(value, this.backupOf(c).group);
    await this.setChannelBlock(c, { 7: Math.round(value * 1e6), 8: place?.group ?? '', 9: place?.channel ?? '' });
    this.applyChannel(await this.tryGet5('gprch', c));
    return this.status;
  }

  /** Set a channel's backup to a place in a group, with the frequency the group holds there when that is known. */
  async setBackupPlace(c, group, channel) {
    const value = this.groupFrequency(group, channel);
    await this.setChannelBlock(c, { 7: value == null ? '' : Math.round(value * 1e6), 8: group, 9: channel });
    this.applyChannel(await this.tryGet5('gprch', c));
    return this.status;
  }

  /** Replace fields of a channel's audio block: 1 mix out, 2 output type, 3 output level. */
  setAudioBlock(c, patch) {
    return this.serial(async () => {
      const ch = this.ch[c - 1];
      if (!ch.prad) throw new Error('the audio settings have not been read from the receiver; reconnect the receiver and try again');
      const f = [...ch.prad];
      for (const [i, v] of Object.entries(patch)) f[i] = String(v);
      await this.send('sprad', [c, f[1], f[2], f[3]]);
      // as with the channel block: only the fields this set changed are laid over what is held now
      const now = [...(ch.prad ?? f)];
      for (const i of Object.keys(patch)) now[i] = f[i];
      now[0] = String(c);
      ch.prad = now;
      if (1 in patch) {
        // mix out belongs to the receiver, not the channel
        this.dev.mixOut = flag(f[1]);
        for (const other of this.ch) if (other.prad) other.prad[1] = f[1];
      }
      return this.status;
    });
  }

  /** Replace one of the receiver-wide four: antennaPower, brightness, lock, access. */
  setCommon(item, value) {
    return this.serial(async () => {
      if (!this.dev.common) throw new Error('the receiver settings have not been read from the receiver; reconnect the receiver and try again');
      const next = { ...this.dev.common, [item]: value };
      await this.send('sprcm', [next.antennaPower, next.brightness, next.lock, next.access]);
      this.dev.common = { ...this.dev.common, [item]: value };
      return this.status;
    });
  }

  /**
   * Switch the receiver's notifications. The network block is sent back as the receiver
   * reported it, with only these two switches replaced; the receiver takes it into use
   * when it next starts.
   */
  setNotifications({ notification, levelNotification }) {
    return this.serial(async () => {
      if (!this.netw) throw new Error('the network settings have not been read from the receiver; reconnect the receiver and try again');
      const f = [...this.netw];
      if (notification != null) f[6] = notification ? '1' : '0';
      if (levelNotification != null) f[7] = levelNotification ? '1' : '0';
      if (f[6] !== '1') f[7] = '0'; // no level lines without notifications
      await this.send('snetw', f.filter((_, i) => i !== MAC_FIELD));
      await this.readNetwork();
      return this.status;
    });
  }

  /** Keep network values to send together later; a value the receiver already has is not kept. */
  stageNetwork(patch) {
    if (!this.dev.net) throw new Error('the network settings have not been read from the receiver');
    const draft = { ...this.netDraft, ...patch };
    // an address, mask or gateway is only set with a static address
    if ((draft.mode ?? this.dev.net.mode) !== 1) for (const k of ['address', 'mask', 'gateway']) delete draft[k];
    for (const k of Object.keys(draft)) if (draft[k] === this.dev.net[k]) delete draft[k];
    this.netDraft = draft;
    this.changed();
    return this.status;
  }

  /**
   * Send the staged network values in one network block, then restart the receiver, which
   * is when it takes the block into use. The receiver is then let go: it comes back at
   * the address it now has.
   */
  applyNetwork() {
    return this.serial(() => this.sendNetwork());
  }

  async sendNetwork() {
    if (!this.netw) throw new Error('the network settings have not been read from the receiver; reconnect the receiver and try again');
    const next = { ...this.dev.net, ...this.netDraft };
    if (next.mode !== 0 && next.mode !== 1) throw new Error('choose an IP Mode before applying');
    if (next.mode === 1 && !(isIpv4(next.address) && isSubnetMask(next.mask) && isIpv4(next.gateway))) throw new Error('a static address needs an IP Address, a Subnet Mask and a Gateway: set all three before applying');
    const f = [...this.netw];
    f[0] = String(next.mode);
    f[1] = next.address;
    f[2] = next.mask;
    f[3] = next.gateway;
    await this.send('snetw', f.filter((_, i) => i !== MAC_FIELD));
    this.netDraft = {};
    try {
      await this.link.request('rrbot');
    } catch (err) {
      // a receiver that restarts before it answers has still restarted
      if (!err.unavailable) {
        // the block is stored: show it as the receiver now holds it
        await this.readNetwork().catch(() => {});
        this.changed();
        throw new Error(`the network settings are stored, but the receiver refused to restart (${err.message}); restart it to bring them into use`);
      }
    }
    const moved = next.mode === 0 ? this.dev.net.mode !== 0 : next.address !== this.dev.net.address;
    const where = next.mode === 0 ? 'the address its network gives it' : next.address;
    this.fail(new LinkError(moved ? `the receiver is restarting with new network settings; add it again at ${where}` : 'the receiver is restarting to take its network settings into use'));
    return this.status;
  }

  /**
   * Mute or unmute a channel's output. A receiver with Dante takes the switch twice.
   * Some receivers act on this without answering, so silence is not taken as a lost unit.
   */
  async setMute(c, on) {
    const v = on ? 1 : 0;
    if (this.closed) throw Object.assign(new Error('the unit is not connected'), { unavailable: true });
    try {
      await this.link.request('rmute', [c, v, this.dev.danteInstalled ? v : '']);
    } catch (err) {
      if (!err.unavailable) throw err;
      throw new Error('the receiver did not confirm the mute');
    }
    const level = this.ch[c - 1].level;
    if (level) level.remoteMute = on;
    return this.status;
  }

  /** Start or stop the front panel flashing. */
  async identify(on) {
    await this.send('rdflp', [2, on ? 1 : 0]);
    return this.status;
  }

  get status() {
    const b = this.band ?? {};
    const net = this.dev.net ? { ...this.dev.net, ...this.netDraft } : null;
    const receivers = this.ch.map((ch, i) => {
        const l = ch.level;
        const txOn = Boolean(l?.txPresent);
        const f = ch.prch ?? [];
        const a = ch.prad ?? [];
        const backup = this.backupOf(i + 1);
        return {
          role: 'receiver',
          name: ch.name,
          frequency: ch.frequency,
          group: ch.group,
          channel: ch.channel,
          encryption: f[2] == null ? null : flag(f[2]),
          squelch: int(f[3], 0, SQUELCH_MAX),
          rfMode: f[4] == null ? null : flag(f[4]),
          backupOn: f[6] == null ? null : flag(f[6]),
          backupFrequency: backup.frequency,
          backupGroup: backup.group,
          backupChannel: backup.channel,
          afMeter: f[10] == null ? null : flag(f[10]),
          outputType: a[2] == null ? null : flag(a[2]),
          outputLevel: int(a[3], 0, b.outputLevel?.maxIndex),
          txOn,
          muted: l ? l.muted : null,
          remoteMute: l ? l.remoteMute : null,
          antenna: l?.antenna ?? 0,
          tx: txOn ? { mute: l.txMute, lock: l.txLock, hpf: l.txHpf, power: l.txPower, gain: l.txGain, battery: l.battery } : null,
          bars: {
            rfA: l ? Math.min(l.rfA, b.rfBars) : 0,
            rfB: l ? Math.min(l.rfB, b.rfBars) : 0,
            // the audio meter follows the channel's AF meter source: 0 receiver, 1 transmitter
            af: l ? (f[10] === '1' ? l.tx : l.rx) : 0,
            battery: txOn ? l.battery : null,
          },
        };
    });
    // one channel per backup frequency, after the receiver channels: no meters, no transmitter
    const backups = receivers.map((rx, i) => ({
      role: 'backup',
      backupFor: i + 1,
      available: Boolean(b.backupFrequency),
      name: `BACKUP ${i + 1}`,
      frequency: b.backupFrequency ? rx.backupFrequency : null,
      group: b.backupFrequency ? rx.backupGroup : 0,
      channel: b.backupFrequency ? rx.backupChannel : 0,
      backupOn: b.backupFrequency ? rx.backupOn : null,
      txOn: false,
      muted: null,
      remoteMute: null,
      antenna: 0,
      tx: null,
      bars: { rfA: null, rfB: null, af: null, battery: null },
    }));
    return {
      device: { ...this.dev, net, netDraft: { ...this.netDraft }, host: this.host, band: this.dev.band, features: b },
      channels: [...receivers, ...backups],
    };
  }
}
