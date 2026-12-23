// A unit's address settings, changed together: IP mode, address, subnet mask, gateway.
//
// The four are a draft. Choosing one keeps it and shows it; nothing is sent until
// Apply, which sends them in one command and restarts the unit, which is when it
// takes them into use. The unit is then let go: it comes back at the address it now has.
//
// A unit that offers this keeps
//   unit.dev.ip      { mode (0 automatic, 1 static), address, mask, gateway, ... } as last read
//   unit.netDraft    what was chosen and differs from that
// and gives
//   unit.sendNetwork(next)   send the one set command for { mode, address, mask, gateway }
//   unit.restartToken        the request that restarts it, such as 'rreboot'
//   unit.gatewayRequired     true when the set command has no way to leave the gateway out

import { isIpv4 } from './wire.js';
import { LinkError } from './link.js';
import { X } from './ids.js';
import { bad, refuse, enumOf, indexOf } from './settings.js';

export const IP_MODES = Object.freeze(['Auto', 'Static']);
const FIELDS = Object.freeze({ mode: 'IP Mode', address: 'IP Address', mask: 'Subnet Mask', gateway: 'Gateway' });

/** An address a unit can have: not 0.x, loopback, multicast or reserved. */
export function isHostAddress(text) {
  if (!isIpv4(text)) return false;
  const first = Number(String(text).trim().split('.')[0]);
  return first !== 0 && first !== 127 && first < 224;
}

/** A subnet mask: ones followed by zeros, and not all of either. */
export function isSubnetMask(text) {
  if (!isIpv4(text)) return false;
  const bits = String(text).trim().split('.').map((n) => Number(n).toString(2).padStart(8, '0')).join('');
  return /^1+0+$/.test(bits);
}

const known = (unit) => unit.dev.ip?.mode != null;

/** What the unit has, with what was chosen laid over it. */
export function shownNetwork(unit) {
  return { ...unit.dev.ip, ...unit.netDraft };
}

/** Keep address settings to send together later; a value the unit already has is not kept. */
export function stageNetwork(unit, patch) {
  if (!known(unit)) throw refuse('the network settings have not been read from the unit');
  const now = unit.dev.ip;
  const draft = { ...unit.netDraft, ...patch };
  // an address, mask or gateway is only set with a static address
  if ((draft.mode ?? now.mode) !== 1) for (const k of ['address', 'mask', 'gateway']) delete draft[k];
  for (const k of Object.keys(draft)) if (draft[k] === (now[k] ?? '')) delete draft[k];
  unit.netDraft = draft;
  unit.changed();
  return unit.status;
}

/** Forget what was chosen. */
export function dropNetworkDraft(unit) {
  unit.netDraft = {};
  unit.changed();
  return unit.status;
}

/** The staged values, as text. */
export function pendingText(draft = {}) {
  const parts = Object.keys(FIELDS).filter((k) => k in draft).map((k) => `${FIELDS[k]} ${k === 'mode' ? IP_MODES[draft.mode] : draft[k] || 'None'}`);
  return parts.length ? parts.join(', ') : 'No Changes';
}

/**
 * Send the staged values in one command, then restart the unit. A unit that restarts
 * before it answers the restart has still restarted.
 */
export async function applyNetwork(unit) {
  if (!known(unit)) throw refuse('the network settings have not been read from the unit');
  if (!Object.keys(unit.netDraft).length) throw refuse('no network changes are staged');
  const now = unit.dev.ip;
  const next = { mode: now.mode, address: now.address ?? '', mask: now.mask ?? '', gateway: now.gateway ?? '', ...unit.netDraft };
  if (next.mode === 1) {
    if (!isHostAddress(next.address)) throw refuse('a static address needs an IP Address');
    if (!isSubnetMask(next.mask)) throw refuse('a static address needs a Subnet Mask');
    if (next.gateway === '0.0.0.0') next.gateway = '';
    if (next.gateway ? !isIpv4(next.gateway) : unit.gatewayRequired) throw refuse('a static address needs a Gateway on this unit');
  }
  await unit.sendNetwork(next);
  unit.netDraft = {};
  try {
    await unit.link.request(unit.restartToken);
  } catch (err) {
    if (!err.unavailable) throw new Error(`the network settings are stored, but the unit refused to restart (${err.message}); restart it to bring them into use`);
  }
  const moved = next.mode === 0 ? now.mode !== 0 : next.address !== now.address;
  const where = next.mode === 0 ? 'the address its network gives it' : next.address;
  unit.fail(new LinkError(moved ? `the unit is restarting with new network settings; remove it and add it again at ${where}` : 'the unit is restarting to take its network settings into use'));
  return unit.status;
}

/**
 * The settings rows: IP Mode, IP Address, Subnet Mask, Gateway, what is staged, and Apply.
 * `dev` is a settings table's device-row builder; the status carries `ip` (as shown) and `netDraft`.
 */
export function networkSettings(dev) {
  dev('ipMode', 'IP Mode', 'network', enumOf(IP_MODES), X('ipMode'), (d) => IP_MODES[d.ip?.mode] ?? '', async (u, v) => stageNetwork(u, { mode: indexOf(IP_MODES, v, 'the IP mode') }));
  const address = (id, text, field, what, valid, read) => dev(id, text, 'network', { type: 'string', maxLength: 15 }, X(id), read, async (u, v) => {
    const value = typeof v === 'string' ? v.trim() : null;
    if (value == null || !valid(value, u)) throw bad(what);
    if ((u.netDraft.mode ?? u.dev.ip?.mode) !== 1) throw refuse('set IP Mode to Static first: in Auto the unit takes its address from the network');
    return stageNetwork(u, { [field]: value });
  });
  address('ipAddress', 'IP Address', 'address', 'the IP address is four numbers from 0 to 255, such as 192.168.1.20, and not a multicast or loopback address', isHostAddress, (d) => d.ip?.address || d.host || '');
  address('subnetMask', 'Subnet Mask', 'mask', 'the subnet mask is four numbers such as 255.255.255.0: ones followed by zeros', isSubnetMask, (d) => d.ip?.mask ?? '');
  address('gateway', 'Gateway', 'gateway', 'the gateway is four numbers from 0 to 255, such as 192.168.1.1', (v, u) => (v === '' ? !u.gatewayRequired : isIpv4(v)), (d) => d.ip?.gateway ?? '');
  dev('networkPending', 'Staged Network Changes', 'network', { type: 'string' }, X('networkPending'), (d) => pendingText(d.netDraft));
  dev('applyNetwork', 'Apply Network Settings (Restarts The Unit)', 'network', { type: 'boolean' }, X('applyNetwork'), () => false, async (u, v) => {
    if (typeof v !== 'boolean') throw bad('apply takes true or false');
    return v ? applyNetwork(u) : dropNetworkDraft(u); // off: drop what was staged
  }, { effects: ['deviceRestart'], help: 'Sends the staged IP mode, address, subnet mask and gateway together and restarts the unit, which is when it takes them into use. If its address changes, remove the unit and add it again at the new address.' });
}
