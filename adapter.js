// Audio-Technica wireless systems on the SoundBase contract.
//
// Each family (driver/families.js) knows how to open a session to one of its
// units and describe its settings; this file turns any family's
// sessions into SoundBase state. Once a device has connected, a lost session
// is retried for as long as the device stays added, with the card showing it
// offline meanwhile.

import { HttpError } from '@soundbase/plugin-shell';
import { FAMILIES } from './driver/families.js';
import { toProperties, reportSettings, SettingError, GROUPS } from './driver/common/settings.js';
import { PLUGIN_ID, X } from './driver/common/ids.js';
import { log, logOnce } from './driver/common/log.js';
import { sharedSearch } from './driver/common/ssdp.js';
import { PRODUCTS as CATALOG } from './driver/products.js';
import { baySettings, bayGroups, bayRows, ROWS_KEY, BLINK_KEY, FLASHING } from './driver/common/bays.js';

/** A charger is one card with a row per bay, whatever its unit reports per bay. */
export const isCharger = (modelId) => CATALOG[modelId]?.traits?.isCharger === true;
export { log };

export { PLUGIN_ID, X };
export const NET_ID_PREFIX = 'net:';
export const productId = (modelId) => `plugin:${PLUGIN_ID}/${modelId}`;

/** Every model of every family: { family, model }, by model id. */
const MODELS = new Map(FAMILIES.flatMap((family) => family.models.map((model) => [model.id, { family, model }])));
export const PRODUCTS = [...MODELS.keys()].map(productId);

const FIND_TTL_MS = 5000;
const RECONNECT_STEPS_MS = [1000, 2000, 5000, 10_000, 20_000, 30_000];
const OFFLINE_WARNING_AFTER_MS = 5000;

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
export const isIpv4 = (s) => IPV4.test(String(s ?? '').trim());

/** The model a device is, from its product id. */
export function modelOf(device) {
  const id = String(device?.product ?? device?.deviceTypeId ?? '').split('/').pop();
  const hit = MODELS.get(id) ?? MODELS.get(String(device?.id ?? '').split(':').pop());
  if (!hit) throw new Error(`"${device?.product ?? device?.id}" is not a unit this plugin drives`);
  return hit;
}

/** Where to reach a device: its config, else its `net:` id. */
export function resolveHost(device) {
  const cfg = device?.config ?? {};
  if (typeof cfg.host === 'string' && cfg.host.trim()) {
    const host = cfg.host.trim();
    if (!isIpv4(host)) throw new Error(`"${host}" is not an IPv4 address`);
    return host;
  }
  const id = typeof device?.id === 'string' ? device.id : '';
  if (id.startsWith(NET_ID_PREFIX)) {
    const host = id.slice(NET_ID_PREFIX.length).split('/')[0];
    if (isIpv4(host)) return host;
  }
  throw new Error('a unit needs an IP address (the "IP Address" field)');
}

// ---------------------------------------------------------------------------
// Simulators
// ---------------------------------------------------------------------------

const simulators = new Map(); // model id -> simulator
const simId = (modelId) => `sim:${modelId}`;
// Simulators all listen on 127.0.0.1, but the host refuses two devices at one address,
// and other plugins' simulated devices already sit on 127.0.0.1: each of these shows
// its own address in a block of its own. The table is fixed so a saved device keeps its address.
export const SIM_NET = '127.0.60.';
export const simAddress = (modelId) => `${SIM_NET}${1 + [...MODELS.keys()].indexOf(modelId)}`;

/** A simulated device: one the picker offered as such, or a unit added by hand at a simulator's address. */
const hostGiven = (device) => String(device?.config?.host ?? (String(device?.id ?? '').startsWith(NET_ID_PREFIX) ? String(device.id).slice(NET_ID_PREFIX.length).split('/')[0] : '')).trim();
const isSimId = (device) => String(device?.id ?? '').startsWith('sim:');
const isSimDevice = (device, modelId) => isSimId(device) || hostGiven(device) === simAddress(modelId);

let simStarting = null;
let simUsers = 0; // simulated devices that are open

/** Start every simulator; concurrent callers share one start. */
function ensureSimulators() {
  simStarting ??= (async () => {
    for (const [modelId, { family }] of MODELS) {
      if (!simulators.has(modelId) && family.simulate) simulators.set(modelId, await family.simulate(modelId, { units: 1 })); // a charger alone, not a chain
    }
  })().finally(() => (simStarting = null));
  return simStarting;
}

async function stopSimulators() {
  await simStarting?.catch(() => {});
  const all = [...simulators.values()];
  simulators.clear();
  await Promise.all(all.map((s) => s.stop()));
}

export const getSimulator = (modelId) => simulators.get(modelId) ?? null;

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

let lastFind = { at: 0, units: [], pending: null };
let lastSummary = '';

/** Which model a unit is, from the name it announces. */
const BY_WIRE = new Map(FAMILIES.flatMap((family) => family.models.flatMap((model) => (model.wire ?? []).map((w) => [w, model.id]))));

function findCached() {
  const now = Date.now();
  if (!lastFind.pending && now - lastFind.at > FIND_TTL_MS) {
    const report = {};
    lastFind.pending = sharedSearch(report)
      .then((units) => {
        const known = units.filter((u) => BY_WIRE.has(u.modelName)).map((u) => ({ host: u.host, modelId: BY_WIRE.get(u.modelName) }));
        const other = units.filter((u) => !BY_WIRE.has(u.modelName));
        lastFind = { at: Date.now(), units: known, pending: null };
        const summary = `network interfaces: ${report.interfaces?.join(', ') || 'none with an IPv4 address'} | ${report.answers ?? 0} answers | units: ${units.map((u) => `${u.modelName} @ ${u.host}`).join('; ') || 'none'}${other.length ? ` | not driven: ${other.map((u) => u.modelName).join(', ')}` : ''}`;
        if (summary !== lastSummary) {
          lastSummary = summary;
          log('info', `finding units: ${summary}`);
        }
      })
      .catch((err) => {
        lastFind = { at: Date.now(), units: [], pending: null };
        logOnce(`find:${err.message}`, 'warn', `finding units failed: ${err.message}`);
      });
  }
  return lastFind.units;
}

export function resetDiscovery() {
  lastFind = { at: 0, units: [], pending: null };
  lastSummary = '';
}

export async function discoverDevices(pluginConfig = {}) {
  const found = [];
  if (pluginConfig.simulate === true) {
    await ensureSimulators();
    for (const modelId of simulators.keys()) {
      const { model } = MODELS.get(modelId);
      found.push({ id: simId(modelId), name: `${model.name} (simulated)`, product: productId(modelId), transport: { kind: 'tcp', host: simAddress(modelId), port: simulators.get(modelId).port || 1 } });
    }
  } else if (simulators.size && simUsers === 0) {
    // simulators stay while a simulated device is still open
    await stopSimulators();
  }
  if (pluginConfig.discover !== false) {
    for (const u of findCached()) {
      const hit = MODELS.get(u.modelId);
      if (!hit) continue;
      found.push({ id: `${NET_ID_PREFIX}${u.host}`, name: `${hit.model.name} ${u.host}`, product: productId(u.modelId), transport: { kind: 'tcp', host: u.host, port: hit.family.port }, config: { host: u.host } });
    }
  }
  return found;
}

export async function shutdownDiscovery() {
  resetDiscovery();
  await stopSimulators();
}

// ---------------------------------------------------------------------------
// State reporting
// ---------------------------------------------------------------------------

const per = (status, fn) => ({ channels: Object.fromEntries(status.channels.map((c, i) => [i + 1, fn(c, i)])) });

export function reportMeters(onState, status, family) {
  onState('meters', {
    timestamp: Date.now(),
    channels: Object.fromEntries(
      status.channels.map((c, i) => {
        const m = { txOn: Boolean(c.txOn) };
        (c.rf ?? []).forEach((v, n) => {
          if (Number.isFinite(v)) m[`rf${n + 1}`] = v;
        });
        if (Number.isFinite(c.afDb)) m.af = c.afDb;
        return [i + 1, m];
      }),
    ),
  });
  family?.reportMeterExtras?.(onState, status);
}

/** A charger's state: one channel carrying a row per bay; everything else is in its settings. */
export function reportCharger(onState, status, settings, family) {
  onState('meters', { timestamp: Date.now(), channels: { 1: { txOn: false } } });
  onState('channelStatus', { channels: { 1: { rfIntDet: 'NONE' } } });
  // a charger's one card is channel 0 to the host; channel 1 carries the same for anything that counts from one
  const rows = bayRows(family, status);
  onState(ROWS_KEY, { channels: { 0: rows, 1: rows } });
  // the card's header holds about six characters: the model without its series prefix ("CHG6")
  const header = String(status.device?.model ?? '').replace(/^(ATW|ESW)-/, '');
  onState('channelName', { channels: { 0: header, 1: header } });
  if (settings) reportSettings(onState, settings, status);
}

export function reportStatus(onState, status, settings, family) {
  reportMeters(onState, status, family);
  onState('battery', {
    channels: Object.fromEntries(status.channels.map((c, i) => [i + 1, Number.isFinite(c.batteryPercent) ? { percent: c.batteryPercent, ...(c.batteryLow ? { low: true } : {}) } : {}])),
  });
  onState('channelStatus', per(status, () => ({ rfIntDet: 'NONE' })));
  if (settings) reportSettings(onState, settings, status);
  family.reportExtras?.(onState, status);
}

// ---------------------------------------------------------------------------
// The monitoring adapter
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// One session per device
// ---------------------------------------------------------------------------
//
// Every adapter of one device uses one session.

const sessions = new Map(); // device id -> { promise, unit, users }

/** Open (or join) the device's session; resolves the open unit, its identity as `unit.openedAs`. */
async function acquireSession(device, pluginConfig, family, model) {
  let s = sessions.get(device.id);
  if (!s) {
    s = { users: 0, unit: null };
    s.promise = (async () => {
      let sim = null;
      // a unit added by hand at a simulator's address is that simulator
      const byHand = !isSimId(device) && isSimDevice(device, model.id);
      if (isSimId(device) || byHand) {
        if (byHand || pluginConfig?.simulate === true || simulators.size) await ensureSimulators();
        sim = simulators.get(model.id);
        if (!sim) throw new Error('the simulated unit is not running; turn on "Simulate Devices" in the plugin settings');
      }
      const host = sim ? '127.0.0.1' : resolveHost(device);
      const u = family.createUnit({ host, modelId: model.id, sim, device });
      u.sessionHost = host;
      u.sim = sim;
      try {
        u.openedAs = await u.open();
      } catch (err) {
        logOnce(`open:${device.id}:${err.message}`, 'warn', `${model.name} at ${host}: could not connect (${err.message})`);
        throw err;
      }
      logOnce(`opened:${device.id}:${JSON.stringify(u.openedAs)}`, 'info', `${model.name} at ${host}: connected, reports ${JSON.stringify(u.openedAs)}`);
      // a lost session is not handed out again: the next user opens a new one
      u.once('lost', () => {
        if (sessions.get(device.id) === s) sessions.delete(device.id);
      });
      return u;
    })().then(
      (u) => (s.unit = u),
      (err) => {
        if (sessions.get(device.id) === s) sessions.delete(device.id);
        throw err;
      },
    );
    sessions.set(device.id, s);
  }
  s.users += 1;
  try {
    return await s.promise;
  } catch (err) {
    s.users -= 1;
    throw err;
  }
}

/** The open unit behind a device, if there is one (for tests). */
export const sessionUnit = (deviceId) => sessions.get(deviceId)?.unit ?? null;

/** Leave the device's session; the last to leave closes it. */
async function releaseSession(device, unit) {
  const s = sessions.get(device.id);
  if (!s || s.unit !== unit) return; // lost and closed already, or replaced since
  s.users -= 1;
  if (s.users > 0) return;
  sessions.delete(device.id);
  await unit.close().catch(() => {});
}

export function createMonitoringAdapter(device, pluginConfig = {}) {
  const { family, model } = modelOf(device);
  let unit = null;
  let closed = false;
  let reconnectTimer = null;
  let attempt = 0;
  let offlineSince = null;
  let warningTimer = null;
  let identity = null;
  let settings = [];
  let writes = Promise.resolve();
  const charger = isCharger(model.id);
  let blinkTimer = null;
  let blinkOn = false;
  const isSim = isSimDevice(device, model.id);
  let detach = () => {}; // takes this adapter's listeners off the session's unit
  let shownWarnings = null;
  let reportFault = null;
  let warningWatch = null;
  let counted = false;
  const uncount = () => {
    if (counted) simUsers = Math.max(0, simUsers - 1);
    counted = false;
  };

  const adapter = {
    onState: null,
    onWarnings: null,
    onFatal: null,

    async open() {
      closed = false;
      if (isSim && !counted) {
        counted = true;
        simUsers += 1;
      }
      try {
        await connect();
      } catch (err) {
        closed = true;
        uncount();
        clearTimeout(reconnectTimer);
        clearTimeout(warningTimer);
        throw err;
      }
      return {
        channelCount: charger ? 1 : model.channels,
        properties: toProperties(settings),
        propertyGroups: charger ? [...GROUPS, ...bayGroups(model.channels)] : GROUPS,
        identity: { model: identity.model, firmware: identity.firmware ?? '' },
      };
    },

    async close() {
      closed = true;
      uncount();
      clearTimeout(reconnectTimer);
      clearTimeout(warningTimer);
      clearTimeout(blinkTimer);
      blinkTimer = null;
      clearInterval(warningWatch);
      detach();
      const u = unit;
      unit = null;
      if (u) await releaseSession(device, u);
    },

    setProperty(command) {
      const run = () => applyProperty(command);
      const result = writes.then(run, run);
      writes = result.catch(() => {});
      return result;
    },
  };

  async function applyProperty(command) {
    const { propertyId, channelIndex, value } = command ?? {};
    const u = unit;
    if (!u) throw new HttpError(503, 'device_unavailable', 'the unit is offline; the change was not sent');
    const setting = settings.find((s) => s.id === propertyId);
    if (!setting) throw new HttpError(400, 'bad_request', `unknown property ${propertyId}`);
    if (!setting.write) throw new HttpError(400, 'bad_request', `${setting.label} is read-only; it is set on the unit itself`);
    let ch = 0;
    if (setting.scope === 'channel') {
      ch = Number(channelIndex);
      if (!Number.isInteger(ch) || ch < 1 || ch > u.channelCount) throw new HttpError(400, 'bad_request', `channel ${channelIndex} does not exist on this unit`);
    }
    let status;
    try {
      status = await setting.write(u, value, ch);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err instanceof SettingError) throw new HttpError(err.status, err.code, err.message);
      // a receiver that is gone or did not answer is unavailable; one that said no has refused
      if (err?.unavailable || unit !== u) throw new HttpError(503, 'device_unavailable', err.message);
      throw new HttpError(409, 'refused', err.message);
    }
    if (unit === u) report(status ?? u.status);
  }

  // Each key is sent on when its value changes; meters always are.
  const last = new Map();
  const emit = (key, value) => {
    if (closed) return;
    if (key === X('ipAddress') && isSim) value = simAddress(model.id);
    if (key !== 'meters') {
      const text = JSON.stringify(value);
      if (last.get(key) === text) return;
      last.set(key, text);
    }
    adapter.onState?.(key, value);
  };
  const warn = (list) => {
    if (!closed) adapter.onWarnings?.(list);
  };

  /** Report a status; a fault in turning it into state must not take the plugin down. */
  function report(status, metersOnly = false) {
    try {
      if (charger) {
        if (!metersOnly) reportCharger(emit, status, settings, family);
        blink(Object.values(bayRows(family, status)).some((r) => FLASHING.includes(r.dot)));
      } else if (metersOnly) reportMeters(emit, status, family);
      else reportStatus(emit, status, settings, family);
      if (!metersOnly) reportFault = null;
    } catch (err) {
      reportFault = `Could not report the unit's state (${err.message}).`;
    }
    showWarnings();
  }

  /** The unit's warnings, sent on whenever the list is not the one last shown; a unit adds to it as it learns more. */
  function showWarnings() {
    const u = unit;
    if (!u || closed) return;
    const list = (u.warnings ?? []).map((message, i) => ({ id: `w${i}`, severity: 'warning', message }));
    if (reportFault) list.push({ id: 'report', severity: 'warning', message: reportFault });
    const text = JSON.stringify(list);
    if (text === shownWarnings) return;
    shownWarnings = text;
    warn(list);
  }

  /** Turns the blink over while a dot flashes; it follows the clock, so every charger's dots flash together. */
  function blink(wanted) {
    if (!wanted || closed) {
      clearTimeout(blinkTimer);
      blinkTimer = null;
      if (blinkOn) emit(BLINK_KEY, { channels: { 0: (blinkOn = false), 1: blinkOn } });
      return;
    }
    if (blinkTimer) return;
    const now = Date.now();
    const on = Math.floor(now / 500) % 2 === 0;
    if (on !== blinkOn || !last.has(BLINK_KEY)) emit(BLINK_KEY, { channels: { 0: (blinkOn = on), 1: on } });
    blinkTimer = setTimeout(() => {
      blinkTimer = null;
      blink(true);
    }, 500 - (now % 500) + 5);
    blinkTimer.unref?.();
  }

  async function connect() {
    const u = await acquireSession(device, pluginConfig, family, model);
    const host = u.sessionHost;
    if (closed) {
      await releaseSession(device, u);
      throw new Error('the device was removed while it was connecting');
    }
    if (u.closed) {
      await releaseSession(device, u);
      throw new Error('the unit went away while it was connecting');
    }
    const onStatus = (s) => unit === u && report(s);
    const onMeters = (s) => unit === u && report(s, true);
    const onGone = (err) => unit === u && onLost(err, host);
    detach();
    u.on('status', onStatus);
    u.on('meters', onMeters);
    u.on('lost', onGone);
    detach = () => {
      u.off('status', onStatus);
      u.off('meters', onMeters);
      u.off('lost', onGone);
      detach = () => {};
    };
    try {
      identity = u.openedAs;
      settings = charger ? baySettings(family.buildSettings(u), u.channelCount) : family.buildSettings(u);
      unit = u;
      attempt = 0;
      offlineSince = null;
      clearTimeout(warningTimer);
      last.clear();
      emit('connection', { connected: true });
      emit('deviceProperties', { model: identity.model, firmwareVersion: identity.firmware ?? '' });
      emit(X('model'), identity.model);
      if (!settings.some((x) => x.key === X('ipAddress'))) emit(X('ipAddress'), u.sim ? simAddress(model.id) : host);
      emit(BLINK_KEY, { channels: { 0: false, 1: false } });
      blinkOn = false;
      shownWarnings = null; // whatever was shown while offline is replaced, by an empty list too
      reportFault = null;
      report(u.status);
      // a warning a unit raises while nothing else changes (no notifications arriving) is still shown
      clearInterval(warningWatch);
      warningWatch = setInterval(showWarnings, 2000);
      warningWatch.unref?.();
    } catch (err) {
      // a session that cannot be brought into use is not left running
      detach();
      if (unit === u) unit = null;
      await releaseSession(device, u);
      throw err;
    }
  }

  function onLost(err, host) {
    log('warn', `${model.name} at ${host}: connection lost (${err?.message ?? err})`);
    if (closed) return;
    unit = null;
    detach();
    clearInterval(warningWatch);
    blink(false);
    emit('connection', { connected: false });
    offlineSince ??= Date.now();
    clearTimeout(warningTimer);
    warningTimer = setTimeout(() => warn([{ id: 'offline', severity: 'critical', message: `Lost the unit at ${host} (${err.message}). Retrying.` }]), OFFLINE_WARNING_AFTER_MS);
    warningTimer.unref?.();
    scheduleReconnect(host);
  }

  function scheduleReconnect(host) {
    if (closed) return;
    const wait = RECONNECT_STEPS_MS[Math.min(attempt, RECONNECT_STEPS_MS.length - 1)];
    attempt += 1;
    reconnectTimer = setTimeout(async () => {
      if (closed) return;
      try {
        await connect();
      } catch (err) {
        if (closed) return;
        if (Date.now() - (offlineSince ?? Date.now()) >= OFFLINE_WARNING_AFTER_MS) warn([{ id: 'offline', severity: 'critical', message: `The unit at ${host} is not answering (${err.message}). Retrying.` }]);
        scheduleReconnect(host);
      }
    }, wait);
    reconnectTimer.unref?.();
  }

  return adapter;
}
