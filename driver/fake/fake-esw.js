// Stand-in Engineered Sound Wireless units: a receiver (ESW-R4180 / ESW-R4180DAN) and
// a networked charger (a chain of ESW-CHG4 / ESW-CHG5 bodies).

import { FakeDevice, need } from './fake-device.js';
import {
  RX_DEVICE_ITEMS, RX_DEVICE_READ_ONLY, RX_CHANNEL_ITEMS, RX_CHANNEL_READ_ONLY, RX_TX_ITEMS, RX_TX_READ_ONLY,
  CHG_DEVICE_ITEMS, CHG_TX_ITEMS, CHG_TX_READ_ONLY, BODIES, TX_KINDS, NO_ID,
} from '../esw/unit.js';
import { isIpv4 } from '../common/wire.js';
import { isHostAddress, isSubnetMask } from '../common/network.js';

const pad = (s, n = 16) => `"${String(s).slice(0, n).padEnd(n, ' ')}"`;
// text parameters arrive in double quotes, padded to exactly 16 characters
const TEXT16 = '"([\\x20\\x21\\x23-\\x7e]{16})"';
const DEVICE_TEXT = new RegExp(`^${TEXT16}$`);
const INDEXED_TEXT = new RegExp(`^(\\d+),${TEXT16}$`);
const trimEnd = (s) => s.replace(/ +$/, '');

/**
 * The address settings of a stand-in: `g<name>` answers them, `s<name>` stores new ones,
 * and the restart request `r<restart>` brings what was stored into use and drops every
 * connection, as a unit that restarts does.
 *   five fields   <mode>,<address>,<mask>,<gateway>,<discovery>; mode 0 carries three empty
 *                 addresses, mode 1 may leave the gateway empty; the answer adds the MAC
 *   four fields   <mode>,<address>,<mask>,<gateway>, all three always given; the answer adds the MAC
 */
export function fakeNetwork(fake, { name = 'ipnet', restart = 'reboot', fields = 5, address = '192.0.2.30', mac = '00-00-5E-00-53-30', announce = null } = {}) {
  const h = fake.handlers;
  fake.leased = { address, mask: '255.255.255.0', gateway: '192.0.2.1' }; // what the network hands out
  fake.net = { mode: 0, ...fake.leased, discovery: 1, mac };
  fake.netStored = null;
  fake.restarts = 0;
  h[`g${name}`] = (p) => {
    if (p.length) return null;
    const n = fake.net;
    return [n.mode, n.address, n.mask, n.gateway, ...(fields === 5 ? [n.discovery] : []), n.mac].join(',');
  };
  h[`s${name}`] = (p) => {
    if (p.length !== fields) return null;
    const mode = need(p[0], 0, 1);
    const [, a, m, g] = p;
    const given = (mode === 1 || fields === 4) && isHostAddress(a) && isSubnetMask(m) && (isIpv4(g) || (g === '' && fields === 5));
    const empty = fields === 5 && mode === 0 && a === '' && m === '' && g === '';
    if (!given && !empty) return null;
    fake.netStored = { mode, ...(mode === 1 ? { address: a, mask: m, gateway: g } : {}), ...(fields === 5 ? { discovery: need(p[4], 0, 1) } : {}) };
    return 'ACK';
  };
  h[`r${restart}`] = (p) => {
    if (p.length) return null;
    setTimeout(() => {
      if (fake.netStored) fake.net = { ...fake.net, ...(fake.netStored.mode === 0 ? fake.leased : {}), ...fake.netStored };
      fake.netStored = null;
      fake.restarts += 1;
      if (announce) fake.notify(...announce);
      fake.hangUp();
    }, 5);
    return 'ACK';
  };
}

/** What both kinds of unit answer in the same way. */
class FakeEsw extends FakeDevice {
  constructor() {
    super();
    this.name = '';
    this.location = '';
    this.dev = {};
    this.identified = 0;
    this.txIdentified = [];
  }

  /** A whole-number item of the unit itself. */
  value(name, range, writable) {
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

  /** A 16-character text item of the unit itself. */
  text(name, field) {
    const h = this.handlers;
    h[`g${name}`] = (p) => (p.length ? null : pad(this[field]));
    h[`s${name}`] = (p, ctx) => {
      const m = DEVICE_TEXT.exec(ctx.raw);
      if (!m) return null;
      this[field] = trimEnd(m[1]);
      this.notify(name, pad(this[field]));
      return 'ACK';
    };
  }

  buildCommon(lastFlash) {
    const h = this.handlers;
    this.text('myname', 'name');
    this.text('locationname', 'location');
    fakeNetwork(this);
    h.gnoticeaddress = (p) => (p.length ? null : this.notifyHost);
    h.gnoticeportno = (p) => (p.length ? null : String(this.notifyPort));
    // the echo is acknowledged first and then sent as a notification
    h.rudpecho = (p) => {
      if (p.length) return null;
      setTimeout(() => this.notify('udpecho', ''), 5);
      return 'ACK';
    };
    h.rledflash = (p) => {
      if (p.length !== 2) return null;
      need(p[0], 0, typeof lastFlash === 'function' ? lastFlash() : lastFlash);
      need(p[1], 1, 1);
      this.identified += 1;
      return 'ACK';
    };
  }
}

// ---------------------------------------------------------------------------
// Receiver
// ---------------------------------------------------------------------------

const RX_DEVICE_DEFAULTS = { hdmode: 1, rfpower: 3, ledoff: 0, mydeviceid: 0, noticelevel: 1, mixout: 0 };
const RX_CHANNEL_DEFAULTS = { chmute: 0, chvolume: 30, chhpf: 0, chafmetersetting: 1, chmixout: 0 };
const linkedTx = (i, kind) => ({ kind, id: `A1B2C3D4${String(i + 1).padStart(2, '0')}`, name: `MIC ${i + 1}`, location: '', txmicgain: 4, txintmicgain: 4, txmicpolar: 1, txmutedisable: 0, txmutemode: 0, txmutedefault: 0, mute: 0, external: 0, level: 95 - 12 * i, life: `0${7 - i}30`, usb: 0 });

export class FakeEswReceiver extends FakeEsw {
  /** `mode` is the region, two hex digits. */
  constructor({ model = 'ESW-R4180DAN', dante = true, channels = 8, mode = '01' } = {}) {
    super();
    Object.assign(this, { model, dante, mode, name: 'ESW RX', location: 'HALL' });
    this.dev = { ...RX_DEVICE_DEFAULTS };
    this.ch = Array.from({ length: channels }, (_, i) => ({ ...RX_CHANNEL_DEFAULTS, name: `CH ${i + 1}`, tx: i < 5 ? linkedTx(i, i % TX_KINDS.length) : null }));
    this.build();
  }

  build() {
    const h = this.handlers;
    const n = this.ch.length;
    const chOf = (p) => this.ch[need(p[0], 1, n) - 1];
    this.buildCommon(0);
    h.gmymodel = (p) => (p.length ? null : `${pad(this.model)},${this.mode}`);
    h.gmyid = (p) => (p.length ? null : '"00A1B2C3D4"');
    h.gmyversion = (p) => (p.length ? null : ['001.002.003', '001.000.001', '001.000.002', '001.000.003', '001.000.004', '001.000.005'].map((v) => pad(v, 12)).join(','));
    for (const [item, range] of Object.entries(RX_DEVICE_ITEMS)) this.value(item, range, true);
    for (const [item, range] of Object.entries(RX_DEVICE_READ_ONLY)) this.value(item, range, false);

    const perChannel = (item, range, writable, needsTx) => {
      const where = (ch) => (needsTx ? ch.tx : ch);
      h[`g${item}`] = (p) => {
        if (p.length !== 1) return null;
        const ch = chOf(p);
        if (needsTx && !ch.tx) return { nak: 61 };
        return `${Number(p[0])},${where(ch)[item]}`;
      };
      if (!writable) return;
      h[`s${item}`] = (p) => {
        if (p.length !== 2) return null;
        const ch = chOf(p);
        if (needsTx && !ch.tx) return { nak: 61 };
        // only the ESW-T4101 has an internal microphone
        if (item === 'txintmicgain' && ch.tx.kind !== 0) return { nak: 62 };
        where(ch)[item] = need(p[1], range[0], range[1]);
        this.notify(item, `${Number(p[0])},${where(ch)[item]}`);
        return 'ACK';
      };
    };
    for (const [item, range] of Object.entries(RX_CHANNEL_ITEMS)) perChannel(item, range, true, false);
    for (const [item, range] of Object.entries(RX_CHANNEL_READ_ONLY)) perChannel(item, range, false, false);
    for (const [item, range] of Object.entries(RX_TX_ITEMS)) perChannel(item, range, true, true);
    for (const [item, range] of Object.entries(RX_TX_READ_ONLY)) perChannel(item, range, false, true);

    h.gchname = (p) => (p.length !== 1 ? null : `${Number(p[0])},${pad(chOf(p).name)}`);
    h.schname = (p, ctx) => {
      const m = INDEXED_TEXT.exec(ctx.raw);
      if (!m) return null;
      const ch = chOf([m[1]]);
      ch.name = trimEnd(m[2]);
      this.notify('chname', `${Number(m[1])},${pad(ch.name)}`);
      return 'ACK';
    };
    h.gststx = (p) => (p.length !== 1 ? null : this.stsTx(need(p[0], 1, n)));
    h.gstsmute = (p) => (p.length !== 1 ? null : this.stsMute(need(p[0], 1, n)));
    h.gtxid = (p) => (p.length !== 1 ? null : `${Number(p[0])},"${chOf(p).tx?.id ?? NO_ID}"`);
    const ofTx = (fn) => (p) => {
      if (p.length !== 1) return null;
      const ch = chOf(p);
      return ch.tx ? `${Number(p[0])},${fn(ch.tx)}` : { nak: 61 };
    };
    h.gtxkind = ofTx((tx) => tx.kind);
    h.gtxname = ofTx((tx) => pad(tx.name));
    h.gtxlocationname = ofTx((tx) => pad(tx.location));
    h.glevelbatttx = ofTx((tx) => `1,${tx.level},${tx.life},${tx.usb}`);
    h.rtxledflash = (p) => {
      if (p.length !== 2) return null;
      const ch = chOf(p);
      need(p[1], 1, 1);
      if (!ch.tx) return { nak: 61 };
      this.txIdentified.push(Number(p[0]));
      return 'ACK';
    };
    if (this.dante) {
      h.gdantenet = (p) => (p.length ? null : '0,192.0.2.31,255.255.255.0,192.0.2.1,00-00-5E-00-53-31,0');
      h.gdantedevicename = (p) => (p.length ? null : '"ESW-R4180DAN-000001"');
      h.gdantemodelname = (p) => (p.length ? null : '"ESW-R4180DAN"');
      h.gdanteversion = (p) => (p.length ? null : '"4.2.0.1","1.0.0.0"');
      h.gdantechannellabel = (p) => (p.length !== 1 ? null : `${need(p[0], 1, n)},"RX ${Number(p[0])}"`);
    }
  }

  stsTx(c) {
    const { tx } = this.ch[c - 1];
    return tx ? `${c},1,"${tx.id}",${tx.external}` : `${c},0,"${NO_ID}",0`;
  }

  stsMute(c) {
    const ch = this.ch[c - 1];
    return `${c},${ch.chmute},${ch.tx?.mute ?? 0}`;
  }

  /** Link a transmitter of a kind (0-3) to a channel, or unlink it with null, as a pack switching on or off does. */
  setLinked(c, kind) {
    const ch = this.ch[c - 1];
    ch.tx = kind == null ? null : linkedTx(c - 1, kind);
    this.notify('txid', `${c},"${ch.tx?.id ?? NO_ID}"`);
    this.notify('ststx', this.stsTx(c));
  }

  /** A channel value changed at the receiver itself. */
  frontPanel(item, c, value) {
    this.ch[c - 1][item] = value;
    this.notify(item, `${c},${value}`);
  }

  /** The mute switch on a channel's transmitter was pressed. */
  setTxMute(c, on) {
    const { tx } = this.ch[c - 1];
    if (!tx) return;
    tx.mute = on ? 1 : 0;
    this.notify('stsmute', this.stsMute(c));
  }

  /** A battery report for a channel's transmitter. */
  sendBattery(c) {
    const { tx } = this.ch[c - 1];
    if (tx) this.notify('levelbatttx', `${c},1,${tx.level},${tx.life},${tx.usb}`);
  }

  /** Meters that move, and battery reports now and then. */
  animate() {
    let t = 0;
    this.every(200, () => {
      if (!this.dev.noticelevel) return;
      t += 1;
      const parts = [String((t >> 1) % 17), String(this.ch.length)];
      this.ch.forEach((ch, i) => {
        if (!ch.tx) return parts.push(`${i + 1},0,0,0`);
        const rf = 8 + Math.round(5 * Math.sin((t + i * 7) / 9));
        const af = Math.max(0, Math.round(8 + 8 * Math.sin((t + i * 5) / 4)));
        return parts.push(`${i + 1},1,${rf},${af}`);
      });
      this.notify('levelall', parts.join(','));
    });
    this.every(2000, () => this.ch.forEach((ch, i) => this.sendBattery(i + 1)));
    return this;
  }
}

// ---------------------------------------------------------------------------
// Charger
// ---------------------------------------------------------------------------

const dockedTx = (n, model = 'ESW-T4106', name = `MIC ${n}`) => ({ model, id: `B1C2D3E4${String(n).padStart(2, '0')}`, version: '001.000.000', name, location: '', txmicgain: 4, txintmicgain: 4, txmicpolar: 1, txbattalert: 0, txmutemode: 0, txmutedefault: 0, txmutecolor: 1, txunmutecolor: 2, txmutedisable: 0, level: 40 + 10 * n, cycles: 12 * n, health: 100 - n, time: '0110', temp: 24 + n, error: '0000' });
// what a port without a transmitter answers
const EMPTY_TX = { txmicgain: 0, txintmicgain: 0, txmicpolar: 1, txbattalert: 1, txmutemode: 0, txmutedefault: 0, txmutecolor: 0, txunmutecolor: 0, txmutedisable: 0 };
const digit = (tx) => /T410(\d)/.exec(tx.model)?.[1];
// which transmitter models have which settings
const FITS = { txintmicgain: ['1'], txmicpolar: ['6'], txmutemode: ['6', '7'], txmutedefault: ['6', '7'], txmutecolor: ['6', '7'], txunmutecolor: ['6', '7'] };

export class FakeEswCharger extends FakeEsw {
  /** `bodies`: the chain, one code per place (1 an ESW-CHG4 with 2 ports, 2 an ESW-CHG5 with 4). */
  constructor({ model = 'ESW-CHG4-CHG5', bodies = [2] } = {}) {
    super();
    Object.assign(this, { model, name: 'ESW CHG', location: 'RACK', linkId: '00A1B2C3D4' });
    this.dev = { ledoff: 0, chglinkbtnlock: 0, mydeviceid: 0 };
    this.ports = [];
    this.notAnswering = 0; // how many more times a just-docked transmitter's ID and model are refused
    this.chain(bodies);
    this.build();
  }

  /** Chain bodies to the charger, or take some off: the ports follow, and nothing is announced. */
  chain(bodies) {
    this.codes = [...bodies, 0, 0, 0, 0].slice(0, 4);
    this.portCount = this.codes.reduce((sum, code) => sum + (BODIES[code]?.ports ?? 0), 0);
    this.ports.length = Math.min(this.ports.length, this.portCount);
    for (let i = this.ports.length; i < this.portCount; i++) this.ports.push({ ch: i + 1, tx: i % 2 === 0 ? dockedTx(i + 1, i === 0 ? 'ESW-T4106' : 'ESW-T4101') : null });
  }

  build() {
    const h = this.handlers;
    const portOf = (p) => this.ports[need(p[0], 1, this.portCount) - 1];
    this.buildCommon(() => this.portCount);
    h.gmymodel = (p) => (p.length ? null : `${pad(this.model)},${this.portCount}`);
    h.gchgdevicearray = (p) => (p.length ? null : this.codes.join(','));
    h.gchgversionarray = (p) => (p.length ? null : this.codes.map((code) => (code ? pad('001.002.000', 12) : '"---.---.--- "')).join(','));
    for (const [item, range] of Object.entries(CHG_DEVICE_ITEMS)) this.value(item, range, true);
    h.gchglinkid = (p) => (p.length ? null : `"${this.linkId}"`);
    h.gchgportch = (p) => (p.length !== 1 ? null : `${Number(p[0])},${portOf(p).ch}`);
    // a transmitter that has only just been put in may not answer the charger yet
    const reached = (reply) => (p) => {
      if (p.length !== 1) return null;
      const port = portOf(p);
      if (port.tx && this.notAnswering > 0) {
        this.notAnswering -= 1;
        return { nak: 9 };
      }
      return `${Number(p[0])},${reply(port)}`;
    };
    h.gtxid = reached((port) => `"${port.tx?.id ?? NO_ID}"`);
    h.gtxmodel = reached((port) => pad(port.tx?.model ?? ''));
    h.gtxversion = (p) => (p.length !== 1 ? null : `${Number(p[0])},${pad(portOf(p).tx?.version ?? '000.000.000', 12)}`);
    h.gtxname = (p) => (p.length !== 1 ? null : `${Number(p[0])},${pad(portOf(p).tx?.name ?? '')}`);
    h.gtxlocationname = (p) => (p.length !== 1 ? null : `${Number(p[0])},${pad(portOf(p).tx?.location ?? '')}`);
    h.stxname = (p, ctx) => {
      const m = INDEXED_TEXT.exec(ctx.raw);
      if (!m) return null;
      const { tx } = portOf([m[1]]);
      if (!tx) return { nak: 9 };
      tx.name = trimEnd(m[2]);
      this.notify('txname', `${Number(m[1])},${pad(tx.name)}`);
      return 'ACK';
    };
    const txItem = (item, range, writable) => {
      h[`g${item}`] = (p) => (p.length !== 1 ? null : `${Number(p[0])},${(portOf(p).tx ?? EMPTY_TX)[item]}`);
      if (!writable) return;
      h[`s${item}`] = (p) => {
        if (p.length !== 2) return null;
        const { tx } = portOf(p);
        if (!tx) return { nak: 9 };
        if (FITS[item] && !FITS[item].includes(digit(tx))) return { nak: 62 };
        tx[item] = need(p[1], range[0], range[1]);
        this.notify(item, `${Number(p[0])},${tx[item]}`);
        return 'ACK';
      };
    };
    for (const [item, range] of Object.entries(CHG_TX_ITEMS)) txItem(item, range, true);
    for (const [item, range] of Object.entries(CHG_TX_READ_ONLY)) txItem(item, range, false);
    h.glevelbatt = (p) => (p.length !== 1 || !portOf(p) ? null : this.battery(Number(p[0])));
    h.rtxledflash = (p) => {
      if (p.length !== 2) return null;
      const { tx } = portOf(p);
      need(p[1], 1, 1);
      if (!tx) return { nak: 9 };
      this.txIdentified.push(Number(p[0]));
      return 'ACK';
    };
  }

  /** A port's battery report; one without a transmitter reports nothing valid. */
  battery(n) {
    const { tx } = this.ports[n - 1];
    return tx ? `${n},1,${tx.level},${tx.cycles},${tx.health},${tx.time},${tx.temp},${tx.error}` : `${n},0,0,0,0,0000,0,0000`;
  }

  /** A transmitter is put into a port: nothing announces it but the port's next battery report. */
  dock(n, model = 'ESW-T4107', name = `MIC ${n}`) {
    this.ports[n - 1].tx = dockedTx(n, model, name);
    this.sendBattery(n);
  }

  /** A transmitter is taken out of a port. */
  undock(n) {
    this.ports[n - 1].tx = null;
    this.sendBattery(n);
  }

  /** A port's battery report, as the charger sends for every port in turn. */
  sendBattery(n) {
    this.notify('levelbatt', this.battery(n));
  }

  /** Batteries that fill up. */
  animate() {
    this.every(2000, () => {
      this.ports.forEach((port, i) => {
        if (!port.tx) return this.sendBattery(i + 1);
        port.tx.level = Math.min(100, port.tx.level + 1);
        const left = (100 - port.tx.level) * 2;
        port.tx.time = `${String(Math.floor(left / 60)).padStart(2, '0')}${String(left % 60).padStart(2, '0')}`;
        this.sendBattery(i + 1);
      });
    });
    return this;
  }
}
