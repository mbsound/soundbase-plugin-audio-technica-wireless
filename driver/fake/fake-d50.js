// Stand-in D50 Series units: a receiver (ATW-DR3240DAN, ATW-DR3240LK, ATW-DR3220LK)
// and a charger (ATW-CHG6, ATW-CHG7) with transmitters standing in its ports.

import { FakeDevice, need } from './fake-device.js';
import { fakeNetwork } from './fake-esw.js';
import { RECEIVERS, RX_BANDS, DEVICE_ITEMS, DANTE_ITEMS, CHANNEL_ITEMS, CHANNEL_READ_ONLY, BAND_ITEMS, TX_ITEMS, EQ_BANDS } from '../d50/unit.js';
import { CHARGERS, CHARGER_ITEMS, TX_PORT_ITEMS, DOCK_ADAPTER, txHas } from '../d50/charger.js';

const pad = (s, n) => `"${String(s).slice(0, n).padEnd(n, ' ')}"`;
const NAME = /^"[a-zA-Z_+\-.#&0-9 ]{8}"$/;
const NOT_LINKED = { nak: 61 };
const NOT_THERE = { nak: 11 };
const NO_SUCH_SETTING = { nak: 62 };

/** What the receiver and the charger answer alike. */
class FakeD50 extends FakeDevice {
  constructor(name) {
    super();
    this.name = name;
    this.dev = {};
    this.identified = 0;
  }

  /** A device item: `g<name>` answers the value, `s<name> <value>` sets it and is announced. */
  value(name, range, writable = true) {
    const h = this.handlers;
    h[`g${name}`] = (p) => (p.length ? null : String(this.dev[name]));
    if (!writable) return;
    h[`s${name}`] = (p) => {
      if (p.length !== 1) return null;
      this.dev[name] = need(p[0], range[0], range[1]);
      this.notify(name, String(this.dev[name]));
      return 'ACK';
    };
  }

  buildCommon() {
    const h = this.handlers;
    h.gmyname = (p) => (p.length ? null : pad(this.name, 8));
    h.smyname = (p, ctx) => {
      if (!NAME.test(ctx.raw.trim())) return null;
      this.name = p[0];
      this.notify('myname', pad(this.name, 8));
      return 'ACK';
    };
    h.gnoticeaddress = (p) => (p.length ? null : this.notifyHost);
    h.gnoticeportno = (p) => (p.length ? null : String(this.notifyPort));
    // acknowledged on the control port, answered on the notification socket
    h.rudpecho = (p) => {
      if (p.length) return null;
      this.notify('udpecho', '');
      return 'ACK';
    };
    h.rledflash = (p) => {
      if (p.length !== 1 || p[0] !== '0') return null;
      this.identified += 1;
      return 'ACK';
    };
  }
}

// ---------------------------------------------------------------------------
// Receiver
// ---------------------------------------------------------------------------

const RX_DEVICE = { mydeviceid: 0, diversity: 0, xlrchmixout: 0, mixlimiter: 60, sidetracksetting: 0, antpower: 1, freqaccess: 0, autolock: 0, controldial: 0, afmeter: 0, dantechmixout: 0 };
const RX_CHANNEL = {
  chmixout: 1, chmixlevel: 60, chrfmode: 0, inputchmute: 0, analoglevel: 60, analoginputlinemic: 0, digitallevel: 60, chled: 1,
  eqenable: 0, compenable: 0, compratio: 1, compthreshold: 50, compattack: 3, comprelease: 3, compgain: 10,
  security: 0, outputanalogchmute: 0, outputdigitalchmute: 0,
  txdeviceid: 0, txledcolor: 1, txmicgain: 60, txhpf: 0,
};
const RX_BAND_DEFAULTS = [
  { eqband: 1, eqbandgain: 36, eqbandfreq: 16, eqbandq: 6, eqbandtype: 2 },
  { eqband: 1, eqbandgain: 36, eqbandfreq: 80, eqbandq: 6, eqbandtype: 2 },
  { eqband: 1, eqbandgain: 36, eqbandfreq: 400, eqbandq: 6, eqbandtype: 2 },
  { eqband: 1, eqbandgain: 36, eqbandfreq: 464, eqbandq: 6, eqbandtype: 2 },
];
const LINKED_AT_START = ['ATW-DT3201', 'ATW-DT3202', 'ATW-DT3207', null];

export class FakeD50Receiver extends FakeD50 {
  constructor({ model = RECEIVERS.dr3240dan, band } = {}) {
    super('D50 RX');
    this.model = model;
    this.bandCode = band ?? (model.name === 'ATW-DR3240LK' ? 'HH1' : 'DF2');
    this.band = RX_BANDS[model.name][this.bandCode];
    this.dev = { ...RX_DEVICE };
    this.levelNotification = true; // the switch in the receiver's network settings
    this.ch = Array.from({ length: model.channels }, (_, i) => ({
      ...RX_CHANNEL,
      chled: 1 + (i % 7),
      statusLed: 1 + (i % 7),
      name: `CH ${i + 1}`,
      freqKHz: this.band.min + this.band.step * Math.min(8, Math.floor((this.band.max - this.band.min) / this.band.step / (model.channels + 1))) * (i + 1),
      group: 1,
      groupChannel: i + 1,
      backupKHz: this.band.min + this.band.step * 8 * (i + 5),
      bands: RX_BAND_DEFAULTS.map((b) => ({ ...b })),
      txModel: LINKED_AT_START[i % LINKED_AT_START.length],
      txdeviceid: i + 1,
      rfPower: 2,
      battery: 85 - 20 * i,
      life: '0230',
      usb: 0,
      txMuted: 0,
    }));
    // The frequency groups, where the band's are numbered: ten of sixty channels each.
    // Group 1 holds the channels' frequencies, group 2 a few more, group 3 is switched
    // off, the rest are empty.
    const { min, step } = this.band;
    this.plan = this.band.groups.length === 10 ? this.band.groups.map((_, g) => ({ enabled: g === 2 ? 0 : 1, khz: Array.from({ length: 60 }, (__, i) => (g === 0 && i < 12 ? min + step * 8 * (i + 1) : (g === 1 || g === 2) && i > 0 && i < 6 ? min + step * (100 * (g + 1) + i) : 0)) })) : null;
    this.build();
  }

  /** <group>,<a value>,<enabled>,<n>, then a frequency in Hz per channel, 0 where there is none. */
  planLine(g) {
    const { enabled, khz } = this.plan[g - 1];
    return [g, 0, enabled, khz.length, ...khz.map((k) => k * 1000)].join(',');
  }

  /** A group changed at the receiver. */
  panelGroup(g, patch) {
    Object.assign(this.plan[g - 1], patch);
    this.notify('prgr', this.planLine(g));
  }

  build() {
    this.buildCommon();
    const h = this.handlers;
    const n = this.ch.length;
    const chOf = (p) => this.ch[need(p[0], 1, n) - 1];
    const linked = (ch) => Boolean(ch.txModel);
    const { name: modelName, dante } = this.model;

    h.gmymodel = (p) => (p.length ? null : `"${modelName}","A1",${this.bandCode}`);
    h.gmacaddress = (p) => (p.length ? null : '00-00-5E-00-53-50,00-00-5E-00-53-51,00-00-5E-00-53-52');
    h.gserialnum = (p) => (p.length ? null : '"50000000001"');
    h.gversion = (p) => (p.length ? null : '"1.0.0","1.0.1","1.0.2","1.0.3"');
    h.srtc = (p, ctx) => (/^"\d{4}\/\d\d\/\d\d_\d\d:\d\d:\d\d"$/.test(ctx.raw.trim()) ? 'ACK' : null);
    for (const [item, range] of Object.entries(DEVICE_ITEMS)) this.value(item, range);
    if (dante) {
      for (const [item, range] of Object.entries(DANTE_ITEMS)) this.value(item, range);
      h.gdantedevicename = (p) => (p.length ? null : '"D50-RX-000001"');
    }

    const perChannel = (item, range, writable, needsTx) => {
      h[`g${item}`] = (p) => {
        if (p.length !== 1) return null;
        const ch = chOf(p);
        if (needsTx && !linked(ch)) return NOT_LINKED;
        return `${p[0]},${ch[item]}`;
      };
      if (!writable) return;
      h[`s${item}`] = (p) => {
        if (p.length !== 2) return null;
        const ch = chOf(p);
        ch[item] = need(p[1], range[0], range[1]);
        this.notify(item, `${p[0]},${ch[item]}`);
        return 'ACK';
      };
    };
    for (const [item, range] of Object.entries(CHANNEL_ITEMS)) perChannel(item, range, true, false);
    for (const [item, range] of Object.entries(CHANNEL_READ_ONLY)) perChannel(item, range, false, false);
    for (const [item, range] of Object.entries(TX_ITEMS)) perChannel(item, range, false, true);
    for (const [item, range] of Object.entries(BAND_ITEMS)) {
      h[`g${item}`] = (p) => (p.length !== 2 ? null : `${p[0]},${p[1]},${chOf(p).bands[need(p[1], 1, EQ_BANDS) - 1][item]}`);
      h[`s${item}`] = (p) => {
        if (p.length !== 3) return null;
        chOf(p).bands[need(p[1], 1, EQ_BANDS) - 1][item] = need(p[2], range[0], range[1]);
        return 'ACK';
      };
    }

    h.gchname = (p) => (p.length !== 1 ? null : `${p[0]},${pad(chOf(p).name, 8)}`);
    h.schname = (p, ctx) => {
      if (p.length !== 2 || !NAME.test(ctx.raw.trim().replace(/^\d+,/, ''))) return null;
      chOf(p).name = p[1];
      this.notify('chname', `${p[0]},${pad(p[1], 8)}`);
      return 'ACK';
    };
    // <ch>,<Hz>,<group>,<channel in the group>; a set carries the last two as two digits each
    const frequency = (ch) => `${ch.freqKHz * 1000},${ch.group},${ch.groupChannel}`;
    h.gchfreqctrl = (p) => (p.length !== 1 ? null : `${p[0]},${frequency(chOf(p))}`);
    h.schfreqctrl = (p) => {
      if (p.length !== 4 || !/^\d{2}$/.test(p[2]) || !/^\d{2}$/.test(p[3])) return null;
      const ch = chOf(p);
      const hz = need(p[1], this.band.min * 1000, this.band.max * 1000);
      if ((hz - this.band.min * 1000) % (this.band.step * 1000)) return null;
      // a group and channel are both given or both 00, and name the place that holds this frequency
      const [g, c] = [Number(p[2]), Number(p[3])];
      if ((g === 0) !== (c === 0)) return null;
      if (g && this.plan?.[g - 1]?.khz[c - 1] !== hz / 1000) return null;
      Object.assign(ch, { freqKHz: hz / 1000, group: g, groupChannel: c });
      this.notify('chfreqctrl', `${p[0]},${frequency(ch)}`);
      return 'ACK';
    };
    // the group is asked by its two-character name
    if (this.plan) {
      h.gprgr = (p) => {
        const g = p.length === 1 ? this.band.groups.indexOf(p[0]) + 1 : 0;
        return g ? this.planLine(g) : null;
      };
    }
    h.gbkupfreqsetting = (p) => (p.length !== 1 ? null : `${p[0]},${chOf(p).backupKHz * 1000},0,0`);
    h.gstsled = (p) => (p.length ? null : this.statusLeds());

    // the transmitter linked to a channel
    h.gtxmodel = (p) => (p.length !== 1 ? null : this.txModelLine(need(p[0], 1, n)));
    h.glevelbatttx = (p) => {
      if (p.length !== 1) return null;
      const ch = chOf(p);
      return linked(ch) ? this.batteryLine(Number(p[0])) : NOT_LINKED;
    };
    h.gstsmute = (p) => (p.length ? null : this.muteLine());
    h.gtxrfpower = (p) => {
      if (p.length !== 1) return null;
      const ch = chOf(p);
      return linked(ch) ? `${p[0]},${ch.rfPower},${ch.rfPower}` : NOT_LINKED;
    };
  }

  txModelLine(c) {
    const ch = this.ch[c - 1];
    return ch.txModel ? `${c},"${ch.txModel}",${this.bandCode}` : `${c},"",`;
  }

  batteryLine(c) {
    const ch = this.ch[c - 1];
    return `${c},1,${ch.battery},${ch.life},${ch.usb}`;
  }

  muteLine() {
    return [this.ch.length, ...this.ch.map((ch, i) => `${i + 1},0,${ch.txMuted}`)].join(',');
  }

  statusLeds() {
    return [this.ch.length, ...this.ch.map((ch, i) => `${i + 1},0,${ch.statusLed},0,0`)].join(',');
  }

  /** Link or unlink the transmitter on a channel, as a pack switching on or off does. */
  setLinked(c, model) {
    this.ch[c - 1].txModel = model;
    this.notify('txmodel', this.txModelLine(c));
  }

  /** A channel item changed at the front panel. */
  panel(item, c, value) {
    this.ch[c - 1][item] = value;
    this.notify(item, `${c},${value}`);
  }

  /** A band of a channel's equalizer changed at the front panel: the receiver announces the EQ as a whole. */
  panelEq(c, band, item, value) {
    this.ch[c - 1].bands[band - 1][item] = value;
    this.notify('eqsetting', `${c},0`);
  }

  /** The linked transmitter's mute switch. */
  setTxMuted(c, muted) {
    this.ch[c - 1].txMuted = muted ? 1 : 0;
    this.notify('stsmute', this.muteLine());
  }

  /** The linked transmitter's battery. */
  setBattery(c, percent, life = '0100', usb = 0) {
    Object.assign(this.ch[c - 1], { battery: percent, life, usb });
    this.notify('levelbatttx', this.batteryLine(c));
  }

  /** Meters that move, while level notification is on. */
  animate() {
    let t = 0;
    this.every(200, () => {
      if (!this.levelNotification) return;
      t += 1;
      const parts = [String((t >> 1) % 7), String(this.ch.length)];
      this.ch.forEach((ch, i) => {
        if (!ch.txModel) return parts.push(`${i + 1},0,0,0,0,0,0,0,0,0,0`);
        const rf = 4 + Math.round(3 * Math.sin((t + i * 7) / 9));
        const af = Math.max(0, Math.round(3 + 3 * Math.sin((t + i * 5) / 4)));
        const quality = i === 2 && t % 40 > 34 ? 6 : 5;
        return parts.push(`${i + 1},1,${rf},${Math.max(1, rf - 1)},${af},${quality},${rf * 10},${rf * 10 - 5},${af},0,${af}`);
      });
      this.notify('leveld2', parts.join(','));
    });
    return this;
  }
}

// ---------------------------------------------------------------------------
// Charger
// ---------------------------------------------------------------------------

const TX_DEFAULTS = {
  txdeviceid: 0, txmicgain: 60, txhpf: 0, txrfmode: 0, txfreqaccess: 0, txautolock: 0, txsensitivity: 0, txmicinst: 0,
  txmutedefault: 0, txunmutecolor: 1, txmutecolor: 0, txmutemode: 0,
};
let serials = 0;
const docked = (model, extra = {}) => ({
  model, band: 'DF2', serial: `T${String(++serials).padStart(7, '0')}`, name: 'TX', rfPower: 3, freqKHz: 470125 + 400 * serials,
  battery: 40, cycles: 12, health: 98, timeToFull: '0130', temperature: 27, error: '0000', ...TX_DEFAULTS, ...extra,
});

export class FakeD50Charger extends FakeD50 {
  constructor({ model = CHARGERS.chg6, units = 2 } = {}) {
    super('D50 CHG');
    this.model = model;
    this.units = units;
    this.dev = { mydeviceid: 0, ledoff: 0, chgalert: 1 };
    this.ports = Array.from({ length: units * model.portsPerUnit }, () => null);
    this.ports[0] = docked('ATW-DT3201', { name: 'VOCAL 1', txdeviceid: 1 });
    this.ports[1] = docked('ATW-DT3207', { name: 'TABLE 1', txdeviceid: 2, battery: 100, timeToFull: '0000' });
    if (this.ports.length > 3) this.ports[3] = docked(DOCK_ADAPTER, { battery: 999, timeToFull: '9959' });
    this.txIdentified = [];
    this.build();
  }

  /** Join units to the charger, or take some off: the ports follow, and nothing is announced. */
  setUnits(units) {
    this.units = units;
    const count = units * this.model.portsPerUnit;
    while (this.ports.length < count) this.ports.push(null);
    this.ports.length = count;
  }

  build() {
    this.buildCommon();
    const h = this.handlers;
    const portNo = (p) => need(p[0], 1, this.ports.length);
    fakeNetwork(this, { fields: 4, address: '192.0.2.60', mac: '00-00-5E-00-53-60' });
    /** The transmitter in a port, or the refusal the charger gives instead. */
    const txOf = (p, item) => {
      const tx = this.ports[portNo(p) - 1];
      if (!tx) throw NOT_THERE;
      if (tx.model === DOCK_ADAPTER || (item && !txHas(tx.model, item))) throw NO_SUCH_SETTING;
      return tx;
    };
    const guarded = (fn) => (p, ctx) => {
      try {
        return fn(p, ctx);
      } catch (err) {
        if (err === NOT_THERE || err === NO_SUCH_SETTING) return err;
        throw err;
      }
    };

    h.gmymodel = (p) => (p.length ? null : `"${this.model.name}","",""`);
    h.gchgarray = (p) => (p.length ? null : String(this.units));
    h.gchgserialnum = (p) => (p.length ? null : Array.from({ length: 4 }, (_, i) => (i < this.units ? `"C000000000${i + 1}"` : '""')).join(','));
    h.gchgversion = (p) => (p.length ? null : Array.from({ length: this.units }, () => '"1.0.0"').join(','));
    for (const [item, range] of Object.entries(CHARGER_ITEMS)) this.value(item, range);

    h.gtxmodel = (p) => {
      if (p.length !== 1) return null;
      const tx = this.ports[portNo(p) - 1];
      return tx ? `${p[0]},"${tx.model}",${tx.band}` : `${p[0]},"",`;
    };
    h.gtxserialnum = (p) => {
      if (p.length !== 1) return null;
      const tx = this.ports[portNo(p) - 1];
      return tx ? `${p[0]},"${tx.serial}"` : NOT_THERE;
    };
    h.glevelbatt = (p) => (p.length !== 1 ? null : this.batteryLine(portNo(p)));
    h.gtxversion = (p) => {
      if (p.length !== 1) return null;
      return this.ports[portNo(p) - 1] ? `${p[0]},"1.0.0","1.0.0","1.0.0"` : NOT_THERE;
    };
    h.gtxname = guarded((p) => (p.length !== 1 ? null : `${p[0]},${pad(txOf(p).name, 8)}`));
    h.stxname = guarded((p, ctx) => {
      if (p.length !== 2 || !NAME.test(ctx.raw.trim().replace(/^\d+,/, ''))) return null;
      txOf(p).name = p[1];
      this.notify('txname', `${p[0]},${pad(p[1], 8)}`);
      return 'ACK';
    });
    for (const [item, range] of Object.entries(TX_PORT_ITEMS)) {
      h[`g${item}`] = guarded((p) => (p.length !== 1 ? null : `${p[0]},${txOf(p, item)[item]}`));
      h[`s${item}`] = guarded((p) => {
        if (p.length !== 2) return null;
        // the device ID comes as three digits
        if (item === 'txdeviceid' && !/^\d{3}$/.test(p[1])) return null;
        const tx = txOf(p, item);
        tx[item] = need(p[1], range[0], range[1]);
        this.notify(item, `${p[0]},${tx[item]}`);
        return 'ACK';
      });
    }
    h.gtxrfpower = guarded((p) => (p.length !== 1 ? null : `${p[0]},${txOf(p).rfPower},${txOf(p).rfPower}`));
    h.stxrfpower = guarded((p) => {
      if (p.length !== 2) return null;
      const tx = txOf(p);
      tx.rfPower = need(p[1], 0, 3);
      this.notify('txrfpower', `${p[0]},${tx.rfPower},${tx.rfPower}`);
      return 'ACK';
    });
    h.gtxfrequency = guarded((p) => (p.length !== 1 ? null : `${p[0]},${txOf(p).freqKHz * 1000},0,0`));
    h.rtxledflash = guarded((p) => {
      if (p.length !== 2 || p[1] !== '0') return null;
      txOf(p);
      this.txIdentified.push(Number(p[0]));
      return 'ACK';
    });
  }

  /** <port>,<occupied>,<percent>,<cycles>,<health>,<time to full>,<°C>,<error> */
  batteryLine(port) {
    const tx = this.ports[port - 1];
    return tx ? `${port},1,${tx.battery},${tx.cycles},${tx.health},${tx.timeToFull},${tx.temperature},${tx.error}` : `${port},0,0,0,0,0000,0,0000`;
  }

  /** Put a transmitter into a port. */
  dock(port, model, extra) {
    this.ports[port - 1] = docked(model, extra);
    this.notify('levelbatt', this.batteryLine(port));
  }

  /** Take whatever stands in a port out. */
  undock(port) {
    this.ports[port - 1] = null;
    this.notify('levelbatt', this.batteryLine(port));
  }

  /** A charge fault on a port, as four hex digits; '0000' clears it. */
  setError(port, code) {
    this.ports[port - 1].error = code;
    this.notify('levelbatt', this.batteryLine(port));
  }

  /** Batteries that fill. */
  animate() {
    this.every(1000, () => {
      this.ports.forEach((tx, i) => {
        if (!tx) return;
        if (tx.battery < 100) {
          tx.battery += 1;
          const minutes = (100 - tx.battery) * 2;
          tx.timeToFull = `${String(Math.floor(minutes / 60)).padStart(2, '0')}${String(minutes % 60).padStart(2, '0')}`;
        }
        this.notify('levelbatt', this.batteryLine(i + 1));
      });
    });
    return this;
  }
}
