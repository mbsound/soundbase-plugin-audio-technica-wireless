// D50 Series digital UHF receivers ATW-DR3240DAN, ATW-DR3240LK (four channels) and
// ATW-DR3220LK (two channels): control port 17300.
//
// Values are kept as the unit sends them (whole numbers and text); settings.js turns
// them into what a person reads. The shapes that cover nearly every item:
//   device items   <value>
//   channel items  <ch>,<value>            (ch counts from 1)
//   EQ band items  <ch>,<band>,<value>
// A transmitter linked to a channel is read through the receiver with the channel
// number in front; nothing on a linked transmitter can be changed from here.

import { AtUnit, int } from '../common/unit.js';
import { quoted } from '../common/wire.js';

export const PORT = 17300;
export const NAME_WIDTH = 8;
export const NAME_CHARS = /^[a-zA-Z_+\-.#&0-9 ]*$/;
export const EQ_BANDS = 4;
const ECHO_MS = 2000; // how long the unit's echo on its notification socket may take
const LEVELS_MS = 3000; // how long to wait for the first meter line

const model = (id, name, channels, extra = {}) => Object.freeze({ id, name, wire: name, channels, ...extra });
export const RECEIVERS = Object.freeze({
  dr3240dan: model('dr3240dan', 'ATW-DR3240DAN', 4, { dante: true }),
  dr3240lk: model('dr3240lk', 'ATW-DR3240LK', 4),
  dr3220lk: model('dr3220lk', 'ATW-DR3220LK', 2),
});

// -- frequency bands -----------------------------------------------------------
// Limits and step in kHz, and the names of the band's frequency groups in order.
const NUMBERED = Object.freeze(['01', '02', '03', '04', '05', '06', '07', '08', '09', '10']);
const LETTERED = Object.freeze(['BA', 'BB', 'BC', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BK', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6']);
const band = (min, max, step, groups = NUMBERED) => Object.freeze({ min, max, step, groups });
const HH1 = band(806125, 809750, 125, LETTERED);
const RX_UHF = Object.freeze({ DF2: band(470125, 607875, 25), DG2: band(470125, 713875, 25), DF3: band(470125, 693875, 25), GG2: band(748125, 757875, 25), HH1 });
export const RX_BANDS = Object.freeze({ 'ATW-DR3240DAN': RX_UHF, 'ATW-DR3220LK': RX_UHF, 'ATW-DR3240LK': Object.freeze({ HH1 }) });
/** The limits of a model's band, or null for a band this driver has no limits for. */
export const bandOf = (table, modelName, code) => table[modelName]?.[code] ?? null;

/** A frequency parameter is a whole number of Hz; kept here in kHz. */
export function hzToKHz(text) {
  const hz = int(text, 1);
  return hz == null ? null : Math.round(hz / 1000);
}

// -- items: name -> [min, max] ------------------------------------------------
export const DEVICE_ITEMS = Object.freeze({
  mydeviceid: [0, 999], diversity: [0, 1], xlrchmixout: [0, 1], mixlimiter: [0, 60], sidetracksetting: [0, 1],
  antpower: [0, 1], freqaccess: [0, 1], autolock: [0, 1], controldial: [0, 1], afmeter: [0, 2],
});
// only the Dante model has these
export const DANTE_ITEMS = Object.freeze({ dantechmixout: [0, 1] });
export const CHANNEL_ITEMS = Object.freeze({
  chmixout: [0, 1], chmixlevel: [30, 70], chrfmode: [0, 1], inputchmute: [0, 1], analoglevel: [40, 80], analoginputlinemic: [0, 1],
  digitallevel: [40, 80], chled: [0, 8], eqenable: [0, 1], compenable: [0, 1], compratio: [0, 5], compthreshold: [0, 60],
  compattack: [0, 9], comprelease: [0, 6], compgain: [0, 20],
});
// the unit does not bound the two output mutes; 1 is muted
export const CHANNEL_READ_ONLY = Object.freeze({ security: [0, 2], outputanalogchmute: [0, Number.MAX_SAFE_INTEGER], outputdigitalchmute: [0, Number.MAX_SAFE_INTEGER] });
export const EQ_ITEMS = Object.freeze(['eqenable']);
export const COMP_ITEMS = Object.freeze(['compenable', 'compratio', 'compthreshold', 'compattack', 'comprelease', 'compgain']);
export const BAND_ITEMS = Object.freeze({ eqband: [0, 1], eqbandgain: [0, 72], eqbandfreq: [0, 480], eqbandq: [0, 31], eqbandtype: [0, 2] });
// what a linked transmitter reports through the receiver
export const TX_ITEMS = Object.freeze({ txdeviceid: [0, 999], txledcolor: [0, 7], txmicgain: [50, 80], txhpf: [0, 1] });

const ALL_CHANNEL = { ...CHANNEL_ITEMS, ...CHANNEL_READ_ONLY, ...TX_ITEMS };
const NO_TX = Object.freeze({ txModel: '', txdeviceid: null, txledcolor: null, txmicgain: null, txhpf: null, txRfPower: null, txMuted: null, battery: null, batteryLife: '', usbCharging: null });
const NO_LEVELS = Object.freeze({ rfA: 0, rfB: 0, af: 0, quality: 0 });

/** What the receivers and the chargers of this series share: finding out whether notifications arrive. */
export class D50Unit extends AtUnit {
  constructor({ host, port = PORT, model: m, link = {} }) {
    super({ host, port, model: m, link: { timeoutMs: 10_000, idleMs: 10_000, ...link } });
    this.waiters = new Map(); // notification name -> the callbacks waiting for one
  }

  /** Resolves true when a notification of this name arrives, false after `ms`. */
  waitFor(name, ms) {
    return new Promise((resolve) => {
      let set = this.waiters.get(name);
      if (!set) this.waiters.set(name, (set = new Set()));
      const done = (ok) => {
        clearTimeout(timer);
        set.delete(done);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), ms);
      set.add(done);
    });
  }

  onNotify(name, p) {
    const set = this.waiters.get(name);
    if (set) for (const done of [...set]) done(true);
    this.apply(name, p);
  }

  /** Families of this series override: one notification line. */
  apply() {}

  /**
   * Listen where the unit says it sends notifications, then ask it for an echo: the
   * unit acknowledges `rudpecho` on the control port and sends `udpecho` on its
   * notification socket. Resolves true when that line arrived.
   */
  async openNotifications() {
    this.dev.noticeAddress = (await this.tryGet('noticeaddress'))?.[0] ?? '';
    this.dev.noticePort = int((await this.tryGet('noticeportno'))?.[0], 1, 65535) ?? 0;
    await this.listenOn(this.dev.noticeAddress, this.dev.noticePort);
    if (!this.listeners_.length) return false;
    const echo = this.waitFor('udpecho', ECHO_MS);
    try {
      await this.req('udpecho');
    } catch (err) {
      if (err.unavailable) throw err;
      return false; // a unit that refuses the echo cannot be tested this way
    }
    const heard = await echo;
    if (!heard && !this.closed) this.warnings.push(`Notifications from this unit are not reaching this computer, so meters and changes made elsewhere will not show. The unit sends them to ${this.dev.noticeAddress}:${this.dev.noticePort}; multicast must be allowed between it and this computer.`);
    return heard;
  }

  async readDeviceName() {
    this.dev.name = (await this.tryGet('myname'))?.[0] ?? '';
  }

  async setName(name) {
    await this.set('myname', quoted(name, NAME_WIDTH));
    this.dev.name = name;
    return this.status;
  }

  /** The unit's front panel flashes. */
  async identify() {
    await this.req('ledflash', 0);
    return this.status;
  }

  ping() {
    return this.get('mydeviceid');
  }

  shutdown() {
    for (const set of this.waiters.values()) for (const done of [...set]) done(false);
    super.shutdown();
  }
}

export class D50Receiver extends D50Unit {
  constructor({ host, port = PORT, model: m }) {
    super({ host, port, model: m });
    this.dev = { name: '', model: m.name, modCode: '', band: '', serial: '', firmware: '', versions: [], noticeAddress: '', noticePort: 0, danteDeviceName: '' };
    this.ch = Array.from({ length: m.channels }, () => ({
      name: '', freqKHz: null, group: null, groupChannel: null, backupKHz: null, statusLed: null,
      bands: Array.from({ length: EQ_BANDS }, () => ({})), linked: false, ...NO_TX, ...NO_LEVELS,
    }));
    this.mixAf = null;
    this.levelsSeen = false;
    this.plan = []; // per frequency group: { enabled, khz: [a frequency or null per channel] }, as read
  }

  /** The limits of the band this unit is built for, or null. */
  get band() {
    return bandOf(RX_BANDS, this.dev.model, this.dev.band);
  }

  async start() {
    // model, modification code, band
    const id = await this.get('mymodel');
    const wire = id[0] ?? '';
    if (wire && wire !== this.model.wire) throw new Error(`the unit at ${this.host} is a ${wire}, not a ${this.model.name}`);
    this.dev.model = wire || this.model.name;
    this.dev.modCode = id[1] ?? '';
    this.dev.band = id[2] ?? '';
    const notified = await this.openNotifications();
    await this.readDeviceItem('mydeviceid');
    await this.readDeviceName();
    this.dev.serial = (await this.tryGet('serialnum'))?.[0] ?? '';
    // four version texts; the first is the receiver's firmware
    const versions = await this.tryGet('version');
    if (versions) {
      this.dev.versions = versions;
      this.dev.firmware = versions[0] ?? '';
    }
    for (const item of Object.keys(this.deviceItems)) if (item !== 'mydeviceid') await this.readDeviceItem(item);
    if (this.model.dante) this.applyDanteName(await this.tryGet('dantedevicename'));
    for (let c = 1; c <= this.channelCount; c++) await this.readChannel(c);
    this.applyStatusLeds(await this.tryGet('stsled'));
    await this.readPlan();
    // The meters come only as notifications, and only while the receiver's level
    // notification is switched on; that switch is not on the control port.
    if (notified && !this.levelsSeen) await this.waitFor('leveld2', LEVELS_MS);
    if (notified && !this.levelsSeen && !this.closed) this.warnings.push('The receiver is not sending its meters. Turn on Level Notification in the receiver\'s network settings; it cannot be changed from here.');
    return { model: this.dev.model, firmware: this.dev.firmware };
  }

  get deviceItems() {
    return this.model.dante ? { ...DEVICE_ITEMS, ...DANTE_ITEMS } : DEVICE_ITEMS;
  }

  async readDeviceItem(item) {
    const r = await this.tryGet(item);
    if (r) this.applyDevice(item, r);
  }

  async readChannel(c) {
    this.applyFrequency('chfreqctrl', await this.tryGet('chfreqctrl', c));
    this.applyChannelName(await this.tryGet('chname', c));
    for (const item of [...Object.keys(CHANNEL_ITEMS), ...Object.keys(CHANNEL_READ_ONLY)]) this.applyChannel(item, await this.tryGet(item, c));
    this.applyFrequency('bkupfreqsetting', await this.tryGet('bkupfreqsetting', c));
    await this.readBands(c);
    if (this.applyTxModel(await this.tryGet('txmodel', c))) await this.readTransmitter(c);
  }

  /**
   * The receiver's frequency groups, one `gprgr <group name>` each. Bands whose groups
   * are lettered are not asked.
   */
  async readPlan() {
    const groups = this.band?.groups;
    if (!groups || groups !== NUMBERED) return;
    for (const name of groups) this.applyPlan(await this.tryGet('prgr', name));
  }

  async readBands(c) {
    for (let b = 1; b <= EQ_BANDS; b++) for (const item of Object.keys(BAND_ITEMS)) this.applyBand(item, await this.tryGet(item, c, b));
  }

  async readItems(c, items) {
    for (const item of items) this.applyChannel(item, await this.tryGet(item, c));
  }

  /** What the transmitter linked to a channel reports about itself. */
  async readTransmitter(c) {
    await this.readItems(c, ['txdeviceid', 'txledcolor']);
    this.applyBattery(await this.tryGet('levelbatttx', c));
    this.applyTxMutes(await this.tryGet('stsmute'));
    await this.readItems(c, ['txmicgain', 'txhpf']);
    this.applyTxRfPower(await this.tryGet('txrfpower', c));
  }

  // -- applying what the unit says -------------------------------------------
  applyDevice(item, p) {
    const range = this.deviceItems[item];
    const v = int(p?.[0], range[0], range[1]);
    if (v != null) this.dev[item] = v;
  }

  channelOf(text) {
    const c = int(text, 1, this.channelCount);
    return c ? this.ch[c - 1] : null;
  }

  applyChannel(item, p) {
    const ch = this.channelOf(p?.[0]);
    const range = ALL_CHANNEL[item];
    const v = int(p?.[1], range[0], range[1]);
    // what a transmitter reports counts only while one is linked
    if (ch && v != null && (ch.linked || !(item in TX_ITEMS))) ch[item] = v;
  }

  applyBand(item, p) {
    const ch = this.channelOf(p?.[0]);
    const b = int(p?.[1], 1, EQ_BANDS);
    const range = BAND_ITEMS[item];
    const v = int(p?.[2], range[0], range[1]);
    if (ch && b && v != null) ch.bands[b - 1][item] = v;
  }

  applyChannelName(p) {
    const ch = this.channelOf(p?.[0]);
    if (ch && p.length >= 2) ch.name = p[1] ?? '';
  }

  /** <ch>,<frequency in Hz>,<group>,<channel in the group>; group and channel count from 1, 0 is none. */
  applyFrequency(name, p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length !== 4) return;
    if (name === 'bkupfreqsetting') {
      ch.backupKHz = hzToKHz(p[1]);
      return;
    }
    ch.freqKHz = hzToKHz(p[1]);
    ch.group = int(p[2], 0);
    ch.groupChannel = int(p[3], 0);
  }

  /**
   * <group, from 1>,<a value>,<enabled>,<n>, then n frequencies in Hz, one per channel
   * of the group; 0 is a channel with no frequency.
   */
  applyPlan(p) {
    const count = this.band?.groups.length ?? 0;
    const g = int(p?.[0], 1, count);
    const n = int(p?.[3], 0);
    if (!g || n == null || p.length !== 4 + n) return;
    this.plan[g - 1] = { enabled: p[2] === '1', khz: p.slice(4).map((hz) => hzToKHz(hz)) };
  }

  /** Where a frequency is in the groups that are switched on: { group, channel } from 1, the channel's own group first. */
  findInPlan(khz, first) {
    const order = [first, ...this.plan.keys()].filter((g) => g != null && this.plan[g]?.enabled);
    for (const g of order) {
      const i = this.plan[g].khz.indexOf(khz);
      if (i >= 0) return { group: g + 1, channel: i + 1 };
    }
    return null;
  }

  /** <n>, then per channel: ch, a value, the status LED, two more values. LED 1–7 is a colour. */
  applyStatusLeds(p) {
    const n = int(p?.[0], 0, this.channelCount);
    if (n == null || p.length !== 1 + 5 * n) return;
    for (let i = 0; i < n; i++) {
      const ch = this.channelOf(p[1 + 5 * i]);
      if (ch) ch.statusLed = int(p[3 + 5 * i], 0);
    }
  }

  /** <ch>,<model>,<a third value>: an empty model is a channel with no transmitter. True when one has just linked. */
  applyTxModel(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length < 2) return false;
    const name = p[1] ?? '';
    const was = ch.linked;
    ch.linked = name !== '';
    if (!ch.linked) Object.assign(ch, NO_TX, NO_LEVELS);
    else ch.txModel = name;
    return ch.linked && !was;
  }

  /** <ch>,<1>,<percent>,<life HHMM>,<usb charging>: lines whose second value is not 1 carry nothing. */
  applyBattery(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || !ch.linked || p.length !== 5 || p[1] !== '1') return;
    ch.battery = int(p[2], 0, 100);
    ch.batteryLife = /^\d{4}$/.test(p[3]) ? p[3] : '';
    ch.usbCharging = p[4] === '1';
  }

  /** <n>, then per channel: ch, a value, 1 when the transmitter is muted. */
  applyTxMutes(p) {
    const n = int(p?.[0], 0, this.channelCount);
    if (n == null || p.length !== 1 + 3 * n) return;
    for (let i = 0; i < n; i++) {
      const ch = this.channelOf(p[1 + 3 * i]);
      if (ch && ch.linked) ch.txMuted = p[3 + 3 * i] === '1';
    }
  }

  /** <ch>,<power 0–3>,<power in standard mode> */
  applyTxRfPower(p) {
    const ch = this.channelOf(p?.[0]);
    const v = int(p?.[1], 0, 3);
    if (ch && ch.linked && v != null) ch.txRfPower = v;
  }

  applyDanteName(p) {
    if (p) this.dev.danteDeviceName = p[0] ?? '';
  }

  /**
   * <mix AF>,<n>, then eleven values per channel: ch, a value, RF bar antenna A,
   * RF bar antenna B, AF bar, link quality, two walk-test values, three compressor meters.
   */
  applyLevels(p) {
    const n = int(p[1], 0, this.channelCount);
    if (n == null || p.length !== 2 + 11 * n) return;
    this.mixAf = int(p[0], 0);
    for (let i = 0; i < n; i++) {
      const f = p.slice(2 + 11 * i, 13 + 11 * i);
      const ch = this.channelOf(f[0]);
      if (!ch) continue;
      ch.rfA = int(f[2], 0) ?? 0;
      ch.rfB = int(f[3], 0) ?? 0;
      ch.af = int(f[4], 0) ?? 0;
      ch.quality = int(f[5], 0) ?? 0;
    }
    // channels the line leaves out read nothing
    for (let c = n; c < this.channelCount; c++) Object.assign(this.ch[c], NO_LEVELS);
  }

  later(work) {
    work.then(() => this.changed(), () => {});
  }

  apply(name, p) {
    if (name === 'leveld2') {
      this.levelsSeen = true;
      this.applyLevels(p);
      return this.metered();
    }
    if (name in this.deviceItems) this.applyDevice(name, p);
    else if (name in ALL_CHANNEL) this.applyChannel(name, p);
    else if (name === 'myname') this.dev.name = p[0] ?? '';
    else if (name === 'chname') this.applyChannelName(p);
    else if (name === 'chfreqctrl' || name === 'bkupfreqsetting') this.applyFrequency(name, p);
    else if (name === 'prgr') this.applyPlan(p);
    else if (name === 'stsled') this.applyStatusLeds(p);
    else if (name === 'stsmute') this.applyTxMutes(p);
    else if (name === 'levelbatttx') this.applyBattery(p);
    else if (name === 'txrfpower') this.applyTxRfPower(p);
    else if (name === 'dantedevicename') this.applyDanteName(p);
    else if (name === 'txmodel') {
      // a transmitter that has just linked is read in full
      const c = int(p[0], 1, this.channelCount);
      if (this.applyTxModel(p) && c) this.later(this.readTransmitter(c));
    } else if (name === 'eqsetting' || name === 'compsetting') {
      // the channel's EQ or compressor was changed as a whole: read it again
      const c = int(p[0], 1, this.channelCount);
      if (!c) return undefined;
      this.later(name === 'eqsetting' ? this.readItems(c, EQ_ITEMS).then(() => this.readBands(c)) : this.readItems(c, COMP_ITEMS));
      return undefined;
    } else return undefined;
    return this.changed();
  }

  // -- changes ----------------------------------------------------------------
  async setDevice(item, value) {
    await this.set(item, value);
    this.dev[item] = value;
    return this.status;
  }

  async setChannel(item, c, value) {
    await this.set(item, c, value);
    this.ch[c - 1][item] = value;
    return this.status;
  }

  async setBand(item, c, b, value) {
    await this.set(item, c, b, value);
    this.ch[c - 1].bands[b - 1][item] = value;
    return this.status;
  }

  async setChannelName(c, name) {
    await this.set('chname', c, quoted(name, NAME_WIDTH));
    this.ch[c - 1].name = name;
    return this.status;
  }

  /**
   * Tune a channel. The frequency goes out in Hz, followed by the group and the
   * channel in the group as two digits each; 00 and 00 mean a frequency that is not
   * taken from a group. A frequency that one of the groups holds goes out with its place.
   */
  async setFrequency(c, khz) {
    const ch = this.ch[c - 1];
    let at = this.findInPlan(khz, ch.group ? ch.group - 1 : null);
    if (at) {
      // the place goes along only if the group still holds this frequency there
      await this.readGroup(at.group);
      const entry = this.plan[at.group - 1];
      if (!entry?.enabled || entry.khz[at.channel - 1] !== khz) at = null;
    }
    return this.tune(c, khz, at?.group ?? 0, at?.channel ?? 0);
  }

  /** Ask for one frequency group again: the receiver may have changed it without saying so. */
  async readGroup(group) {
    const groups = this.band?.groups;
    if (groups === NUMBERED && groups[group - 1]) this.applyPlan(await this.tryGet('prgr', groups[group - 1]));
  }

  /** Tune a channel to a place in a group; without a channel, the group's first that has a frequency. */
  async setGroupChannel(c, group, channel) {
    await this.readGroup(group);
    const entry = this.plan[group - 1];
    const name = this.band?.groups[group - 1] ?? String(group);
    if (!entry) throw Object.assign(new Error(`the receiver did not report its group ${name}`), { refused: true });
    if (!entry.enabled) throw Object.assign(new Error(`group ${name} is switched off on the receiver`), { refused: true });
    const slot = channel ?? entry.khz.findIndex((k) => k != null) + 1;
    const khz = entry.khz[slot - 1];
    if (!slot || khz == null) throw Object.assign(new Error(channel ? `group ${name} has no channel ${String(channel).padStart(2, '0')}` : `group ${name} has no frequencies`), { refused: true });
    return this.tune(c, khz, group, slot);
  }

  async tune(c, khz, group, channel) {
    const two = (n) => String(n).padStart(2, '0');
    await this.set('chfreqctrl', c, khz * 1000, two(group), two(channel));
    Object.assign(this.ch[c - 1], { freqKHz: khz, group, groupChannel: channel });
    this.applyFrequency('chfreqctrl', await this.tryGet('chfreqctrl', c));
    return this.status;
  }

  get status() {
    return {
      device: { ...this.dev, kind: 'receiver', host: this.host, mixAf: this.mixAf, channelCount: this.channelCount, bandLimits: this.band, plan: this.plan },
      channels: this.ch.map((ch) => {
        const out = { ...ch, txOn: ch.linked, bars: { rfA: ch.rfA, rfB: ch.rfB, af: ch.af, quality: ch.quality } };
        if (ch.linked && ch.battery != null) {
          out.batteryPercent = ch.battery;
          out.batteryLow = !ch.usbCharging && ch.battery <= 30;
        }
        return out;
      }),
    };
  }
}
