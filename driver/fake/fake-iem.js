// A stand-in ATW-T3205.

import { FakeDevice, need } from './fake-device.js';
import { fakeNetwork } from './fake-esw.js';
import { ITEMS, READ_ONLY, SYNC_FIELDS, BANDS, PRESET_GROUPS, PRESET_GROUP_COUNT, USER_GROUPS, GROUP_CHANNELS, METER_MAX } from '../iem/unit.js';

const pad = (s, n) => `"${String(s).slice(0, n).padEnd(n, ' ')}"`;
const DEFAULTS = { rflv: 1, rfmd: 0, gain: 9, alck: 0, dial: 0, brig: 1, aces: 0, dvid: 0, ntfi: 1, lvln: 1, rfpw: 1, lock: 0 };

export class FakeIem extends FakeDevice {
  constructor({ band = 'DF2', mode = 'CHN' } = {}) {
    super();
    this.band = band;
    this.mode = mode;
    this.limits = BANDS['ATW-T3205'][band];
    // groups 1-18 are the band's own; 19-24 are the user's, of which the first holds three channels
    this.userGroups = Array.from({ length: USER_GROUPS }, (_, n) => (n === 0 ? [480000, 480250, 480500].map((k) => k + this.limits.minKhz - 470125) : []));
    this.v = { ...DEFAULTS, rflv: band.includes('J') ? 0 : DEFAULTS.rflv };
    this.name = 'NAME';
    this.hz = this.limits.minKhz * 1000;
    this.group = 0;
    this.channel = 0;
    this.sync = [1, 1, 1, 1, 0, 0, 0, 3, 0, 3, 0, 0, 0];
    this.identified = 0;
    this.build();
  }

  /** Every request ends with a space before the terminator; one without is a syntax error. */
  onLine(socket, text) {
    if (!this.silent && !text.endsWith(' ')) {
      const token = text.split(' ')[0];
      this.log.push(token);
      return void socket.write(`${token}${this.replyHeader}NAK 01\r`);
    }
    return super.onLine(socket, text);
  }

  /** The unit sends nothing while its notification switch is off, and no meters while the level switch is off. */
  notify(name, data) {
    if (!this.v.ntfi && name !== 'ntfi') return;
    if (name === 'arlv' && !this.v.lvln) return;
    super.notify(name, data);
  }

  /** The frequency in kHz at a place in a group, both from 1; undefined where there is none. */
  planned(group, channel) {
    const fixed = PRESET_GROUPS['ATW-T3205'][this.band]?.groups ?? [];
    return [...Array.from({ length: PRESET_GROUP_COUNT }, (_, i) => fixed[i] ?? []), ...this.userGroups][group - 1]?.[channel - 1];
  }

  build() {
    const h = this.handlers;
    fakeNetwork(this, { name: 'ipnt', restart: 'rbot', announce: ['rbot', '1,1'] });
    // the RF output is 0 or 1
    h.srfpw = (p) => {
      if (p.length !== 1) return null;
      this.v.rfpw = need(p[0], 0, 1);
      this.notify('rfpw', String(this.v.rfpw));
      return 'ACK';
    };
    // a group and channel, both from 1 and without leading zeros: the unit moves to that place's frequency
    h.sgrch = (p, ctx) => {
      if (!/^[1-9]\d?,[1-9]\d? $/.test(ctx.raw)) return null;
      const khz = this.planned(Number(p[0]), Number(p[1]));
      if (!khz) return null;
      Object.assign(this, { group: Number(p[0]), channel: Number(p[1]), hz: khz * 1000 });
      this.notify('grch', `${this.group},${this.channel}`);
      return 'ACK';
    };
    // a user group is asked by its number as two digits; every channel is listed, 000000000 where it has no frequency
    h.ggced = (p, ctx) => {
      if (!/^0[1-6] $/.test(ctx.raw)) return null;
      const list = this.userGroups[Number(p[0]) - 1];
      return [p[0], String(GROUP_CHANNELS), ...Array.from({ length: GROUP_CHANNELS }, (_, i) => String((list[i] ?? 0) * 1000).padStart(9, '0'))].join(',');
    };
    for (const item of [...Object.keys(ITEMS), ...Object.keys(READ_ONLY)]) h[`g${item}`] = (p) => (p.length ? null : String(this.v[item]));
    for (const [item, range] of Object.entries(ITEMS)) {
      h[`s${item}`] = (p) => {
        if (p.length !== 1) return null;
        const v = need(p[0], range[0], range[1]);
        // 100 mW only in the CHN mode, and 10 mW alone on a Japanese band
        if (item === 'rflv' && v >= (this.band.includes('J') ? 1 : this.mode === 'CHN' ? 3 : 2)) return null;
        this.v[item] = v;
        this.notify(item, String(v));
        return 'ACK';
      };
    }
    h.ginfo = (p) => (p.length ? null : `${pad('ATW-T3205', 16)},${pad(this.band, 4)},${pad('001.001.003', 12)},${pad(this.mode, 6)}`);
    h.gfreq = (p) => (p.length ? null : String(this.hz).padStart(9, '0'));
    h.sfreq = (p, ctx) => {
      if (p.length !== 1 || !/^\d{9} $/.test(ctx.raw)) return null;
      const hz = Number(p[0]);
      const { minKhz, maxKhz, stepKhz } = this.limits;
      if (hz < minKhz * 1000 || hz > maxKhz * 1000 || hz % (stepKhz * 1000)) return null;
      this.hz = hz;
      this.group = 0;
      this.channel = 0;
      this.notify('freq', String(hz).padStart(9, '0'));
      return 'ACK';
    };
    const two = (n) => String(n).padStart(2, '0');
    h.ggrch = (p) => (p.length ? null : `${two(this.group)},${two(this.channel)}`);
    h.gname = (p) => (p.length ? null : pad(this.name, 8));
    h.sname = (p, ctx) => {
      if (!/^"[\x20\x21\x23-\x7e]{8}" $/.test(ctx.raw)) return null;
      this.name = p[0];
      this.notify('name', pad(this.name, 8));
      return 'ACK';
    };
    h.gsync = (p) => (p.length ? null : this.sync.join(','));
    h.ssync = (p) => {
      if (p.length !== SYNC_FIELDS.length) return null;
      this.sync = p.map((text, i) => need(text, 0, SYNC_FIELDS[i][1]));
      this.notify('sync', this.sync.join(','));
      return 'ACK';
    };
    h.gmlip = (p) => (p.length ? null : this.notifyHost);
    h.gmlpt = (p) => (p.length ? null : String(this.notifyPort));
    // the flash request is an empty first parameter, then 1
    h.rdflp = (p) => {
      if (p.length !== 2 || p[0] !== '' || p[1] !== '1') return null;
      this.identified += 1;
      return 'ACK';
    };
  }

  /** A value changed at the front panel. */
  panel(item, value) {
    this.v[item] = value;
    this.notify(item, String(value));
  }

  /** A group and channel picked at the front panel, which moves the unit to that place's frequency. */
  panelGroupChannel(group, channel) {
    Object.assign(this, { group, channel, hz: this.planned(group, channel) * 1000 });
    this.notify('grch', `${group},${channel}`);
  }

  /** The unit reports its power status. */
  setPower(on) {
    this.notify('stpw', on ? '1' : '0');
  }

  /** Meters that move. */
  animate() {
    let t = 0;
    this.every(200, () => {
      t += 1;
      const level = (phase) => Math.max(0, Math.min(METER_MAX, Math.round(8 + 7 * Math.sin((t + phase) / 4))));
      this.notify('arlv', `${level(0)},${level(5)},0`);
    });
    return this;
  }
}
