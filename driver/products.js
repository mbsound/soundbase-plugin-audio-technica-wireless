// What each model looks like in SoundBase: its place in the catalog and its card.
// `npm run build:manifest` writes these into soundbase-plugin.json.

import { X } from './common/ids.js';

const bar = (key, metric, label, max, extra = {}) => ({ type: 'meter', bind: X(key), metric, label, scale: { min: 0, max, steps: max }, ...extra });
const lamp = (key, metric, label, tone, extra = {}) => ({ type: 'meter', bind: X(key), metric, label, shape: 'square', tone, scale: { min: 0, max: 1, steps: 1 }, ...extra });
const text = (key, label, extra = {}) => ({ type: 'value', bind: X(key), label, format: 'text', ...extra });
const detail = (key, label) => text(key, label, { region: 'detail' });
const DEVICE = [text('model', 'Model'), text('ipAddress', 'IP Address'), text('firmware', 'Firmware'), { type: 'indicator', bind: 'connection.connected', label: 'Link', tone: 'success' }];

const receiver = (channels, extra = {}) => ({ isReceiver: true, isRackDevice: true, channelCount: channels, ...extra });

const battery = { type: 'battery', bind: 'battery' };
const name8 = { maxLength: 8 };
const name16 = { maxLength: 16 };
// A charger's card: a row per bay, its dot lit by what the bay holds, with the charge and time to full beside it.
const ROWS = X('rows');
const BLINK = X('blink');
const bayRow = (n) => {
  const dot = `${ROWS}.bay${n}.dot`;
  const labelFrom = { bind: `${ROWS}.bay${n}.text` };
  const node = (bind, on, tone, state) => ({ type: 'indicator', bind, on, ...(tone ? { tone } : {}), labelFrom, visibleWhen: { bind: dot, equals: state } });
  return [
    node(dot, 'low', 'destructive', 'low'),
    node(BLINK, true, 'destructive', 'half'),
    node(BLINK, true, 'success', 'nearly'),
    node(dot, 'full', 'success', 'full'),
    node(dot, 'fault', 'warning', 'fault'),
    node(dot, 'never', null, 'empty'),
    node(dot, 'never', null, 'unknown'),
  ];
};
const chargerProduct = (family, bays, deviceCells) => ({
  family,
  // the card's name is the model, which is not a name to change: no `name`
  capabilities: { name: true, identify: true, deviceProperties: true },
  traits: { isCharger: true, isRackDevice: true, channelCount: 1, slotCount: bays },
  layout: { channel: Array.from({ length: bays }, (_, i) => bayRow(i + 1)).flat(), device: [...DEVICE, ...deviceCells] },
});

// ---- 5000 Series, 3000 Series, 3000 Digital ----------------------------------
const muteCell = { type: 'indicator', bind: X('muteLamp'), on: 1, label: 'Mute', tone: 'destructive', region: 'primary' };
// A UHF receiver shows its receiver channels and then one channel per backup frequency.
// One layout draws both: a node of one kind is hidden on channels of the other.
const ROLE = X('channelRole');
const onReceiver = (node) => ({ ...node, visibleWhen: { bind: ROLE, notEquals: 'Backup' } });
const onBackup = (node) => ({ ...node, visibleWhen: { bind: ROLE, equals: 'Backup' } });
// the place in a group a channel is tuned to; empty, and so not drawn, off the group plan and on a backup channel
// shown only while the channel sits on a place in a group
const GROUP_CELL = text('groupChannelCell', 'Group / Channel', { visibleWhen: { bind: X('tuning'), equals: 'Group' } });
const uhf = (channels, rfMax, family, cells) => ({
  family,
  capabilities: { meters: true, name: true, frequency: true, identify: true },
  traits: receiver(channels),
  channelName: name8,
  layout: {
    meterStyle: 'bar',
    channel: [
      ...[
        bar('rfBarA', 'RF_LEVEL', 'RF A', rfMax),
        lamp('antennaA', 'DIVERSITY', 'Antenna A In Use', 'success'),
        bar('rfBarB', 'RF_LEVEL', 'RF B', rfMax),
        lamp('antennaB', 'DIVERSITY', 'Antenna B In Use', 'success'),
        bar('afBar', 'AUDIO_LEVEL', 'AF', 16),
        muteCell,
        GROUP_CELL,
        text('txPowerText', 'Transmitter RF Power'),
        text('txGainCell', 'Transmitter Gain'),
        ...cells,
        { type: 'battery', bind: X('batteryGauge') },
      ].map((node) => (node === GROUP_CELL ? node : onReceiver(node))),
      onBackup({ type: 'text', text: 'BACKUP FREQUENCY', region: 'footer' }),
      onBackup(text('backupForCell', 'Backup Frequency For')),
      onBackup(text('backupStateCell', 'Backup Frequency')),
      ...[detail('txSummary', 'Transmitter'), detail('batteryText', 'Battery'), detail('antenna', 'Antenna')].map(onReceiver),
      detail('group', 'Group'),
      ...[detail('txLock', 'Transmitter Lock'), detail('txHpf', 'Transmitter High-Pass Filter')].map(onReceiver),
    ],
    device: [...DEVICE, text('band', 'Band')],
  },
});

// ---- D50 Series ----------------------------------------------------------------
const d50Receiver = (channels) => ({
  family: { id: 'd50', name: 'D50 Series' },
  capabilities: { meters: true, name: true, frequency: true, battery: true, identify: true },
  traits: receiver(channels),
  channelName: name8,
  layout: {
    meterStyle: 'bar',
    channel: [
      bar('rfBar', 'RF_LEVEL', 'RF A', 7),
      bar('rfBarB', 'RF_LEVEL', 'RF B', 7),
      bar('afBar', 'AUDIO_LEVEL', 'AF', 6),
      bar('qualityBar', 'QUALITY', 'Q', 5),
      muteCell,
      text('txModelCell', 'Transmitter'),
      text('batteryLifeCell', 'Battery Life (h:mm)'),
      text('groupChannel', 'Group / Channel'),
      battery,
      detail('txSummary', 'Transmitter'),
      detail('qualityText', 'Link Quality'),
      detail('batteryLife', 'Battery Life'),
      detail('batteryText', 'Battery'),
      detail('encryption', 'Encryption'),
      detail('statusLed', 'Channel LED'),
      detail('txRfPower', 'Transmitter RF Power'),
      detail('txGain', 'Transmitter Gain'),
    ],
    device: [...DEVICE, text('band', 'Band'), text('diversity', 'Diversity')],
  },
});
const d50Charger = () => chargerProduct({ id: 'd50', name: 'D50 Series' }, 8, [text('chainedUnits', 'Chained Units')]);

// ---- Engineered Sound Wireless -------------------------------------------------
const eswReceiver = () => ({
  family: { id: 'esw', name: 'Engineered Sound Wireless' },
  capabilities: { meters: true, name: true, battery: true, identify: true },
  traits: receiver(8),
  channelName: name16,
  layout: {
    meterStyle: 'bar',
    channel: [
      bar('rfBar', 'RF_LEVEL', 'RF', 13),
      bar('afBar', 'AUDIO_LEVEL', 'AF', 16),
      muteCell,
      text('txModelCell', 'Transmitter'),
      text('batteryLifeCell', 'Battery Life (h:mm)'),
      text('volume', 'Volume', { format: 'number', unit: 'dB' }),
      text('hpf', 'High-Pass Filter'),
      detail('txSummary', 'Transmitter'),
      detail('batteryText', 'Battery'),
      battery,
      detail('txGain', 'Transmitter Gain'),
      detail('txMuteMode', 'Mute Mode'),
      detail('inMix', 'In Mix'),
    ],
    device: [...DEVICE, text('rfMode', 'RF Mode'), text('unitRfPower', 'RF Power'), text('dectId', 'DECT ID')],
  },
});
// a charger may have more chained to it: rows are drawn for the bays the unit reports, up to eight
const eswCharger = () => chargerProduct({ id: 'esw', name: 'Engineered Sound Wireless' }, 8, [text('chargerBodies', 'Chargers'), text('linkButton', 'Link Button')]);

export const PRODUCTS = {
  r5220: uhf(4, 13, { id: '5000-series', name: '5000 Series' }, [text('squelchCell', 'Squelch (dBm)'), text('outputCell', 'Output Level (dB)')]),
  r3210n: uhf(2, 13, { id: '3000-series', name: '3000 Series' }, [text('squelchCell', 'Squelch (dBm)'), text('outputCell', 'Output Level (dB)')]),
  dr3120: uhf(4, 12, { id: '3000-digital', name: '3000 Digital' }, [text('outputCell', 'Output Level (dB)'), text('encryption', 'Encryption')]),

  // ---- 3000 Series In-Ear Monitor ------------------------------------------------
  t3205: {
    family: { id: '3000-iem', name: '3000 Series In-Ear Monitor' },
    capabilities: { meters: true, name: true, frequency: true, identify: true },
    traits: { isTransmitter: true, isIem: true, isRackDevice: true, channelCount: 1 },
    channelName: name8,
    layout: {
      meterStyle: 'bar',
      channel: [
        bar('afBarLeft', 'AUDIO_LEVEL', 'L', 16),
        bar('afBarRight', 'AUDIO_LEVEL_RIGHT', 'R', 16),
        { type: 'indicator', bind: X('rfOffLamp'), on: 1, label: 'RF Off', tone: 'destructive', region: 'primary' },
        text('rfPowerText', 'RF Power'),
        text('rfModeText', 'RF Mode'),
        text('groupChannel', 'Group / Channel'),
        text('sensitivity', 'Input Sensitivity', { format: 'number', unit: 'dB' }),
        detail('txSummary', 'RF'),
      ],
      device: [...DEVICE, text('band', 'Band'), text('rfMode', 'RF Mode'), text('panelLock', 'Panel Lock')],
    },
  },

  dr3240dan: d50Receiver(4),
  dr3240lk: d50Receiver(4),
  dr3220lk: d50Receiver(2),
  chg6: d50Charger(),
  chg7: d50Charger(),

  // ---- System 20 PRO --------------------------------------------------------
  r1440: {
    family: { id: 'system-20-pro', name: 'System 20 PRO' },
    capabilities: { meters: true, identify: true },
    traits: receiver(4),
    layout: {
      meterStyle: 'bar',
      channel: [
        bar('rfBar', 'RF_LEVEL', 'RF', 7),
        bar('afBar', 'AUDIO_LEVEL', 'AF', 7),
        muteCell,
        text('txModelCell', 'Transmitter'),
        text('txIdCell', 'Transmitter ID'),
        text('volume', 'Volume', { format: 'number', unit: 'dB' }),
        text('hpf', 'High-Pass Filter'),
        detail('txSummary', 'Transmitter'),
        detail('batteryText', 'Battery'),
        { type: 'battery', bind: X('batteryGauge') },
        detail('txMuteMode', 'Mute Switch'),
        detail('txGain', 'Transmitter Gain'),
        detail('outputType', 'Output Level'),
      ],
      device: [...DEVICE, text('rfMode', 'RF Mode'), text('system20Id', 'System 20 ID'), text('receiverUnit', 'Receiver Unit')],
    },
  },

  r4180: eswReceiver(),
  r4180dan: eswReceiver(),
  chg4: eswCharger(),
  chg5: eswCharger(),
};

export const helpers = { bar, lamp, text, detail, DEVICE, receiver };
