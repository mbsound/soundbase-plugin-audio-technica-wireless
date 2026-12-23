import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { family } from '../driver/uhf/family.js';
import { fitFrequency, BANDS, MODELS } from '../driver/uhf/unit.js';
import { FakeUhf } from '../driver/fake/fake-uhf.js';
import { splitParams } from '../driver/common/wire.js';
import { X } from '../driver/common/ids.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function open(modelId = 'r5220') {
  const sim = await family.simulate(modelId);
  const unit = family.createUnit({ host: '127.0.0.1', modelId, sim });
  const identity = await unit.open();
  return { sim, unit, identity, fake: sim.fake, settings: family.buildSettings(unit), close: async () => (await unit.close(), await sim.stop()) };
}
const setting = (s, id) => s.settings.find((x) => x.id === id);
const extras = (s) => {
  const out = {};
  family.reportExtras((k, v) => (out[k] = v), s.unit.status);
  return out;
};

test('opens and reads each receiver', async () => {
  const s = await open('r5220');
  try {
    assert.deepEqual(s.identity, { model: 'ATW-R5220', firmware: '1.2.0' });
    const st = s.unit.status;
    assert.equal(st.channels.length, 4);
    assert.equal(st.device.band, 'DF1');
    assert.equal(setting(s, 'band').read(st), 'DF1 (470.125–607.875 MHz, 657.100–662.900 MHz)');
    assert.equal(setting(s, 'channelName').read(st, 0), 'CH 1');
    assert.equal(setting(s, 'frequency').read(st, 0), 471.125);
    assert.equal(setting(s, 'squelch').read(st, 0), '-82 dBm');
    assert.equal(setting(s, 'outputLevel').read(st, 0), -30);
    assert.equal(setting(s, 'panelLock').read(st), 'Unlocked');
    assert.equal(setting(s, 'levelNotification').read(st), 'On');
    assert.equal(setting(s, 'macAddress').read(st), '00:00:5E:00:53:30');
    assert.equal(setting(s, 'danteInstalled').read(st), 'Installed');
    assert.equal(setting(s, 'encryption'), undefined);
    assert.equal(setting(s, 'dspVersion'), undefined);
    assert.equal(s.unit.warnings.length, 0);
    assert.ok(s.fake.log.includes('gdant'));
  } finally {
    await s.close();
  }
  const d = await open('dr3120');
  try {
    const st = d.unit.status;
    assert.equal(st.channels.length, 4);
    assert.equal(st.device.band, 'HH1');
    assert.equal(setting(d, 'outputLevel').read(st, 1), 4);
    assert.equal(setting(d, 'channelRfMode').read(st, 0), 'Normal');
    assert.equal(setting(d, 'encryption').read(st, 0), 'Off');
    assert.equal(setting(d, 'outputType').read(st, 0), 'Mic');
    assert.equal(setting(d, 'dspVersion').read(st), '1.0.3');
    for (const id of ['squelch', 'backupFrequencyOn', 'userAccess']) assert.equal(setting(d, id), undefined, id);
    assert.deepEqual(setting(d, 'group').value.options.slice(0, 2), ['BA', 'BB']);
  } finally {
    await d.close();
  }
  const r = await open('r3210n');
  try {
    assert.deepEqual(r.identity, { model: 'ATW-R3210N', firmware: '1.2.0' });
    assert.equal(r.unit.status.channels.length, 2);
    assert.ok(!r.fake.log.includes('gdant'));
    assert.equal(setting(r, 'danteInstalled'), undefined);
  } finally {
    await r.close();
  }
});

test('meters and transmitter status arrive as notifications', async () => {
  const s = await open();
  try {
    let n = 0;
    s.unit.on('meters', () => (n += 1));
    await wait(700);
    assert.ok(n >= 2, `meter reports: ${n}`);
    const [a, b] = s.unit.status.channels;
    assert.equal(a.txOn, true);
    assert.ok(a.bars.rfA >= 1 && a.bars.rfA <= 13);
    assert.ok(a.bars.af >= 0 && a.bars.af <= 16);
    assert.equal(a.bars.battery, 3);
    assert.equal(b.txOn, false);
    assert.equal(b.bars.rfA, 0);
    assert.equal(b.bars.battery, null);
    const st = s.unit.status;
    assert.equal(setting(s, 'txGainText').read(st, 0), '+6 dB');
    assert.equal(setting(s, 'txRfPower').read(st, 0), '10 mW');
    assert.equal(setting(s, 'txHpf').read(st, 0), 'On');
    assert.equal(setting(s, 'txLink').read(st, 1), 'Not Linked');
    const x = extras(s);
    assert.equal(x[X('batteryText')].channels[1], '3 of 4');
    assert.deepEqual(x[X('batteryGauge')].channels, { 1: 75, 2: null, 3: null, 4: null });
    assert.equal(x[X('band')], 'DF1');
    assert.equal(setting(s, 'band').key, X('bandRange'));
    assert.equal(X('batteryBar') in x, false);
    assert.equal(x[X('txSummary')].channels[1], '10 mW · +6 dB');
    assert.equal(x[X('txSummary')].channels[2], 'No Transmitter');
    assert.equal(x[X('antenna')].channels[1], 'A');
    assert.equal(x[X('rfBar')].channels[1], a.bars.rfA);
    assert.equal(x[X('hpfLamp')].channels[1], 1);
  } finally {
    await s.close();
  }
});

test('the audio meter follows the AF meter source, and a muted output shows none', async () => {
  const s = await open();
  try {
    s.fake.timers.forEach(clearInterval);
    const line = (tx, rx, mute) => {
      const f = s.fake.levelBlock(1).split(',');
      f[1] = tx;
      f[2] = rx;
      f[15] = mute;
      return `2,${f.join(',')},${s.fake.levelBlock(2)}`;
    };
    s.fake.notify('arlv', line(12, 5, 0));
    await wait(100);
    assert.equal(s.unit.status.channels[0].bars.af, 5);
    await setting(s, 'channelAfMeter').write(s.unit, 'Transmitter', 1);
    assert.equal(s.fake.ch[0].afMeter, 1);
    assert.equal(s.unit.status.channels[0].bars.af, 12);
    s.fake.notify('arlv', line(12, 5, 1));
    await wait(100);
    assert.equal(s.unit.status.channels[0].bars.af, 0);
    assert.equal(setting(s, 'muted').read(s.unit.status, 0), 'Muted');
    // a line that is too short for its channel count is left alone
    s.fake.notify('arlv', `2,${s.fake.levelBlock(1)}`);
    await wait(50);
    assert.equal(s.unit.status.channels[0].muted, true);
  } finally {
    await s.close();
  }
});

test('writes go out in the receiver\'s own numbers', async () => {
  const s = await open();
  try {
    assert.equal(fitFrequency(BANDS['ATW-R5220'].DF1, 600.0125), 600.025);
    assert.equal(fitFrequency(BANDS['ATW-R5220'].DF1, 630), 607.875);
    assert.equal(fitFrequency(BANDS['ATW-R5220'].DF1, 100), 470.125);
    await setting(s, 'frequency').write(s.unit, 600.0125, 1);
    assert.equal(s.fake.ch[0].hz, 600025000);
    assert.equal(setting(s, 'frequency').read(s.unit.status, 0), 600.025);
    await setting(s, 'frequency').write(s.unit, 900, 2);
    assert.equal(s.fake.ch[1].hz, 662900000);
    await setting(s, 'channelName').write(s.unit, 'Lead', 1);
    assert.equal(s.fake.ch[0].name, 'Lead');
    assert.equal(s.fake.ch[0].squelch, 8, 'the rest of the block is sent back unchanged');
    await setting(s, 'squelch').write(s.unit, '-90 dBm', 1);
    assert.equal(s.fake.ch[0].squelch, 4);
    await setting(s, 'squelch').write(s.unit, 'Off', 2);
    assert.equal(s.fake.ch[1].squelch, 0);
    await setting(s, 'backupFrequencyOn').write(s.unit, 'On', 1);
    assert.equal(s.fake.ch[0].backupOn, 1);
    assert.equal(s.fake.ch[0].name, 'Lead');
    await setting(s, 'outputLevel').write(s.unit, -20, 2);
    assert.equal(s.fake.ch[1].outputLevel, 20);
    await setting(s, 'panelLock').write(s.unit, 'Locked');
    await setting(s, 'displayBrightness').write(s.unit, 'Low');
    assert.deepEqual(s.fake.common, { antennaPower: 1, brightness: 0, lock: 1, access: 0 });
    await setting(s, 'group').write(s.unit, '03', 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel], [3, 1]);
    await setting(s, 'groupChannel').write(s.unit, 5, 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel], [3, 5]);
    assert.equal(setting(s, 'frequency').read(s.unit.status, 0), s.fake.ch[0].hz / 1e6);
    assert.equal(setting(s, 'group').read(s.unit.status, 0), '03');
    assert.equal(setting(s, 'groupChannel').read(s.unit.status, 0), '5');
    await setting(s, 'identify').write(s.unit, true);
    assert.equal(s.fake.identifying, true);
    await setting(s, 'identify').write(s.unit, false);
    assert.equal(s.fake.identifying, false);
    await setting(s, 'remoteMute').write(s.unit, 'On', 2);
    assert.equal(s.fake.ch[1].remoteMute, 1);
  } finally {
    await s.close();
  }
  const d = await open('dr3120');
  try {
    await setting(d, 'mixOut').write(d.unit, 'On');
    assert.equal(d.fake.mixOut, 1);
    await setting(d, 'outputType').write(d.unit, 'Line', 2);
    assert.equal(d.fake.ch[1].outputType, 1);
    assert.equal(d.fake.mixOut, 1);
    await setting(d, 'outputLevel').write(d.unit, 20, 1);
    assert.equal(d.fake.ch[0].outputLevel, 32);
    await setting(d, 'channelRfMode').write(d.unit, 'HD', 1);
    await setting(d, 'encryption').write(d.unit, 'On', 1);
    assert.deepEqual([d.fake.ch[0].rfMode, d.fake.ch[0].aes], [1, 1]);
    await setting(d, 'frequency').write(d.unit, 807.06, 1);
    assert.equal(d.fake.ch[0].hz, 807000000, '125 kHz steps in this band');
  } finally {
    await d.close();
  }
  // a receiver without Dante takes the mute once
  const r = await open('r3210n');
  try {
    await setting(r, 'remoteMute').write(r.unit, 'On', 1);
    assert.equal(r.fake.ch[0].remoteMute, 1);
  } finally {
    await r.close();
  }
});

test('notification switches rewrite the network block and nothing else in it', async () => {
  const s = await open();
  try {
    const before = { ...s.fake.net };
    await setting(s, 'levelNotification').write(s.unit, 'Off');
    assert.deepEqual(s.fake.net, { ...before, levelNotification: 0 });
    assert.equal(setting(s, 'levelNotification').read(s.unit.status), 'Off');
    await setting(s, 'notification').write(s.unit, 'Off');
    assert.deepEqual(s.fake.net, { ...before, notification: 0, levelNotification: 0 });
    await assert.rejects(setting(s, 'levelNotification').write(s.unit, 'On'), /Notification on first/);
    await setting(s, 'notification').write(s.unit, 'On');
    await setting(s, 'levelNotification').write(s.unit, 'On');
    assert.deepEqual(s.fake.net, before);
  } finally {
    await s.close();
  }
  // a receiver whose level notification is off is opened with a warning
  const sim = await family.simulate('r5220');
  sim.fake.net.levelNotification = 0;
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r5220', sim });
  await unit.open();
  assert.match(unit.warnings.join(' '), /Level Notification is off/);
  await unit.close();
  await sim.stop();
});

test('changes made at the receiver, and transmitters coming and going, show up', async () => {
  const s = await open();
  try {
    s.fake.tuneAtPanel(2, 480.5);
    s.fake.renameAtPanel(2, 'GTR');
    s.fake.setTransmitter(2, { battery: 0, power: 3, gain: 0, mute: 1 });
    s.fake.setTransmitter(1, null);
    s.fake.common.lock = 1;
    s.fake.tell('prcm', s.fake.prcm());
    await wait(300);
    const st = s.unit.status;
    assert.equal(setting(s, 'frequency').read(st, 1), 480.5);
    assert.equal(setting(s, 'channelName').read(st, 1), 'GTR');
    assert.equal(setting(s, 'panelLock').read(st), 'Locked');
    assert.equal(st.channels[1].txOn, true);
    assert.equal(st.channels[0].txOn, false);
    assert.equal(setting(s, 'txBattery').read(st, 1), 'Low');
    assert.equal(setting(s, 'txRfPower').read(st, 1), '50 mW');
    assert.equal(setting(s, 'txGainText').read(st, 1), '-10 dB');
    assert.equal(setting(s, 'txMuted').read(st, 1), 'Muted');
    assert.equal(extras(s)[X('muteLamp')].channels[2], 1);
    // a restart: everything is read again
    s.fake.ch[0].name = 'AFTER';
    s.fake.restart();
    await wait(400);
    assert.equal(setting(s, 'channelName').read(s.unit.status, 0), 'AFTER');
  } finally {
    await s.close();
  }
});

test('refused writes are reported, and a mute that goes unanswered does not drop the unit', async () => {
  const s = await open();
  try {
    await setting(s, 'group').write(s.unit, '02', 1);
    await assert.rejects(setting(s, 'groupChannel').write(s.unit, 20, 1), /group 02 has no channel 20/);
    await assert.rejects(setting(s, 'groupChannel').write(s.unit, 61, 1), /from 1 to 60/);
    assert.equal(s.fake.ch[0].channel, 1);
    await assert.rejects(setting(s, 'groupChannel').write(s.unit, 3, 2), /group first/);
    await assert.rejects(setting(s, 'channelName').write(s.unit, 'far too long'), /up to 8/);
    await assert.rejects(setting(s, 'channelName').write(s.unit, 'a,b', 1), /up to 8/);
    await assert.rejects(setting(s, 'squelch').write(s.unit, '-95 dBm', 1), /must be one of/);
    s.fake.common.lock = 0;
    s.fake.handlers.sprcm = () => ({ nak: 90 });
    await assert.rejects(setting(s, 'panelLock').write(s.unit, 'Locked'), /busy/);
    assert.equal(setting(s, 'panelLock').read(s.unit.status), 'Unlocked');
    // the stand-in itself refuses what is not in the receiver's format
    const reply = await new Promise((resolve) => {
      const sock = net.connect(s.fake.port, '127.0.0.1', () => sock.write('gprcm O 0000 00 NC\r'));
      sock.on('data', (d) => (sock.destroy(), resolve(d.toString())));
    });
    assert.equal(reply, 'gprcm 0000 00 NC NAK 01\r');
    s.unit.link.timeoutMs = 150;
    s.fake.silent = true;
    await assert.rejects(setting(s, 'remoteMute').write(s.unit, 'On', 1), /did not confirm/);
    s.fake.silent = false;
    assert.equal(s.unit.closed, false);
    await s.unit.ping();
  } finally {
    await s.close();
  }
});

test('a unit that stops answering is reported lost; a wrong model is refused', async () => {
  const s = await open();
  try {
    s.unit.link.timeoutMs = 150;
    const lost = new Promise((r) => s.unit.once('lost', r));
    s.fake.silent = true;
    await assert.rejects(s.unit.ping());
    await lost;
  } finally {
    await s.close();
  }
  const sim = await family.simulate('r5220');
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 'dr3120', sim });
  await assert.rejects(unit.open(), /is a ATW-R5220, not a ATW-DR3120/);
  await sim.stop();
});

test('a group and channel tune to the frequency the group holds, and a frequency in a group selects its place', async () => {
  const s = await open('r3210n');
  try {
    const ids = s.settings.filter((x) => x.scope === 'channel' && x.group === 'rf').map((x) => x.id);
    assert.deepEqual(ids.slice(0, 3), ['group', 'groupChannel', 'frequency'], 'group and channel share the first row');
    const read = (id) => setting(s, id).read(s.unit.status, 0);
    assert.equal(setting(s, 'band').read(s.unit.status), 'DE2 (470.125–529.975 MHz)');
    assert.deepEqual(setting(s, 'groupChannel').value, { type: 'enum', options: Array.from({ length: 32 }, (_, i) => String(i + 1)) });
    // tuned by frequency: no place in a group
    assert.deepEqual([read('group'), read('groupChannel')], ['', '']);
    assert.deepEqual(s.fake.log.filter((t) => t === 'gprgr').length, 12, 'every group is read from the receiver');

    await setting(s, 'group').write(s.unit, '03', 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel, s.fake.ch[0].hz], [3, 1, 490150000]);
    assert.deepEqual([read('group'), read('groupChannel'), read('frequency')], ['03', '1', 490.15]);
    // the card's cell names the place, and is empty on the backup channel and off the group plan
    assert.deepEqual(extras(s)[X('groupChannelCell')].channels, { 1: '03 / 01', 2: '' });
    s.fake.tuneAtPanel(1, 471.125);
    await wait(100);
    assert.equal(extras(s)[X('groupChannelCell')].channels[1], '');
    await setting(s, 'group').write(s.unit, '03', 1);
    await setting(s, 'groupChannel').write(s.unit, '5', 1);
    assert.deepEqual([read('groupChannel'), read('frequency')], ['5', 492.4]);
    assert.equal(s.fake.ch[0].hz, 492400000);
    // the same channel number in another group; the first one where the group is shorter
    await setting(s, 'groupChannel').write(s.unit, '12', 1);
    await setting(s, 'group').write(s.unit, '09', 1);
    assert.deepEqual([read('group'), read('groupChannel')], ['09', '12']);
    await setting(s, 'groupChannel').write(s.unit, '30', 1);
    await setting(s, 'group').write(s.unit, '01', 1);
    assert.deepEqual([read('group'), read('groupChannel'), read('frequency')], ['01', '1', 470.15]);
    await assert.rejects(setting(s, 'groupChannel').write(s.unit, '20', 1), /group 01 has no channel 20/);
    await assert.rejects(setting(s, 'groupChannel').write(s.unit, '33', 1), /from 1 to 32/);
    assert.equal(s.fake.ch[0].channel, 1);

    // a frequency a group holds is tuned as that place: the group in use first, else the first that has it
    await setting(s, 'frequency').write(s.unit, 479.75, 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel, read('group'), read('groupChannel')], [1, 12, '01', '12']);
    await setting(s, 'frequency').write(s.unit, 500.4, 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel, s.fake.ch[0].hz], [4, 2, 500400000]);
    assert.deepEqual([read('group'), read('groupChannel'), read('frequency')], ['04', '2', 500.4]);
    // one that no group holds is tuned by frequency, and the place reads empty
    await setting(s, 'frequency').write(s.unit, 470.125, 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel, s.fake.ch[0].hz], ['', '', 470125000]);
    assert.deepEqual([read('group'), read('groupChannel'), read('frequency')], ['', '', 470.125]);
    await assert.rejects(setting(s, 'groupChannel').write(s.unit, '2', 1), /group first/);

    // the groups kept on the receiver: U1 is read from it, U2 is empty until it is filled there
    await setting(s, 'group').write(s.unit, 'U1', 1);
    assert.deepEqual([read('group'), read('groupChannel'), read('frequency')], ['U1', '1', s.fake.groups[10][0] / 1000]);
    await assert.rejects(setting(s, 'group').write(s.unit, 'U2', 1), /group U2 is empty/);
    s.fake.fillGroupAtPanel(12, [null, 471000, 472000]);
    await wait(100);
    await setting(s, 'group').write(s.unit, 'U2', 1);
    assert.deepEqual([read('group'), read('groupChannel'), read('frequency')], ['U2', '2', 471]);
    await assert.rejects(setting(s, 'groupChannel').write(s.unit, '1', 1), /group U2 has no channel 1/);
    s.fake.tuneAtPanel(1, 480.5);
    await wait(100);
    assert.deepEqual([read('group'), read('groupChannel'), read('frequency')], ['', '', 480.5]);

    // the stand-in refuses a place its group does not have
    const reply = await new Promise((resolve) => {
      const sock = net.connect(s.fake.port, '127.0.0.1', () => sock.write('sprrx S 0000 00 NC 1,,1,20 \r'));
      sock.on('data', (d) => (sock.destroy(), resolve(d.toString())));
    });
    assert.equal(reply, 'sprrx 0000 00 NC NAK 04\r');
  } finally {
    await s.close();
  }
  // every group of this model is kept on the receiver and read from it
  const r = await open('r5220');
  try {
    assert.equal(r.fake.log.filter((t) => t === 'gprgr').length, 10);
    assert.equal(setting(r, 'groupChannel').value.options.length, 60);
    await setting(r, 'group').write(r.unit, '02', 2);
    assert.equal(setting(r, 'frequency').read(r.unit.status, 1), r.fake.groups[1][0] / 1000);
    await setting(r, 'frequency').write(r.unit, r.fake.groups[4][2] / 1000, 2);
    assert.deepEqual([r.fake.ch[1].group, r.fake.ch[1].channel], [5, 3]);
    await assert.rejects(setting(r, 'group').write(r.unit, '10', 2), /group 10 is empty/);
  } finally {
    await r.close();
  }
  // preset groups with an empty place in the middle keep their channel numbers
  const g = BANDS['ATW-R3210N'].FG1.groups.indexOf('09');
  const sim = await new (await import('../driver/fake/fake-uhf.js')).FakeUhf({ model: 'ATW-R3210N', band: 'FG1' }).start();
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r3210n', sim });
  try {
    await unit.open();
    const settings = family.buildSettings(unit);
    await settings.find((x) => x.id === 'group').write(unit, '09', 1);
    assert.deepEqual([sim.ch[0].group, sim.ch[0].channel, sim.ch[0].hz], [g + 1, 2, 650275000]);
    await assert.rejects(settings.find((x) => x.id === 'groupChannel').write(unit, '1', 1), /group 09 has no channel 1/);
  } finally {
    await unit.close();
    await sim.stop();
  }
});

test('the output mute is reported once a level line has said it', async () => {
  const sim = await family.simulate('r5220');
  sim.fake.timers.forEach(clearInterval);
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r5220', sim });
  try {
    await unit.open();
    const muted = family.buildSettings(unit).find((x) => x.id === 'muted');
    assert.equal(muted.label, 'Output Mute');
    assert.deepEqual(muted.visibleWhen, { property: 'muted', in: ['Muted', 'Unmuted'] });
    assert.equal(muted.read(unit.status, 0), '', 'not known before the first level line');
    let reports = 0;
    unit.on('status', () => (reports += 1));
    sim.fake.sendLevels();
    await wait(100);
    assert.equal(reports, 1, 'the first level line is a change of status, not only of meters');
    assert.equal(muted.read(unit.status, 0), 'Unmuted');
    sim.fake.sendLevels(1);
    await wait(100);
    assert.equal(reports, 1, 'meters alone are not');
    sim.fake.ch[0].remoteMute = 1;
    sim.fake.sendLevels(2);
    await wait(100);
    assert.equal(reports, 2);
    assert.equal(muted.read(unit.status, 0), 'Muted');
  } finally {
    await unit.close();
    await sim.stop();
  }
});

test('address settings are staged, sent together on Apply, and the receiver restarts', async () => {
  const sim = await family.simulate('r5220');
  const fake = sim.fake;
  const connect = async () => {
    const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r5220', sim });
    unit.link.timeoutMs = 300;
    await unit.open();
    const settings = family.buildSettings(unit);
    const at = (id) => settings.find((x) => x.id === id);
    return { unit, at, read: (id) => at(id).read(unit.status), write: (id, v) => at(id).write(unit, v) };
  };
  try {
    let s = await connect();
    const before = { ...fake.net };
    assert.equal(s.at('applyNetwork').label, 'Apply Network Settings (Restarts The Unit)');
    assert.deepEqual(s.at('ipMode').value, { type: 'enum', options: ['Auto', 'Static'] });
    assert.deepEqual([s.read('ipMode'), s.read('ipAddress'), s.read('networkPending'), s.read('applyNetwork')], ['Auto', '192.0.2.30', 'No Changes', false]);
    await assert.rejects(s.write('applyNetwork', true), /no network changes are staged/);
    await assert.rejects(s.write('ipAddress', '192.0.2.50'), /Static first/);
    await assert.rejects(s.write('ipMode', 'DHCP'), /must be one of/);

    await s.write('ipMode', 'Static');
    for (const v of ['192.0.2', '192.0.2.256', 'unit', '224.0.0.5', '0.0.0.0', 5]) await assert.rejects(s.write('ipAddress', v), /IP address is four numbers/, String(v));
    for (const v of ['255.0.255.0', '0.0.0.0', '255.255.255.1', '']) await assert.rejects(s.write('subnetMask', v), /subnet mask is four numbers/, v);
    await assert.rejects(s.write('gateway', '192.0.2.one'), /gateway is four numbers/);
    await s.write('ipAddress', ' 192.0.2.50 ');
    await s.write('subnetMask', '255.255.0.0');
    await s.write('gateway', '192.0.2.254');
    // staged values show on their own rows; nothing has gone to the receiver
    assert.deepEqual([s.read('ipMode'), s.read('ipAddress'), s.read('subnetMask'), s.read('gateway')], ['Static', '192.0.2.50', '255.255.0.0', '192.0.2.254']);
    assert.equal(s.read('networkPending'), 'IP Mode Static, IP Address 192.0.2.50, Subnet Mask 255.255.0.0, Gateway 192.0.2.254');
    assert.ok(!fake.log.includes('snetw') && !fake.log.includes('rrbot'));
    assert.deepEqual(fake.net, before);
    // a value put back to what the receiver has is no longer staged; Apply off drops the rest
    await s.write('gateway', '192.0.2.1');
    assert.equal(s.read('networkPending'), 'IP Mode Static, IP Address 192.0.2.50, Subnet Mask 255.255.0.0');
    await s.write('applyNetwork', false);
    assert.deepEqual([s.read('ipMode'), s.read('ipAddress'), s.read('networkPending')], ['Auto', '192.0.2.30', 'No Changes']);
    assert.ok(!fake.log.includes('snetw'));

    await s.write('ipMode', 'Static');
    await s.write('ipAddress', '192.0.2.50');
    await s.write('subnetMask', '255.255.0.0');
    let lost = new Promise((r) => s.unit.once('lost', r));
    await s.write('applyNetwork', true);
    assert.match((await lost).message, /add it again at 192\.0\.2\.50/);
    assert.equal(s.unit.closed, true);
    assert.deepEqual(fake.log.slice(-2), ['snetw', 'rrbot'], 'one network block, then the restart');
    assert.equal(fake.log.filter((t) => t === 'snetw').length, 1);
    assert.deepEqual(fake.net, { ...before, mode: 1, address: '192.0.2.50', mask: '255.255.0.0' }, 'nothing else in the block changed');
    await wait(80);
    assert.equal(fake.restarts, 1);
    assert.deepEqual([fake.active.mode, fake.active.address, fake.active.mask], [1, '192.0.2.50', '255.255.0.0']);

    // back to an address from the network; what the receiver had is sent along unchanged
    s = await connect();
    assert.deepEqual([s.read('ipMode'), s.read('ipAddress'), s.read('subnetMask'), s.read('networkPending')], ['Static', '192.0.2.50', '255.255.0.0', 'No Changes']);
    await s.write('gateway', '192.0.2.9');
    await s.write('ipMode', 'Auto');
    assert.equal(s.read('networkPending'), 'IP Mode Auto', 'an address is not staged without a static mode');
    lost = new Promise((r) => s.unit.once('lost', r));
    await s.write('applyNetwork', true);
    assert.match((await lost).message, /add it again at the address its network gives it/);
    assert.deepEqual(fake.net, { ...before, mode: 0, address: '192.0.2.50', mask: '255.255.0.0' });
    await wait(80);
    assert.equal(fake.restarts, 2);

    // a change that leaves the address alone: the receiver comes back where it was
    s = await connect();
    await s.write('ipMode', 'Static');
    lost = new Promise((r) => s.unit.once('lost', r));
    await s.write('applyNetwork', true);
    assert.match((await lost).message, /restarting to take its network settings into use/);
    await wait(80);

    // a receiver that restarts without answering has still restarted; one that refuses has not
    s = await connect();
    await s.write('subnetMask', '255.255.255.0');
    fake.handlers.rrbot = () => {
      fake.restart();
      return undefined;
    };
    const quiet = fake.onLine.bind(fake);
    fake.onLine = (socket, text) => (text.startsWith('rrbot') ? void fake.handlers.rrbot() : quiet(socket, text));
    lost = new Promise((r) => s.unit.once('lost', r));
    await s.write('applyNetwork', true);
    await lost;
    assert.equal(fake.net.mask, '255.255.255.0');
    fake.onLine = quiet;
    s = await connect();
    await s.write('gateway', '192.0.2.7');
    fake.handlers.rrbot = () => ({ nak: 4 });
    await assert.rejects(s.write('applyNetwork', true), /stored, but the receiver refused to restart/);
    assert.equal(s.unit.closed, false);
    assert.equal(fake.net.gateway, '192.0.2.7');
    assert.equal(s.read('networkPending'), 'No Changes');
    assert.equal(s.read('gateway'), '192.0.2.7', 'the rows show the block the receiver now holds');
    // the stand-in refuses a block whose mask is not one
    const reply = await new Promise((resolve) => {
      const block = ['1', '192.0.2.50', '255.0.255.0', '192.0.2.1', '1', '1', '1', fake.notifyHost, fake.notifyPort, '0', '192.0.2.1', '123', '00:00', '0', '03290100', '10250100', '0'].join(',');
      const sock = net.connect(fake.port, '127.0.0.1', () => sock.write(`snetw S 0000 00 NC ${block} \r`));
      sock.on('data', (d) => (sock.destroy(), resolve(d.toString())));
    });
    assert.equal(reply, 'snetw 0000 00 NC NAK 04\r');
    await s.unit.close();
  } finally {
    await sim.stop();
  }
});

test('each backup frequency is a channel of its own after the receiver channels', async () => {
  const s = await open('r5220');
  try {
    const read = (id, i) => setting(s, id).read(s.unit.status, i);
    assert.equal(s.unit.channelCount, 4);
    assert.deepEqual([0, 1, 2, 3].map((i) => read('channelRole', i)), ['Receiver', 'Receiver', 'Backup', 'Backup']);
    assert.deepEqual([read('channelName', 2), read('channelName', 3)], ['BACKUP 1', 'BACKUP 2']);
    // no backup set: frequency 0 as a channel whose frequency is not known, no place, switch off
    assert.deepEqual([read('frequency', 2), read('group', 2), read('groupChannel', 2), read('backupFrequencyOn', 2)], [0, '', '', 'Off']);
    assert.equal(read('backupFor', 3), 'Channel 2');
    const st = s.unit.status.channels[2];
    assert.deepEqual([st.txOn, st.tx, st.bars], [false, null, { rfA: null, rfB: null, af: null, battery: null }]);
    let x = extras(s);
    assert.deepEqual(x[X('backupForCell')].channels, { 1: '', 2: '', 3: 'For CH 1', 4: 'For CH 2' });
    assert.deepEqual(x[X('backupStateCell')].channels, { 1: '', 2: '', 3: 'Off', 4: 'Off' });
    assert.deepEqual([x[X('txSummary')].channels[3], x[X('txPowerText')].channels[3], x[X('rfBarA')].channels[3]], ['', '', null]);

    // a frequency that no group holds: the frequency alone, snapped to the band, the switch untouched
    const free = 600.0125;
    assert.equal(s.unit.placeOf(fitFrequency(s.unit.band, free)), null);
    await setting(s, 'frequency').write(s.unit, free, 3);
    assert.deepEqual([s.fake.ch[0].backupOn, s.fake.ch[0].backupHz, s.fake.ch[0].backupGroup, s.fake.ch[0].backupChannel], [0, 600025000, '', '']);
    assert.equal(s.fake.ch[0].hz, 471125000, "the channel's own frequency is not touched");
    assert.deepEqual([read('frequency', 2), read('backupFrequency', 0), read('group', 2)], [600.025, 600.025, '']);
    await setting(s, 'frequency').write(s.unit, 900, 4);
    assert.equal(s.fake.ch[1].backupHz, 662900000);

    // the switch on the backup channel is the receiver channel's
    await setting(s, 'backupFrequencyOn').write(s.unit, 'On', 3);
    assert.deepEqual([s.fake.ch[0].backupOn, s.fake.ch[0].backupHz], [1, 600025000]);
    assert.deepEqual([read('backupFrequencyOn', 0), read('backupFrequencyOn', 2)], ['On', 'On']);
    assert.equal(extras(s)[X('backupStateCell')].channels[3], 'On');

    // a place in a group goes out with the frequency the group holds there
    await setting(s, 'group').write(s.unit, '02', 3);
    const hz = s.fake.tableHz(2, 1);
    assert.deepEqual([s.fake.ch[0].backupHz, s.fake.ch[0].backupGroup, s.fake.ch[0].backupChannel], [hz, 2, 1]);
    await setting(s, 'groupChannel').write(s.unit, '3', 3);
    assert.deepEqual([s.fake.ch[0].backupHz, s.fake.ch[0].backupChannel], [s.fake.tableHz(2, 3), 3]);
    assert.deepEqual([read('group', 2), read('groupChannel', 2), read('frequency', 2)], ['02', '3', s.fake.tableHz(2, 3) / 1e6]);
    // and a frequency that a group holds is sent as that place
    await setting(s, 'frequency').write(s.unit, s.fake.tableHz(2, 4) / 1e6, 3);
    assert.deepEqual([s.fake.ch[0].backupHz, s.fake.ch[0].backupGroup, s.fake.ch[0].backupChannel], [s.fake.tableHz(2, 4), 2, 4]);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel], ['', ''], "the channel's own place is not touched");
    assert.equal(extras(s)[X('groupChannelCell')].channels[3], '', 'the group cell is for receiver channels');

    // set at the receiver: a frequency, then a place whose frequency the block leaves out
    s.fake.setBackupAtPanel(2, 480.5);
    await wait(100);
    assert.deepEqual([read('frequency', 3), read('group', 3)], [480.5, '']);
    s.fake.setBackupAtPanel(2, { group: 1, channel: 2 });
    await wait(100);
    assert.deepEqual([read('frequency', 3), read('group', 3), read('groupChannel', 3)], [s.fake.tableHz(1, 2) / 1e6, '01', '2']);

    // what does not belong to a backup channel is refused there, with nothing sent
    const sent = s.fake.log.length;
    await assert.rejects(setting(s, 'channelName').write(s.unit, 'Spare', 3), /name is fixed/);
    await assert.rejects(setting(s, 'squelch').write(s.unit, 'Off', 3), /backup frequency of channel 1/);
    await assert.rejects(setting(s, 'outputLevel').write(s.unit, -20, 4), /backup frequency of channel 2/);
    await assert.rejects(setting(s, 'frequency').write(s.unit, 0, 3), /number in MHz/);
    assert.equal(s.fake.log.length, sent);
  } finally {
    await s.close();
  }
});

test('receiver settings are offered on receiver channels only, backup settings on backup channels only', async () => {
  const s = await open('r5220');
  try {
    const channel = s.settings.filter((x) => x.scope === 'channel');
    const both = ['channelName', 'channelRole', 'group', 'groupChannel', 'frequency', 'backupFrequencyOn'];
    for (const id of both) assert.equal(setting(s, id).visibleWhen, undefined, id);
    assert.deepEqual(setting(s, 'backupFor').visibleWhen, { property: 'channelRole', in: ['Backup'] });
    assert.deepEqual(setting(s, 'muted').visibleWhen, { property: 'muted', in: ['Muted', 'Unmuted'] });
    assert.equal(setting(s, 'muted').read(s.unit.status, 2), '', 'never one of its values on a backup channel');
    // what a transmitter reports is offered only while one is linked, which a backup channel never is
    const linked = ['txGainText', 'txRfPower', 'txHpf', 'txLock', 'txMuted', 'txBattery'];
    for (const id of linked) assert.deepEqual(setting(s, id).visibleWhen, { property: 'txLink', in: ['Linked'] }, id);
    s.fake.sendLevels();
    await wait(100);
    assert.deepEqual([0, 1, 2].map((i) => setting(s, 'txLink').read(s.unit.status, i)), ['Linked', 'Not Linked', '']);
    for (const x of channel) {
      if ([...both, ...linked, 'backupFor', 'muted'].includes(x.id)) continue;
      assert.deepEqual(x.visibleWhen, { property: 'channelRole', in: ['Receiver'] }, x.id);
    }
    assert.equal(setting(s, 'channelRole').access, 'readOnly');
    assert.equal(setting(s, 'backupFrequency').access, 'readOnly');
  } finally {
    await s.close();
  }
});

test('a band without backup frequencies still has the backup channels, which read as not available and refuse', async () => {
  const s = await open('dr3120');
  try {
    assert.equal(s.unit.band.backupFrequency, false);
    const read = (id, i) => setting(s, id).read(s.unit.status, i);
    assert.equal(s.unit.status.channels.length, 4);
    assert.deepEqual([read('channelRole', 2), read('channelName', 2), read('frequency', 2), read('group', 2)], ['Backup', 'BACKUP 1', 0, '']);
    assert.equal(read('backupFor', 2), 'Channel 1 (Not Available In This Band)');
    assert.equal(extras(s)[X('backupStateCell')].channels[3], 'N/A');
    const sent = s.fake.log.length;
    await assert.rejects(setting(s, 'frequency').write(s.unit, 807, 3), /no backup frequency in band HH1/);
    await assert.rejects(setting(s, 'group').write(s.unit, 'BA', 4), /no backup frequency in band HH1/);
    await assert.rejects(setting(s, 'groupChannel').write(s.unit, '1', 4), /no backup frequency in band HH1/);
    assert.equal(s.fake.log.length, sent);
    // and the receiver itself takes none
    assert.equal(s.fake.handlers.sprch(['1', '"CH 1    "', '0', '0', '0', '0000', '0', '807000000', '', '', '0'], { raw: '1,"CH 1    ",' }), null);
  } finally {
    await s.close();
  }
});

test('the receiver refuses a backup outside the band, a place with nothing in it, and a place with another frequency', async () => {
  const s = await open('r5220');
  try {
    const block = (hz, g, c) => s.fake.handlers.sprch(['1', '"CH 1    "', '0', '8', '0', '0000', '1', hz, g, c, '0'], { raw: '1,"CH 1    ",' });
    assert.equal(block('100000000', '', ''), null);
    assert.equal(block('', '2', ''), null);
    assert.equal(block('', String(s.fake.groups.length), '1'), null, 'the last group is empty');
    assert.equal(block(String(s.fake.tableHz(2, 1) + 25000), '2', '1'), null);
    assert.equal(block(String(s.fake.tableHz(2, 1)), '2', '1'), 'ACK');
    assert.equal(block('', '2', '1'), 'ACK');
    assert.equal(block('', '', ''), 'ACK');
  } finally {
    await s.close();
  }
});

test('two changes made together each keep the other\'s field, and so does one made at the receiver meanwhile', async () => {
  const s = await open('dr3120');
  try {
    // both blocks are built from what is held when each write's turn comes
    await Promise.all([setting(s, 'channelName').write(s.unit, 'Solo', 1), setting(s, 'encryption').write(s.unit, 'On', 1), setting(s, 'channelAfMeter').write(s.unit, 'Transmitter', 1)]);
    assert.deepEqual([s.fake.ch[0].name, s.fake.ch[0].aes, s.fake.ch[0].afMeter], ['Solo', 1, 1]);
    await Promise.all([setting(s, 'panelLock').write(s.unit, 'Locked'), setting(s, 'displayBrightness').write(s.unit, 'Low'), setting(s, 'antennaPower').write(s.unit, 'Off')]);
    assert.deepEqual(s.fake.common, { antennaPower: 0, brightness: 0, lock: 1, access: 0 });
    await Promise.all([setting(s, 'outputType').write(s.unit, 'Line', 2), setting(s, 'outputLevel').write(s.unit, -12, 2), setting(s, 'mixOut').write(s.unit, 'On')]);
    assert.deepEqual([s.fake.ch[1].outputType, s.fake.ch[1].outputLevel, s.fake.mixOut], [1, 0, 1]);
    // a write that is refused does not hold up the ones behind it
    const results = await Promise.allSettled([s.unit.setChannelBlock(1, { 3: 99 }), setting(s, 'channelName').write(s.unit, 'Duo', 1)]);
    assert.deepEqual(results.map((r) => r.status), ['rejected', 'fulfilled']);
    assert.equal(s.fake.ch[0].name, 'Duo');

    // someone changes another field at the receiver while a write is on its way: the
    // receiver's report of it arrives before the write is acknowledged
    const sprch = s.fake.handlers.sprch;
    s.fake.handlers.sprch = (p, ctx) => {
      s.fake.muted = true; // the report of the write itself is left out: the later one is the last word
      const reply = sprch(p, ctx);
      s.fake.muted = false;
      s.fake.ch[0].rfMode = 1;
      s.unit.dispatch('prch', splitParams(s.fake.prch(1)));
      return reply;
    };
    await setting(s, 'channelName').write(s.unit, 'Trio', 1);
    s.fake.handlers.sprch = sprch;
    assert.deepEqual([setting(s, 'channelName').read(s.unit.status, 0), setting(s, 'channelRfMode').read(s.unit.status, 0)], ['Trio', 'HD']);
    await setting(s, 'encryption').write(s.unit, 'Off', 1);
    assert.deepEqual([s.fake.ch[0].name, s.fake.ch[0].rfMode, s.fake.ch[0].aes], ['Trio', 1, 0], 'the next block does not put the old RF mode back');
    // the same for the audio block and the receiver-wide block
    const sprad = s.fake.handlers.sprad;
    s.fake.handlers.sprad = (p) => {
      s.fake.muted = true;
      const reply = sprad(p);
      s.fake.muted = false;
      s.fake.ch[0].outputType = 1;
      s.unit.dispatch('prad', splitParams(s.fake.prad(1)));
      return reply;
    };
    await setting(s, 'outputLevel').write(s.unit, 0, 1);
    s.fake.handlers.sprad = sprad;
    await setting(s, 'outputLevel').write(s.unit, 1, 1);
    assert.deepEqual([s.fake.ch[0].outputType, s.fake.ch[0].outputLevel], [1, 13]);
    const sprcm = s.fake.handlers.sprcm;
    s.fake.handlers.sprcm = (p) => {
      s.fake.muted = true;
      const reply = sprcm(p);
      s.fake.muted = false;
      s.fake.common.brightness = 1;
      s.unit.dispatch('prcm', splitParams(s.fake.prcm()));
      return reply;
    };
    await setting(s, 'panelLock').write(s.unit, 'Unlocked');
    s.fake.handlers.sprcm = sprcm;
    await setting(s, 'antennaPower').write(s.unit, 'On');
    assert.deepEqual(s.fake.common, { antennaPower: 1, brightness: 1, lock: 0, access: 0 });
  } finally {
    await s.close();
  }
});

test('a group holds what the receiver reports for it, and a frequency is sent as itself where the receiver holds another', async () => {
  // a receiver whose first preset group differs from the band's list in its first place
  const start = async (prepare) => {
    const fake = new FakeUhf({ model: MODELS.r3210n.wire });
    prepare(fake);
    await fake.start();
    const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r3210n', sim: { port: fake.port } });
    await unit.open();
    const settings = family.buildSettings(unit);
    const at = (id) => settings.find((x) => x.id === id);
    return { fake, unit, at, read: (id) => at(id).read(unit.status, 0), close: async () => (await unit.close(), await fake.stop()) };
  };
  let s = await start((fake) => (fake.groups[0][0] = 470200));
  try {
    await s.at('group').write(s.unit, '01', 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel, s.read('frequency')], [1, 1, 470.2]);
    // the frequency the receiver holds there selects the place; the band's own does not
    s.fake.tuneAtPanel(1, 471.125);
    await wait(100);
    await s.at('frequency').write(s.unit, 470.2, 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel, s.fake.ch[0].hz], [1, 1, 470200000]);
    await s.at('frequency').write(s.unit, 470.15, 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel, s.fake.ch[0].hz], [7, 1, 470150000], 'not the first group, which no longer holds it');
    // a preset group the receiver reports empty keeps the band's list; one it fills later is taken
    s.unit.dispatch('prgr', ['2', '', '1', '0']);
    assert.equal(s.unit.groupFrequency(2, 1), 480.15);
    s.fake.fillGroupAtPanel(2, [481000, null, 482000]);
    await wait(100);
    assert.deepEqual([s.unit.groupFrequency(2, 1), s.unit.groupFrequency(2, 2), s.unit.groupFrequency(2, 3), s.unit.groupFrequency(2, 4)], [481, null, 482, null]);
    // a line that names a place and no frequency means the frequency the group holds there
    s.unit.dispatch('prrx', ['1', '', '2', '3']);
    assert.deepEqual([s.read('group'), s.read('groupChannel'), s.read('frequency')], ['02', '3', 482]);
    s.unit.dispatch('prrx', ['1', '-1', '', '']);
    assert.deepEqual([s.read('group'), s.read('groupChannel'), s.read('frequency')], ['', '', 0]);
  } finally {
    await s.close();
  }
  // a receiver that does not report its preset groups: the band's list is used, and what
  // the receiver tunes to is checked against the frequency asked for
  s = await start((fake) => {
    fake.groups[0][0] = 470200;
    const gprgr = fake.handlers.gprgr;
    fake.handlers.gprgr = (p) => (Number(p[0]) <= 10 ? { nak: 4 } : gprgr(p));
  });
  try {
    await s.at('frequency').write(s.unit, 470.15, 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel, s.fake.ch[0].hz], ['', '', 470150000], 'the place held another frequency, so the frequency itself was sent');
    assert.deepEqual([s.read('group'), s.read('frequency')], ['', 470.15]);
    assert.deepEqual(s.fake.log.slice(-4), ['sprrx', 'gprrx', 'sprrx', 'gprrx']);
    // a place the receiver has nothing at is refused by it; the frequency is still tuned
    s.fake.groups[0][1] = null;
    await s.at('frequency').write(s.unit, 470.4, 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].hz], ['', 470400000]);
    // where the receiver agrees, the place stands
    await s.at('frequency').write(s.unit, 470.9, 1);
    assert.deepEqual([s.fake.ch[0].group, s.fake.ch[0].channel, s.fake.ch[0].hz], [1, 3, 470900000]);
  } finally {
    await s.close();
  }
});

test('a static address is not sent without a mask and a gateway', async () => {
  const fake = new FakeUhf({ model: MODELS.r5220.wire });
  fake.net.gateway = '';
  await fake.start();
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r5220', sim: { port: fake.port } });
  try {
    await unit.open();
    const settings = family.buildSettings(unit);
    const write = (id, v) => settings.find((x) => x.id === id).write(unit, v);
    assert.deepEqual(settings.find((x) => x.id === 'applyNetwork').effects, ['deviceRestart']);
    await write('ipMode', 'Static');
    await assert.rejects(write('applyNetwork', true), /needs an IP Address, a Subnet Mask and a Gateway/);
    assert.ok(!fake.log.includes('snetw') && !fake.log.includes('rrbot'));
    assert.equal(unit.closed, false);
    assert.deepEqual(unit.netDraft, { mode: 1 }, 'what was staged is kept for the gateway to be added');
    await write('gateway', '192.0.2.1');
    const lost = new Promise((r) => unit.once('lost', r));
    await write('applyNetwork', true);
    await lost;
    assert.deepEqual([fake.net.mode, fake.net.gateway], [1, '192.0.2.1']);
  } finally {
    await unit.close();
    await fake.stop();
  }
});
