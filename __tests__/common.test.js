// What every family shares: the line format, the control connection, the
// notification listener, the description parser and the base unit.

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import dgram from 'node:dgram';
import { buildLine, parseLine, splitParams, quoted } from '../driver/common/wire.js';
import { Link } from '../driver/common/link.js';
import { listen } from '../driver/common/notify.js';
import { unitsInDescription, DEVICE_TYPE } from '../driver/common/ssdp.js';
import { AtUnit } from '../driver/common/unit.js';
import { rowOf, rowDot } from '../driver/common/bays.js';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000, what = 'condition') => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = fn();
    if (hit) return hit;
    await delay(10);
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** A control port whose behaviour a test scripts: `onLine(socket, text, n)` for each request line. */
async function server(onLine) {
  const s = { lines: [], sockets: new Set(), connections: 0 };
  s.server = net.createServer((socket) => {
    s.connections += 1;
    s.sockets.add(socket);
    let buf = '';
    socket.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r')) >= 0) {
        const text = buf.slice(0, i);
        buf = buf.slice(i + 1);
        s.lines.push(text);
        onLine?.(socket, text, s.lines.length);
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => s.sockets.delete(socket));
  });
  await new Promise((r) => s.server.listen(0, '127.0.0.1', r));
  s.port = s.server.address().port;
  s.stop = async () => {
    for (const k of s.sockets) k.destroy();
    await new Promise((r) => s.server.close(r));
  };
  return s;
}

const failure = (p) => p.then(() => null, (e) => e);

test('the line format: requests, replies, refusals and notifications', () => {
  assert.equal(buildLine('gname', []), 'gname O 0000 00 NC \r');
  assert.equal(buildLine('sname', [quoted('ab', 8)]), 'sname S 0000 00 NC "ab      "\r');
  assert.equal(buildLine('sfreq', [1, 2], { trailingSpace: true }), 'sfreq S 0000 00 NC 1,2 \r');
  assert.equal(buildLine('gfreq', [], { trailingSpace: true }), 'gfreq O 0000 00 NC \r');
  assert.equal(buildLine('rreboot', [], { serial: '0002' }), 'rreboot S 0002 00 NC \r');
  assert.deepEqual(splitParams('1,"a, b   ",,3'), ['1', 'a, b', '', '3']);
  assert.deepEqual(splitParams(''), []);
  const reply = parseLine('gname 0000 00 NC "FOH     " \r');
  assert.equal(reply.token, 'gname');
  assert.equal(reply.md, false);
  assert.deepEqual(splitParams(reply.data), ['FOH']);
  assert.equal(parseLine('sname 0000 00 NC ACK').ack, true);
  assert.equal(parseLine('sname 0000 00 NC NAK 04').nak, 4);
  assert.equal(parseLine('sname 0000 00 NC NAK 90 ').nak, 90);
  const note = parseLine('MD nlevelall 0000 00 NC 1,2,3');
  assert.equal(note.md, true);
  assert.equal(note.token, 'nlevelall');
  assert.equal(parseLine('not a line'), null);
});

test('a reply split across reads is put together, and a reply in parts is collected in order', async () => {
  const s = await server((socket, text) => {
    if (text.startsWith('gname')) {
      socket.write('gname 0000 00 ');
      setTimeout(() => socket.write('NC "A'), 20);
      setTimeout(() => socket.write('B"\r'), 40);
    } else {
      socket.write('glist 0000 00 CS 1\rglist 0000 00 CM 2\r');
      setTimeout(() => socket.write('glist 0000 00 CE 3\r'), 20);
    }
  });
  const link = new Link({ host: '127.0.0.1', port: s.port });
  try {
    assert.deepEqual((await link.request('gname')).params, ['AB']);
    assert.deepEqual((await link.request('glist')).parts, ['1', '2', '3']);
  } finally {
    link.close();
    await s.stop();
  }
});

test('a connection closed while it is still opening leaves no socket behind, and nothing waiting', async () => {
  const s = await server();
  const link = new Link({ host: '127.0.0.1', port: s.port });
  const asked = failure(link.request('gname'));
  link.close();
  const err = await asked;
  assert.equal(err?.unavailable, true);
  await delay(200);
  assert.equal(s.sockets.size, 0);
  assert.equal(link.socket, null);
  assert.equal((await failure(link.request('gname')))?.unavailable, true);
  await s.stop();
});

test('a unit that closes a quiet connection is asked once on a new one, not twice', async () => {
  const s = await server((socket, text) => {
    socket.write(`${text.split(' ')[0]} 0000 00 NC ${s.lines.length}\r`);
    if (s.lines.length === 1) socket.end(); // the unit closes its side after the first answer
  });
  const link = new Link({ host: '127.0.0.1', port: s.port });
  try {
    assert.deepEqual((await link.request('gone')).params, ['1']);
    await delay(100);
    assert.deepEqual((await link.request('gtwo')).params, ['2']);
    await delay(100);
    assert.deepEqual(s.lines.map((l) => l.split(' ')[0]), ['gone', 'gtwo']);
    assert.deepEqual((await link.request('gthree')).params, ['3']);
    // the same while the old connection is still on its way out
    link.socket.end();
    assert.deepEqual((await link.request('gfour')).params, ['4']);
    await delay(100);
    assert.deepEqual(s.lines.map((l) => l.split(' ')[0]), ['gone', 'gtwo', 'gthree', 'gfour']);
  } finally {
    link.close();
    await s.stop();
  }
});

test('an answer that comes after its request was given up is not taken for the next request', async () => {
  const s = await server((socket, text, n) => {
    if (n === 1) setTimeout(() => socket.destroyed || socket.write('gfreq 0000 00 NC LATE\r'), 160);
    else setTimeout(() => socket.destroyed || socket.write('gfreq 0000 00 NC RIGHT\r'), 200);
  });
  const link = new Link({ host: '127.0.0.1', port: s.port, timeoutMs: 100 });
  try {
    const first = failure(link.request('gfreq', [1]));
    const second = link.request('gfreq', [2], { timeoutMs: 1000 });
    assert.equal((await first)?.unavailable, true);
    assert.deepEqual((await second).params, ['RIGHT']);
  } finally {
    link.close();
    await s.stop();
  }
});

test('a hang-up in mid-request is asked once more; requests behind a failure still go out', async () => {
  let hangUps = 0;
  const s = await server((socket, text) => {
    if (text.startsWith('gdead')) {
      hangUps += 1;
      return socket.destroy();
    }
    return socket.write(`${text.split(' ')[0]} 0000 00 NC ok\r`);
  });
  const link = new Link({ host: '127.0.0.1', port: s.port });
  try {
    const dead = failure(link.request('gdead'));
    const next = link.request('gnext');
    assert.equal((await dead)?.unavailable, true);
    assert.equal(hangUps, 2);
    assert.deepEqual((await next).params, ['ok']);
  } finally {
    link.close();
    await s.stop();
  }
});

test('a busy refusal is asked again; a plain refusal is not, and neither is anything after close', async () => {
  let busy = 2;
  const s = await server((socket, text) => {
    const token = text.split(' ')[0];
    if (token === 'sbusy' && busy-- > 0) return socket.write('sbusy 0000 00 NC NAK 90\r');
    if (token === 'sno') return socket.write('sno 0000 00 NC NAK 04\r');
    if (token === 'salways') return socket.write('salways 0000 00 NC NAK 90\r');
    return socket.write(`${token} 0000 00 NC ACK\r`);
  });
  const link = new Link({ host: '127.0.0.1', port: s.port, retryNak: [90] });
  try {
    assert.equal((await link.request('sbusy')).ack, true);
    assert.equal(s.lines.length, 3);
    const no = await failure(link.request('sno'));
    assert.equal(no.refused, true);
    assert.equal(no.code, 4);
    assert.equal(s.lines.length, 4);
    const always = failure(link.request('salways'));
    await until(() => s.lines.length === 5);
    link.close(); // while the next try is waiting its turn
    assert.equal((await always)?.unavailable, true);
    await delay(500);
    assert.equal(s.lines.length, 5);
  } finally {
    link.close();
    await s.stop();
  }
});

async function freePort() {
  const s = dgram.createSocket('udp4');
  await new Promise((r) => s.bind(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

test('notifications: units on one port are told apart, a datagram of two lines gives two, and the port outlives its first unit', async () => {
  const port = await freePort();
  const out = dgram.createSocket('udp4');
  await new Promise((r) => out.bind(0, '127.0.0.1', r));
  const send = (text) => new Promise((r) => out.send(text, port, '127.0.0.1', r));
  const a = [];
  const b = [];
  const first = await listen({ group: '127.0.0.1', port, sender: '127.0.0.1', onNotify: (name, params) => a.push([name, params]) });
  try {
    await send('MD nname 0000 00 NC "ONE     "\rMD nmute 0000 00 NC 1,0\r');
    await until(() => a.length === 2);
    assert.deepEqual(a, [['name', ['ONE']], ['mute', ['1', '0']]]);
    await send('junk\r');
    // a second unit joins as the first leaves: it must end up on a socket that is open
    const joining = listen({ group: '127.0.0.1', port, sender: '127.0.0.1', onNotify: (name) => b.push(name) });
    first.close();
    const second = await joining;
    await send('MD nlevel 0000 00 NC 3\r');
    await until(() => b.length === 1, 2000, 'the second unit to hear its notification');
    assert.equal(a.length, 2);
    second.close();
    second.close(); // closing twice is harmless
    const third = await listen({ group: '127.0.0.1', port, sender: '192.0.2.9', onNotify: () => b.push('wrong sender') });
    await send('MD nlevel 0000 00 NC 3\r');
    await delay(150);
    assert.deepEqual(b, ['level']);
    third.close();
  } finally {
    out.close();
  }
});

test('a notification port that cannot be opened is an error that says so, and can be tried again', async () => {
  const taken = dgram.createSocket({ type: 'udp4', reuseAddr: false });
  await new Promise((r) => taken.bind({ port: 0, address: '0.0.0.0', exclusive: true }, r));
  const { port } = taken.address();
  const err = await failure(listen({ group: '127.0.0.1', port, sender: '127.0.0.1', onNotify() {} }));
  await new Promise((r) => taken.close(r));
  if (err) {
    // where the system lets two sockets share the port there is nothing to refuse
    assert.match(err.message, new RegExp(`could not listen on UDP port ${port}`));
  }
  const l = await listen({ group: '127.0.0.1', port, sender: '127.0.0.1', onNotify() {} });
  l.close();
});

test('a description file: only blocks of the right device type count, each with its own model', () => {
  const xml = `<?xml version="1.0"?><root><device>
    <deviceType>urn:schemas-upnp-org:device:Basic:1</deviceType><manufacturer>Other</manufacturer><modelName>Thing</modelName>
    <deviceList>
      <device><deviceType> ${DEVICE_TYPE} </deviceType><manufacturer>Audio-Technica</manufacturer><modelName>ATW-R5220</modelName></device>
      <device><deviceType>${DEVICE_TYPE}</deviceType><modelName></modelName></device>
      <device><deviceType>${DEVICE_TYPE}</deviceType><modelName>ESW-CHG4-CHG5</modelName></device>
    </deviceList></device></root>`;
  assert.deepEqual(unitsInDescription(xml, '192.0.2.10'), [
    { host: '192.0.2.10', modelName: 'ATW-R5220', manufacturer: 'Audio-Technica' },
    { host: '192.0.2.10', modelName: 'ESW-CHG4-CHG5', manufacturer: '' },
  ]);
  assert.deepEqual(unitsInDescription('', '192.0.2.10'), []);
  assert.deepEqual(unitsInDescription('<html>not a description</html>', '192.0.2.10'), []);
});

test('a unit: a notification on the control connection keeps its parameters; a unit that goes is lost once', async () => {
  const s = await server((socket, text) => {
    const token = text.split(' ')[0];
    if (token === 'gname') socket.write('MD nmute 0000 00 NC 2,1\rgname 0000 00 NC "X"\r');
    // anything else is left unanswered
  });
  const heard = [];
  class Unit extends AtUnit {
    async start() {
      await this.get('name');
      return { model: 'TEST' };
    }
    onNotify(name, params) {
      heard.push([name, params]);
    }
  }
  const unit = new Unit({ host: '127.0.0.1', port: s.port, model: { channels: 1 }, link: { timeoutMs: 100 } });
  let lost = 0;
  let statuses = 0;
  unit.on('lost', () => (lost += 1));
  unit.on('status', () => (statuses += 1));
  unit.status = { device: {}, channels: [{}] };
  try {
    await unit.open();
    assert.deepEqual(heard, [['mute', ['2', '1']]]);
    unit.changed();
    unit.changed();
    await delay(60);
    assert.equal(statuses, 1);
    const errors = await Promise.all([failure(unit.get('quiet')), failure(unit.get('quiet'))]);
    assert.ok(errors.every((e) => e?.unavailable));
    assert.equal(lost, 1);
    unit.changed(); // nothing is reported for a unit that is gone
    unit.fail(new Error('again'));
    await unit.close();
    await delay(60);
    assert.equal(lost, 1);
    assert.equal(statuses, 1);
    assert.equal((await failure(unit.get('name')))?.unavailable, true);
  } finally {
    await unit.close();
    await s.stop();
  }
});

test('a unit that goes away while it is being read does not open', async () => {
  const s = await server(); // answers nothing
  class Unit extends AtUnit {
    async start() {
      await this.get('name').catch(() => {}); // a family that carries on past a failed read
      return { model: 'TEST' };
    }
  }
  const unit = new Unit({ host: '127.0.0.1', port: s.port, model: { channels: 1 }, link: { timeoutMs: 100 } });
  let lost = 0;
  unit.on('lost', () => (lost += 1));
  const err = await failure(unit.open());
  assert.equal(err?.unavailable, true);
  assert.equal(unit.opened, false);
  assert.equal(unit.watchTimer, null);
  assert.equal(lost, 0);
  await s.stop();
});

test('a charger row: the dot by what the bay holds, the figures to one width', () => {
  const bay = (o) => ({ fitted: true, occupied: true, charge: null, timeToFull: '', full: false, fault: false, ...o });
  assert.equal(rowDot({ fitted: false }), 'none');
  assert.equal(rowDot(bay({ occupied: false })), 'empty');
  assert.equal(rowDot(bay({ charge: 49 })), 'low');
  assert.equal(rowDot(bay({ charge: 50 })), 'half');
  assert.equal(rowDot(bay({ charge: 89 })), 'half');
  assert.equal(rowDot(bay({ charge: 90 })), 'nearly');
  assert.equal(rowDot(bay({ charge: 99 })), 'nearly');
  assert.equal(rowDot(bay({ charge: 100 })), 'full');
  assert.equal(rowDot(bay({ charge: 80, fault: true })), 'fault');
  assert.equal(rowDot(bay({})), 'unknown');
  assert.deepEqual(rowOf({ fitted: false }), { dot: 'none', text: '' });
  const texts = [bay({ occupied: false }), bay({ charge: 5, timeToFull: '2:05' }), bay({ charge: 100 }), bay({}), bay({ charge: 60, fault: true, timeToFull: '1:00' })].map((b) => rowOf(b).text);
  for (const t of texts) assert.equal([...t].length, 9, JSON.stringify(t));
  assert.match(texts[1], /5%.2:05$/);
  assert.match(texts[2], /^100%.0:00$/);
  assert.doesNotMatch(texts[4], /1:00/); // a bay in error is not counting down
});
