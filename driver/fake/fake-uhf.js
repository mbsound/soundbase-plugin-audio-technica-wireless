// A stand-in UHF receiver: ATW-R5220, ATW-R3210N or ATW-DR3120 in any of their bands.

import { FakeDevice, need } from './fake-device.js';
import { BANDS, GROUPS, MODELS, LEVEL_FIELDS, SQUELCH_MAX, GROUP_CHANNEL_MAX, isSubnetMask } from '../uhf/unit.js';
import { isIpv4 } from '../common/wire.js';

const pad = (s, n) => `"${String(s).slice(0, n).padEnd(n, ' ')}"`;
const GROUP_SIZE = 8; // channels this stand-in keeps in each group that is its own to fill
const bit = (text) => need(text, 0, 1);

export class FakeUhf extends FakeDevice {
  constructor({ model = 'ATW-R5220', band } = {}) {
    super();
    const record = Object.values(MODELS).find((m) => m.wire === model);
    if (!record) throw new Error(`no such receiver: ${model}`);
    this.model = model;
    this.bandName = band ?? Object.keys(BANDS[model])[0];
    this.band = BANDS[model][this.bandName];
    this.danteInstalled = this.band.dante;
    this.common = { antennaPower: 1, brightness: 1, lock: 0, access: 0 };
    this.mixOut = 0;
    // the network block; `active` is what the receiver runs on until it restarts
    this.net = { mode: 0, address: '192.0.2.30', mask: '255.255.255.0', gateway: '192.0.2.1', mac: '00:00:5E:00:53:30', discovery: 1, notification: 1, levelNotification: 1, ntp: 0, ntpServer: '192.0.2.1', ntpPort: 123, zone: '00:00', dst: 0, dstStart: '03290100', dstEnd: '10250100', deviceId: 0 };
    this.active = { notification: 1, levelNotification: 1, mode: 0, address: '192.0.2.30', mask: '255.255.255.0', gateway: '192.0.2.1' };
    this.restarts = 0;
    const [lo, hi] = this.band.rangesKhz[0];
    // each channel starts a little further up the band, inside it however narrow it is
    const spread = Math.min(40, Math.floor((hi - lo) / this.band.stepKhz / (record.receivers + 1)));
    // Each group's frequencies in kHz (null where a place is empty). Preset groups are the
    // band's; of the groups kept on the receiver, all but the last are filled here.
    const plan = GROUPS[model][this.bandName];
    this.groups = plan.groups.map((g, i) => {
      if (!g.userEditable) return [...g.channelsKhz];
      if (i === plan.groups.length - 1) return [];
      return Array.from({ length: GROUP_SIZE }, (_, k) => lo + (i * GROUP_SIZE + k + 1) * this.band.stepKhz);
    });
    this.groupChannels = plan.channels;
    this.ch = Array.from({ length: record.receivers }, (_, i) => ({
      name: `CH ${i + 1}`,
      aes: 0,
      squelch: this.band.squelch ? 8 : 0,
      rfMode: 0,
      pin: '0000',
      backupOn: 0,
      backupHz: '',
      backupGroup: '',
      backupChannel: '',
      afMeter: 0,
      hz: (lo + (i + 1) * spread * this.band.stepKhz) * 1000,
      group: '',
      channel: '',
      outputType: 0,
      outputLevel: Math.round(this.band.outputLevel.maxIndex / 2),
      remoteMute: 0,
      tx: i === 0 ? { mute: 0, lock: 0, hpf: 1, power: 2, gain: 8, battery: 3 } : null,
    }));
    this.identifying = false;
    this.build();
  }

  /** A request ends "NC <params> " — a space between the last parameter and the terminator. */
  onLine(socket, text) {
    const m = /^(\S+) [SO] \S+ \S+ NC(.*)$/s.exec(text);
    if (m && !(m[2] === ' ' || /^ \S(.*\S)? $/s.test(m[2]))) {
      this.log.push(m[1]);
      if (!this.silent) socket.write(`${m[1]}${this.replyHeader}NAK 01\r`);
      return;
    }
    super.onLine(socket, text);
  }

  inBand(khz) {
    return Number.isInteger(khz) && khz % this.band.stepKhz === 0 && this.band.rangesKhz.some(([lo, hi]) => khz >= lo && khz <= hi);
  }

  /** The frequency in Hz at a place in a group, or null where the group has none. */
  tableHz(group, channel) {
    const khz = this.groups[group - 1]?.[channel - 1];
    return khz == null ? null : khz * 1000;
  }

  /** A group: its number, one value left empty, enabled, the number of channels, then each frequency in Hz (-1 where empty). */
  prgr(g) {
    const list = this.groups[g - 1];
    return [g, '', 1, list.length, ...list.map((khz) => (khz == null ? -1 : khz * 1000))].join(',');
  }

  prch(c) {
    const ch = this.ch[c - 1];
    return [c, pad(ch.name, 8), ch.aes, ch.squelch, ch.rfMode, ch.pin, ch.backupOn, ch.backupHz, ch.backupGroup, ch.backupChannel, ch.afMeter].join(',');
  }

  prrx(c) {
    const ch = this.ch[c - 1];
    return [c, ch.hz, ch.group, ch.channel].join(',');
  }

  prad(c) {
    const ch = this.ch[c - 1];
    return [c, this.mixOut, ch.outputType, ch.outputLevel].join(',');
  }

  prcm() {
    const k = this.common;
    return [k.antennaPower, k.brightness, k.lock, k.access].join(',');
  }

  netw() {
    const n = this.net;
    return [n.mode, n.address, n.mask, n.gateway, n.mac, n.discovery, n.notification, n.levelNotification, this.notifyHost, this.notifyPort, n.ntp, n.ntpServer, n.ntpPort, n.zone, n.dst, n.dstStart, n.dstEnd, n.deviceId].join(',');
  }

  /** Change lines go out only while the receiver's notifications are on. */
  tell(name, data) {
    if (this.active.notification) this.notify(name, data);
  }

  build() {
    const h = this.handlers;
    const n = this.ch.length;
    const cno = (p) => need(p[0], 1, n);
    const none = (fn) => (p) => (p.length ? null : fn());
    const one = (fn) => (p) => (p.length !== 1 ? null : fn(cno(p)));

    h.gprmi = none(() => `${this.model},${this.bandName},,,,,,,,,,,`);
    h.gnetw = none(() => this.netw());
    // the network block without the MAC address
    h.snetw = (p) => {
      if (p.length !== 17) return null;
      const [mode, address, mask, gateway, discovery, notification, level, group, port, ntp, ntpServer, ntpPort, zone, dst, dstStart, dstEnd, deviceId] = p;
      if (![address, gateway, group].every(isIpv4) || !isSubnetMask(mask) || !/^[+-]?\d\d:\d\d$/.test(zone) || !/^\d{8}$/.test(dstStart) || !/^\d{8}$/.test(dstEnd)) return null;
      if (group !== this.notifyHost || need(port, 1, 65535) !== this.notifyPort) return null; // this stand-in cannot move its notifications
      Object.assign(this.net, { mode: bit(mode), address, mask, gateway, discovery: bit(discovery), notification: bit(notification), levelNotification: bit(level), ntp: bit(ntp), ntpServer, ntpPort: need(ntpPort, 0, 65535), zone, dst: bit(dst), dstStart, dstEnd, deviceId: need(deviceId, 0, 255) });
      return 'ACK';
    };
    // nothing after the name: the receiver stops answering and starts again
    h.rrbot = (p) => {
      if (p.length) return null;
      setTimeout(() => this.restart(), 20).unref?.();
      return 'ACK';
    };
    h.gprgr = (p) => (p.length !== 1 ? null : this.prgr(need(p[0], 1, this.groups.length)));
    // antennas with their DC overload state, then channels with their interference alerts
    h.gstch = none(() => ['2', '1,0', '2,0', String(n), ...this.ch.map((_, i) => `${i + 1},0,0,,`)].join(','));
    if (this.band.dante) h.gdant = none(() => (this.danteInstalled ? '1' : '0'));
    h.gveri = none(() => (this.band.versions.includes('dsp') ? '1.2.0,1.1.0,1.0.3,1.0.1,,' : '1.2.0,1.1.0,,,,'));

    h.gprcm = none(() => this.prcm());
    h.sprcm = (p) => {
      if (p.length !== 4) return null;
      this.common = { antennaPower: bit(p[0]), brightness: bit(p[1]), lock: bit(p[2]), access: bit(p[3]) };
      this.tell('prcm', this.prcm());
      return 'ACK';
    };

    h.gprch = one((c) => this.prch(c));
    h.sprch = (p, ctx) => {
      if (p.length !== 11 || !/^\d+,"[^"]{8}",/.test(ctx.raw)) return null;
      const c = cno(p);
      const next = {
        name: p[1],
        aes: bit(p[2]),
        squelch: need(p[3], 0, SQUELCH_MAX),
        rfMode: bit(p[4]),
        pin: /^\d{4}$/.test(p[5]) ? p[5] : need('', 0, 0),
        backupOn: bit(p[6]),
        backupHz: p[7] === '' ? '' : need(p[7], 1, 2e9),
        backupGroup: p[8] === '' ? '' : need(p[8], 1, this.groups.length),
        backupChannel: p[9] === '' ? '' : need(p[9], 1, this.groupChannels),
        afMeter: bit(p[10]),
      };
      // The backup: a frequency of the band alone, or a place in a group with or without
      // the frequency that place holds, or nothing. A band without backups takes none.
      if (!this.band.backupFrequency && (next.backupOn || next.backupHz !== '' || next.backupGroup !== '' || next.backupChannel !== '')) return null;
      if (next.backupHz !== '' && !this.inBand(next.backupHz / 1000)) return null;
      if ((next.backupGroup === '') !== (next.backupChannel === '')) return null;
      if (next.backupGroup !== '') {
        const hz = this.tableHz(next.backupGroup, next.backupChannel);
        if (hz == null || (next.backupHz !== '' && next.backupHz !== hz)) return null; // nothing at that place, or another frequency
      }
      Object.assign(this.ch[c - 1], next);
      this.tell('prch', this.prch(c));
      return 'ACK';
    };

    h.gprrx = one((c) => this.prrx(c));
    // either a frequency, or a place in the group table
    h.sprrx = (p) => {
      if (p.length !== 4) return null;
      const c = cno(p);
      const ch = this.ch[c - 1];
      if (p[1] !== '' && p[2] === '' && p[3] === '') {
        const hz = need(p[1], 1, 2e9);
        if (!this.inBand(hz / 1000)) return null;
        Object.assign(ch, { hz, group: '', channel: '' });
      } else if (p[1] === '' && p[2] !== '' && p[3] !== '') {
        const group = need(p[2], 1, this.groups.length);
        const channel = need(p[3], 1, this.groupChannels);
        const hz = this.tableHz(group, channel);
        if (hz == null) return null; // nothing at that place
        Object.assign(ch, { hz, group, channel });
      } else return null;
      this.tell('prrx', this.prrx(c));
      return 'ACK';
    };

    h.gprad = one((c) => this.prad(c));
    h.sprad = (p) => {
      if (p.length !== 4) return null;
      const c = cno(p);
      const next = { outputType: bit(p[2]), outputLevel: need(p[3], 0, this.band.outputLevel.maxIndex) };
      this.mixOut = bit(p[1]);
      Object.assign(this.ch[c - 1], next);
      this.tell('prad', this.prad(c));
      return 'ACK';
    };

    // "2", then 1 to start the front panel flashing and 0 to stop it
    h.rdflp = (p) => {
      if (p.length !== 2 || p[0] !== '2') return null;
      this.identifying = bit(p[1]) === 1;
      return 'ACK';
    };
    // channel, mute, and the mute again on a receiver with Dante (empty otherwise)
    h.rmute = (p) => {
      if (p.length !== 3) return null;
      const c = cno(p);
      const v = bit(p[1]);
      if (p[2] !== (this.danteInstalled ? String(v) : '')) return null;
      this.ch[c - 1].remoteMute = v;
      this.tell('stmt', `${c},0,0,0,0,0,${v},0,,,`);
      return 'ACK';
    };
  }

  /** One channel's 29 values of a level line. */
  levelBlock(c, t = 0) {
    const ch = this.ch[c - 1];
    const tx = ch.tx;
    const rf = tx ? Math.max(1, Math.round(this.band.rfBars * (0.7 + 0.25 * Math.sin((t + c * 7) / 9)))) : 0;
    const af = tx && !tx.mute ? Math.max(0, Math.round(8 + 7 * Math.sin((t + c * 5) / 4))) : 0;
    const f = new Array(LEVEL_FIELDS).fill('');
    const set = (pos, v) => (f[pos - 1] = String(v));
    set(1, c);
    set(2, af);
    set(3, af);
    set(4, rf);
    set(5, 0);
    set(6, Math.max(0, rf - 2));
    set(7, 0);
    set(8, tx ? 1 : 0);
    for (let pos = 9; pos <= 16; pos++) set(pos, 0);
    set(14, ch.remoteMute);
    set(18, tx?.mute ?? 0);
    set(19, tx ? 1 : 0);
    set(20, tx ? 1 : 0);
    set(21, tx?.lock ?? 0);
    set(22, tx?.hpf ?? 0);
    set(23, tx?.power ?? 0);
    set(24, tx?.gain ?? 16);
    set(25, 0);
    set(26, tx ? tx.battery : -1);
    set(27, ch.hz);
    return f.join(',');
  }

  /** Send one level line for every channel. */
  sendLevels(t = 0) {
    if (!this.active.notification || !this.active.levelNotification) return;
    this.notify('arlv', [this.ch.length, ...this.ch.map((_, i) => this.levelBlock(i + 1, t))].join(','));
  }

  /** Meters that move. */
  animate() {
    let t = 0;
    this.every(200, () => this.sendLevels((t += 1)));
    return this;
  }

  // -- things that happen away from the control port ----------------------------
  /** A transmitter switches on (with what it reports) or off (null). */
  setTransmitter(c, tx) {
    this.ch[c - 1].tx = tx ? { mute: 0, lock: 0, hpf: 0, power: 1, gain: 5, battery: 4, ...tx } : null;
    this.sendLevels();
  }

  /** Someone tunes a channel at the front panel. */
  tuneAtPanel(c, mhz) {
    Object.assign(this.ch[c - 1], { hz: Math.round(mhz * 1e6), group: '', channel: '' });
    this.tell('prrx', this.prrx(c));
  }

  /** Someone sets a channel's backup at the front panel: a frequency in MHz, or a place { group, channel }. */
  setBackupAtPanel(c, backup) {
    const place = typeof backup === 'object';
    Object.assign(this.ch[c - 1], { backupHz: place ? '' : Math.round(backup * 1e6), backupGroup: place ? backup.group : '', backupChannel: place ? backup.channel : '' });
    this.tell('prch', this.prch(c));
  }

  /** Someone renames a channel at the front panel. */
  renameAtPanel(c, name) {
    this.ch[c - 1].name = name;
    this.tell('prch', this.prch(c));
  }

  /** Someone fills a group at the front panel (frequencies in kHz, null for an empty place). */
  fillGroupAtPanel(g, khz) {
    this.groups[g - 1] = [...khz];
    this.tell('prgr', this.prgr(g));
  }

  /** The receiver restarts and takes its stored network block into use. */
  restart() {
    this.hangUp();
    this.restarts += 1;
    const { notification, levelNotification, mode, address, mask, gateway } = this.net;
    this.active = { notification, levelNotification, mode, address, mask, gateway };
    this.tell('rbot', `${this.model},`);
  }
}
