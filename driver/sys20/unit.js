// System 20 PRO receiver ATW-R1440: four channels on 2.4 GHz, control port 17200.
//
// Values are kept as the unit sends them (whole numbers and text); settings.js turns
// them into what a person reads. Three shapes cover nearly every item:
//   device items   <value>
//   channel items  <ch>,<value>
//   EQ band items  <ch>,<band>,<value>
//
// Receivers can be linked into a group that is reached through the first one. The
// header's serial field is the receiver's number in the group, four digits; the
// receiver that owns the address is number 1, and its own lines carry that number.

import { AtUnit, int } from '../common/unit.js';
import { quoted } from '../common/wire.js';
import { shownNetwork } from '../common/network.js';

export const PORT = 17200;
export const MODELS = Object.freeze({ r1440: { id: 'r1440', name: 'ATW-R1440', wire: 'ATW-R1440', channels: 4 } });
export const BANDS = 4;
export const EQ_PRESETS = 7;
export const COMP_PRESETS = 6;
export const NAME_WIDTH = 8;
export const RECEIVER_NO = 1;
const SERIAL = String(RECEIVER_NO).padStart(4, '0');

// item -> [min, max]
export const DEVICE_ITEMS = Object.freeze({
  hdmode: [1, 2], autolock: [0, 1], mixout: [0, 1], limiter: [0, 60], mixoutputtype: [0, 1], afmeter: [0, 1],
  multitx: [0, 1], dial: [0, 1], mydeviceid: [0, 999], noticelevel: [0, 1],
});
export const DEVICE_READ_ONLY = Object.freeze({ lock: [0, 1], busy: [0, 1] });
export const CHANNEL_ITEMS = Object.freeze({
  chmixout: [0, 1], mixoutvolume: [0, 40], choutputtype: [0, 1], chvolume: [0, 40], chhpf: [0, 1], eqenable: [0, 1],
  compenable: [0, 1], compratio: [0, 5], compthreshold: [0, 60], compattack: [0, 9], comprelease: [0, 6], compgain: [0, 20],
  eqlastpreset: [0, 7], complastpreset: [0, 7],
});
export const CHANNEL_READ_ONLY = Object.freeze({ chmute: [0, 1] });
// items of the transmitter linked to a channel
export const TX_ITEMS = Object.freeze({ txmicgain: [0, 15], txinput: [0, 1], txmutemode: [0, 4], txled: [0, 1], txbattery: [0, 2], txtimeout: [0, 3] });
export const TX_READ_ONLY = Object.freeze({ txmute: [0, 1] });
const EQ_ITEMS = Object.freeze(['eqenable']);
const COMP_ITEMS = Object.freeze(['compenable', 'compratio', 'compthreshold', 'compattack', 'comprelease', 'compgain']);
// what a channel holds about its transmitter while none is linked
const NO_TX = () => ({ txModel: '', txDeviceId: '', txVersion: [], battery: null, usb: null, ...Object.fromEntries([...Object.keys(TX_ITEMS), ...Object.keys(TX_READ_ONLY)].map((k) => [k, null])) });
export const BAND_ITEMS = Object.freeze({ eqband: [0, 1], eqbandgain: [0, 72], eqbandfreq: [0, 480], eqbandq: [0, 31], eqbandtype: [0, 2] });

const ALL_DEVICE = { ...DEVICE_ITEMS, ...DEVICE_READ_ONLY };
const ALL_CHANNEL = { ...CHANNEL_ITEMS, ...CHANNEL_READ_ONLY, ...TX_ITEMS, ...TX_READ_ONLY };

export class Sys20Unit extends AtUnit {
  constructor({ host, port = PORT, model }) {
    super({ host, port, model, link: { timeoutMs: 10_000, idleMs: 30_000, serial: SERIAL, retryNak: [90] } });
    this.dev = { name: '', model: model.name, firmware: '', versions: [], system20Id: '', ip: {}, noticeAddress: '', noticePort: 0, receiverLinked: null, versionMismatch: null };
    this.ch = Array.from({ length: model.channels }, () => ({ bands: Array.from({ length: BANDS }, () => ({})), linked: false, txId: '', externalMic: null, ...NO_TX(), paired: [], rssi: null, af: null, comp: null }));
    this.netDraft = {}; // address settings chosen but not yet sent
    this.restartToken = 'rreboot';
    this.mixAf = null;
    // preset n is at [n - 1]: presets are numbered from 1, and 0 means none
    this.eqPresetNames = [];
    this.compPresetNames = [];
    this.recalling = new Set(); // `${kind}${ch}` while a recall of ours is being read back
    this.txReads = 0;
  }

  async start() {
    const model = await this.get('mymodel');
    const wire = model[0] ?? '';
    if (wire && wire !== this.model.wire) throw new Error(`the unit at ${this.host} is a ${wire}, not a ${this.model.name}`);
    this.dev.model = wire || this.model.name;
    this.dev.name = (await this.tryGet('myname'))?.[0] ?? '';
    await this.readDeviceItem('mydeviceid');
    await this.readNetwork();
    await this.listenOn(this.dev.noticeAddress, this.dev.noticePort);
    for (const item of Object.keys(ALL_DEVICE)) if (item !== 'mydeviceid' && item !== 'noticelevel') await this.readDeviceItem(item);
    this.dev.system20Id = (await this.tryGet('myid'))?.[0] ?? '';
    const versions = await this.tryGet('sys20version');
    if (versions) {
      this.dev.versions = versions;
      this.dev.firmware = versions[0] ?? '';
    }
    this.applyRusts(await this.tryGet('rusts'));
    for (let c = 1; c <= this.channelCount; c++) await this.readChannel(c);
    for (let p = 1; p <= EQ_PRESETS; p++) this.eqPresetNames[p - 1] = (await this.tryGet('eqpresetname', p))?.[1] ?? '';
    for (let p = 1; p <= COMP_PRESETS; p++) this.compPresetNames[p - 1] = (await this.tryGet('comppresetname', p))?.[1] ?? '';
    return { model: this.dev.model, firmware: this.dev.firmware };
  }

  /** `ipnet`: <mode>,<address>,<mask>,<gateway>,<discovery>,<mac>; mode 0 automatic, 1 static. */
  async readNetwork() {
    const ip = await this.tryGet('ipnet');
    if (ip) this.dev.ip = { mode: int(ip[0], 0, 1), address: ip[1] ?? '', mask: ip[2] ?? '', gateway: ip[3] ?? '', discovery: int(ip[4], 0, 1), mac: ip[5] ?? '' };
    this.dev.noticeAddress = (await this.tryGet('noticeaddress'))?.[0] ?? '';
    this.dev.noticePort = int((await this.tryGet('noticeportno'))?.[0], 1, 65535) ?? 0;
    await this.readDeviceItem('noticelevel');
  }

  async readDeviceItem(item) {
    const r = await this.tryGet(item);
    if (r) this.applyDevice(item, r);
  }

  async readChannel(c) {
    const ch = this.ch[c - 1];
    for (const item of [...Object.keys(CHANNEL_ITEMS), ...Object.keys(CHANNEL_READ_ONLY)]) this.applyChannel(item, await this.tryGet(item, c));
    for (let b = 1; b <= BANDS; b++) for (const item of Object.keys(BAND_ITEMS)) this.applyBand(item, await this.tryGet(item, c, b));
    this.applyPaired(await this.tryGet('multipairid', c));
    this.applyStsTx(await this.tryGet('ststx', c));
    if (ch.linked) await this.readTransmitter(c);
  }

  /**
   * What the transmitter linked to a channel reports about itself. A transmitter that
   * unlinks, or gives way to another, while it is being read is not kept: an answer
   * already on its way would otherwise be taken for the channel's present state.
   */
  async readTransmitter(c) {
    const ch = this.ch[c - 1];
    const read = (ch.txRead = ++this.txReads);
    const txId = ch.txId;
    const current = () => ch.txRead === read && ch.linked && ch.txId === txId;
    const model = (await this.tryGet('txmodel', c))?.[1] ?? '';
    if (current()) ch.txModel = model;
    const id = (await this.tryGet('txdeviceid', c))?.[1] ?? '';
    if (current()) ch.txDeviceId = id;
    for (const item of [...Object.keys(TX_ITEMS), ...Object.keys(TX_READ_ONLY)]) {
      const r = await this.tryGet(item, c);
      if (current()) this.applyChannel(item, r);
    }
    const v = await this.tryGet('txsys20version', c);
    if (current()) ch.txVersion = v ? v.slice(1) : [];
    const battery = await this.tryGet('levelbatttx', c);
    if (current()) this.applyBattery(battery);
  }

  /** The EQ or compressor of a channel as it is now, which a preset recall replaces at once. */
  async readProcessing(kind, c) {
    if (kind === 'eq') {
      for (const item of EQ_ITEMS) this.applyChannel(item, await this.tryGet(item, c));
      for (let b = 1; b <= BANDS; b++) for (const item of Object.keys(BAND_ITEMS)) this.applyBand(item, await this.tryGet(item, c, b));
    } else for (const item of COMP_ITEMS) this.applyChannel(item, await this.tryGet(item, c));
  }

  // -- applying what the unit says -------------------------------------------
  applyDevice(item, p) {
    const range = ALL_DEVICE[item];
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
    if (ch && v != null) ch[item] = v;
  }

  applyBand(item, p) {
    const ch = this.channelOf(p?.[0]);
    const b = int(p?.[1], 1, BANDS);
    const range = BAND_ITEMS[item];
    const v = int(p?.[2], range[0], range[1]);
    if (ch && b && v != null) ch.bands[b - 1][item] = v;
  }

  applyRusts(p) {
    if (!p) return;
    this.dev.receiverLinked = int(p[0], 0, 1);
    this.dev.versionMismatch = int(p[1], 0, 1);
  }

  /** <ch>, then four pairs of an 8-digit system ID and a 2-character transmitter ID; empty pairs are unused. */
  applyPaired(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length !== 9) return;
    ch.paired = [];
    for (let i = 0; i < 4; i++) if (p[1 + 2 * i] || p[2 + 2 * i]) ch.paired.push({ system20Id: p[1 + 2 * i], txId: p[2 + 2 * i] });
  }

  /** <ch>,<linked>,<transmitter id>,<external mic> */
  applyStsTx(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length < 2) return false;
    const linked = p[1] === '1';
    const txId = linked ? (p[2] ?? '') : '';
    const changed = ch.linked !== linked || ch.txId !== txId;
    ch.linked = linked;
    ch.txId = txId;
    ch.externalMic = linked ? int(p[3], 0, 1) : null;
    // nothing of the transmitter that was there is kept for the next one
    if (changed) Object.assign(ch, NO_TX());
    if (!linked) Object.assign(ch, { rssi: 0, af: 0 });
    return changed;
  }

  /** <ch>,<flag>,<level>,<text>,<usb>: level 0–4; usb 1 charging, 2 charge error. */
  applyBattery(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length !== 5) return;
    const usb = int(p[4], 0, 2);
    ch.usb = usb;
    ch.battery = usb === 2 ? null : int(p[2], 0, 4);
  }

  /** <mix AF>,<n>, then per channel: ch, flag, RF 0–7, AF 0–7, three walk-test values, three compressor meters 0–28. */
  applyLevels(p) {
    const n = int(p[1], 1, this.channelCount);
    if (!n || p.length !== 10 * n + 2) return;
    this.mixAf = int(p[0], 0, 7);
    for (let i = 0; i < n; i++) {
      const f = p.slice(2 + 10 * i, 12 + 10 * i);
      const ch = this.channelOf(f[0]);
      if (!ch) continue;
      ch.rssi = int(f[2], 0, 7);
      ch.af = int(f[3], 0, 7);
      ch.comp = [int(f[7], 0, 28), int(f[8], 0, 28), int(f[9], 0, 28)];
    }
  }

  onNotify(name, p, line) {
    // the group's other receivers send through this one; their lines are not this receiver's
    if (line && int(line.serial) !== RECEIVER_NO) return undefined;
    if (name === 'sys20levelall') {
      this.applyLevels(p);
      return this.metered();
    }
    if (name in ALL_DEVICE) this.applyDevice(name, p);
    else if (name === 'eqlastpreset' || name === 'complastpreset') {
      this.applyChannel(name, p);
      // a recall changes the channel's EQ or compressor, and this line is all that says so
      const kind = name === 'eqlastpreset' ? 'eq' : 'comp';
      const c = int(p[0], 1, this.channelCount);
      if (c && !this.recalling.has(`${kind}${c}`)) this.rereadProcessing(kind, c).then(() => this.changed(), () => {});
    } else if (name in ALL_CHANNEL) this.applyChannel(name, p);
    else if (name in BAND_ITEMS) this.applyBand(name, p);
    else if (name === 'myname') this.dev.name = p[0] ?? '';
    else if (name === 'rusts') this.applyRusts(p);
    else if (name === 'multipairid') this.applyPaired(p);
    else if (name === 'levelbatttx') this.applyBattery(p);
    else if (name === 'txdeviceid') {
      const ch = this.channelOf(p[0]);
      if (ch) ch.txDeviceId = p[1] ?? '';
    } else if (name === 'eqpresetname' || name === 'comppresetname') {
      const list = name === 'eqpresetname' ? this.eqPresetNames : this.compPresetNames;
      const n = int(p[0], 1, name === 'eqpresetname' ? EQ_PRESETS : COMP_PRESETS);
      if (n) list[n - 1] = p[1] ?? '';
    } else if (name === 'ststx') {
      const c = int(p[0], 1, this.channelCount);
      if (this.applyStsTx(p) && c && this.ch[c - 1].linked) {
        // a transmitter that has just linked is read in full
        this.readTransmitter(c).then(() => this.changed(), () => {});
      }
    } else if (name === 'ipnet' || name === 'noticeaddress' || name === 'noticeportno') {
      this.readNetwork().then(() => this.changed(), () => {});
      return undefined;
    } else return undefined;
    return this.changed();
  }

  ping() {
    return this.get('busy');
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

  async setBand(item, c, band, value) {
    await this.set(item, c, band, value);
    this.ch[c - 1].bands[band - 1][item] = value;
    return this.status;
  }

  async setName(name) {
    await this.set('myname', quoted(name, NAME_WIDTH));
    this.dev.name = name;
    return this.status;
  }

  async setTxDeviceId(c, id) {
    await this.set('txdeviceid', c, quoted(id, 2));
    this.ch[c - 1].txDeviceId = id;
    return this.status;
  }

  /** Read a channel's EQ or compressor again; a request made while one is running is run once more after it. */
  async rereadProcessing(kind, c) {
    const key = `${kind}${c}`;
    this.rereads ??= new Map();
    const running = this.rereads.get(key);
    if (running) {
      running.again = true;
      return running.done;
    }
    const job = { again: false, done: null };
    job.done = (async () => {
      try {
        do {
          job.again = false;
          await this.readProcessing(kind, c);
        } while (job.again && !this.closed);
      } finally {
        this.rereads.delete(key);
      }
    })();
    this.rereads.set(key, job);
    return job.done;
  }

  /**
   * Recall EQ or compressor preset `preset` (numbered from 1) on a channel, then read
   * back what it set.
   */
  async recallPreset(kind, c, preset) {
    const key = `${kind}${c}`;
    this.recalling.add(key);
    try {
      await this.req(`${kind}recallpreset`, c, preset);
      this.ch[c - 1][`${kind}lastpreset`] = preset;
      await this.readProcessing(kind, c);
    } finally {
      this.recalling.delete(key);
    }
    return this.status;
  }

  /**
   * `sipnet <mode>,<address>,<mask>,<gateway>,<discovery>`: with mode 0 the three
   * addresses are empty; a static address may leave the gateway empty. The receiver
   * takes the values into use when it restarts.
   */
  sendNetwork({ mode, address, mask, gateway }) {
    const discovery = this.dev.ip.discovery ?? 1;
    return this.set('ipnet', ...(mode === 1 ? [1, address, mask, gateway, discovery] : [0, '', '', '', discovery]));
  }

  /** The receiver's front panel flashes. */
  async identify() {
    await this.req('dflp', 1);
    return this.status;
  }

  /** The transmitter linked to a channel flashes. */
  async identifyTransmitter(c) {
    await this.req('txledflash', c);
    return this.status;
  }

  get status() {
    return {
      device: { ...this.dev, ip: shownNetwork(this), netDraft: this.netDraft, host: this.host, eqPresetNames: this.eqPresetNames, compPresetNames: this.compPresetNames, mixAf: this.mixAf },
      channels: this.ch.map((ch) => ({
        ...ch,
        txOn: ch.linked,
        bars: { rf: ch.linked ? ch.rssi : 0, af: ch.linked ? ch.af : 0, battery: ch.linked ? ch.battery : null },
      })),
    };
  }
}
