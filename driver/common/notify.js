// Notifications: each unit sends its meter and change lines as UDP datagrams to a
// multicast group and port of its own choosing, which it reports over the control port.
// One socket per port is shared by every unit using it; datagrams are told apart by sender.

import dgram from 'node:dgram';
import os from 'node:os';
import { parseLine, splitParams, isMulticast } from './wire.js';

const receivers = new Map(); // port -> { socket, ready, groups:Set, subs: Map<senderIp, Set<fn>> }

const ipv4Addresses = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);

function receiverFor(port) {
  let r = receivers.get(port);
  if (r) return r;
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  r = { socket, groups: new Set(), subs: new Map(), warnings: [] };
  r.ready = new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind({ port, exclusive: false }, () => {
      socket.off('error', reject);
      socket.on('error', () => {});
      resolve();
    });
  });
  socket.on('message', (msg, rinfo) => {
    const subs = r.subs.get(rinfo.address);
    if (!subs?.size) return;
    for (const part of msg.toString('utf8').split('\r')) {
      const text = part.replace(/^\n/, '');
      if (!text.trim()) continue;
      const line = parseLine(text);
      if (!line) continue;
      const name = line.token[0] === 'n' ? line.token.slice(1) : line.token;
      const params = splitParams(line.data);
      for (const fn of subs) {
        try {
          fn(name, params, line);
        } catch {
          /* a handler's fault is its own */
        }
      }
    }
  });
  receivers.set(port, r);
  return r;
}

/**
 * Listen for one unit's notifications. Resolves `{ close(), warnings }`.
 * `group` may be a multicast group, or a plain address for a unit that sends straight to this machine.
 */
export async function listen({ group, port, sender, onNotify }) {
  let r;
  for (;;) {
    r = receiverFor(port);
    try {
      await r.ready;
    } catch (err) {
      if (receivers.get(port) === r) {
        receivers.delete(port);
        try {
          r.socket.close();
        } catch {
          /* never opened */
        }
      }
      throw new Error(`could not listen on UDP port ${port} (${err.code ?? err.message})`);
    }
    // the last unit on this port may have closed the socket while this one waited: open another
    if (receivers.get(port) === r) break;
  }
  const warnings = [];
  if (isMulticast(group) && !r.groups.has(group)) {
    let joined = 0;
    for (const addr of ipv4Addresses()) {
      try {
        r.socket.addMembership(group, addr);
        joined += 1;
      } catch {
        /* an interface that cannot join is skipped */
      }
    }
    if (joined) r.groups.add(group);
    else warnings.push(`could not join the notification group ${group} on any network interface`);
  }
  let set = r.subs.get(sender);
  if (!set) r.subs.set(sender, (set = new Set()));
  set.add(onNotify);
  return {
    warnings,
    close() {
      set.delete(onNotify);
      if (!set.size) r.subs.delete(sender);
      if (!r.subs.size && receivers.get(port) === r) {
        receivers.delete(port);
        try {
          r.socket.close();
        } catch {
          /* closed already */
        }
      }
    },
  };
}
