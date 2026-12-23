// A stand-in unit for tests and "Simulate Devices": a control port that answers
// commands the way the real units do, and notifications sent as UDP datagrams.
// Families subclass it and fill `this.handlers`: token -> (params, ctx) => reply, where
// a reply is a data string, 'ACK', { nak: code }, or an array of data strings (a reply
// in several parts). Commands with no handler are refused, as on the units.

import net from 'node:net';
import dgram from 'node:dgram';
import { parseLine, splitParams } from '../common/wire.js';

function freeUdpPort() {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    s.once('error', reject);
    s.bind(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

export class FakeDevice {
  constructor() {
    this.handlers = {};
    this.server = null;
    this.sockets = new Set();
    this.udp = null;
    this.port = 0;
    this.notifyPort = 0;
    this.notifyHost = '127.0.0.1';
    this.timers = [];
    this.silent = false; // true: accept connections but answer nothing
    this.log = []; // every request token received
    this.replyHeader = ' 0000 00 NC ';
  }

  async start() {
    this.notifyPort = await freeUdpPort();
    this.udp = dgram.createSocket('udp4');
    await new Promise((resolve) => this.udp.bind(0, '127.0.0.1', resolve));
    this.server = net.createServer((socket) => {
      this.sockets.add(socket);
      let buf = '';
      socket.on('data', (d) => {
        buf += d.toString('utf8');
        let i;
        while ((i = buf.indexOf('\r')) >= 0) {
          const text = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (text.trim()) this.onLine(socket, text);
        }
      });
      socket.on('error', () => {});
      socket.on('close', () => this.sockets.delete(socket));
    });
    await new Promise((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = this.server.address().port;
    return this;
  }

  onLine(socket, text) {
    // a request carries the handshake letter after the token
    const m = /^(\S+) ([SO]) (\S+) (\S+) (NC|CS|CM|CE|SE) ?(.*)$/s.exec(text);
    if (!m) return;
    const [, token, handshake, , , , rest] = m;
    this.log.push(token);
    if (this.silent) return;
    const expected = token[0] === 'g' ? 'O' : 'S';
    const head = `${token}${this.replyHeader}`;
    const send = (data) => socket.write(`${head}${data}\r`);
    const handler = this.handlers[token];
    if (!handler) return void send('NAK 02');
    if (this.strictHandshake !== false && handshake !== expected) return void send('NAK 01');
    let reply;
    try {
      reply = handler(splitParams(rest.replace(/ +$/, '')), { raw: rest, token });
    } catch {
      reply = { nak: 4 };
    }
    if (reply == null) return void send('NAK 04');
    if (Array.isArray(reply)) {
      reply.forEach((part, i) => {
        const cont = reply.length === 1 ? 'NC' : i === 0 ? 'CS' : i === reply.length - 1 ? 'CE' : 'CM';
        socket.write(`${token} 0000 00 ${cont} ${part}\r`);
      });
      return;
    }
    if (typeof reply === 'object') return void send(`NAK ${String(reply.nak).padStart(2, '0')}`);
    send(reply);
  }

  /** Send one notification line. */
  notify(name, data) {
    if (!this.udp || this.silent || this.muted) return;
    const text = `MD n${name} 0000 00 NC ${data}\r`;
    this.udp.send(text, this.notifyPort, this.notifyHost, () => {});
  }

  /** Run `fn` every `ms` until stopped. */
  every(ms, fn) {
    const t = setInterval(() => {
      try {
        fn();
      } catch {
        /* a simulator's fault must not stop the plugin */
      }
    }, ms);
    t.unref?.();
    this.timers.push(t);
  }

  /** Drop every open connection, as a unit that restarts does. */
  hangUp() {
    for (const s of this.sockets) s.destroy();
  }

  async stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.hangUp();
    await new Promise((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
    try {
      this.udp?.close();
    } catch {
      /* closed already */
    }
    this.udp = null;
  }
}

/** A whole number in [min, max] from a parameter, else throws (the handler then refuses). */
export function need(text, min, max) {
  const n = Number(text);
  if (text === '' || text == null || !Number.isInteger(n) || n < min || n > max) throw new Error('range');
  return n;
}
