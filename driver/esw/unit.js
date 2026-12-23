// Engineered Sound Wireless (DECT): the eight-channel receivers ESW-R4180 and
// ESW-R4180DAN, and the networked chargers ESW-CHG4 / ESW-CHG5. Control port 17200.
//
// Values are kept as the unit sends them (whole numbers and text); settings.js turns
// them into what a person reads. Nearly every item has one of these shapes:
//   device items        <value>
//   channel items       <ch>,<value>
//   transmitter items   <n>,<value>     n is the receiver channel the transmitter is
//                                       linked to, or the charger port it sits in
// Text is in double quotes, padded with spaces to 16 characters. A DECT ID is ten hex
// digits in quotes; "0000000000" means none.

import { AtUnit, int } from '../common/unit.js';
import { listen } from '../common/notify.js';
import { quoted, isIpv4 } from '../common/wire.js';
import { shownNetwork } from '../common/network.js';

export const PORT = 17200;
/** Besides the port the unit reports, it also sends on this fixed one. */
export const SYNC_PORT = 17100;
export const NAME_WIDTH = 16;
export const NO_ID = '0000000000';
const ECHO_MS = 2000;
const CHAIN_MS = 10_000; // how often a charger is asked what is chained to it
const NOT_ANSWERING = 9; // the charger's refusal while the transmitter in a port does not answer it yet
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const MODELS = Object.freeze({
  r4180: { id: 'r4180', name: 'ESW-R4180', wire: ['ESW-R4180'], channels: 8, kind: 'receiver', dante: false },
  r4180dan: { id: 'r4180dan', name: 'ESW-R4180DAN', wire: ['ESW-R4180DAN'], channels: 8, kind: 'receiver', dante: true },
  // a charger answers for the whole chain it heads: up to eight ports
  chg4: { id: 'chg4', name: 'ESW-CHG4', wire: ['ESW-CHG4'], channels: 8, ownPorts: 2, kind: 'charger' },
  chg5: { id: 'chg5', name: 'ESW-CHG5', wire: ['ESW-CHG5', 'ESW-CHG4-CHG5'], channels: 8, ownPorts: 4, kind: 'charger' },
});
/** Every name a networked charger may give as its model. */
export const CHARGER_WIRE = Object.freeze(['ESW-CHG4-CHG5', 'ESW-CHG4', 'ESW-CHG5']);
/** `chgdevicearray` codes: what sits in each of the four places of a charger chain. */
export const BODIES = Object.freeze({ 1: { name: 'ESW-CHG4', ports: 2 }, 2: { name: 'ESW-CHG5', ports: 4 } });
export const MAX_PORTS = 8;
/** `txkind`: the transmitter model linked to a receiver channel. */
export const TX_KINDS = Object.freeze(['ESW-T4101', 'ESW-T4102', 'ESW-T4106', 'ESW-T4107']);

// item -> [min, max]
export const RX_DEVICE_ITEMS = Object.freeze({ hdmode: [1, 2], rfpower: [0, 5], ledoff: [0, 1], mydeviceid: [0, 255], noticelevel: [0, 1] });
export const RX_DEVICE_READ_ONLY = Object.freeze({ mixout: [0, 1] });
export const RX_CHANNEL_ITEMS = Object.freeze({ chmute: [0, 1], chvolume: [0, 40], chhpf: [0, 3], chafmetersetting: [0, 1] });
export const RX_CHANNEL_READ_ONLY = Object.freeze({ chmixout: [0, 1] });
// items of the transmitter linked to a receiver channel: only the two gains can be set from here
export const RX_TX_ITEMS = Object.freeze({ txmicgain: [1, 11], txintmicgain: [1, 11] });
export const RX_TX_READ_ONLY = Object.freeze({ txmicpolar: [0, 1], txmutedisable: [0, 1], txmutemode: [0, 2], txmutedefault: [0, 1] });

export const CHG_DEVICE_ITEMS = Object.freeze({ ledoff: [0, 1], chglinkbtnlock: [0, 2], mydeviceid: [0, 255] });
export const CHG_PORT_READ_ONLY = Object.freeze({ chgportch: [0, 8] });
// items of the transmitter sitting in a charger port
export const CHG_TX_ITEMS = Object.freeze({
  txmicgain: [1, 11], txintmicgain: [1, 11], txmicpolar: [0, 1], txbattalert: [0, 3],
  txmutemode: [0, 2], txmutedefault: [0, 1], txmutecolor: [0, 8], txunmutecolor: [0, 8],
});
export const CHG_TX_READ_ONLY = Object.freeze({ txmutedisable: [0, 1] });

const RX_DEVICE = { ...RX_DEVICE_ITEMS, ...RX_DEVICE_READ_ONLY };
const RX_CHANNEL = { ...RX_CHANNEL_ITEMS, ...RX_CHANNEL_READ_ONLY, ...RX_TX_ITEMS, ...RX_TX_READ_ONLY };
const CHG_PORT = { ...CHG_PORT_READ_ONLY, ...CHG_TX_ITEMS, ...CHG_TX_READ_ONLY };

// The receiver's region ("DECT mode", the second field of `mymodel`, two hex digits)
// decides which RF power steps it has; `rfpower` is an index 0..5 into that list.
const POWER_A = Object.freeze({ 0: 'Max', 1: 'High', 3: 'Mid', 4: 'Low', 5: 'Min' });
const POWER_B = Object.freeze({ 1: 'High', 3: 'Mid', 4: 'Low', 5: 'Min' });
const POWER_C = Object.freeze({ 1: 'Max', 2: 'High', 3: 'Mid', 4: 'Low', 5: 'Min' });
const POWER_BY_MODE = new Map([
  [0, POWER_C],
  ...[1, 24, 27, 28, 29].map((m) => [m, POWER_B]),
  ...[2, 3, 4, 5, 21, 23, 25, 30].map((m) => [m, POWER_A]),
]);
/** The RF power steps of a region: { wire value: name }, or null for a region without any. */
export const powerTable = (mode) => POWER_BY_MODE.get(mode) ?? null;

const dectId = (text) => (/^[0-9A-Fa-f]{10}$/.test(text ?? '') ? text.toUpperCase() : '');
const present = (id) => id !== '' && id !== NO_ID;
const HHMM = /^\d{4}$/;

/** What the receivers and the chargers have in common: names, network facts, notifications. */
class EswUnit extends AtUnit {
  constructor({ host, port = PORT, model }) {
    super({ host, port, model, link: { timeoutMs: 10_000, idleMs: 30_000, retryNak: [90] } });
    this.dev = { kind: model.kind, name: '', location: '', model: model.name, firmware: '', versions: [], ip: {}, noticeAddress: '', noticePort: 0 };
    this.echo = null;
    this.netDraft = {}; // address settings chosen but not yet sent
    this.restartToken = 'rreboot';
  }

  /** `mymodel`: "<model, 16>",<x>; x is the region on a receiver and the port count on a charger. */
  async readModel() {
    const p = await this.get('mymodel');
    return { wire: p[0] ?? '', extra: p[1] ?? '' };
  }

  /** `ipnet`: <mode>,<address>,<mask>,<gateway>,<discovery>,<mac>; mode 0 automatic, 1 static. */
  async readNetwork() {
    const ip = await this.tryGet('ipnet');
    if (ip) this.dev.ip = { mode: int(ip[0], 0, 1), address: ip[1] ?? '', mask: ip[2] ?? '', gateway: ip[3] ?? '', discovery: int(ip[4], 0, 1), mac: ip[5] ?? '' };
    this.dev.noticeAddress = (await this.tryGet('noticeaddress'))?.[0] ?? '';
    this.dev.noticePort = int((await this.tryGet('noticeportno'))?.[0], 1, 65535) ?? 0;
  }

  /**
   * `sipnet <mode>,<address>,<mask>,<gateway>,<discovery>`: with mode 0 the three
   * addresses are empty; a static address may leave the gateway empty. The unit takes
   * the values into use when it restarts.
   */
  sendNetwork({ mode, address, mask, gateway }) {
    const discovery = this.dev.ip.discovery ?? 1;
    return this.set('ipnet', ...(mode === 1 ? [1, address, mask, gateway, discovery] : [0, '', '', '', discovery]));
  }

  /** The unit's own facts as the settings read them: the address settings show what was chosen. */
  get shownDevice() {
    return { ...this.dev, ip: shownNetwork(this), netDraft: this.netDraft, host: this.host };
  }

  /** Join the group the unit reports, on its port and on the fixed second one. */
  async listenForNotifications() {
    const { noticeAddress: group, noticePort: port } = this.dev;
    await this.listenOn(group, port);
    if (!isIpv4(group) || !port || port === SYNC_PORT || this.closed) return;
    try {
      const l = await listen({ group, port: SYNC_PORT, sender: this.host, onNotify: (name, params, line) => this.dispatch(name, params, line) });
      if (this.closed) l.close();
      else this.listeners_.push(l);
    } catch (err) {
      this.warnings.push(`The unit's second notification port is not being listened to: ${err.message}.`);
    }
  }

  /**
   * `rudpecho`: the unit acknowledges and then sends an empty `udpecho` notification,
   * which shows whether its notifications reach this machine.
   */
  async checkNotifications() {
    if (!this.listeners_.length) return;
    let timer;
    const heard = new Promise((resolve) => {
      this.echo = () => resolve(true);
      timer = setTimeout(() => resolve(false), ECHO_MS);
      timer.unref?.();
    });
    try {
      await this.req('udpecho');
    } catch (err) {
      clearTimeout(timer);
      this.echo = null;
      if (err.unavailable) throw err;
      return; // a unit without the echo cannot be checked this way
    }
    const ok = await heard;
    clearTimeout(timer);
    this.echo = null;
    if (!ok && !this.closed) this.warnings.push('The unit\'s notifications are not arriving, so meters and changes made elsewhere will not show. Check that multicast traffic from the unit reaches this computer.');
  }

  /** The items both kinds of unit notify in the same way; true when the line was one of them. */
  commonNotify(name, p) {
    if (name === 'udpecho') this.echo?.();
    else if (name === 'myname') this.dev.name = p[0] ?? '';
    else if (name === 'locationname') this.dev.location = p[0] ?? '';
    else if (name === 'ipnet' || name === 'noticeaddress' || name === 'noticeportno') this.readNetwork().then(() => this.changed(), () => {});
    else return false;
    return true;
  }

  ping() {
    return this.get('mydeviceid');
  }

  async setDevice(item, value) {
    await this.set(item, value);
    this.dev[item] = value;
    return this.status;
  }

  async setName(name) {
    await this.set('myname', quoted(name, NAME_WIDTH));
    this.dev.name = name;
    return this.status;
  }

  async setLocation(name) {
    await this.set('locationname', quoted(name, NAME_WIDTH));
    this.dev.location = name;
    return this.status;
  }

  /** The unit's own lamps flash. */
  async identify() {
    await this.req('ledflash', 0, 1);
    return this.status;
  }

  /** The transmitter on a receiver channel, or in a charger port, flashes. */
  async identifyTransmitter(n) {
    await this.req('txledflash', n, 1);
    return this.status;
  }
}

// ---------------------------------------------------------------------------
// Receivers
// ---------------------------------------------------------------------------

const noTransmitter = () => ({ txId: '', externalMic: null, txkind: null, txName: '', txLocation: '', txmicgain: null, txintmicgain: null, txmicpolar: null, txmutedisable: null, txmutemode: null, txmutedefault: null, txMute: null, battery: null });

export class EswReceiver extends EswUnit {
  constructor(o) {
    super(o);
    Object.assign(this.dev, { mode: null, dectId: '', mixAf: null, dante: null });
    this.ch = Array.from({ length: this.channelCount }, () => ({ name: '', danteLabel: '', linked: false, rssi: 0, af: 0, ...noTransmitter() }));
  }

  async start() {
    const { wire, extra } = await this.readModel();
    if (wire && wire !== this.model.wire[0]) throw new Error(`the unit at ${this.host} is a ${wire}, not a ${this.model.name}`);
    this.dev.model = wire || this.model.name;
    this.dev.mode = /^[0-9A-Fa-f]{1,2}$/.test(extra) ? parseInt(extra, 16) : null;
    await this.readNetwork();
    await this.readDeviceItem('noticelevel');
    await this.listenForNotifications();
    await this.readDeviceItem('mydeviceid');
    this.dev.name = (await this.tryGet('myname'))?.[0] ?? '';
    await this.checkNotifications();
    this.dev.dectId = dectId((await this.tryGet('myid'))?.[0]);
    // six version strings of 12 characters; the first is the receiver's firmware
    const versions = await this.tryGet('myversion');
    if (versions) {
      this.dev.versions = versions;
      this.dev.firmware = versions[0] ?? '';
    }
    this.dev.location = (await this.tryGet('locationname'))?.[0] ?? '';
    for (const item of Object.keys(RX_DEVICE)) if (item !== 'mydeviceid' && item !== 'noticelevel') await this.readDeviceItem(item);
    if (this.model.dante) await this.readDante();
    for (let c = 1; c <= this.channelCount; c++) await this.readChannel(c);
    this.levelWarning();
    return { model: this.dev.model, firmware: this.dev.firmware };
  }

  /**
   * The Dante side of an ESW-R4180DAN; none of it can be set over this port.
   *   dantenet        <mode>,<address>,<mask>,<gateway>,<mac>,<dante mode>
   *   danteversion    "<firmware>","<hardware>"
   */
  async readDante() {
    const net = await this.tryGet('dantenet');
    const version = await this.tryGet('danteversion');
    this.dev.dante = {
      address: net?.[1] ?? '', mask: net?.[2] ?? '', gateway: net?.[3] ?? '', mac: net?.[4] ?? '',
      name: (await this.tryGet('dantedevicename'))?.[0] ?? '',
      model: (await this.tryGet('dantemodelname'))?.[0] ?? '',
      firmware: version?.[0] ?? '', hardware: version?.[1] ?? '',
    };
    for (let c = 1; c <= this.channelCount; c++) this.ch[c - 1].danteLabel = (await this.tryGet('dantechannellabel', c))?.[1] ?? '';
  }

  async readDeviceItem(item) {
    const r = await this.tryGet(item);
    if (r) this.applyDevice(item, r);
  }

  async readChannel(c) {
    const ch = this.ch[c - 1];
    ch.name = (await this.tryGet('chname', c))?.[1] ?? '';
    for (const item of [...Object.keys(RX_CHANNEL_ITEMS), ...Object.keys(RX_CHANNEL_READ_ONLY)]) this.applyChannel(item, await this.tryGet(item, c));
    this.applyStsTx(await this.tryGet('ststx', c));
    if (ch.linked) await this.readTransmitter(c);
  }

  /** What the transmitter linked to a channel reports about itself. */
  async readTransmitter(c) {
    const ch = this.ch[c - 1];
    const kind = int((await this.tryGet('txkind', c))?.[1], 0, TX_KINDS.length - 1);
    const name = (await this.tryGet('txname', c))?.[1] ?? '';
    const location = (await this.tryGet('txlocationname', c))?.[1] ?? '';
    if (!ch.linked) return;
    Object.assign(ch, { txkind: kind, txName: name, txLocation: location });
    for (const item of [...Object.keys(RX_TX_ITEMS), ...Object.keys(RX_TX_READ_ONLY)]) this.applyChannel(item, await this.tryGet(item, c));
    this.applyBattery(await this.tryGet('levelbatttx', c));
    this.applyStsMute(await this.tryGet('stsmute', c));
    if (!ch.linked) Object.assign(ch, noTransmitter());
  }

  // -- applying what the unit says -------------------------------------------
  applyDevice(item, p) {
    const range = RX_DEVICE[item];
    const v = int(p?.[0], range[0], range[1]);
    if (v != null) this.dev[item] = v;
  }

  channelOf(text) {
    const c = int(text, 1, this.channelCount);
    return c ? this.ch[c - 1] : null;
  }

  applyChannel(item, p) {
    const ch = this.channelOf(p?.[0]);
    const range = RX_CHANNEL[item];
    const v = int(p?.[1], range[0], range[1]);
    if (ch && v != null) ch[item] = v;
  }

  applyText(field, p) {
    const ch = this.channelOf(p?.[0]);
    if (ch && p.length >= 2) ch[field] = p[1] ?? '';
  }

  /** <ch>,<linked>,"<transmitter DECT ID>",<external microphone>; true when the link or the transmitter changed. */
  applyStsTx(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length < 2) return false;
    const linked = p[1] === '1';
    const id = linked ? dectId(p[2]) : '';
    const changed = ch.linked !== linked || ch.txId !== id;
    ch.linked = linked;
    if (!linked) Object.assign(ch, noTransmitter(), { rssi: 0, af: 0 });
    else Object.assign(ch, { txId: id, externalMic: int(p[3], 0, 1) });
    return changed;
  }

  /** <ch>,<channel muted>,<transmitter muted> */
  applyStsMute(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length !== 3) return;
    const chMute = int(p[1], 0, 1);
    if (chMute != null) ch.chmute = chMute;
    if (ch.linked) ch.txMute = int(p[2], 0, 1);
  }

  /**
   * <ch>,<valid>,<percent 0-100>,<remaining HHMM>,<charging over USB>
   * Remaining 9959 means not known yet; percent 50 with remaining 9958 means a battery fault.
   */
  applyBattery(p) {
    const ch = this.channelOf(p?.[0]);
    if (!ch || p.length !== 5 || !ch.linked) return;
    const level = int(p[2], 0, 100);
    const life = HHMM.test(p[3]) ? p[3] : '';
    const usb = int(p[4], 0);
    if (p[1] !== '1' || level == null) ch.battery = { percent: null, minutes: null, charging: false, fault: false };
    else {
      const fault = level === 50 && life === '9958';
      const known = life !== '' && life !== '9959' && !fault && Number(life.slice(2)) < 60;
      ch.battery = { percent: fault ? null : level, minutes: known ? Number(life.slice(0, 2)) * 60 + Number(life.slice(2)) : null, charging: usb != null && usb !== 0, fault };
    }
  }

  /** <mix AF 0-16>,<n>, then per channel: <ch>,<linked>,<RF 0-13>,<AF 0-16>. */
  applyLevels(p) {
    const n = int(p[1], 1, this.channelCount);
    if (!n || p.length !== 4 * n + 2) return;
    this.dev.mixAf = int(p[0], 0, 16);
    for (let i = 0; i < n; i++) {
      const f = p.slice(2 + 4 * i, 6 + 4 * i);
      const ch = this.channelOf(f[0]);
      if (!ch) continue;
      const linked = f[1] === '1';
      ch.rssi = linked ? (int(f[2], 0, 13) ?? 0) : 0;
      ch.af = linked ? (int(f[3], 0, 16) ?? 0) : 0;
    }
  }

  onNotify(name, p) {
    if (name === 'levelall') {
      this.applyLevels(p);
      return this.metered();
    }
    if (this.commonNotify(name, p)) {
      /* taken */
    } else if (name in RX_DEVICE) {
      this.applyDevice(name, p);
      if (name === 'noticelevel') this.levelWarning();
    } else if (name in RX_CHANNEL) this.applyChannel(name, p);
    else if (name === 'chname') this.applyText('name', p);
    else if (name === 'txname') this.applyText('txName', p);
    else if (name === 'txlocationname') this.applyText('txLocation', p);
    else if (name === 'stsmute') this.applyStsMute(p);
    else if (name === 'levelbatttx') this.applyBattery(p);
    else if (name === 'ststx') {
      const c = int(p[0], 1, this.channelCount);
      // a transmitter that has just linked is read in full
      if (this.applyStsTx(p) && c && this.ch[c - 1].linked) this.readTransmitter(c).then(() => this.changed(), () => {});
    } else return undefined;
    return this.changed();
  }

  /** The warning about meters follows the switch. */
  levelWarning() {
    const text = 'Level Notification is off on this receiver, so its meters are not sent. Turn it on in the Network settings.';
    const i = this.warnings.indexOf(text);
    if (this.dev.noticelevel === 0 && i < 0) this.warnings.push(text);
    else if (this.dev.noticelevel !== 0 && i >= 0) this.warnings.splice(i, 1);
  }

  // -- changes ----------------------------------------------------------------
  async setDevice(item, value) {
    const status = await super.setDevice(item, value);
    if (item === 'noticelevel') this.levelWarning();
    return status;
  }

  async setChannel(item, c, value) {
    await this.set(item, c, value);
    // a transmitter that unlinked meanwhile has taken its values with it
    if (!(item in RX_TX_ITEMS) || this.ch[c - 1].linked) this.ch[c - 1][item] = value;
    return this.status;
  }

  async setChannelName(c, name) {
    await this.set('chname', c, quoted(name, NAME_WIDTH));
    this.ch[c - 1].name = name;
    return this.status;
  }

  get status() {
    return {
      device: { ...this.shownDevice, powerTable: powerTable(this.dev.mode) },
      channels: this.ch.map((ch) => {
        const c = { ...ch, txOn: ch.linked, bars: { rf: ch.linked ? ch.rssi : 0, af: ch.linked ? ch.af : 0 } };
        if (ch.linked && Number.isFinite(ch.battery?.percent)) {
          c.batteryPercent = ch.battery.percent;
          c.batteryLow = ch.battery.percent <= 30 && !ch.battery.charging;
        }
        return c;
      }),
    };
  }
}

// ---------------------------------------------------------------------------
// Chargers
// ---------------------------------------------------------------------------

const emptyPort = () => ({ txId: '', txModel: '', txVersion: '', txName: '', txLocation: '', txmicgain: null, txintmicgain: null, txmicpolar: null, txbattalert: null, txmutemode: null, txmutedefault: null, txmutecolor: null, txunmutecolor: null, txmutedisable: null, battery: null });

/**
 * A networked charger: up to four charger bodies in a chain, eight ports in all. The
 * ports are numbered through the chain: the first body has ports 1 up to its own
 * count, the next body carries on from there. One "channel" here is one port; ports
 * the chain does not have are not fitted. The charger does not announce a change of
 * its chain, so it is asked now and then. It reports every port's battery in turn, and
 * that report is also how a transmitter is seen to come and go.
 */
export class EswCharger extends EswUnit {
  constructor(o) {
    super(o);
    Object.assign(this.dev, { bodies: [], bodyVersions: [], portCount: null, linkId: '' });
    this.port_ = Array.from({ length: this.channelCount }, () => ({ docked: false, chgportch: null, ...emptyPort() }));
    this.asking_ = new Set(); // ports being asked which transmitter they hold
  }

  /** How many ports the chain has; a charger that does not say has its own body's. */
  get ports() {
    return Math.min(this.channelCount, this.dev.portCount ?? this.model.ownPorts);
  }

  async start() {
    const { wire, extra } = await this.readModel();
    if (wire && !CHARGER_WIRE.includes(wire)) throw new Error(`the unit at ${this.host} is a ${wire}, not a ${this.model.name}`);
    this.dev.model = wire || this.model.name;
    await this.readNetwork();
    await this.listenForNotifications();
    this.applyChain(extra, await this.tryGet('chgdevicearray'));
    const id = await this.tryGet('mydeviceid');
    if (id) this.applyDevice('mydeviceid', id);
    this.dev.name = (await this.tryGet('myname'))?.[0] ?? '';
    for (let n = 1; n <= this.ports; n++) this.applyTxId(await this.getOfPort('txid', n));
    await this.checkNotifications();
    // one version of 12 characters per place in the chain; an empty place gives dashes or blanks
    const versions = await this.tryGet('chgversionarray');
    if (versions) {
      this.dev.bodyVersions = versions.slice(0, 4).map((v) => (/\d/.test(v) ? v : ''));
      this.dev.firmware = this.dev.bodyVersions.find(Boolean) ?? '';
    }
    for (const item of ['chglinkbtnlock', 'ledoff']) {
      const r = await this.tryGet(item);
      if (r) this.applyDevice(item, r);
    }
    this.dev.location = (await this.tryGet('locationname'))?.[0] ?? '';
    this.dev.linkId = dectId((await this.tryGet('chglinkid'))?.[0]);
    for (let n = 1; n <= this.ports; n++) await this.readPortAssignment(n);
    this.chainTimer = setInterval(() => this.readChain().catch(() => {}), CHAIN_MS);
    this.chainTimer.unref?.();
    return { model: this.dev.model, firmware: this.dev.firmware };
  }

  /**
   * A port's transmitter ID or model: a charger that cannot reach the transmitter yet
   * refuses, and is asked again a few times.
   */
  async getOfPort(name, n) {
    for (let tries = 0; ; tries++) {
      try {
        return await this.get(name, n);
      } catch (err) {
        if (err.unavailable) throw err;
        if (err.code !== NOT_ANSWERING || tries >= 4) return null;
        await sleep(300);
      }
    }
  }

  async readPortAssignment(n) {
    this.applyPort('chgportch', await this.tryGet('chgportch', n));
    if (this.port_[n - 1].docked) await this.readTransmitter(n);
  }

  /** The port count `mymodel` gives, else the sum over the chain. */
  applyChain(reported, bodies) {
    this.applyBodies(bodies);
    const chained = this.dev.bodies.reduce((n, b) => n + b.ports, 0);
    this.dev.portCount = int(reported, 1, MAX_PORTS) ?? (chained ? Math.min(chained, MAX_PORTS) : null);
  }

  /** Ask what is chained now; ports that have come are read, ports that have gone are cleared. */
  async readChain() {
    if (this.closed || this.readingChain) return;
    this.readingChain = true;
    try {
      const before = this.ports;
      const was = JSON.stringify(this.dev.bodies);
      const model = await this.tryGet('mymodel');
      const bodies = await this.tryGet('chgdevicearray');
      if (this.closed || (!model && !bodies)) return;
      this.applyChain(model?.[1], bodies);
      const now = this.ports;
      for (let n = now + 1; n <= before; n++) this.port_[n - 1] = { docked: false, chgportch: null, ...emptyPort() };
      for (let n = before + 1; n <= now; n++) {
        this.applyTxId(await this.getOfPort('txid', n));
        await this.readPortAssignment(n);
      }
      if (now !== before || was !== JSON.stringify(this.dev.bodies)) {
        const versions = await this.tryGet('chgversionarray');
        if (versions) this.dev.bodyVersions = versions.slice(0, 4).map((v) => (/\d/.test(v) ? v : ''));
        this.changed();
      }
    } finally {
      this.readingChain = false;
    }
  }

  shutdown() {
    clearInterval(this.chainTimer);
    super.shutdown();
  }

  /** Four codes, one per place in the chain: 0 nothing, 1 an ESW-CHG4 (2 ports), 2 an ESW-CHG5 (4 ports). */
  applyBodies(p) {
    if (!p || p.length !== 4) return;
    let first = 1;
    this.dev.bodies = [];
    for (const code of p) {
      const body = BODIES[int(code, 1, 2)];
      if (!body) continue;
      this.dev.bodies.push({ ...body, first });
      first += body.ports;
    }
  }

  /** What the transmitter sitting in a port reports about itself. */
  async readTransmitter(n) {
    const port = this.port_[n - 1];
    const model = (await this.getOfPort('txmodel', n))?.[1] ?? '';
    const version = (await this.tryGet('txversion', n))?.[1] ?? '';
    const name = (await this.tryGet('txname', n))?.[1] ?? '';
    const location = (await this.tryGet('txlocationname', n))?.[1] ?? '';
    if (!port.docked) return;
    Object.assign(port, { txModel: model, txVersion: version, txName: name, txLocation: location });
    for (const item of [...Object.keys(CHG_TX_ITEMS), ...Object.keys(CHG_TX_READ_ONLY)]) this.applyPort(item, await this.tryGet(item, n));
    this.applyBattery(await this.tryGet('levelbatt', n));
    if (!port.docked) Object.assign(port, emptyPort());
  }

  // -- applying what the unit says -------------------------------------------
  applyDevice(item, p) {
    const range = CHG_DEVICE_ITEMS[item];
    const v = int(p?.[0], range[0], range[1]);
    if (v != null) this.dev[item] = v;
  }

  portOf(text) {
    const n = int(text, 1, this.ports);
    return n ? this.port_[n - 1] : null;
  }

  applyPort(item, p) {
    const port = this.portOf(p?.[0]);
    const range = CHG_PORT[item];
    const v = int(p?.[1], range[0], range[1]);
    if (port && v != null) port[item] = v;
  }

  applyText(field, p) {
    const port = this.portOf(p?.[0]);
    if (port && port.docked && p.length >= 2) port[field] = p[1] ?? '';
  }

  /** <port>,"<transmitter DECT ID>"; true when a transmitter arrived, left or was swapped. */
  applyTxId(p) {
    const port = this.portOf(p?.[0]);
    if (!port || p.length < 2) return false;
    const id = dectId(p[1]);
    const docked = present(id);
    const changed = port.docked !== docked || port.txId !== (docked ? id : '');
    port.docked = docked;
    if (docked) port.txId = id;
    else Object.assign(port, emptyPort());
    return changed;
  }

  /**
   * A battery report for a port. <valid> 1 from a port thought empty means a transmitter
   * has been put in, and the port is asked which; <valid> 0 from a port thought occupied
   * means it has been taken out.
   */
  onBattery(p) {
    const n = int(p[0], 1, this.ports);
    if (!n || p.length !== 8) return;
    const port = this.port_[n - 1];
    const valid = p[1] === '1';
    if (valid && !port.docked) this.readDocked(n).then(() => this.changed(), () => {});
    else if (!valid && port.docked) {
      port.docked = false;
      Object.assign(port, emptyPort());
    } else this.applyBattery(p);
  }

  /** Ask a port which transmitter it holds, and read that transmitter; one asking per port at a time. */
  async readDocked(n) {
    if (this.asking_.has(n)) return;
    this.asking_.add(n);
    try {
      if (this.applyTxId(await this.getOfPort('txid', n)) && this.port_[n - 1].docked) await this.readTransmitter(n);
    } finally {
      this.asking_.delete(n);
    }
  }

  /**
   * <port>,<valid>,<percent 0-100>,<charge cycles 0-9999>,<health 0-100>,<time to full HHMM>,
   * <temperature in degrees C, -40..99>,<error, four hex digits>. Time 9959 means not known yet.
   */
  applyBattery(p) {
    const port = this.portOf(p?.[0]);
    if (!port || p.length !== 8 || !port.docked) return;
    const level = int(p[2], 0, 100);
    if (p[1] !== '1' || level == null) {
      port.battery = null;
      return;
    }
    const time = HHMM.test(p[5]) && p[5] !== '9959' && Number(p[5].slice(2)) < 60 ? Number(p[5].slice(0, 2)) * 60 + Number(p[5].slice(2)) : null;
    port.battery = { percent: level, cycles: int(p[3], 0, 9999), health: int(p[4], 0, 100), minutesToFull: time, temperature: int(p[6], -40, 99), error: /^[0-9A-Fa-f]{4}$/.test(p[7]) ? p[7].toUpperCase() : '' };
  }

  onNotify(name, p) {
    if (this.commonNotify(name, p)) {
      /* taken */
    } else if (name in CHG_DEVICE_ITEMS) this.applyDevice(name, p);
    else if (name in CHG_PORT) this.applyPort(name, p);
    else if (name === 'chglinkid') this.dev.linkId = dectId(p[0]);
    else if (name === 'txname') this.applyText('txName', p);
    else if (name === 'txlocationname') this.applyText('txLocation', p);
    else if (name === 'levelbatt') this.onBattery(p);
    else if (name === 'txid') {
      const n = int(p[0], 1, this.ports);
      // a transmitter that has just been put in is read in full
      if (this.applyTxId(p) && n && this.port_[n - 1].docked) this.readTransmitter(n).then(() => this.changed(), () => {});
    } else return undefined;
    return this.changed();
  }

  // -- changes ----------------------------------------------------------------
  async setPort(item, n, value) {
    await this.set(item, n, value);
    if (this.port_[n - 1].docked) this.port_[n - 1][item] = value;
    return this.status;
  }

  async setTransmitterName(n, name) {
    await this.set('txname', n, quoted(name, NAME_WIDTH));
    if (this.port_[n - 1].docked) this.port_[n - 1].txName = name;
    return this.status;
  }

  get status() {
    return {
      device: { ...this.shownDevice, ports: this.ports },
      channels: this.port_.map((port, i) => {
        const fitted = i < this.ports;
        const c = { ...port, fitted, port: i + 1, body: this.dev.bodies.find((b) => i + 1 >= b.first && i + 1 < b.first + b.ports)?.name ?? '', txOn: fitted && port.docked };
        if (c.txOn && Number.isFinite(port.battery?.percent)) c.batteryPercent = port.battery.percent;
        return c;
      }),
    };
  }
}
