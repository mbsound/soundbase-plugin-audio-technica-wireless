import { test } from 'node:test';
import assert from 'node:assert/strict';
import { family } from '../driver/d50/family.js';
import { X } from '../driver/common/ids.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function open(modelId, prepare) {
  const sim = await family.simulate(modelId);
  prepare?.(sim.fake);
  const unit = family.createUnit({ host: '127.0.0.1', modelId, sim });
  try {
    const identity = await unit.open();
    return { sim, unit, identity, fake: sim.fake, settings: family.buildSettings(unit), close: async () => (await unit.close(), await sim.stop()) };
  } catch (err) {
    await sim.stop();
    throw err;
  }
}
const setting = (s, id) => s.settings.find((x) => x.id === id);
const read = (s, id, i) => setting(s, id).read(s.unit.status, i);
function extras(s) {
  const out = {};
  family.reportExtras((key, value) => (out[key] = value), s.unit.status);
  return out;
}

test('the family lists its models', () => {
  assert.deepEqual(family.models.map((m) => [m.id, m.wire[0], m.channels]), [
    ['dr3240dan', 'ATW-DR3240DAN', 4], ['dr3240lk', 'ATW-DR3240LK', 4], ['dr3220lk', 'ATW-DR3220LK', 2], ['chg6', 'ATW-CHG6', 8], ['chg7', 'ATW-CHG7', 8],
  ]);
  assert.equal(family.port, 17300);
});

test('a receiver opens and reads itself and its linked transmitters', async () => {
  const s = await open('dr3240dan');
  try {
    assert.deepEqual(s.identity, { model: 'ATW-DR3240DAN', firmware: '1.0.0' });
    const st = s.unit.status;
    assert.equal(st.device.name, 'D50 RX');
    assert.equal(st.device.band, 'DF2');
    assert.equal(st.channels.length, 4);
    assert.equal(read(s, 'frequency', 0), 470.325);
    assert.deepEqual(setting(s, 'frequency').value, { type: 'number', min: 470.125, max: 607.875, step: 0.025, unit: 'MHz' });
    assert.equal(read(s, 'groupChannel', 1), '01 / 02');
    assert.equal(read(s, 'channelName', 2), 'CH 3');
    assert.equal(read(s, 'analogLevel', 0), 0);
    assert.equal(read(s, 'eq2Freq', 0), 63);
    assert.equal(read(s, 'compRatio', 0), '2:1');
    assert.equal(read(s, 'ledColor', 1), 'Green');
    assert.equal(read(s, 'danteOutput'), 'Mix');
    assert.equal(st.channels[0].txModel, 'ATW-DT3201');
    assert.equal(st.channels[0].batteryPercent, 85);
    assert.equal(st.channels[2].batteryLow, false);
    assert.equal(st.channels[3].linked, false);
    assert.equal(st.channels[3].batteryPercent, undefined);
    assert.equal(read(s, 'txGain', 0), 0);
    assert.equal(read(s, 'txRfPower', 0), '10 mW');
    assert.equal(read(s, 'batteryLife', 0), '2:30');
    assert.equal(read(s, 'txRfPower', 3), '');
    assert.equal(extras(s)[X('txSummary')].channels[1], 'ATW-DT3201 · ID 1');
    assert.equal(extras(s)[X('statusLed')].channels[3], 'Blue');
    assert.equal(s.unit.warnings.length, 0);
  } finally {
    await s.close();
  }
});

test('the two-channel and the single-band receivers read their own shape', async () => {
  const two = await open('dr3220lk');
  try {
    assert.equal(two.unit.status.channels.length, 2);
    assert.equal(setting(two, 'danteOutput'), undefined);
    assert.equal(setting(two, 'xlrOutput').label, 'XLR Ch 2 Output');
  } finally {
    await two.close();
  }
  const lk = await open('dr3240lk');
  try {
    assert.equal(lk.unit.status.device.band, 'HH1');
    assert.deepEqual(setting(lk, 'frequency').value, { type: 'number', min: 806.125, max: 809.75, step: 0.125, unit: 'MHz' });
    assert.equal(read(lk, 'groupChannel', 0), 'BA / 01');
  } finally {
    await lk.close();
  }
});

test('receiver meters arrive as notifications', async () => {
  const s = await open('dr3240dan');
  try {
    let n = 0;
    s.unit.on('meters', () => (n += 1));
    await wait(700);
    assert.ok(n >= 2, `meter reports: ${n}`);
    const st = s.unit.status;
    assert.ok(st.channels[0].bars.rfA >= 1 && st.channels[0].bars.rfA <= 7);
    assert.ok(st.channels[0].bars.rfB >= 1);
    assert.equal(st.channels[0].bars.quality, 5);
    assert.equal(st.channels[3].bars.rfA, 0);
    assert.equal(st.channels[0].rf, undefined);
    const meters = {};
    family.reportMeterExtras((key, value) => (meters[key] = value), st);
    assert.equal(meters[X('qualityBar')].channels[1], 5);
    assert.equal(meters[X('interferenceLamp')].channels[1], 0);
    assert.equal(typeof meters[X('mixAfBar')], 'number');
    // a quality of 6 marks interference
    s.fake.muted = true; // the moving meters stop, so this line is the last word
    await wait(250);
    s.fake.muted = false;
    s.fake.levelNotification = false;
    s.fake.notify('leveld2', '0,1,1,1,5,5,3,6,0,0,0,0,0');
    await wait(100);
    family.reportMeterExtras((key, value) => (meters[key] = value), s.unit.status);
    assert.equal(meters[X('interferenceLamp')].channels[1], 1);
    assert.equal(meters[X('qualityBar')].channels[1], 5);
  } finally {
    await s.close();
  }
});

test('a receiver with level notification off warns about it', async () => {
  const s = await open('dr3220lk', (fake) => (fake.levelNotification = false));
  try {
    assert.equal(s.unit.warnings.length, 1);
    assert.match(s.unit.warnings[0], /Level Notification/);
  } finally {
    await s.close();
  }
});

test('receiver writes go out in the unit\'s own numbers and are refused when out of place', async () => {
  const s = await open('dr3240dan');
  try {
    await setting(s, 'frequency').write(s.unit, 512.36, 2);
    assert.equal(s.fake.ch[1].freqKHz, 512350);
    assert.deepEqual([s.fake.ch[1].group, s.fake.ch[1].groupChannel], [0, 0]);
    assert.equal(read(s, 'frequency', 1), 512.35);
    assert.equal(read(s, 'groupChannel', 1), '');
    await setting(s, 'frequency').write(s.unit, 900, 1);
    assert.equal(s.fake.ch[0].freqKHz, 607875);
    await setting(s, 'analogLevel').write(s.unit, -6, 2);
    assert.equal(s.fake.ch[1].analoglevel, 54);
    await setting(s, 'mixLevel').write(s.unit, 10, 1);
    assert.equal(s.fake.ch[0].chmixlevel, 70);
    await setting(s, 'limiter').write(s.unit, -12);
    assert.equal(s.fake.dev.mixlimiter, 48);
    await setting(s, 'eq3Gain').write(s.unit, 4.5, 1);
    assert.equal(s.fake.ch[0].bands[2].eqbandgain, 45);
    await setting(s, 'eq1Freq').write(s.unit, 1000, 1);
    assert.equal(read(s, 'eq1Freq', 0), 1000);
    await setting(s, 'compRelease').write(s.unit, '800 ms', 4);
    assert.equal(s.fake.ch[3].comprelease, 4);
    await setting(s, 'ledColor').write(s.unit, 'White', 1);
    assert.equal(s.fake.ch[0].chled, 7);
    await setting(s, 'afMeter').write(s.unit, 'Post (Digital)');
    assert.equal(s.fake.dev.afmeter, 2);
    await setting(s, 'deviceName').write(s.unit, 'Stage L');
    assert.equal(s.fake.name, 'Stage L');
    await setting(s, 'channelName').write(s.unit, 'Lead #1', 3);
    assert.equal(s.fake.ch[2].name, 'Lead #1');
    await setting(s, 'channelMute').write(s.unit, 'On', 1);
    assert.equal(s.fake.ch[0].inputchmute, 1);
    assert.equal(extras(s)[X('muteLamp')].channels[1], 1);
    await setting(s, 'identify').write(s.unit, true);
    assert.equal(s.fake.identified, 1);
    await assert.rejects(setting(s, 'deviceName').write(s.unit, 'way too long a name'), /up to 8/);
    await assert.rejects(setting(s, 'channelName').write(s.unit, 'no,comma', 1), /up to 8/);
    await assert.rejects(setting(s, 'compRatio').write(s.unit, '3:1', 1), /one of/);
    assert.equal(setting(s, 'txGain').write, undefined);
    // a refusal by the unit itself comes back as a refusal
    await assert.rejects(s.unit.setChannel('analoglevel', 1, 99), (err) => err.refused === true && err.code === 4);
    assert.equal(s.unit.closed, false);
  } finally {
    await s.close();
  }
});

test('changes made at the receiver, and transmitters coming and going, show up', async () => {
  const s = await open('dr3240dan');
  try {
    s.fake.panel('chrfmode', 3, 1);
    s.fake.panelEq(2, 1, 'eqbandgain', 40);
    s.fake.setTxMuted(1, true);
    s.fake.setBattery(2, 20, '0045', 0);
    s.fake.setLinked(4, 'ATW-DT3202');
    await wait(400);
    let st = s.unit.status;
    assert.equal(read(s, 'channelRfMode', 2), 'HD');
    assert.equal(read(s, 'eq1Gain', 1), 2);
    assert.equal(read(s, 'txMuted', 0), 'Muted');
    assert.equal(extras(s)[X('muteLamp')].channels[1], 1);
    assert.equal(st.channels[1].batteryPercent, 20);
    assert.equal(st.channels[1].batteryLow, true);
    assert.equal(read(s, 'batteryLife', 1), '0:45');
    assert.equal(st.channels[3].linked, true);
    assert.equal(st.channels[3].txModel, 'ATW-DT3202');
    assert.equal(st.channels[3].batteryPercent, 25);
    s.fake.setBattery(2, 60, '9999', 1);
    s.fake.setLinked(1, null);
    await wait(150);
    st = s.unit.status;
    assert.equal(extras(s)[X('batteryText')].channels[2], 'Charging');
    assert.equal(read(s, 'batteryLife', 1), '');
    assert.equal(st.channels[0].linked, false);
    assert.equal(st.channels[0].txOn, false);
    assert.equal(extras(s)[X('txSummary')].channels[1], 'No Transmitter');
    // a transmitter line that comes after its transmitter has gone is not kept
    s.fake.notify('levelbatttx', '1,1,50,0100,0');
    s.fake.notify('txmicgain', '1,70');
    s.fake.notify('txrfpower', '1,1,1');
    await wait(100);
    st = s.unit.status;
    assert.deepEqual([st.channels[0].battery, st.channels[0].txmicgain, st.channels[0].txRfPower], [null, null, null]);
  } finally {
    await s.close();
  }
});

test('a charger opens and reads its ports and what stands in them', async () => {
  const s = await open('chg6');
  try {
    assert.deepEqual(s.identity, { model: 'ATW-CHG6', firmware: '1.0.0' });
    const st = s.unit.status;
    assert.equal(st.device.units, 2);
    assert.equal(st.channels.length, 8);
    assert.deepEqual(st.channels.map((c) => c.present), [true, true, true, true, false, false, false, false]);
    assert.equal(read(s, 'portStatus', 0), '40%');
    assert.equal(read(s, 'portStatus', 2), 'Empty');
    assert.equal(read(s, 'portStatus', 3), 'Docked');
    assert.equal(read(s, 'portStatus', 6), 'Not Fitted');
    assert.equal(st.channels[0].batteryPercent, 40);
    assert.equal(st.channels[3].batteryPercent, undefined);
    assert.equal(read(s, 'channelName', 0), 'VOCAL 1');
    assert.equal(read(s, 'timeToFull', 0), '1:30');
    assert.equal(read(s, 'timeToFull', 3), '');
    assert.equal(read(s, 'batteryTemperature', 0), 27);
    assert.equal(read(s, 'batteryCycles', 0), 12);
    assert.equal(read(s, 'txModel', 3), 'ATW-CHGA6');
    assert.equal(read(s, 'txMuteMode', 0), 'Mute');
    assert.equal(read(s, 'txMuteMode', 1), 'Toggle');
    assert.equal(read(s, 'txSensitivity', 1), '');
    assert.equal(read(s, 'txRfPower', 0), '20 mW');
    assert.ok(read(s, 'frequency', 0) > 470);
    assert.equal(read(s, 'chargerLeds'), 'On');
    assert.equal(read(s, 'chargerSound'), 'On');
    assert.equal(read(s, 'serialNumber'), 'C0000000001, C0000000002');
    assert.equal(extras(s)[X('txSummary')].channels[1], 'ATW-DT3201 · VOCAL 1');
    assert.equal(extras(s)[X('occupiedLamp')].channels[3], 0);
    assert.equal(s.unit.warnings.length, 0);
  } finally {
    await s.close();
  }
  const seven = await open('chg7');
  try {
    assert.equal(seven.unit.status.device.ports, 8);
    assert.equal(setting(seven, 'chargerSound'), undefined);
  } finally {
    await seven.close();
  }
});

test('charger writes reach the charger and the docked transmitter in raw units', async () => {
  const s = await open('chg6');
  try {
    await setting(s, 'chargerLeds').write(s.unit, 'Off');
    assert.equal(s.fake.dev.ledoff, 1);
    await setting(s, 'txGain').write(s.unit, 6, 1);
    assert.equal(s.fake.ports[0].txmicgain, 66);
    await setting(s, 'txDeviceId').write(s.unit, 7, 1);
    assert.equal(s.fake.ports[0].txdeviceid, 7);
    await setting(s, 'channelName').write(s.unit, 'Lead', 2);
    assert.equal(s.fake.ports[1].name, 'Lead');
    await setting(s, 'txMuteMode').write(s.unit, 'Touch To Mute', 2);
    assert.equal(s.fake.ports[1].txmutemode, 2);
    await setting(s, 'txMuteColor').write(s.unit, 'Off', 1);
    assert.equal(s.fake.ports[0].txmutecolor, 7);
    await setting(s, 'txRfPower').write(s.unit, '1 mW', 1);
    assert.equal(s.fake.ports[0].rfPower, 1);
    await setting(s, 'txIdentify').write(s.unit, true, 2);
    assert.deepEqual(s.fake.txIdentified, [2]);
    // a transmitter on user-group access is opened for a system write and closed again
    await setting(s, 'txFreqAccess').write(s.unit, 'User Group', 1);
    s.fake.log.length = 0;
    await setting(s, 'txHpf').write(s.unit, 'On', 1);
    assert.deepEqual(s.fake.log, ['stxfreqaccess', 'stxhpf', 'stxfreqaccess']);
    assert.equal(s.fake.ports[0].txhpf, 1);
    assert.equal(s.fake.ports[0].txfreqaccess, 1);
    await setting(s, 'txRfMode').write(s.unit, 'HD', 1);
    await assert.rejects(setting(s, 'txRfPower').write(s.unit, '10 mW', 1), /HD mode/);
    await assert.rejects(setting(s, 'txMuteMode').write(s.unit, 'Sidetrack', 2), /one of/);
    await assert.rejects(setting(s, 'txSensitivity').write(s.unit, '+10 dB', 2), /does not have/);
    await assert.rejects(setting(s, 'txGain').write(s.unit, 6, 3), /no transmitter/);
    await assert.rejects(setting(s, 'txGain').write(s.unit, 6, 4), /does not have/);
    await assert.rejects(setting(s, 'txGain').write(s.unit, 6, 7), /not fitted/);
    // a refusal by the charger itself comes back as a refusal
    await assert.rejects(s.unit.setTx('txmicgain', 1, 99), (err) => err.refused === true && err.code === 4);
    await assert.rejects(s.unit.setTx('txmicgain', 3, 60), (err) => err.refused === true);
    assert.equal(s.unit.closed, false);
  } finally {
    await s.close();
  }
});

test('transmitters put in and taken out of a charger, and charge faults, show up', async () => {
  const s = await open('chg6');
  try {
    s.fake.dock(3, 'ATW-DT3202', { name: 'GUITAR', battery: 15, timeToFull: '0245' });
    s.fake.undock(1);
    s.fake.setError(2, '0021');
    await wait(400);
    const st = s.unit.status;
    assert.equal(st.channels[2].occupied, true);
    assert.equal(read(s, 'txModel', 2), 'ATW-DT3202');
    assert.equal(read(s, 'channelName', 2), 'GUITAR');
    assert.equal(read(s, 'chargePercent', 2), 15);
    assert.equal(read(s, 'timeToFull', 2), '2:45');
    assert.equal(st.channels[0].occupied, false);
    assert.equal(st.channels[0].txOn, false);
    assert.equal(read(s, 'portStatus', 0), 'Empty');
    assert.equal(read(s, 'channelName', 0), '');
    assert.equal(read(s, 'portStatus', 1), 'Error 0021');
    assert.equal(read(s, 'chargeError', 1), '0021');
    assert.equal(extras(s)[X('errorLamp')].channels[2], 1);
    s.fake.ports[2].txhpf = 1;
    s.fake.notify('txhpf', '3,1');
    await wait(100);
    assert.equal(read(s, 'txHpf', 2), 'On');
    // one transmitter swapped for another while the first is still being read: the second is read in full
    s.fake.undock(3);
    await wait(100);
    const { gtxserialnum } = s.fake.handlers;
    let swapped = false;
    s.fake.handlers.gtxserialnum = (p, ctx) => {
      if (!swapped && p[0] === '3') {
        swapped = true;
        s.fake.undock(3);
        s.fake.dock(3, 'ATW-DT3207', { name: 'SWAP' });
      }
      return gtxserialnum(p, ctx);
    };
    s.fake.dock(3, 'ATW-DT3201', { name: 'FIRST', txsensitivity: 1 });
    await wait(400);
    assert.equal(swapped, true);
    assert.deepEqual(['txModel', 'channelName', 'txSensitivity', 'txMuteMode', 'txSerial'].map((id) => read(s, id, 2)), ['ATW-DT3207', 'SWAP', '', 'Toggle', s.fake.ports[2].serial]);
    assert.equal(s.unit.status.channels[2].txsensitivity, null);
    // taken out while it is being read: nothing of it stays
    s.fake.handlers.gtxserialnum = (p, ctx) => {
      if (p[0] === '1') s.fake.undock(1);
      return gtxserialnum(p, ctx);
    };
    s.fake.dock(1, 'ATW-DT3202', { name: 'GONE' });
    await wait(400);
    assert.deepEqual(['portStatus', 'txModel', 'txSerial', 'channelName'].map((id) => read(s, id, 0)), ['Empty', '', '', '']);
  } finally {
    await s.close();
  }
});

test('a unit that stops answering is reported lost; a wrong model is refused', async () => {
  for (const modelId of ['dr3240lk', 'chg7']) {
    const s = await open(modelId);
    try {
      s.unit.link.timeoutMs = 200;
      const lost = new Promise((r) => s.unit.once('lost', r));
      s.fake.silent = true;
      await assert.rejects(s.unit.ping());
      await lost;
    } finally {
      await s.close();
    }
  }
  await assert.rejects(open('dr3240dan', (fake) => (fake.handlers.gmymodel = () => '"ATW-DR3220LK","A1",DF2')), /is a ATW-DR3220LK/);
  await assert.rejects(open('chg6', (fake) => (fake.handlers.gmymodel = () => '"ATW-CHG7","",""')), /is a ATW-CHG7/);
});

test('a receiver shows its band with its range, and link quality as text', async () => {
  const s = await open('dr3240dan');
  try {
    assert.equal(read(s, 'band'), 'DF2 (470.125–607.875 MHz)');
    assert.equal(setting(s, 'band').key, X('bandRange'));
    let x = extras(s);
    assert.equal(x[X('band')], 'DF2');
    assert.deepEqual(x[X('qualityText')].channels, { 1: '5 of 5', 2: '5 of 5', 3: '5 of 5', 4: '' });
    s.fake.notify('leveld2', '0,2,1,1,5,5,3,6,0,0,0,0,0,2,1,5,5,3,2,0,0,0,0,0');
    await wait(100);
    x = extras(s);
    assert.equal(x[X('qualityText')].channels[1], 'Interference');
    assert.equal(x[X('qualityText')].channels[2], '2 of 5');
    assert.equal(x[X('qualityBar')].channels[1], 5);
    assert.equal(x[X('interferenceLamp')].channels[1], 1);
  } finally {
    await s.close();
  }
  const lk = await open('dr3240lk');
  try {
    assert.equal(read(lk, 'band'), 'HH1 (806.125–809.750 MHz)');
    // a band with lettered groups is not asked for them, and offers no group to choose
    assert.ok(!lk.fake.log.includes('gprgr'));
    assert.equal(setting(lk, 'group'), undefined);
    assert.equal(read(lk, 'groupChannel', 0), 'BA / 01');
  } finally {
    await lk.close();
  }
});

test('a receiver channel is tuned by group and channel, from the groups the receiver reports', async () => {
  const s = await open('dr3240dan');
  const write = (id, v, ch) => setting(s, id).write(s.unit, v, ch);
  try {
    assert.equal(s.fake.log.filter((t) => t === 'gprgr').length, 10);
    // Group and Channel lead the RF settings, side by side
    const rf = s.settings.filter((x) => x.scope === 'channel' && x.group === 'rf').map((x) => x.id);
    assert.deepEqual(rf.slice(0, 4), ['group', 'channelNumber', 'frequency', 'groupChannel']);
    assert.deepEqual(setting(s, 'group').value.options, ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10']);
    assert.equal(setting(s, 'channelNumber').value.options.length, 60);
    assert.deepEqual([read(s, 'group', 1), read(s, 'channelNumber', 1), read(s, 'frequency', 1)], ['01', '02', 470.525]);
    // a channel of the group it is in
    let sent = '';
    const { schfreqctrl } = s.fake.handlers;
    s.fake.handlers.schfreqctrl = (p, ctx) => ((sent = ctx.raw), schfreqctrl(p, ctx));
    await write('channelNumber', '07', 2);
    assert.equal(sent, '2,471525000,01,07');
    assert.deepEqual([read(s, 'group', 1), read(s, 'channelNumber', 1), read(s, 'frequency', 1), read(s, 'groupChannel', 1)], ['01', '07', 471.525, '01 / 07']);
    // a group: its first channel that has a frequency
    await write('group', '02', 2);
    assert.equal(sent, '2,475150000,02,02');
    assert.deepEqual([read(s, 'group', 1), read(s, 'channelNumber', 1), read(s, 'frequency', 1)], ['02', '02', 475.15]);
    await assert.rejects(write('channelNumber', '01', 2), /group 02 has no channel 01/);
    await assert.rejects(write('group', '03', 2), /group 03 is switched off/);
    await assert.rejects(write('group', '04', 2), /group 04 has no frequencies/);
    await assert.rejects(write('group', '11', 2), /must be one of/);
    assert.equal(sent, '2,475150000,02,02');
    // a typed frequency that a group holds shows its place; one that none holds shows none
    await write('frequency', 470.725, 2);
    assert.equal(sent, '2,470725000,01,03');
    assert.deepEqual([read(s, 'group', 1), read(s, 'channelNumber', 1), read(s, 'groupChannel', 1)], ['01', '03', '01 / 03']);
    await write('frequency', 512.35, 2);
    assert.equal(sent, '2,512350000,00,00');
    assert.deepEqual([read(s, 'group', 1), read(s, 'channelNumber', 1), read(s, 'groupChannel', 1)], ['', '', '']);
    await assert.rejects(write('channelNumber', '02', 2), /choose a Group first/);
    // a group changed at the receiver is followed
    s.fake.panelGroup(3, { enabled: 1 });
    await wait(150);
    await write('group', '03', 2);
    assert.equal(sent, '2,477650000,03,02');
    // a group the receiver changed without announcing it is asked again before it is used
    s.fake.plan[1].khz[1] = 480125;
    await write('group', '02', 2);
    assert.equal(sent, '2,480125000,02,02');
    s.fake.plan[0].khz[2] = 0;
    await write('frequency', 470.725, 2);
    assert.equal(sent, '2,470725000,00,00');
    assert.equal(read(s, 'groupChannel', 1), '');
  } finally {
    await s.close();
  }
});

test('a charger\'s address settings are staged, sent together on Apply, and the charger restarts', async () => {
  const s = await open('chg6');
  const write = (id, v) => setting(s, id).write(s.unit, v);
  try {
    assert.equal(setting(s, 'applyNetwork').label, 'Apply Network Settings (Restarts The Unit)');
    assert.deepEqual(['ipMode', 'ipAddress', 'subnetMask', 'gateway', 'macAddress', 'networkPending', 'applyNetwork'].map((id) => read(s, id)), ['Auto', '192.0.2.60', '255.255.255.0', '192.0.2.1', '00-00-5E-00-53-60', 'No Changes', false]);
    await assert.rejects(write('applyNetwork', true), /no network changes are staged/);
    await assert.rejects(write('ipAddress', '192.0.2.70'), /set IP Mode to Static first/);
    await write('ipMode', 'Static');
    await assert.rejects(write('ipAddress', '300.1.1.1'), /four numbers/);
    await assert.rejects(write('subnetMask', '255.255.255.1'), /ones followed by zeros/);
    await assert.rejects(write('gateway', ''), /four numbers/);
    await write('ipAddress', '192.0.2.70');
    await write('gateway', '192.0.2.254');
    assert.equal(read(s, 'networkPending'), 'IP Mode Static, IP Address 192.0.2.70, Gateway 192.0.2.254');
    assert.ok(!s.fake.log.includes('sipnet') && !s.fake.log.includes('rreboot'), 'nothing is sent until Apply');
    let sent = '';
    const { sipnet } = s.fake.handlers;
    s.fake.handlers.sipnet = (p, ctx) => ((sent = ctx.raw), sipnet(p, ctx));
    const lost = new Promise((r) => s.unit.once('lost', r));
    await write('applyNetwork', true);
    assert.match((await lost).message, /remove it and add it again at 192\.0\.2\.70/);
    assert.equal(sent, '1,192.0.2.70,255.255.255.0,192.0.2.254');
    assert.deepEqual(s.fake.log.slice(-2), ['sipnet', 'rreboot']);
    await wait(50);
    assert.deepEqual([s.fake.net.mode, s.fake.net.address, s.fake.net.gateway, s.fake.restarts], [1, '192.0.2.70', '192.0.2.254', 1]);
  } finally {
    await s.close();
  }
  // back to an automatic address: the addresses the charger has go along
  const back = await open('chg7', (fake) => Object.assign(fake.net, { mode: 1, address: '192.0.2.70', mask: '255.255.0.0', gateway: '192.0.2.254' }));
  try {
    let sent = '';
    const { sipnet } = back.fake.handlers;
    back.fake.handlers.sipnet = (p, ctx) => ((sent = ctx.raw), sipnet(p, ctx));
    await setting(back, 'ipMode').write(back.unit, 'Auto');
    const lost = new Promise((r) => back.unit.once('lost', r));
    await setting(back, 'applyNetwork').write(back.unit, true);
    assert.match((await lost).message, /add it again at the address its network gives it/);
    assert.equal(sent, '0,192.0.2.70,255.255.0.0,192.0.2.254');
    await wait(50);
    assert.deepEqual([back.fake.net.mode, back.fake.net.address], [0, '192.0.2.60']);
  } finally {
    await back.close();
  }
  // the receivers take their address settings elsewhere
  const rx = await open('dr3220lk');
  try {
    assert.equal(setting(rx, 'applyNetwork'), undefined);
    assert.equal(setting(rx, 'ipMode'), undefined);
  } finally {
    await rx.close();
  }
});

test('a charger port as the card\'s row, and units joined while connected', async () => {
  const s = await open('chg6');
  try {
    let st = s.unit.status;
    assert.deepEqual(family.bayView(st.channels[0]), { fitted: true, occupied: true, charge: 40, timeToFull: '1:30', full: false, fault: false });
    assert.deepEqual(family.bayView(st.channels[1]), { fitted: true, occupied: true, charge: 100, timeToFull: '0:00', full: true, fault: false });
    assert.deepEqual(family.bayView(st.channels[2]), { fitted: true, occupied: false, charge: null, timeToFull: '', full: false, fault: false });
    // a dock adapter's battery is not a percentage
    assert.deepEqual(family.bayView(st.channels[3]), { fitted: true, occupied: true, charge: null, timeToFull: '', full: false, fault: false });
    assert.deepEqual(family.bayView(st.channels[4]), { fitted: false, occupied: false, charge: null, timeToFull: '', full: false, fault: false });
    s.fake.setError(1, '0021');
    await wait(150);
    assert.equal(family.bayView(s.unit.status.channels[0]).fault, true);
    // a third unit is joined, with a transmitter in its first port
    s.fake.setUnits(3);
    s.fake.ports[4] = { ...s.fake.ports[0], name: 'JOINED', error: '0000', battery: 77 };
    await s.unit.readChain();
    st = s.unit.status;
    assert.equal(st.device.units, 3);
    assert.deepEqual(st.channels.map((c) => c.present), [true, true, true, true, true, true, false, false]);
    assert.equal(read(s, 'channelName', 4), 'JOINED');
    assert.equal(family.bayView(st.channels[4]).charge, 77);
    s.fake.setUnits(1);
    await s.unit.readChain();
    st = s.unit.status;
    assert.deepEqual(st.channels.map((c) => c.present), [true, true, false, false, false, false, false, false]);
    assert.equal(st.channels[4].occupied, false);
    assert.equal(read(s, 'portStatus', 4), 'Not Fitted');
    // a unit taken off while one of its ports is being written: the write is not kept on the port that has gone
    s.fake.setUnits(2);
    s.fake.ports[2] = { ...s.fake.ports[0], name: 'THIRD' };
    await s.unit.readChain();
    assert.equal(read(s, 'channelName', 2), 'THIRD');
    s.fake.setUnits(1);
    s.fake.handlers.stxhpf = () => 'ACK';
    const chain = s.unit.readChain();
    await s.unit.setTx('txhpf', 3, 1);
    await chain;
    st = s.unit.status;
    assert.deepEqual([st.channels[2].present, st.channels[2].occupied, st.channels[2].txhpf], [false, false, null]);
    // the chain is not asked again once the charger is closed
    await s.unit.close();
    s.fake.log.length = 0;
    await s.unit.readChain();
    assert.deepEqual(s.fake.log, []);
  } finally {
    await s.close();
  }
});
