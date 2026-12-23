// The shape every family's settings table shares, and the helpers that build it.
//
// A setting: { id, scope, label, group?, access, value, key, read(status, i), write?(unit, value, ch) }
// `status` is the normalized status a unit reports: { device: {...}, channels: [{...}] }.

/** A refused or malformed write; `status` is the HTTP status the adapter answers with. */
export class SettingError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const bad = (msg) => new SettingError(400, 'bad_request', msg);
export const refuse = (msg) => new SettingError(409, 'refused', msg);

export const GROUPS = Object.freeze([
  { id: 'rf', label: 'RF', collapsed: true },
  { id: 'receiver', label: 'Receiver', collapsed: true },
  { id: 'rxSync', label: 'Receiver Sync Settings', collapsed: true },
  { id: 'audio', label: 'Audio', collapsed: true },
  { id: 'eq', label: 'Equalizer', collapsed: true },
  { id: 'compressor', label: 'Compressor', collapsed: true },
  { id: 'mix', label: 'Mix Output', collapsed: true },
  { id: 'transmitter', label: 'Transmitter', collapsed: true },
  { id: 'charger', label: 'Charger', collapsed: true },
  { id: 'network', label: 'Network', collapsed: true },
  { id: 'system', label: 'System', collapsed: true },
]);

export function table() {
  const list = [];
  const add = (s) => list.push({ access: s.write ? 'readWrite' : 'readOnly', ...s });
  return {
    list,
    dev: (id, label, group, value, key, read, write, extra = {}) => add({ id, scope: 'device', label, group, value, key, read: (st) => read(st.device ?? {}, st), write, ...extra }),
    chan: (id, label, group, value, key, read, write, extra = {}) => add({ id, scope: 'channel', label, group, value, key, read: (st, i) => read(st.channels?.[i] ?? {}, st), write, ...extra }),
  };
}

export const enumOf = (options) => ({ type: 'enum', options: options.filter((o) => o != null) });

export function pick(options, value, what) {
  const i = typeof value === 'string' ? options.indexOf(value) : -1;
  if (i < 0) throw bad(`${what} must be one of: ${options.filter((o) => o != null).join(', ')}`);
  return i;
}

/** A number, or text that is one; not null, '' or a boolean. */
export const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

export function toProperties(settings) {
  return settings.map((s) => {
    const p = { id: s.id, scope: s.scope, access: s.access, label: s.label, value: s.value, stateBinding: s.path ? { key: s.key, path: s.path } : { key: s.key } };
    if (s.group) p.group = s.group;
    if (s.visibleWhen) p.visibleWhen = s.visibleWhen;
    if (s.role) p.role = s.role;
    if (s.effects) p.effects = s.effects;
    return p;
  });
}

/** Every setting's current value, reported on its state key; settings with a path share their key's object. */
export function reportSettings(onState, settings, status) {
  const seen = new Set();
  const nested = new Map();
  const n = status.channels?.length ?? 0;
  for (const s of settings) {
    if (s.path) {
      let at = nested.get(s.key);
      if (!at) nested.set(s.key, (at = {}));
      for (const step of s.path.slice(0, -1)) at = at[step] ??= {};
      at[s.path.at(-1)] = s.read(status);
      continue;
    }
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    if (s.scope === 'device') onState(s.key, s.read(status));
    else onState(s.key, { channels: Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, s.read(status, i)])) });
  }
  for (const [key, value] of nested) onState(key, value);
}

/** An enum setting over a list of labels whose raw value is the index (plus `base`). */
export const indexOf = (options, value, what, base = 0) => pick(options, value, what) + base;

/** A whole-number setting shown in a unit: raw = value / step + offset, kept within [min, max]. */
export function scaled(value, { offset = 0, step = 1, min, max }, what) {
  const n = num(value);
  if (!Number.isFinite(n)) throw bad(`${what} is a number`);
  const raw = Math.round(n / step) + offset;
  return Math.min(max, Math.max(min, raw));
}
