// A charger as SoundBase shows it: one card, a row per bay with a dot, the charge
// and the time left to full. The family's unit still reports one entry per bay
// (`status.channels`); this turns those into the card's rows and into settings
// filed in a section per bay.
//
// A family gives `bayView(bay)` for its chargers:
//   { fitted, occupied, charge (0-100 or null), timeToFull ('h:mm' or ''), full, fault }

import { X } from './ids.js';

export const BAYS_KEY = X('bays');
export const ROWS_KEY = X('rows');
export const BLINK_KEY = X('blink');
export const LEGEND_KEY = X('legend');
export const FLASHING = Object.freeze(['half', 'nearly']);

const FIGURE_SPACE = '\u2007';
const FIGURE_DASH = '\u2012';
const NO_TIME = `${FIGURE_DASH}:${FIGURE_DASH}${FIGURE_DASH}`;

/** Which dot a bay has: by its charge, low under 50 %, half to 89 %, nearly to 99 %, then full. */
export function rowDot(view) {
  if (!view?.fitted) return 'none';
  if (view.fault) return 'fault';
  if (!view.occupied) return 'empty';
  if (view.full || view.charge === 100) return 'full';
  if (view.charge == null) return 'unknown';
  return view.charge < 50 ? 'low' : view.charge < 90 ? 'half' : 'nearly';
}

/** One bay as the card's row; figures are padded to one width so the dots line up. */
export function rowOf(view) {
  const dot = rowDot(view);
  if (dot === 'none') return { dot, text: '' };
  if (dot === 'empty') return { dot, text: FIGURE_SPACE.repeat(9) };
  const charge = `${view.charge ?? FIGURE_DASH.repeat(2)}%`.padStart(4, FIGURE_SPACE);
  const time = dot === 'full' ? '0:00' : (dot !== 'fault' && view.timeToFull) || NO_TIME;
  return { dot, text: `${charge}${FIGURE_SPACE}${time}` };
}

export const LEGEND = Object.freeze([
  { id: 'red', label: 'Red', text: 'Under 50% charged' },
  { id: 'redFlashing', label: 'Red, Flashing', text: '50% to 89% charged' },
  { id: 'greenFlashing', label: 'Green, Flashing', text: '90% to 99% charged' },
  { id: 'green', label: 'Green', text: 'Fully charged' },
  { id: 'yellow', label: 'Yellow', text: 'Charging error' },
  { id: 'off', label: 'Off', text: 'Nothing in the bay' },
  { id: 'offDashes', label: 'Off, With Dashes', text: 'Docked, but its battery cannot be read' },
  { id: 'figures', label: 'Numbers', text: 'Charge, then hours and minutes to full' },
]);

export const bayGroups = (count) => [
  ...Array.from({ length: count }, (_, i) => ({ id: `bay${i + 1}`, label: `Bay ${i + 1}`, collapsed: true })),
  { id: 'legend', label: 'Dot Colors', collapsed: true },
];

const cap = (s) => `${s[0].toUpperCase()}${s.slice(1)}`;

/** The family's settings with every per-bay one filed under its bay, all at device scope. */
export function baySettings(list, bays) {
  const out = list.filter((s) => s.scope === 'device');
  for (let n = 1; n <= bays; n++) {
    for (const s of list.filter((x) => x.scope === 'channel')) {
      out.push({
        ...s,
        id: `bay${n}${cap(s.id)}`,
        scope: 'device',
        group: `bay${n}`,
        key: BAYS_KEY,
        path: [`bay${n}`, s.id],
        role: undefined,
        read: (st) => s.read(st, n - 1),
        write: s.write ? (u, v) => s.write(u, v, n) : undefined,
      });
    }
  }
  for (const l of LEGEND) out.push({ id: `legend${cap(l.id)}`, scope: 'device', label: l.label, group: 'legend', access: 'readOnly', value: { type: 'string' }, key: LEGEND_KEY, path: [l.id], read: () => l.text });
  return out;
}

/** The card's rows for a charger's status. */
export function bayRows(family, status) {
  const view = family.bayView ?? ((bay) => ({ fitted: (bay.present ?? bay.fitted) !== false, occupied: Boolean(bay.occupied ?? bay.docked), charge: Number.isFinite(bay.batteryPercent) ? bay.batteryPercent : null, timeToFull: '', full: bay.batteryPercent === 100, fault: false }));
  return Object.fromEntries(status.channels.map((bay, i) => [`bay${i + 1}`, rowOf(view(bay))]));
}
