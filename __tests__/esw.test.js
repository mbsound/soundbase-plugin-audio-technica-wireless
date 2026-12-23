import { test } from 'node:test';
import assert from 'node:assert/strict';
import { family } from '../driver/esw/family.js';
import { FakeEswReceiver, FakeEswCharger } from '../driver/fake/fake-esw.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Open a unit against the family's simulator, or against a stand-in built for the test. */
async function open(modelId, fake) {
  const sim = fake ? { fake: await fake.start(), port: fake.port, stop: () => fake.stop() } : await family.simulate(modelId);
  const unit = family.createUnit({ host: '127.0.0.1', modelId, sim });
  const identity = await unit.open();
  return { sim, unit, identity, fake: sim.fake, settings: family.buildSettings(unit), close: async () => (await unit.close(), await sim.stop()) };
}
const setting = (s, id) => s.settings.find((x) => x.id === id);
const extras = (status) => {
  const out = {};
  family.reportExtras((key, value) => (out[key.split('.').pop()] = value), status);
  return out;
};

test('the family lists its four models', () => {
  assert.deepEqual(family.models.map((m) => [m.id, m.channels]), [['r4180', 8], ['r4180dan', 8], ['chg4', 8], ['chg5', 8]]);
  assert.equal(family.port, 17200);
  const wires = family.models.flatMap((m) => m.wire);
  assert.equal(new Set(wires).size, wires.length);
});

test('receiver: opens, reads the unit, its channels and linked transmitters', async () => {
  const s = await open('r4180dan');
  try {
    assert.deepEqual(s.identity, { model: 'ESW-R4180DAN', firmware: '001.002.003' });
    const st = s.unit.status;
    assert.equal(st.device.name, 'ESW RX');
    assert.equal(st.channels.length, 8);
    assert.equal(st.channels[0].linked, true);
    assert.equal(st.channels[0].txOn, true);
    assert.equal(st.channels[7].linked, false);
    assert.equal(st.channels[0].batteryPercent, 95);
    assert.equal(st.channels[7].batteryPercent, undefined);
    assert.equal(setting(s, 'deviceName').read(st), 'ESW RX');
    assert.equal(setting(s, 'locationName').read(st), 'HALL');
    assert.equal(setting(s, 'channelName').read(st, 2), 'CH 3');
    assert.equal(setting(s, 'volume').read(st, 0), 0);
    assert.equal(setting(s, 'hpf').read(st, 0), 'Off');
    assert.equal(setting(s, 'afMeterPoint').read(st, 0), 'Post');
    assert.equal(setting(s, 'rfMode').read(st), 'Standard');
    assert.equal(setting(s, 'rfPower').read(st), 'Mid');
    assert.equal(setting(s, 'dectMode').read(st), '01');
    assert.equal(setting(s, 'dectId').read(st), '00A1B2C3D4');
    assert.equal(setting(s, 'txModel').read(st, 2), 'ESW-T4106');
    assert.equal(setting(s, 'txModel').read(st, 7), '');
    assert.equal(setting(s, 'txGain').read(st, 0), 0);
    assert.equal(setting(s, 'txName').read(st, 1), 'MIC 2');
    assert.equal(setting(s, 'batteryTime').read(st, 0), '7 h 30 min');
    assert.equal(setting(s, 'danteName').read(st), 'ESW-R4180DAN-000001');
    assert.equal(setting(s, 'danteLabel').read(st, 3), 'RX 4');
    assert.equal(setting(s, 'danteIpAddress').read(st), '192.0.2.31');
    assert.equal(setting(s, 'levelNotification').read(st), 'On');
    assert.deepEqual(s.unit.warnings, []);
    const x = extras(st);
    assert.equal(x.txSummary.channels[1], 'ESW-T4101 · MIC 1');
    assert.equal(x.txSummary.channels[8], 'No Transmitter');
    assert.equal(x.batteryText.channels[1], '7 h 30 min');
    assert.equal(x.muteLamp.channels[1], 0);
  } finally {
    await s.close();
  }
});

test('receiver without Dante asks for none and offers none', async () => {
  const s = await open('r4180');
  try {
    assert.equal(s.identity.model, 'ESW-R4180');
    assert.equal(setting(s, 'danteName'), undefined);
    assert.ok(!s.fake.log.some((t) => t.startsWith('gdante')));
  } finally {
    await s.close();
  }
});

test('receiver: meters and battery reports arrive as notifications', async () => {
  const s = await open('r4180dan');
  try {
    let n = 0;
    s.unit.on('meters', () => (n += 1));
    await wait(700);
    assert.ok(n >= 2, `meter reports: ${n}`);
    const st = s.unit.status;
    assert.ok(st.channels[0].bars.rf >= 3 && st.channels[0].bars.rf <= 13);
    assert.ok(st.channels[0].bars.af >= 0 && st.channels[0].bars.af <= 16);
    assert.equal(st.channels[7].bars.rf, 0);
    assert.equal(st.channels[0].rf, undefined);
    assert.equal(st.channels[0].afDb, undefined);
    const seen = {};
    family.reportMeterExtras((key, value) => (seen[key.split('.').pop()] = value), st);
    assert.equal(seen.rfBar.channels[1], st.channels[0].bars.rf);
    assert.ok(seen.mixAfBar >= 0 && seen.mixAfBar <= 16);

    // charging over USB, then the two special values
    Object.assign(s.fake.ch[0].tx, { level: 80, life: '0045', usb: 1 });
    s.fake.sendBattery(1);
    Object.assign(s.fake.ch[1].tx, { level: 50, life: '9958' });
    s.fake.sendBattery(2);
    Object.assign(s.fake.ch[2].tx, { level: 20, life: '9959' });
    s.fake.sendBattery(3);
    Object.assign(s.fake.ch[3].tx, { level: 60, life: '0045' });
    s.fake.sendBattery(4);
    s.fake.notify('levelbatttx', '5,0,0,0000,0');
    await wait(150);
    const x = extras(s.unit.status);
    const ch = s.unit.status.channels;
    assert.equal(x.batteryText.channels[1], 'Charging');
    assert.equal(ch[0].batteryPercent, 80);
    assert.equal(x.batteryText.channels[2], 'Battery Error');
    assert.equal(ch[1].batteryPercent, undefined);
    assert.equal(x.batteryText.channels[3], '');
    assert.equal(ch[2].batteryPercent, 20);
    assert.equal(ch[2].batteryLow, true);
    assert.equal(x.batteryText.channels[4], '45 min');
    assert.equal(ch[4].batteryPercent, undefined);
  } finally {
    await s.close();
  }
});

test('receiver: writes go out in the unit\'s own numbers and text', async () => {
  const s = await open('r4180dan');
  try {
    await setting(s, 'volume').write(s.unit, -6, 2);
    assert.equal(s.fake.ch[1].chvolume, 24);
    await setting(s, 'hpf').write(s.unit, '120 Hz', 3);
    assert.equal(s.fake.ch[2].chhpf, 2);
    await setting(s, 'muted').write(s.unit, 'Muted', 4);
    assert.equal(s.fake.ch[3].chmute, 1);
    await setting(s, 'afMeterPoint').write(s.unit, 'Pre', 1);
    assert.equal(s.fake.ch[0].chafmetersetting, 0);
    await setting(s, 'channelName').write(s.unit, 'Lectern, Left', 5);
    assert.equal(s.fake.ch[4].name, 'Lectern, Left');
    assert.equal(setting(s, 'channelName').read(s.unit.status, 4), 'Lectern, Left');
    await setting(s, 'deviceName').write(s.unit, 'Room 12');
    assert.equal(s.fake.name, 'Room 12');
    await setting(s, 'locationName').write(s.unit, 'North Wing');
    assert.equal(s.fake.location, 'North Wing');
    await setting(s, 'deviceId').write(s.unit, 17);
    assert.equal(s.fake.dev.mydeviceid, 17);
    await setting(s, 'rfMode').write(s.unit, 'HD');
    assert.equal(s.fake.dev.hdmode, 2);
    await setting(s, 'rfPower').write(s.unit, 'High');
    assert.equal(s.fake.dev.rfpower, 1);
    await setting(s, 'ledOff').write(s.unit, 'Off');
    assert.equal(s.fake.dev.ledoff, 1);
    await setting(s, 'txGain').write(s.unit, 9, 1);
    assert.equal(s.fake.ch[0].tx.txmicgain, 7);
    await setting(s, 'txIntGain').write(s.unit, -9, 1);
    assert.equal(s.fake.ch[0].tx.txintmicgain, 1);
    await setting(s, 'identify').write(s.unit, true);
    assert.equal(s.fake.identified, 1);
    await setting(s, 'txIdentify').write(s.unit, true, 2);
    assert.deepEqual(s.fake.txIdentified, [2]);
    await setting(s, 'levelNotification').write(s.unit, 'Off');
    assert.equal(s.fake.dev.noticelevel, 0);
    assert.equal(s.unit.warnings.length, 1);
    await setting(s, 'levelNotification').write(s.unit, 'On');
    assert.equal(s.unit.warnings.length, 0);
    // read-only through the receiver
    for (const id of ['txMuteMode', 'txPolar', 'inMix', 'mixOutput', 'danteName']) assert.equal(setting(s, id).write, undefined, id);
  } finally {
    await s.close();
  }
});

test('receiver: writes that are out of place are refused', async () => {
  const s = await open('r4180dan');
  try {
    await assert.rejects(setting(s, 'txGain').write(s.unit, 6, 8), /no transmitter/);
    await assert.rejects(setting(s, 'txIntGain').write(s.unit, 6, 2), /ESW-T4101/);
    await assert.rejects(setting(s, 'deviceName').write(s.unit, 'a name that is far too long'), /up to 16/);
    await assert.rejects(setting(s, 'channelName').write(s.unit, 'say "hi"', 1), /double quotes/);
    await assert.rejects(setting(s, 'rfPower').write(s.unit, 'Max'), /one of: High, Mid, Low, Min/);
    // the unit itself says no
    await assert.rejects(s.unit.setChannel('chvolume', 1, 41), /out of range/);
    await assert.rejects(s.unit.setChannel('txintmicgain', 2, 5), /NAK 62/);
    await assert.rejects(s.unit.get('nosuchitem'), /NAK 02/);
    await assert.rejects(s.unit.get('chvolume'), /NAK 04/);
    assert.equal(s.fake.ch[0].chvolume, 30);
  } finally {
    await s.close();
  }
});

test('receiver: RF power steps follow the region', async () => {
  const s = await open('r4180', new FakeEswReceiver({ model: 'ESW-R4180', dante: false, mode: '00' }));
  try {
    assert.equal(setting(s, 'rfPower').read(s.unit.status), 'Mid');
    await setting(s, 'rfPower').write(s.unit, 'Max');
    assert.equal(s.fake.dev.rfpower, 1);
    await setting(s, 'rfPower').write(s.unit, 'High');
    assert.equal(s.fake.dev.rfpower, 2);
  } finally {
    await s.close();
  }
  const none = await open('r4180', new FakeEswReceiver({ model: 'ESW-R4180', dante: false, mode: '0A' }));
  try {
    assert.equal(setting(none, 'rfPower').read(none.unit.status), '');
    await assert.rejects(setting(none, 'rfPower').write(none.unit, 'Mid'), /no RF power steps/);
  } finally {
    await none.close();
  }
});

test('receiver: a change made elsewhere, and a transmitter linking, show up', async () => {
  const s = await open('r4180dan');
  try {
    s.fake.frontPanel('chhpf', 3, 3);
    s.fake.frontPanel('chmute', 2, 1);
    s.fake.setTxMute(1, true);
    s.fake.setLinked(8, 3);
    s.fake.name = 'RENAMED';
    s.fake.notify('myname', '"RENAMED         "');
    await wait(400);
    let st = s.unit.status;
    assert.equal(setting(s, 'hpf').read(st, 2), '160 Hz');
    assert.equal(setting(s, 'muted').read(st, 1), 'Muted');
    assert.equal(setting(s, 'txMuted').read(st, 0), 'Muted');
    assert.equal(extras(st).muteLamp.channels[1], 1);
    assert.equal(extras(st).muteLamp.channels[2], 1);
    assert.equal(st.channels[7].linked, true);
    assert.equal(setting(s, 'txModel').read(st, 7), 'ESW-T4107');
    assert.equal(setting(s, 'txName').read(st, 7), 'MIC 8');
    assert.equal(st.device.name, 'RENAMED');
    s.fake.setLinked(1, null);
    await wait(150);
    st = s.unit.status;
    assert.equal(st.channels[0].linked, false);
    assert.equal(st.channels[0].txOn, false);
    assert.equal(st.channels[0].batteryPercent, undefined);
    assert.equal(setting(s, 'txName').read(st, 0), '');
  } finally {
    await s.close();
  }
});

test('receiver: level notification off is warned about', async () => {
  const fake = new FakeEswReceiver();
  fake.dev.noticelevel = 0;
  const s = await open('r4180dan', fake);
  try {
    assert.equal(s.unit.warnings.length, 1);
    assert.match(s.unit.warnings[0], /Level Notification is off/);
    fake.dev.noticelevel = 1;
    fake.notify('noticelevel', '1');
    await wait(150);
    assert.equal(s.unit.warnings.length, 0);
  } finally {
    await s.close();
  }
});

test('a unit whose notifications do not arrive is warned about', async () => {
  const fake = new FakeEswReceiver();
  fake.muted = true;
  const s = await open('r4180dan', fake);
  try {
    assert.ok(s.unit.warnings.some((w) => /notifications are not arriving/.test(w)));
  } finally {
    await s.close();
  }
});

test('charger: opens and reads its ports and the transmitters in them', async () => {
  const s = await open('chg5');
  try {
    assert.deepEqual(s.identity, { model: 'ESW-CHG5', firmware: '001.002.000' });
    const st = s.unit.status;
    assert.equal(st.channels.length, 8);
    assert.deepEqual(st.channels.map((c) => c.fitted), [true, true, true, true, false, false, false, false]);
    assert.equal(st.device.name, 'ESW CHG');
    assert.equal(setting(s, 'chargerBodies').read(st), 'ESW-CHG5');
    assert.equal(setting(s, 'chargerPorts').read(st), '4');
    assert.equal(setting(s, 'linkButton').read(st), 'Enabled');
    assert.equal(setting(s, 'linkedReceiverId').read(st), '00A1B2C3D4');
    assert.equal(setting(s, 'portState').read(st, 0), 'Occupied');
    assert.equal(setting(s, 'portState').read(st, 1), 'Empty');
    assert.equal(st.channels[0].txOn, true);
    assert.equal(st.channels[1].txOn, false);
    assert.equal(st.channels[0].batteryPercent, 50);
    assert.equal(st.channels[1].batteryPercent, undefined);
    assert.equal(setting(s, 'channelName').read(st, 0), 'MIC 1');
    assert.equal(setting(s, 'txModel').read(st, 0), 'ESW-T4106');
    assert.equal(setting(s, 'txFirmware').read(st, 0), '001.000.000');
    assert.equal(setting(s, 'batteryCycles').read(st, 0), '12');
    assert.equal(setting(s, 'batteryHealth').read(st, 0), '99');
    assert.equal(setting(s, 'batteryTemperature').read(st, 0), '25 °C');
    assert.equal(setting(s, 'batteryTimeToFull').read(st, 0), '1 h 10 min');
    assert.equal(setting(s, 'batteryError').read(st, 0), '0000');
    assert.equal(setting(s, 'batteryCycles').read(st, 1), '');
    assert.equal(setting(s, 'assignedChannel').read(st, 2), '3');
    assert.equal(setting(s, 'txMuteColor').read(st, 0), 'Red');
    assert.equal(setting(s, 'txUnmuteColor').read(st, 0), 'Green');
    assert.equal(setting(s, 'txPolar').read(st, 0), 'Cardioid');
    assert.equal(setting(s, 'txPolar').read(st, 2), '');
    assert.equal(setting(s, 'levelNotification'), undefined);
    assert.deepEqual(s.unit.warnings, []);
    const x = extras(st);
    assert.equal(x.txSummary.channels[1], 'ESW-T4106 · MIC 1');
    assert.equal(x.txSummary.channels[2], 'Empty');
    assert.equal(x.batteryText.channels[1], '1 h 10 min To Full');
    assert.equal(x.rfBar, undefined);
  } finally {
    await s.close();
  }
});

test('charger: transmitter settings are written through the port, and refused when out of place', async () => {
  const s = await open('chg5');
  try {
    await setting(s, 'channelName').write(s.unit, 'Chair', 1);
    assert.equal(s.fake.ports[0].tx.name, 'Chair');
    await setting(s, 'txPolar').write(s.unit, 'Omni', 1);
    assert.equal(s.fake.ports[0].tx.txmicpolar, 0);
    await setting(s, 'txMuteMode').write(s.unit, 'Touch To Mute', 1);
    assert.equal(s.fake.ports[0].tx.txmutemode, 2);
    await setting(s, 'txMuteDefault').write(s.unit, 'Muted', 1);
    assert.equal(s.fake.ports[0].tx.txmutedefault, 1);
    await setting(s, 'txMuteColor').write(s.unit, 'Blue', 1);
    assert.equal(s.fake.ports[0].tx.txmutecolor, 4);
    await setting(s, 'txUnmuteColor').write(s.unit, 'White', 1);
    assert.equal(s.fake.ports[0].tx.txunmutecolor, 7);
    await setting(s, 'txBatteryAlert').write(s.unit, '90 min', 3);
    assert.equal(s.fake.ports[2].tx.txbattalert, 2);
    await setting(s, 'txGain').write(s.unit, 21, 3);
    assert.equal(s.fake.ports[2].tx.txmicgain, 11);
    await setting(s, 'txIntGain').write(s.unit, 3, 3);
    assert.equal(s.fake.ports[2].tx.txintmicgain, 5);
    await setting(s, 'linkButton').write(s.unit, 'Locked');
    assert.equal(s.fake.dev.chglinkbtnlock, 1);
    await setting(s, 'ledOff').write(s.unit, 'Off');
    assert.equal(s.fake.dev.ledoff, 1);
    await setting(s, 'deviceName').write(s.unit, 'Charger A');
    assert.equal(s.fake.name, 'Charger A');
    await setting(s, 'identify').write(s.unit, true);
    assert.equal(s.fake.identified, 1);
    await setting(s, 'txIdentify').write(s.unit, true, 3);
    assert.deepEqual(s.fake.txIdentified, [3]);

    await assert.rejects(setting(s, 'channelName').write(s.unit, 'Nobody', 2), /no transmitter is in this port/);
    await assert.rejects(setting(s, 'txPolar').write(s.unit, 'Omni', 3), /ESW-T4106/);
    await assert.rejects(setting(s, 'txMuteColor').write(s.unit, 'Blue', 3), /ESW-T4106 and ESW-T4107/);
    await assert.rejects(setting(s, 'txIntGain').write(s.unit, 3, 1), /ESW-T4101/);
    // the charger itself says no
    await assert.rejects(s.unit.setPort('txmicpolar', 3, 0), /NAK 62/);
    await assert.rejects(s.unit.setPort('txbattalert', 2, 1), /NAK 09/);
    await assert.rejects(s.unit.setPort('txbattalert', 1, 4), /out of range/);
    await assert.rejects(s.unit.get('noticelevel'), /NAK 02/);
  } finally {
    await s.close();
  }
});

test('charger: docking, undocking and battery reports show up', async () => {
  const s = await open('chg4');
  try {
    assert.equal(s.identity.model, 'ESW-CHG4');
    assert.deepEqual(s.unit.status.channels.map((c) => c.fitted), [true, true, false, false, false, false, false, false]);
    s.fake.dock(2, 'ESW-T4107', 'Table 2');
    await wait(400);
    let st = s.unit.status;
    assert.equal(st.channels[1].txOn, true);
    assert.equal(setting(s, 'channelName').read(st, 1), 'Table 2');
    assert.equal(setting(s, 'txModel').read(st, 1), 'ESW-T4107');
    assert.equal(st.channels[1].batteryPercent, 60);
    Object.assign(s.fake.ports[1].tx, { level: 100, time: '0000' });
    s.fake.sendBattery(2);
    Object.assign(s.fake.ports[0].tx, { level: 33, time: '9959', temp: -5, error: '00A1' });
    s.fake.sendBattery(1);
    await wait(150);
    st = s.unit.status;
    const x = extras(st);
    assert.equal(x.batteryText.channels[2], 'Full');
    assert.equal(x.batteryText.channels[1], 'Charging');
    assert.equal(setting(s, 'batteryTimeToFull').read(st, 0), '');
    assert.equal(setting(s, 'batteryTemperature').read(st, 0), '-5 °C');
    assert.equal(setting(s, 'batteryError').read(st, 0), '00A1');
    s.fake.undock(1);
    await wait(150);
    st = s.unit.status;
    assert.equal(st.channels[0].txOn, false);
    assert.equal(setting(s, 'portState').read(st, 0), 'Empty');
    assert.equal(st.channels[0].batteryPercent, undefined);
  } finally {
    await s.close();
  }
});

test('charger: a transmitter coming or going is seen from the port\'s battery report alone', async () => {
  const s = await open('chg5', new FakeEswCharger({ bodies: [2] }));
  try {
    const asked = () => s.fake.log.filter((t) => t === 'gtxid').length;
    const before = asked();
    // an empty port's report carries nothing valid: nothing is asked, nothing docks
    s.fake.notify('levelbatt', '2,0,0,0,0,0000,0,0000');
    await wait(100);
    assert.equal(asked(), before);
    assert.equal(s.unit.status.channels[1].txOn, false);
    // valid reports from that port: it is asked once which transmitter it holds
    s.fake.dock(2, 'ESW-T4101', 'Lectern');
    s.fake.sendBattery(2);
    s.fake.sendBattery(2);
    await wait(400);
    assert.equal(asked(), before + 1);
    let st = s.unit.status;
    assert.equal(st.channels[1].txOn, true);
    assert.equal(st.channels[1].txId, 'B1C2D3E402');
    assert.equal(setting(s, 'channelName').read(st, 1), 'Lectern');
    assert.equal(st.channels[1].batteryPercent, 60);
    // a report with nothing valid from an occupied port: the transmitter was taken out
    s.fake.ports[2].tx = null;
    s.fake.notify('levelbatt', '3,0,0,0,0,0000,0,0000');
    await wait(100);
    st = s.unit.status;
    assert.equal(st.channels[2].txOn, false);
    assert.equal(st.channels[2].txId, '');
    assert.equal(setting(s, 'portState').read(st, 2), 'Empty');
    // a report for a port the chain does not have is not followed
    s.fake.notify('levelbatt', '6,1,50,1,99,0100,25,0000');
    await wait(100);
    assert.equal(asked(), before + 1);
  } finally {
    await s.close();
  }
});

test('charger: a transmitter that does not answer the charger yet is asked for again', async () => {
  const s = await open('chg4');
  try {
    s.fake.notAnswering = 3; // the ID is refused twice, then the model once
    s.fake.dock(2, 'ESW-T4101', 'Aisle');
    await wait(1500);
    const st = s.unit.status;
    assert.equal(st.channels[1].txOn, true);
    assert.equal(setting(s, 'txModel').read(st, 1), 'ESW-T4101');
    assert.equal(setting(s, 'channelName').read(st, 1), 'Aisle');
    assert.equal(s.fake.notAnswering, 0);
  } finally {
    await s.close();
  }
});

test('charger: the ports follow the chain of bodies', async () => {
  // an ESW-CHG5 with an ESW-CHG4 chained to it: six ports
  const long = await open('chg5', new FakeEswCharger({ bodies: [2, 1] }));
  try {
    const st = long.unit.status;
    assert.equal(long.identity.model, 'ESW-CHG4-CHG5');
    assert.equal(setting(long, 'chargerBodies').read(st), 'ESW-CHG5 + ESW-CHG4');
    assert.equal(setting(long, 'chargerPorts').read(st), '6');
    assert.equal(st.channels.length, 8);
    assert.deepEqual(st.channels.map((c) => c.body), ['ESW-CHG5', 'ESW-CHG5', 'ESW-CHG5', 'ESW-CHG5', 'ESW-CHG4', 'ESW-CHG4', '', '']);
    assert.deepEqual(st.channels.map((c) => c.fitted), [true, true, true, true, true, true, false, false]);
    assert.equal(st.channels[4].txOn, true);
    assert.deepEqual(long.unit.warnings, []);
  } finally {
    await long.close();
  }
  // a single ESW-CHG4: two ports, the rest are not there
  const short = await open('chg5', new FakeEswCharger({ bodies: [1] }));
  try {
    const st = short.unit.status;
    assert.deepEqual(st.channels.map((c) => c.fitted), [true, true, false, false, false, false, false, false]);
    assert.equal(setting(short, 'portState').read(st, 3), 'Not Fitted');
    assert.equal(extras(st).txSummary.channels[4], 'Not Fitted');
    assert.equal(short.fake.log.filter((t) => t === 'gtxid').length, 2);
    await assert.rejects(setting(short, 'channelName').write(short.unit, 'X', 3), /no transmitter is in this port/);
    assert.deepEqual(short.unit.warnings, []);
  } finally {
    await short.close();
  }
});

test('charger: a body chained or taken off while connected adds and removes ports', async () => {
  const s = await open('chg4');
  try {
    assert.equal(s.unit.ports, 2);
    s.fake.chain([1, 2]);
    await s.unit.readChain();
    let st = s.unit.status;
    assert.deepEqual(st.channels.map((c) => c.fitted), [true, true, true, true, true, true, false, false]);
    assert.equal(setting(s, 'chargerBodies').read(st), 'ESW-CHG4 + ESW-CHG5');
    assert.equal(setting(s, 'portState').read(st, 2), 'Occupied');
    assert.equal(setting(s, 'txModel').read(st, 2), 'ESW-T4101');
    assert.equal(setting(s, 'assignedChannel').read(st, 5), '6');
    assert.equal(family.bayView(st.channels[2]).occupied, true);
    // a transmitter put into a port that has just come is followed like any other
    s.fake.dock(4, 'ESW-T4107', 'Table 4');
    await wait(300);
    assert.equal(setting(s, 'channelName').read(s.unit.status, 3), 'Table 4');
    s.fake.chain([1]);
    await s.unit.readChain();
    st = s.unit.status;
    assert.deepEqual(st.channels.map((c) => c.fitted), [true, true, false, false, false, false, false, false]);
    assert.equal(st.channels[2].docked, false);
    assert.equal(setting(s, 'portState').read(st, 2), 'Not Fitted');
  } finally {
    await s.close();
  }
});

test('charger: a port as the card\'s row', async () => {
  const s = await open('chg4');
  try {
    let st = s.unit.status;
    assert.deepEqual(family.bayView(st.channels[0]), { fitted: true, occupied: true, charge: 50, timeToFull: '1:10', full: false, fault: false });
    assert.deepEqual(family.bayView(st.channels[1]), { fitted: true, occupied: false, charge: null, timeToFull: '', full: false, fault: false });
    assert.deepEqual(family.bayView(st.channels[2]), { fitted: false, occupied: false, charge: null, timeToFull: '', full: false, fault: false });
    Object.assign(s.fake.ports[0].tx, { level: 100, time: '0000' });
    s.fake.sendBattery(1);
    await wait(150);
    assert.deepEqual(family.bayView(s.unit.status.channels[0]), { fitted: true, occupied: true, charge: 100, timeToFull: '0:00', full: true, fault: false });
    Object.assign(s.fake.ports[0].tx, { level: 33, time: '9959', error: '00A1' });
    s.fake.sendBattery(1);
    await wait(150);
    assert.deepEqual(family.bayView(s.unit.status.channels[0]), { fitted: true, occupied: true, charge: 33, timeToFull: '', full: false, fault: true });
  } finally {
    await s.close();
  }
});

test('address settings are staged, sent together on Apply, and the unit restarts', async () => {
  for (const modelId of ['r4180', 'chg5']) {
    const s = await open(modelId);
    const read = (id) => setting(s, id).read(s.unit.status);
    const write = (id, v) => setting(s, id).write(s.unit, v);
    try {
      assert.equal(setting(s, 'applyNetwork').label, 'Apply Network Settings (Restarts The Unit)');
      assert.deepEqual([read('ipMode'), read('ipAddress'), read('subnetMask'), read('gateway'), read('networkPending'), read('applyNetwork')], ['Auto', '192.0.2.30', '255.255.255.0', '192.0.2.1', 'No Changes', false]);
      await assert.rejects(write('applyNetwork', true), /no network changes are staged/);
      await assert.rejects(write('ipAddress', '192.0.2.50'), /set IP Mode to Static first/);
      await write('ipMode', 'Static');
      await assert.rejects(write('ipAddress', '192.0.2.300'), /four numbers/);
      await assert.rejects(write('subnetMask', '255.0.255.0'), /ones followed by zeros/);
      await write('ipAddress', '192.0.2.50');
      await write('subnetMask', '255.255.0.0');
      await write('gateway', '192.0.2.254');
      assert.equal(read('networkPending'), 'IP Mode Static, IP Address 192.0.2.50, Subnet Mask 255.255.0.0, Gateway 192.0.2.254');
      assert.deepEqual([read('ipMode'), read('ipAddress')], ['Static', '192.0.2.50']);
      assert.ok(!s.fake.log.includes('sipnet') && !s.fake.log.includes('rreboot'), 'nothing is sent until Apply');
      let sent = '';
      const { sipnet } = s.fake.handlers;
      s.fake.handlers.sipnet = (p, ctx) => ((sent = ctx.raw), sipnet(p, ctx));
      const lost = new Promise((r) => s.unit.once('lost', r));
      await write('applyNetwork', true);
      assert.match((await lost).message, /remove it and add it again at 192\.0\.2\.50/);
      assert.equal(sent, '1,192.0.2.50,255.255.0.0,192.0.2.254,1');
      assert.deepEqual(s.fake.log.slice(-2), ['sipnet', 'rreboot'], 'one set, then the restart');
      await wait(50);
      assert.deepEqual([s.fake.net.mode, s.fake.net.address, s.fake.net.mask, s.fake.net.gateway, s.fake.restarts], [1, '192.0.2.50', '255.255.0.0', '192.0.2.254', 1]);
    } finally {
      await s.close();
    }
  }
});

test('a static unit goes back to an automatic address', async () => {
  const fake = new FakeEswReceiver({ model: 'ESW-R4180', dante: false });
  Object.assign(fake.net, { mode: 1, address: '192.0.2.50', mask: '255.255.0.0', gateway: '' });
  const s = await open('r4180', fake);
  try {
    assert.deepEqual([setting(s, 'ipMode').read(s.unit.status), setting(s, 'gateway').read(s.unit.status)], ['Static', '']);
    let sent = '';
    const { sipnet } = s.fake.handlers;
    s.fake.handlers.sipnet = (p, ctx) => ((sent = ctx.raw), sipnet(p, ctx));
    await setting(s, 'ipMode').write(s.unit, 'Auto');
    const lost = new Promise((r) => s.unit.once('lost', r));
    await setting(s, 'applyNetwork').write(s.unit, true);
    assert.match((await lost).message, /add it again at the address its network gives it/);
    assert.equal(sent, '0,,,,1');
    await wait(50);
    assert.deepEqual([s.fake.net.mode, s.fake.net.address, s.fake.net.gateway], [0, '192.0.2.30', '192.0.2.1']);
  } finally {
    await s.close();
  }
});

test('a unit that stops answering is reported lost; a wrong model is refused', async () => {
  for (const modelId of ['r4180dan', 'chg5']) {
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
  const rx = await new FakeEswReceiver({ model: 'ESW-R4180', dante: false }).start();
  await assert.rejects(family.createUnit({ host: '127.0.0.1', modelId: 'r4180dan', sim: rx }).open(), /is a ESW-R4180, not a ESW-R4180DAN/);
  await assert.rejects(family.createUnit({ host: '127.0.0.1', modelId: 'chg4', sim: rx }).open(), /is a ESW-R4180, not a ESW-CHG4/);
  await rx.stop();
  const chg = await new FakeEswCharger().start();
  await assert.rejects(family.createUnit({ host: '127.0.0.1', modelId: 'r4180', sim: chg }).open(), /is a ESW-CHG4-CHG5, not a ESW-R4180/);
  await chg.stop();
});
