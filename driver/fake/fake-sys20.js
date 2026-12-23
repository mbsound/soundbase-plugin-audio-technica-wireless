// A stand-in ATW-R1440.

import { FakeDevice, need } from './fake-device.js';
import { fakeNetwork } from './fake-esw.js';
import { DEVICE_ITEMS, DEVICE_READ_ONLY, CHANNEL_ITEMS, CHANNEL_READ_ONLY, TX_ITEMS, TX_READ_ONLY, BAND_ITEMS, BANDS, EQ_PRESETS, COMP_PRESETS } from '../sys20/unit.js';

const pad = (s, n) => `"${String(s).slice(0, n).padEnd(n, ' ')}"`;
const DEVICE_DEFAULTS = { hdmode: 1, autolock: 0, mixout: 0, limiter: 60, mixoutputtype: 0, afmeter: 0, multitx: 0, dial: 0, mydeviceid: 0, noticelevel: 1, lock: 0, busy: 0 };
const CHANNEL_DEFAULTS = { chmixout: 1, mixoutvolume: 30, choutputtype: 0, chvolume: 20, chhpf: 0, eqenable: 0, compenable: 0, compratio: 1, compthreshold: 50, compattack: 3, comprelease: 3, compgain: 10, eqlastpreset: 0, complastpreset: 0, chmute: 0, txmicgain: 5, txinput: 0, txmutemode: 0, txled: 1, txbattery: 0, txtimeout: 0, txmute: 0 };
const BAND_DEFAULTS = [
  { eqband: 1, eqbandgain: 36, eqbandfreq: 16, eqbandq: 6, eqbandtype: 2 },
  { eqband: 1, eqbandgain: 36, eqbandfreq: 80, eqbandq: 6, eqbandtype: 2 },
  { eqband: 1, eqbandgain: 36, eqbandfreq: 400, eqbandq: 6, eqbandtype: 2 },
  { eqband: 1, eqbandgain: 36, eqbandfreq: 464, eqbandq: 6, eqbandtype: 2 },
];
const TX_MODELS = ['ATW-T1401', 'ATW-T1402', 'ATW-T1406', null];
const COMP_PRESET_ITEMS = ['compenable', 'compratio', 'compthreshold', 'compattack', 'comprelease', 'compgain'];
// the receiver that owns the address is number 1 of its group; the number is the header's serial field
const SERIAL = '0001';

export class FakeSys20 extends FakeDevice {
  constructor({ channels = 4 } = {}) {
    super();
    this.dev = { ...DEVICE_DEFAULTS };
    this.name = 'SYS20';
    this.eqNames = ['NEUTRAL', 'WARM', 'BRIGHT', 'USER4', 'USER5', 'USER6', 'USER7'];
    this.compNames = ['VOCAL', 'SPEECH', 'USER3', 'USER4', 'USER5', 'USER6'];
    this.ch = Array.from({ length: channels }, (_, i) => ({
      ...CHANNEL_DEFAULTS,
      bands: BAND_DEFAULTS.map((b) => ({ ...b })),
      txModel: TX_MODELS[i % TX_MODELS.length],
      txId: `A${i + 1}`,
      dectId: `ABCDEF0${i + 1}`,
      battery: 4 - (i % 4),
    }));
    // what each preset holds; presets are numbered from 1
    this.eqPresets = this.eqNames.map((_, i) => ({ eqenable: 1, bands: BAND_DEFAULTS.map((b, k) => ({ ...b, eqbandgain: 36 + (i === 1 && k === 0 ? 6 : 0) - (i === 2 && k === 3 ? 4 : 0) })) }));
    this.compPresets = this.compNames.map((_, i) => ({ compenable: 1, compratio: Math.min(5, i + 1), compthreshold: 50 - 5 * i, compattack: 3, comprelease: 3, compgain: 10 + i }));
    this.identified = 0;
    this.txIdentified = [];
    this.replyHeader = ` ${SERIAL} 00 NC `;
    this.build();
  }

  linked(ch) {
    return Boolean(ch.txModel);
  }

  /** Only lines addressed to this receiver's number are its own to answer. */
  onLine(socket, text) {
    const m = /^(\S+) [SO] (\S+) /.exec(text);
    if (m && m[2] !== SERIAL) {
      this.log.push(`${m[1]}@${m[2]}`);
      return;
    }
    super.onLine(socket, text);
  }

  notify(name, data) {
    if (!this.udp || this.silent || this.muted) return;
    this.udp.send(`MD n${name} ${this.notifySerial ?? SERIAL} 00 NC ${data}\r`, this.notifyPort, this.notifyHost, () => {});
  }

  /** Put a preset's contents on a channel; the receiver then says only which preset the channel has. */
  recall(kind, c, preset) {
    const ch = this.ch[c - 1];
    if (kind === 'eq') {
      const from = this.eqPresets[preset - 1];
      ch.eqenable = from.eqenable;
      ch.bands = from.bands.map((b) => ({ ...b }));
    } else for (const item of COMP_PRESET_ITEMS) ch[item] = this.compPresets[preset - 1][item];
    ch[`${kind}lastpreset`] = preset;
    this.notify(`${kind}lastpreset`, `${c},${preset}`);
  }

  build() {
    const h = this.handlers;
    const n = this.ch.length;
    const chOf = (p) => this.ch[need(p[0], 1, n) - 1];
    const value = (name, get, range, set) => {
      h[`g${name}`] = (p) => (p.length ? null : String(get()));
      if (set) {
        h[`s${name}`] = (p) => {
          if (p.length !== 1) return null;
          const v = need(p[0], range[0], range[1]);
          set(v);
          this.notify(name, String(v));
          return 'ACK';
        };
      }
    };
    for (const [item, range] of Object.entries(DEVICE_ITEMS)) value(item, () => this.dev[item], range, (v) => (this.dev[item] = v));
    for (const item of Object.keys(DEVICE_READ_ONLY)) value(item, () => this.dev[item]);
    const perChannel = (item, range, writable, needsTx) => {
      h[`g${item}`] = (p) => {
        if (p.length !== 1) return null;
        const ch = chOf(p);
        if (needsTx && !this.linked(ch)) return { nak: 61 };
        return `${p[0]},${ch[item]}`;
      };
      if (!writable) return;
      h[`s${item}`] = (p) => {
        if (p.length !== 2) return null;
        const ch = chOf(p);
        if (needsTx && !this.linked(ch)) return { nak: 61 };
        ch[item] = need(p[1], range[0], range[1]);
        this.notify(item, `${p[0]},${ch[item]}`);
        return 'ACK';
      };
    };
    for (const [item, range] of Object.entries(CHANNEL_ITEMS)) perChannel(item, range, true, false);
    for (const [item, range] of Object.entries(CHANNEL_READ_ONLY)) perChannel(item, range, false, false);
    for (const [item, range] of Object.entries(TX_ITEMS)) perChannel(item, range, true, true);
    for (const [item, range] of Object.entries(TX_READ_ONLY)) perChannel(item, range, false, true);
    for (const [item, range] of Object.entries(BAND_ITEMS)) {
      h[`g${item}`] = (p) => (p.length !== 2 ? null : `${p[0]},${p[1]},${chOf(p).bands[need(p[1], 1, BANDS) - 1][item]}`);
      h[`s${item}`] = (p) => {
        if (p.length !== 3) return null;
        const band = chOf(p).bands[need(p[1], 1, BANDS) - 1];
        band[item] = need(p[2], range[0], range[1]);
        this.notify(item, p.join(','));
        return 'ACK';
      };
    }
    h.gmymodel = () => `${pad('ATW-R1440', 16)},01`;
    h.gmyname = () => pad(this.name, 8);
    h.smyname = (p, ctx) => {
      if (!/^"[A-Z_+\-.#&0-9 ]{8}"$/.test(ctx.raw.trim())) return null;
      this.name = p[0];
      this.notify('myname', pad(this.name, 8));
      return 'ACK';
    };
    h.gmyid = () => '"0A1B2C3D"';
    h.gsys20version = () => ['1.0.0', '1.0.0', '1.0.0', '1.0.0', '1.0.0'].map((v) => pad(v, 12)).join(',');
    h.grusts = () => '1,0';
    fakeNetwork(this, { address: '192.0.2.20', mac: '00-00-5E-00-53-20' });
    h.gnoticeaddress = () => this.notifyHost;
    h.gnoticeportno = () => String(this.notifyPort);
    h.geqpresetname = (p) => (p.length !== 1 ? null : `${p[0]},${pad(this.eqNames[need(p[0], 1, EQ_PRESETS) - 1], 12)}`);
    h.gcomppresetname = (p) => (p.length !== 1 ? null : `${p[0]},${pad(this.compNames[need(p[0], 1, COMP_PRESETS) - 1], 12)}`);
    h.gmultipairid = (p) => {
      const ch = chOf(p);
      return `${p[0]},${this.linked(ch) ? `"${ch.dectId}","${ch.txId}"` : ','},,,,,,`;
    };
    h.gststx = (p) => {
      const ch = chOf(p);
      return this.linked(ch) ? `${p[0]},1,"${ch.dectId}",0` : `${p[0]},0,,`;
    };
    h.gtxmodel = (p) => {
      const ch = chOf(p);
      return this.linked(ch) ? `${p[0]},${pad(ch.txModel, 16)}` : { nak: 61 };
    };
    h.gtxdeviceid = (p) => {
      const ch = chOf(p);
      return this.linked(ch) ? `${p[0]},"${ch.txId}"` : { nak: 61 };
    };
    h.stxdeviceid = (p, ctx) => {
      const ch = chOf(p);
      if (!this.linked(ch)) return { nak: 61 };
      if (!/^\d,"[A-Z0-9]{2}"$/.test(ctx.raw.trim())) return null;
      ch.txId = p[1];
      this.notify('txdeviceid', `${p[0]},"${ch.txId}"`);
      return 'ACK';
    };
    h.gtxsys20version = (p) => (this.linked(chOf(p)) ? `${p[0]},${pad('1.0.0', 12)},${pad('1.0.0', 12)},${pad('1.0.0', 12)}` : { nak: 61 });
    h.glevelbatttx = (p) => {
      const ch = chOf(p);
      return this.linked(ch) ? `${p[0]},1,${ch.battery},"",0` : { nak: 61 };
    };
    const recall = (kind, presets) => (p) => {
      if (p.length !== 2) return null;
      this.recall(kind, this.ch.indexOf(chOf(p)) + 1, need(p[1], 1, presets));
      return 'ACK';
    };
    h.reqrecallpreset = recall('eq', EQ_PRESETS);
    h.rcomprecallpreset = recall('comp', COMP_PRESETS);
    h.rdflp = (p) => {
      need(p[0], 0, 1);
      this.identified += 1;
      return 'ACK';
    };
    h.rtxledflash = (p) => {
      const ch = chOf(p);
      if (!this.linked(ch)) return { nak: 61 };
      this.txIdentified.push(Number(p[0]));
      return 'ACK';
    };
  }

  /** Link or unlink the transmitter on a channel, as a pack switching on or off does. */
  setLinked(c, model) {
    const ch = this.ch[c - 1];
    ch.txModel = model;
    this.notify('ststx', model ? `${c},1,"${ch.dectId}",0` : `${c},0,,`);
  }

  /** Meters that move. */
  animate() {
    let t = 0;
    this.every(200, () => {
      if (!this.dev.noticelevel) return;
      t += 1;
      const parts = [String((t >> 1) % 8), String(this.ch.length)];
      this.ch.forEach((ch, i) => {
        if (!this.linked(ch)) return parts.push(`${i + 1},0,0,0,-120,0,0,0,0,0`);
        const rf = 4 + Math.round(3 * Math.sin((t + i * 7) / 9));
        const af = Math.max(0, Math.round(3.5 + 3.5 * Math.sin((t + i * 5) / 4)));
        return parts.push(`${i + 1},1,${rf},${af},${-90 + rf * 6},50,100,${af * 4},0,${af * 4}`);
      });
      this.notify('sys20levelall', parts.join(','));
    });
    return this;
  }
}
