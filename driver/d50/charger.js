// D50 Series networked chargers ATW-CHG6 (two ports a unit, up to four units joined)
// and ATW-CHG7 (four ports a unit, up to two joined): control port 17300.
//
// One charger answers for every unit joined to it; ports count from 1 across the
// chain. A transmitter standing in a port is read and set through the charger, with
// the port number in front of every parameter:
//   port items  <port>,<value>
// An ATW-CHGA6 standing in a port reports only its model, version and battery line.
// The charger does not announce a unit joined to it or taken off, so it is asked now and then.

import { int } from '../common/unit.js';
import { quoted } from '../common/wire.js';
import { shownNetwork } from '../common/network.js';
import { D50Unit, PORT, NAME_WIDTH, hzToKHz } from './unit.js';

const charger = (id, name, portsPerUnit, maxUnits) => Object.freeze({ id, name, wire: name, channels: portsPerUnit * maxUnits, portsPerUnit, maxUnits, charger: true });
export const CHARGERS = Object.freeze({
  chg6: charger('chg6', 'ATW-CHG6', 2, 4),
  chg7: charger('chg7', 'ATW-CHG7', 4, 2),
});
export const DOCK_ADAPTER = 'ATW-CHGA6';
const CHAIN_MS = 10_000; // how often the charger is asked how many units are joined

// item -> [min, max]
export const CHARGER_ITEMS = Object.freeze({ mydeviceid: [0, 999], ledoff: [0, 1], chgalert: [0, 1] });
// items of a transmitter standing in a port
export const TX_SYSTEM_ITEMS = Object.freeze({
  txdeviceid: [0, 999], txmicgain: [50, 80], txhpf: [0, 1], txrfmode: [0, 1], txfreqaccess: [0, 1],
  txautolock: [0, 1], txsensitivity: [0, 1], txmicinst: [0, 1],
});
export const TX_MUTE_ITEMS = Object.freeze({ txmutedefault: [0, 1], txunmutecolor: [0, 7], txmutecolor: [0, 7], txmutemode: [0, 4] });
export const TX_PORT_ITEMS = Object.freeze({ ...TX_SYSTEM_ITEMS, ...TX_MUTE_ITEMS });

/** Which items a transmitter model has. */
export function txHas(modelName, item) {
  if (item === 'txsensitivity' || item === 'txmicinst') return modelName === 'ATW-DT3201';
  if (item === 'txautolock') return modelName !== 'ATW-DT3207';
  return true;
}

const EMPTY = Object.freeze({
  occupied: false, txModel: '', txBand: '', txSerial: '', txVersion: [], txName: '', txRfPower: null, txRfPowerStandard: null, txFreqKHz: null,
  battery: null, cycles: null, health: null, timeToFull: '', temperature: null, error: null,
  ...Object.fromEntries(Object.keys(TX_PORT_ITEMS).map((k) => [k, null])),
});

export class D50Charger extends D50Unit {
  constructor({ host, port = PORT, model }) {
    // a transmitter that is busy refuses with 09 or 12 and takes the command when asked again
    super({ host, port, model, link: { retryNak: [9, 12] } });
    this.dev = { name: '', model: model.name, firmware: '', units: 1, ports: model.portsPerUnit, serials: [], versions: [], ip: {}, noticeAddress: '', noticePort: 0 };
    this.netDraft = {}; // address settings chosen but not yet sent
    this.restartToken = 'rreboot';
    this.gatewayRequired = true;
    this.ports = Array.from({ length: model.channels }, () => ({ ...EMPTY }));
    this.reads = this.ports.map(() => ({ run: null, again: false })); // a port being read, and whether to read it once more
  }

  async start() {
    // model first; the two values after it are not used
    const id = await this.get('mymodel');
    const wire = id[0] ?? '';
    if (wire && wire !== this.model.wire) throw new Error(`the unit at ${this.host} is a ${wire}, not a ${this.model.name}`);
    this.dev.model = wire || this.model.name;
    this.applyUnits(await this.tryGet('chgarray'));
    await this.readNetwork();
    await this.openNotifications();
    // one serial number and one version per unit in the chain
    this.dev.serials = (await this.tryGet('chgserialnum')) ?? [];
    for (const item of ['ledoff', 'chgalert']) await this.readDeviceItem(item);
    this.dev.versions = (await this.tryGet('chgversion')) ?? [];
    this.dev.firmware = this.dev.versions[0] ?? '';
    await this.readDeviceName();
    await this.readDeviceItem('mydeviceid');
    for (let p = 1; p <= this.dev.ports; p++) await this.readPort(p);
    if (this.closed) throw Object.assign(new Error('the unit is not connected'), { unavailable: true });
    this.chainTimer = setInterval(() => this.readChain().catch(() => {}), CHAIN_MS);
    this.chainTimer.unref?.();
    return { model: this.dev.model, firmware: this.dev.firmware };
  }

  /** `chgarray`: how many charger units are joined, this one included. */
  applyUnits(p) {
    const units = int(p?.[0], 1, this.model.maxUnits);
    if (!units) return;
    this.dev.units = units;
    this.dev.ports = units * this.model.portsPerUnit;
  }

  /** Ask how many units are joined now; ports that have come are read, ports that have gone are cleared. */
  async readChain() {
    if (this.closed || this.readingChain) return;
    this.readingChain = true;
    try {
      const before = this.dev.ports;
      this.applyUnits(await this.tryGet('chgarray'));
      const now = this.dev.ports;
      if (now === before || this.closed) return;
      for (let p = now + 1; p <= before; p++) Object.assign(this.ports[p - 1], EMPTY);
      this.dev.serials = (await this.tryGet('chgserialnum')) ?? this.dev.serials;
      this.dev.versions = (await this.tryGet('chgversion')) ?? this.dev.versions;
      for (let p = before + 1; p <= now; p++) await this.readPort(p);
      this.changed();
    } finally {
      this.readingChain = false;
    }
  }

  /** `ipnet`: <mode>,<address>,<mask>,<gateway>,<mac>; mode 0 automatic, 1 static. */
  async readNetwork() {
    const ip = await this.tryGet('ipnet');
    if (ip && ip.length === 5) this.dev.ip = { mode: int(ip[0], 0, 1), address: ip[1] ?? '', mask: ip[2] ?? '', gateway: ip[3] ?? '', mac: ip[4] ?? '' };
  }

  /**
   * `sipnet <mode>,<address>,<mask>,<gateway>`: the three addresses always go along, with
   * mode 0 as the charger has them now. The charger takes the values into use when it restarts.
   */
  sendNetwork({ mode, address, mask, gateway }) {
    const now = this.dev.ip;
    return this.set('ipnet', ...(mode === 1 ? [1, address, mask, gateway] : [0, now.address, now.mask, now.gateway]));
  }

  shutdown() {
    clearInterval(this.chainTimer);
    super.shutdown();
  }

  async readDeviceItem(item) {
    const r = await this.tryGet(item);
    if (r) this.applyDevice(item, r);
  }

  /**
   * Everything about a port and what stands in it. A port already being read is not read
   * twice at once; `fresh` says something has just been put in, so a read under way is
   * of what stood there before and is started over.
   */
  readPort(p, fresh = false) {
    const read = this.reads[p - 1];
    if (read.run) {
      if (fresh) read.again = true;
      return read.run;
    }
    read.run = (async () => {
      try {
        do {
          read.again = false;
          await this.readPortOnce(p, read);
        } while (read.again && !this.closed);
      } finally {
        read.run = null;
      }
    })();
    return read.run;
  }

  async readPortOnce(p, read) {
    const port = this.ports[p - 1];
    // <port>,<model>,<band>: an empty model is an empty port
    const m = await this.tryGet('txmodel', p);
    if (read.again) return;
    const name = m && int(m[0]) === p && p <= this.dev.ports ? m[1] ?? '' : '';
    if (!name) {
      Object.assign(port, EMPTY);
      return;
    }
    Object.assign(port, { occupied: true, txModel: name, txBand: m[2] ?? '' });
    const steps = [
      ['txserialnum', (r) => (port.txSerial = r?.[1] ?? '')],
      ['levelbatt', (r) => this.applyBattery(r)],
      ['txversion', (r) => (port.txVersion = r ? r.slice(1) : [])],
    ];
    if (name !== DOCK_ADAPTER) {
      steps.push(['txname', (r) => (port.txName = r?.[1] ?? '')], ['txrfpower', (r) => this.applyTxRfPower(r)], ['txfrequency', (r) => this.applyTxFrequency(r)]);
      for (const item of Object.keys(TX_PORT_ITEMS)) if (txHas(name, item)) steps.push([item, (r) => this.applyPort(item, r)]);
    }
    for (const [item, take] of steps) {
      const r = await this.tryGet(item, p);
      // emptied, filled anew or taken off the chain meanwhile: the answer is not about what stands there now
      if (read.again || !port.occupied || p > this.dev.ports) return;
      take(r);
    }
  }

  // -- applying what the charger says ----------------------------------------
  applyDevice(item, p) {
    const range = CHARGER_ITEMS[item];
    const v = int(p?.[0], range[0], range[1]);
    if (v != null) this.dev[item] = v;
  }

  portOf(text) {
    const p = int(text, 1, this.dev.ports);
    return p ? this.ports[p - 1] : null;
  }

  applyPort(item, p) {
    const port = this.portOf(p?.[0]);
    const range = TX_PORT_ITEMS[item];
    const v = int(p?.[1], range[0], range[1]);
    if (port && port.occupied && v != null) port[item] = v;
  }

  /**
   * <port>,<occupied>,<percent>,<charge cycles>,<health>,<time to full HHMM>,<°C>,<error, four hex digits>.
   * Only the first two values count for an empty port. Returns 1 when the port has just
   * been filled, -1 when it has just been emptied, else 0.
   */
  applyBattery(p) {
    const port = this.portOf(p?.[0]);
    if (!port || p.length !== 8 || (p[1] !== '0' && p[1] !== '1')) return 0;
    const occupied = p[1] === '1';
    if (!occupied) {
      const was = port.occupied;
      Object.assign(port, EMPTY);
      return was ? -1 : 0;
    }
    const was = port.occupied;
    port.occupied = true;
    port.battery = int(p[2], 0, 100);
    port.cycles = int(p[3], 0, 9999);
    port.health = int(p[4], 0, 100);
    port.timeToFull = /^\d{4}$/.test(p[5]) ? p[5] : '';
    port.temperature = int(p[6], -40, 99);
    port.error = /^[0-9a-fA-F]{4}$/.test(p[7]) ? parseInt(p[7], 16) : null;
    return was ? 0 : 1;
  }

  /** <port>,<power 0–3>,<power in standard mode> */
  applyTxRfPower(p) {
    const port = this.portOf(p?.[0]);
    const v = int(p?.[1], 0, 3);
    if (!port || !port.occupied || v == null) return;
    port.txRfPower = v;
    port.txRfPowerStandard = int(p[2], 0, 3);
  }

  /** <port>,<frequency in Hz>,<group>,<channel in the group> */
  applyTxFrequency(p) {
    const port = this.portOf(p?.[0]);
    if (port && port.occupied && p.length === 4) port.txFreqKHz = hzToKHz(p[1]);
  }

  apply(name, p) {
    if (name === 'levelbatt') {
      const change = this.applyBattery(p);
      const n = int(p[0], 1, this.dev.ports);
      // a transmitter that has just been put in is read in full
      if (change === 1 && n) this.readPort(n, true).then(() => this.changed(), () => {});
      return this.changed();
    }
    if (name in CHARGER_ITEMS) this.applyDevice(name, p);
    else if (name in TX_PORT_ITEMS) this.applyPort(name, p);
    else if (name === 'myname') this.dev.name = p[0] ?? '';
    else if (name === 'txname') {
      const port = this.portOf(p[0]);
      if (port && port.occupied) port.txName = p[1] ?? '';
    } else if (name === 'txrfpower') this.applyTxRfPower(p);
    else if (name === 'txfrequency') this.applyTxFrequency(p);
    else return undefined;
    return this.changed();
  }

  // -- changes ----------------------------------------------------------------
  async setDevice(item, value) {
    await this.set(item, value);
    this.dev[item] = value;
    return this.status;
  }

  /**
   * Write one of a docked transmitter's system items. A transmitter whose frequency
   * access is "user group" is switched to "free" for the write and back afterwards.
   */
  async withFreeAccess(p, write) {
    const port = this.ports[p - 1];
    const locked = port.txfreqaccess === 1;
    if (locked) await this.set('txfreqaccess', p, 0);
    try {
      await write();
    } finally {
      if (locked && !this.closed) {
        const back = await this.set('txfreqaccess', p, 1).then(() => 1, () => 0);
        if (port.occupied) port.txfreqaccess = back;
      }
    }
  }

  /** Keep what was just written, unless the transmitter has left the port meanwhile. */
  keep(p, patch) {
    const port = this.ports[p - 1];
    if (port.occupied && p <= this.dev.ports) Object.assign(port, patch);
    return this.status;
  }

  async setTx(item, p, value) {
    // the device ID goes out as three digits
    const text = item === 'txdeviceid' ? String(value).padStart(3, '0') : value;
    if (item in TX_MUTE_ITEMS || item === 'txfreqaccess') await this.set(item, p, text);
    else await this.withFreeAccess(p, () => this.set(item, p, text));
    return this.keep(p, { [item]: value });
  }

  async setTxName(p, name) {
    await this.withFreeAccess(p, () => this.set('txname', p, quoted(name, NAME_WIDTH)));
    return this.keep(p, { txName: name });
  }

  async setTxRfPower(p, value) {
    await this.withFreeAccess(p, () => this.set('txrfpower', p, value));
    return this.keep(p, { txRfPower: value });
  }

  /** The transmitter standing in a port flashes. */
  async identifyTransmitter(p) {
    await this.req('txledflash', p, 0);
    return this.status;
  }

  get status() {
    return {
      device: { ...this.dev, ip: shownNetwork(this), netDraft: this.netDraft, kind: 'charger', host: this.host, channelCount: this.channelCount },
      channels: this.ports.map((port, i) => {
        const out = { ...port, present: i < this.dev.ports, txOn: port.occupied };
        if (port.occupied && port.battery != null) out.batteryPercent = port.battery;
        return out;
      }),
    };
  }
}
