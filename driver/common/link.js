// A control connection: TCP, one request in flight, replies matched by their first token.
// The socket is opened for a request and closed again when the line has been quiet,
// which is how these units expect to be used.

import net from 'node:net';
import { EventEmitter } from 'node:events';
import { buildLine, parseLine, splitParams, NakError, CR } from './wire.js';

export class LinkError extends Error {
  constructor(message) {
    super(message);
    this.unavailable = true;
  }
}

export class Link extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.host
   * @param {number} o.port
   * @param {number} [o.timeoutMs]  how long a reply may take
   * @param {number} [o.idleMs]     quiet time after which the socket is closed
   * @param {number} [o.retries]    reconnect-and-resend attempts after a timeout
   * @param {boolean} [o.matchToken] a reply must start with the request's token
   * @param {boolean} [o.trailingSpace] a space between the parameters and the terminator
   * @param {number[]} [o.retryNak]  refusal codes that mean "ask again"
   */
  constructor({ host, port, timeoutMs = 10_000, idleMs = 10_000, connectMs = 5000, retries = 0, matchToken = true, trailingSpace = false, serial = '0000', unit = '00', retryNak = [] }) {
    super();
    Object.assign(this, { host, port, timeoutMs, idleMs, connectMs, retries, matchToken, trailingSpace, serial, unit, retryNak });
    this.queue = [];
    this.current = null;
    this.socket = null;
    this.connecting = null;
    this.pending = null; // a socket that is still connecting
    this.buffer = '';
    this.closed = false;
    this.idleTimer = null;
    this.lastHeard = 0;
  }

  /** Send one command; resolves `{ params, data, parts }`, rejects with NakError or LinkError. */
  request(token, params = [], opts = {}) {
    if (this.closed) return Promise.reject(new LinkError('the connection is closed'));
    return new Promise((resolve, reject) => {
      this.queue.push({ token, line: buildLine(token, params, { serial: this.serial, unit: this.unit, trailingSpace: this.trailingSpace, ...opts }), resolve, reject, timeoutMs: opts.timeoutMs ?? this.timeoutMs, tries: 0, naks: 0, parts: [], timer: null, sent: false });
      this.pump();
    });
  }

  async pump() {
    if (this.current || !this.queue.length || this.closed) return;
    const job = (this.current = this.queue.shift());
    clearTimeout(this.idleTimer);
    try {
      await this.connect();
    } catch (err) {
      if (this.current === job) this.finish(job, new LinkError(`no connection to ${this.host}:${this.port} (${err.code ?? err.message})`));
      return;
    }
    if (this.current !== job) return;
    this.write(job);
  }

  write(job) {
    const s = this.socket;
    clearTimeout(job.timer);
    if (!s) return void this.finish(job, new LinkError(`no connection to ${this.host}:${this.port}`));
    job.parts = [];
    job.sent = true;
    job.timer = setTimeout(() => this.onTimeout(job), job.timeoutMs);
    s.write(job.line, 'utf8', (err) => {
      // a socket that has been replaced since is not this request's any more
      if (err && this.current === job && this.socket === s) {
        clearTimeout(job.timer);
        this.finish(job, new LinkError(`could not send to ${this.host} (${err.code ?? err.message})`));
      }
    });
  }

  async onTimeout(job) {
    if (this.current !== job) return;
    if (job.tries < this.retries) {
      job.tries += 1;
      this.drop();
      try {
        await this.connect();
        if (this.current === job) this.write(job);
      } catch (err) {
        if (this.current === job) this.finish(job, new LinkError(`no connection to ${this.host}:${this.port} (${err.code ?? err.message})`));
      }
      return;
    }
    // a late answer on this connection must not be taken for the next request's
    this.drop();
    this.finish(job, new LinkError(`${this.host} did not answer ${job.token}`));
  }

  connect() {
    if (this.closed) return Promise.reject(new LinkError('the connection is closed'));
    if (this.socket) {
      if (!this.socket.destroyed && this.socket.readyState === 'open') return Promise.resolve();
      this.drop(); // half-closed by the unit: let go of it before opening another
    }
    this.connecting ??= new Promise((resolve, reject) => {
      const s = net.connect({ host: this.host, port: this.port });
      this.pending = s;
      s.setNoDelay(true);
      const timer = setTimeout(() => s.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })), this.connectMs);
      const settled = () => {
        clearTimeout(timer);
        if (this.pending === s) this.pending = null;
      };
      s.once('connect', () => {
        settled();
        if (this.closed) {
          s.destroy();
          return reject(new LinkError('the connection was closed'));
        }
        this.socket = s;
        this.buffer = '';
        return resolve();
      });
      s.on('data', (d) => this.onData(s, d));
      s.on('error', (err) => {
        settled();
        reject(err);
        this.onGone(s, err);
      });
      s.on('close', () => {
        settled();
        reject(new LinkError('the connection was closed')); // no effect once connected
        this.onGone(s, null);
      });
    }).finally(() => (this.connecting = null));
    return this.connecting;
  }

  onGone(s, err) {
    if (this.socket !== s) return;
    this.socket = null;
    clearTimeout(this.idleTimer);
    const job = this.current;
    // a request not yet sent is still waiting on connect(), which sends it
    if (job && job.sent && !this.closed) {
      clearTimeout(job.timer);
      // a unit that hangs up mid-request is asked once more on a new connection
      if (job.tries < Math.max(1, this.retries)) {
        job.tries += 1;
        this.connect().then(
          () => this.current === job && this.write(job),
          (e) => this.current === job && this.finish(job, new LinkError(`no connection to ${this.host}:${this.port} (${e.code ?? e.message})`)),
        );
      } else this.finish(job, new LinkError(`${this.host} closed the connection${err ? ` (${err.code ?? err.message})` : ''}`));
    }
  }

  onData(s, chunk) {
    if (this.socket !== s) return;
    this.lastHeard = Date.now();
    this.buffer += chunk.toString('utf8');
    let i;
    while ((i = this.buffer.indexOf(CR)) >= 0) {
      const text = this.buffer.slice(0, i);
      this.buffer = this.buffer.slice(i + 1).replace(/^\n/, '');
      if (text.trim()) this.onLine(text);
    }
  }

  onLine(text) {
    const line = parseLine(text);
    const job = this.current;
    if (!line) return this.emit('stray', text);
    if (line.md) return this.emit('notify', line);
    if (!job || (this.matchToken && line.token !== job.token)) return this.emit('stray', text);
    if (line.nak != null) {
      clearTimeout(job.timer);
      if (this.retryNak.includes(line.nak) && job.naks < 5) {
        job.naks += 1;
        job.timer = setTimeout(() => this.current === job && this.socket && this.write(job), 300);
        return undefined;
      }
      return this.finish(job, new NakError(job.token, line.nak));
    }
    job.parts.push(line.data);
    if (line.cont === 'CS' || line.cont === 'CM') {
      clearTimeout(job.timer);
      job.timer = setTimeout(() => this.onTimeout(job), job.timeoutMs);
      return undefined;
    }
    clearTimeout(job.timer);
    return this.finish(job, null, { data: line.data, ack: line.ack, parts: job.parts, params: line.ack ? [] : splitParams(line.data) });
  }

  finish(job, err, value) {
    if (this.current === job) this.current = null;
    clearTimeout(job.timer);
    if (err) job.reject(err);
    else job.resolve(value);
    if (this.queue.length) this.pump();
    else this.armIdle();
  }

  armIdle() {
    clearTimeout(this.idleTimer);
    if (this.closed || !this.socket) return;
    this.idleTimer = setTimeout(() => !this.current && this.drop(), this.idleMs);
    this.idleTimer.unref?.();
  }

  drop() {
    const s = this.socket;
    this.socket = null;
    s?.destroy();
  }

  /** Let go of a socket that is still connecting. */
  dropPending() {
    const s = this.pending;
    this.pending = null;
    s?.destroy();
  }

  close() {
    this.closed = true;
    clearTimeout(this.idleTimer);
    const err = new LinkError('the connection was closed');
    const jobs = [this.current, ...this.queue].filter(Boolean);
    this.current = null;
    this.queue = [];
    for (const j of jobs) {
      clearTimeout(j.timer);
      j.reject(err);
    }
    this.drop();
    this.dropPending();
  }
}
