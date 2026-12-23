// What every unit shares: a control connection, a notification listener, a status
// that families fill in, and a watch on whether the unit is still there.

import { EventEmitter } from 'node:events';
import { Link } from './link.js';
import { listen } from './notify.js';
import { isIpv4, splitParams } from './wire.js';

const WATCH_MS = 5000; // how often the watch looks
const QUIET_MS = 12_000; // a unit heard from within this time is not asked

export class AtUnit extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.host
   * @param {number} o.port       control port
   * @param {object} o.model      the family's model record
   * @param {object} [o.link]     Link options
   */
  constructor({ host, port, model, link = {} }) {
    super();
    this.host = host;
    this.port = port;
    this.model = model;
    this.channelCount = model.channels;
    this.link = new Link({ host, port, ...link });
    this.link.on('notify', (line) => this.dispatch(line.token[0] === 'n' ? line.token.slice(1) : line.token, null, line));
    this.listeners_ = [];
    this.warnings = [];
    this.closed = false;
    this.opened = false;
    this.lastHeard = 0;
    this.pendingStatus = null;
    this.watchTimer = null;
    this.watching = false;
    this.failed = false;
  }

  // -- commands ---------------------------------------------------------------
  /** A get: resolves the reply's parameters. */
  async get(name, ...params) {
    return (await this.send(`g${name}`, params)).params;
  }

  /** A set; the unit acknowledges. */
  set(name, ...params) {
    return this.send(`s${name}`, params);
  }

  /** A request (an action rather than a value). */
  req(name, ...params) {
    return this.send(`r${name}`, params);
  }

  async send(token, params = [], opts) {
    if (this.closed) throw Object.assign(new Error('the unit is not connected'), { unavailable: true });
    try {
      const reply = await this.link.request(token, params, opts);
      this.lastHeard = Date.now();
      return reply;
    } catch (err) {
      if (err.unavailable) this.fail(err);
      else this.lastHeard = Date.now(); // a refusal is still an answer
      throw err;
    }
  }

  /** A get whose refusal or absence is not an error: resolves null. */
  async tryGet(name, ...params) {
    try {
      return await this.get(name, ...params);
    } catch (err) {
      if (err.unavailable) throw err;
      return null;
    }
  }

  // -- notifications ----------------------------------------------------------
  /** Listen on the group and port the unit reports. */
  async listenOn(group, port) {
    const p = Number(port);
    if (!isIpv4(group) || !(p > 0 && p < 65536)) {
      this.warnings.push('The unit did not report where it sends notifications, so meters and changes made elsewhere will not show.');
      return;
    }
    try {
      const l = await listen({ group, port: p, sender: this.host, onNotify: (name, params, line) => this.dispatch(name, params, line) });
      if (this.closed) return l.close();
      this.listeners_.push(l);
      for (const w of l.warnings) this.warnings.push(`Notifications: ${w}.`);
    } catch (err) {
      this.warnings.push(`Notifications are not being received: ${err.message}.`);
    }
    return undefined;
  }

  dispatch(name, params, line) {
    if (this.closed) return;
    this.lastHeard = Date.now();
    try {
      this.onNotify(name, params ?? splitParams(line.data), line);
    } catch {
      /* a line this driver cannot read is skipped */
    }
  }

  /** Families override: one notification line. */
  onNotify() {}

  // -- status -----------------------------------------------------------------
  /** Tell the adapter the status changed; calls in one tick become one report. */
  changed() {
    if (!this.opened || this.closed || this.pendingStatus) return;
    this.pendingStatus = setTimeout(() => {
      this.pendingStatus = null;
      if (!this.closed) this.emit('status', this.status);
    }, 20);
  }

  /** Tell the adapter only the meters moved. */
  metered() {
    if (this.opened && !this.closed) this.emit('meters', this.status);
  }

  // -- life -------------------------------------------------------------------
  /** Families implement `start()`: read everything, begin listening; returns { model, firmware }. */
  async open() {
    try {
      const identity = await this.start();
      // a unit that went away while it was being read is not open, whatever start() made of it
      if (this.closed) throw Object.assign(new Error('the unit went away while it was being read'), { unavailable: true });
      this.opened = true;
      this.lastHeard = Date.now();
      this.watchTimer = setInterval(() => this.watch(), WATCH_MS);
      this.watchTimer.unref?.();
      return identity;
    } catch (err) {
      await this.close();
      throw err;
    }
  }

  /** Ask a quiet unit whether it is still there. */
  async watch() {
    if (this.closed || this.watching || Date.now() - this.lastHeard < QUIET_MS) return;
    this.watching = true;
    try {
      await this.ping();
    } catch {
      /* send() has reported a unit that is gone */
    } finally {
      this.watching = false;
    }
  }

  /** Families override with a cheap get. */
  async ping() {}

  fail(err) {
    if (this.failed || this.closed) return;
    this.failed = true;
    const wasOpen = this.opened;
    this.shutdown();
    if (wasOpen) this.emit('lost', err);
  }

  shutdown() {
    this.closed = true;
    clearInterval(this.watchTimer);
    clearTimeout(this.pendingStatus);
    this.pendingStatus = null;
    for (const l of this.listeners_) l.close();
    this.listeners_ = [];
    this.link.close();
  }

  async close() {
    this.shutdown();
  }
}

/** A whole number within [min, max], else null. */
export function int(text, min = -Infinity, max = Infinity) {
  if (text == null || String(text).trim() === '') return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}
