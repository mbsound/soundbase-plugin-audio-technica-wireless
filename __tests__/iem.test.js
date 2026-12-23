import { test } from 'node:test';
import assert from 'node:assert/strict';
import { family } from '../driver/iem/family.js';
import { X } from '../driver/common/ids.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function open(prepare) {
  const sim = await family.simulate('t3205');
  prepare?.(sim.fake);
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 't3205', sim });
  const identity = await unit.open();
  return { sim, unit, identity, fake: sim.fake, settings: family.buildSettings(unit), close: async () => (await unit.close(), await sim.stop()) };
}
const setting = (s, id) => s.settings.find((x) => x.id === id);
const extras = (status, fn = family.reportExtras) => {
  const out = {};
  fn((key, value) => (out[key] = value), status);
  return out;
};

test('opens and reads the transmitter', async () => {
  const s = await open();
  try {
    assert.deepEqual(s.identity, { model: 'ATW-T3205', firmware: '001.001.003' });
    const st = s.unit.status;
    assert.equal(st.channels.length, 1);
    assert.equal(st.channels[0].txOn, true);
    assert.equal(setting(s, 'channelName').read(st, 0), 'NAME');
    assert.equal(setting(s, 'frequency').read(st, 0), 470.125);
    assert.deepEqual([setting(s, 'frequency').value.min, setting(s, 'frequency').value.max], [470.125, 607.875]);
    assert.equal(setting(s, 'groupChannel').read(st, 0), '');
    assert.equal(setting(s, 'rfPower').read(st, 0), 'High (50 mW)');
    assert.equal(setting(s, 'rfMode').read(st), 'Stereo');
    assert.equal(setting(s, 'sensitivity').read(st, 0), 0);
    assert.equal(setting(s, 'syncLowEqLevel').read(st, 0), '0 dB');
    assert.equal(setting(s, 'band').read(st), 'DF2 (470.125–607.875 MHz)');
    assert.equal(setting(s, 'band').key, X('bandRange'));
    assert.equal(extras(st)[X('band')], 'DF2');
    assert.equal(setting(s, 'macAddress').read(st), '00-00-5E-00-53-30');
    assert.equal(setting(s, 'levelNotification').read(st), 'On');
    assert.equal(extras(st)[X('txSummary')].channels[1], 'Stereo · 50 mW');
    assert.equal(s.unit.warnings.length, 0);
    const keys = s.settings.map((x) => x.key);
    assert.equal(new Set(keys).size, keys.length);
  } finally {
    await s.close();
  }
});

test('meters arrive as notifications, and stop with a warning when level notification is off', async () => {
  const s = await open();
  try {
    let n = 0;
    s.unit.on('meters', () => (n += 1));
    await wait(700);
    assert.ok(n >= 2, `meter reports: ${n}`);
    const bars = extras(s.unit.status, family.reportMeterExtras);
    const left = bars[X('afBarLeft')].channels[1];
    assert.ok(left >= 0 && left <= 16);
    assert.ok(bars[X('afBarRight')].channels[1] != null);
    await setting(s, 'levelNotification').write(s.unit, 'Off');
    assert.equal(s.fake.v.lvln, 0);
    assert.match(s.unit.warnings.join(' '), /Level Notification is off/);
    assert.equal(s.unit.status.channels[0].bars.left, null);
    await setting(s, 'levelNotification').write(s.unit, 'On');
    assert.equal(s.unit.warnings.length, 0);
  } finally {
    await s.close();
  }
});

test('a unit with notification off opens with a warning', async () => {
  const s = await open((fake) => (fake.v.ntfi = 0));
  try {
    assert.match(s.unit.warnings.join(' '), /Notification is off/);
  } finally {
    await s.close();
  }
});

test('writes go out in the unit\'s own numbers and are refused when out of place', async () => {
  const s = await open();
  try {
    await setting(s, 'frequency').write(s.unit, 500.26, 1);
    assert.equal(s.fake.hz, 500250000);
    await setting(s, 'frequency').write(s.unit, 900, 1);
    assert.equal(s.fake.hz, 607875000);
    assert.equal(setting(s, 'frequency').read(s.unit.status, 0), 607.875);
    await setting(s, 'channelName').write(s.unit, 'Mon 1', 1);
    assert.equal(s.fake.name, 'Mon 1');
    await assert.rejects(setting(s, 'channelName').write(s.unit, 'far too long', 1), /up to 8/);
    await assert.rejects(setting(s, 'channelName').write(s.unit, 'a"b', 1), /double quote/);
    await setting(s, 'sensitivity').write(s.unit, -6, 1);
    assert.equal(s.fake.v.gain, 3);
    await setting(s, 'rfPower').write(s.unit, 'Max (100 mW)', 1);
    assert.equal(s.fake.v.rflv, 2);
    await setting(s, 'rfMode').write(s.unit, 'Mono');
    assert.equal(s.fake.v.rfmd, 1);
    assert.equal(s.unit.status.channels[0].bars.right, null);
    await setting(s, 'brightness').write(s.unit, 'Low');
    assert.equal(s.fake.v.brig, 0);
    await setting(s, 'deviceId').write(s.unit, 42);
    assert.equal(s.fake.v.dvid, 42);
    await setting(s, 'syncBalance').write(s.unit, 'C', 1);
    await setting(s, 'syncLimiter').write(s.unit, '-18 dB', 1);
    await setting(s, 'syncHighEq').write(s.unit, '6 kHz', 1);
    // the RF mode went to Mono above, which took the pack's audio mode with it; the low band goes with the high one
    assert.deepEqual(s.fake.sync, [1, 1, 1, 4, 16, 0, 1, 3, 4, 3, 4, 0, 0]);
    await setting(s, 'identify').write(s.unit, true);
    assert.equal(s.fake.identified, 1);
    assert.equal(setting(s, 'panelLock').write, undefined);
    assert.equal(s.unit.warnings.length, 0);
  } finally {
    await s.close();
  }
});

test('a write the unit refuses is reported as refused', async () => {
  const s = await open((fake) => (fake.mode = 'STD'));
  try {
    await assert.rejects(setting(s, 'rfPower').write(s.unit, 'Max (100 mW)', 1), /does not offer 100 mW/);
    await assert.rejects(s.unit.setItem('rflv', 2), (err) => err.refused === true && err.code === 4);
    await assert.rejects(s.unit.set('lock', 1), (err) => err.code === 2);
    assert.equal(s.fake.v.rflv, 1);
    // parameters without the space before the terminator are a syntax error
    await assert.rejects(s.unit.send('sdvid', [5], { trailingSpace: false }), (err) => err.code === 1);
    assert.equal(s.fake.v.dvid, 0);
    assert.equal(s.unit.status.channels[0].rflv, 1);
  } finally {
    await s.close();
  }
});

test('changes made at the panel show up', async () => {
  const s = await open();
  try {
    s.fake.panel('rfpw', 0);
    s.fake.panel('lock', 1);
    s.fake.panelGroupChannel(19, 3, 480500);
    s.fake.setPower(false);
    await wait(300);
    const st = s.unit.status;
    assert.equal(st.channels[0].txOn, false);
    assert.equal(setting(s, 'rfOutput').read(st, 0), 'Off');
    assert.equal(setting(s, 'panelLock').read(st), 'Locked');
    assert.equal(setting(s, 'groupChannel').read(st, 0), 'U1 / 03');
    assert.equal(setting(s, 'frequency').read(st, 0), 480.5);
    assert.equal(setting(s, 'powerStatus').read(st), 'Off');
    const x = extras(st);
    assert.equal(x[X('txSummary')].channels[1], 'RF Off');
    assert.equal(x[X('rfOffLamp')].channels[1], 1);
    assert.equal(x[X('lockLamp')].channels[1], 1);
  } finally {
    await s.close();
  }
});

test('a unit that stops answering or restarts is reported lost; a wrong model is refused', async () => {
  const s = await open();
  try {
    s.unit.link.timeoutMs = 200;
    const lost = new Promise((r) => s.unit.once('lost', r));
    s.fake.silent = true;
    await assert.rejects(s.unit.get('dvid'));
    await lost;
  } finally {
    await s.close();
  }
  const r = await open();
  try {
    const lost = new Promise((res) => r.unit.once('lost', res));
    r.fake.notify('rbot', '1,1');
    await lost;
  } finally {
    await r.close();
  }
  const sim = await family.simulate('t3205');
  sim.fake.handlers.ginfo = () => '"ATW-R3210       ","DF2 ","001.000.000 ","      "';
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 't3205', sim });
  await assert.rejects(unit.open(), /is a ATW-R3210/);
  await sim.stop();
});

test('RF output is switched off and on, and the card has short texts for mode and power', async () => {
  const s = await open();
  const cell = (key) => extras(s.unit.status)[X(key)].channels[1];
  try {
    assert.deepEqual(setting(s, 'rfOutput').value.options, ['Off', 'On']);
    assert.deepEqual([setting(s, 'rfOutput').read(s.unit.status, 0), cell('rfModeText'), cell('rfPowerText'), cell('rfOffLamp')], ['On', 'Stereo', '50 mW', 0]);
    await setting(s, 'rfOutput').write(s.unit, 'Off', 1);
    assert.equal(s.fake.v.rfpw, 0);
    assert.deepEqual([setting(s, 'rfOutput').read(s.unit.status, 0), cell('rfPowerText'), cell('rfOffLamp'), cell('txSummary')], ['Off', 'RF Off', 1, 'RF Off']);
    assert.equal(s.unit.status.channels[0].txOn, false);
    await setting(s, 'rfOutput').write(s.unit, 'On', 1);
    assert.equal(s.fake.v.rfpw, 1);
    await setting(s, 'rfMode').write(s.unit, '3000Link');
    await setting(s, 'rfPower').write(s.unit, 'Low (10 mW)', 1);
    assert.deepEqual([cell('rfModeText'), cell('rfPowerText')], ['3000Link', '10 mW']);
    await assert.rejects(setting(s, 'rfOutput').write(s.unit, 'Maybe', 1), /must be one of/);
    // a transmitter that does not take the switch says so
    delete s.fake.handlers.srfpw;
    await assert.rejects(setting(s, 'rfOutput').write(s.unit, 'Off', 1), /did not switch its RF output off; change it at the transmitter itself .*does not know this command/);
    assert.equal(setting(s, 'rfOutput').read(s.unit.status, 0), 'On');
  } finally {
    await s.close();
  }
});

test('the sync items sit in their own group, with one setting for all of them', async () => {
  const s = await open();
  const all = () => setting(s, 'syncAll').read(s.unit.status, 0);
  try {
    const group = s.settings.filter((x) => x.group === 'rxSync').map((x) => x.id);
    assert.equal(group[0], 'syncAll');
    assert.equal(group.length, 14);
    assert.ok(!s.settings.some((x) => x.group === 'receiver'));
    assert.equal(setting(s, 'syncAll').label, 'All Items');
    assert.deepEqual(setting(s, 'syncAll').value.options, ['Send', 'No Change']);
    assert.equal(all(), 'Send');
    await setting(s, 'syncLowEqLevel').write(s.unit, '+6 dB', 1);
    await setting(s, 'syncAll').write(s.unit, 'No Change', 1);
    // every choice is cleared; a level has no such value and stays
    assert.deepEqual(s.fake.sync, [0, 0, 0, 0, 0, 0, 0, 5, 0, 3, 0, 0, 0]);
    assert.equal(all(), 'No Change');
    assert.equal(setting(s, 'syncFrequency').read(s.unit.status, 0), 'No Change');
    assert.equal(setting(s, 'syncLowEqLevel').read(s.unit.status, 0), '+6 dB');
    // Send switches on the three that are only sent, and the audio mode that goes with the RF mode
    await setting(s, 'syncAll').write(s.unit, 'Send', 1);
    assert.deepEqual(s.fake.sync, [1, 1, 1, 1, 0, 0, 0, 5, 0, 3, 0, 0, 0]);
    assert.equal(all(), 'Send');
    await setting(s, 'syncName').write(s.unit, 'No Change', 1);
    assert.equal(all(), '');
    // a change made at the panel shows
    s.fake.sync = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    s.fake.notify('sync', s.fake.sync.join(','));
    await wait(150);
    assert.equal(all(), 'No Change');
    await assert.rejects(setting(s, 'syncAll').write(s.unit, 'Some', 1), /must be one of/);
  } finally {
    await s.close();
  }
});

test('group and channel tune the transmitter, and a frequency shows its place in a group', async () => {
  const s = await open();
  const read = (id) => setting(s, id).read(s.unit.status, 0);
  const write = (id, v) => setting(s, id).write(s.unit, v, 1);
  try {
    // Group and Channel lead the RF settings, side by side
    const rf = s.settings.filter((x) => x.scope === 'channel' && x.group === 'rf').map((x) => x.id);
    assert.deepEqual(rf.slice(0, 4), ['group', 'channelNumber', 'frequency', 'groupChannel']);
    assert.equal(setting(s, 'group').value.options.length, 24);
    assert.deepEqual([setting(s, 'group').value.options[0], setting(s, 'group').value.options[18], setting(s, 'channelNumber').value.options.at(-1)], ['01', 'U1', '30']);
    assert.deepEqual([read('group'), read('channelNumber'), read('groupChannel')], ['', '', '']);
    await assert.rejects(write('channelNumber', '02'), /choose a Group first/);
    let sent = '';
    const { sgrch } = s.fake.handlers;
    s.fake.handlers.sgrch = (p, ctx) => ((sent = ctx.raw), sgrch(p, ctx));
    // a group: its first channel
    await write('group', '02');
    assert.equal(sent, '2,1 ');
    assert.deepEqual([read('group'), read('channelNumber'), read('frequency'), read('groupChannel')], ['02', '01', 482.175, '02 / 01']);
    assert.equal(s.fake.hz, 482175000);
    await write('channelNumber', '03');
    assert.equal(sent, '2,3 ');
    assert.deepEqual([read('channelNumber'), read('frequency')], ['03', 483.525]);
    await assert.rejects(write('channelNumber', '30'), /no channel 30/);
    // a user group holds what the transmitter reports for it
    await write('group', 'U1');
    assert.equal(sent, '19,1 ');
    assert.deepEqual([read('group'), read('channelNumber'), read('frequency'), read('groupChannel')], ['U1', '01', 480, 'U1 / 01']);
    await assert.rejects(write('group', 'U2'), /no frequencies/);
    await assert.rejects(write('group', '25'), /must be one of/);
    // a typed frequency that a group holds is tuned as that place; the group it is in comes first
    await write('group', '13');
    await write('frequency', 513.45);
    assert.equal(sent, '13,14 ');
    assert.deepEqual([read('group'), read('channelNumber'), read('frequency')], ['13', '14', 513.45]);
    // one that no group holds is tuned by frequency and shows no place
    const before = s.fake.log.filter((t) => t === 'sgrch').length;
    await write('frequency', 500.25);
    assert.equal(s.fake.hz, 500250000);
    assert.equal(s.fake.log.filter((t) => t === 'sgrch').length, before);
    assert.deepEqual([read('group'), read('channelNumber'), read('groupChannel')], ['', '', '']);
    await write('frequency', 513.45);
    assert.deepEqual([read('group'), read('channelNumber')], ['03', '12']);
  } finally {
    await s.close();
  }
});

test('group and channel follow a change of user access', async () => {
  const s = await open();
  const read = (id) => setting(s, id).read(s.unit.status, 0);
  try {
    // this stand-in moves onto a group when it is kept to groups
    const { saces } = s.fake.handlers;
    s.fake.handlers.saces = (p, ctx) => {
      const reply = saces(p, ctx);
      if (p[0] === '1') Object.assign(s.fake, { group: 5, channel: 2, hz: 519625000 });
      return reply;
    };
    await setting(s, 'userAccess').write(s.unit, 'Group Only');
    assert.deepEqual([read('group'), read('channelNumber'), read('frequency'), read('groupChannel')], ['05', '02', 519.625, '05 / 02']);
    // and when the access is changed at the panel
    Object.assign(s.fake, { group: 0, channel: 0, hz: 500250000 });
    s.fake.panel('aces', 0);
    await wait(200);
    assert.deepEqual([read('group'), read('channelNumber'), read('frequency'), setting(s, 'userAccess').read(s.unit.status)], ['', '', 500.25, 'Free Tuning']);
  } finally {
    await s.close();
  }
});

test('address settings are staged, sent together on Apply, and the transmitter restarts', async () => {
  const s = await open();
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
    assert.equal(read('networkPending'), 'IP Mode Static, IP Address 192.0.2.50, Subnet Mask 255.255.0.0');
    assert.deepEqual([read('ipMode'), read('ipAddress'), read('subnetMask')], ['Static', '192.0.2.50', '255.255.0.0']);
    assert.ok(!s.fake.log.includes('sipnt') && !s.fake.log.includes('rrbot'), 'nothing is sent until Apply');
    let sent = '';
    const { sipnt } = s.fake.handlers;
    s.fake.handlers.sipnt = (p, ctx) => ((sent = ctx.raw), sipnt(p, ctx));
    const lost = new Promise((r) => s.unit.once('lost', r));
    await write('applyNetwork', true);
    assert.match((await lost).message, /remove it and add it again at 192\.0\.2\.50/);
    assert.equal(sent, '1,192.0.2.50,255.255.0.0,192.0.2.1,1 ');
    assert.deepEqual(s.fake.log.slice(-2), ['sipnt', 'rrbot'], 'one set, then the restart');
    await wait(50);
    assert.deepEqual([s.fake.net.mode, s.fake.net.address, s.fake.net.mask, s.fake.restarts], [1, '192.0.2.50', '255.255.0.0', 1]);
  } finally {
    await s.close();
  }
  // back to an automatic address: three empty fields
  const back = await open((fake) => Object.assign(fake.net, { mode: 1, address: '192.0.2.50', mask: '255.255.0.0', gateway: '' }));
  try {
    let sent = '';
    const { sipnt } = back.fake.handlers;
    back.fake.handlers.sipnt = (p, ctx) => ((sent = ctx.raw), sipnt(p, ctx));
    assert.equal(setting(back, 'ipMode').read(back.unit.status), 'Static');
    await setting(back, 'ipMode').write(back.unit, 'Auto');
    const lost = new Promise((r) => back.unit.once('lost', r));
    await setting(back, 'applyNetwork').write(back.unit, true);
    assert.match((await lost).message, /add it again at the address its network gives it/);
    assert.equal(sent, '0,,,,1 ');
    await wait(50);
    assert.deepEqual([back.fake.net.mode, back.fake.net.address], [0, '192.0.2.30']);
  } finally {
    await back.close();
  }
});

test('the sync items that go together are sent together', async () => {
  const s = await open();
  const read = (id) => setting(s, id).read(s.unit.status, 0);
  const write = (id, v) => setting(s, id).write(s.unit, v, 1);
  try {
    // an audio mode is sent only with the RF mode, and is one that suits it
    assert.deepEqual([read('syncRfMode'), read('syncAudioMode')], ['Send', 'Stereo']);
    await write('syncAudioMode', 'Mix');
    assert.equal(s.fake.sync[3], 2);
    await assert.rejects(write('syncAudioMode', 'Dual Mono'), /audio mode is one of: Stereo, Mix, Mono Balance/);
    await assert.rejects(write('syncAudioMode', 'No Change'), /set Sync RF Mode to No Change/);
    await write('syncRfMode', 'No Change');
    assert.deepEqual(s.fake.sync.slice(2, 4), [0, 0]);
    await assert.rejects(write('syncAudioMode', 'Stereo'), /set Sync RF Mode to Send first/);
    await setting(s, 'rfMode').write(s.unit, '3000Link');
    await write('syncRfMode', 'Send');
    assert.deepEqual(s.fake.sync.slice(2, 4), [1, 4]);
    await write('syncAudioMode', 'Mono Balance');
    assert.equal(s.fake.sync[3], 3);
    // Mono Balance suits every RF mode, so a change of RF mode leaves it; Dual Mono does not suit Stereo
    await setting(s, 'rfMode').write(s.unit, 'Stereo');
    assert.equal(s.fake.sync[3], 3);
    await setting(s, 'rfMode').write(s.unit, 'Mono');
    await write('syncAudioMode', 'Dual Mono');
    await setting(s, 'rfMode').write(s.unit, 'Stereo');
    assert.deepEqual([s.fake.sync[3], read('syncAudioMode')], [1, 'Stereo']);
    // the two equalizer bands are sent or left alone as one
    await write('syncLowEq', '160 Hz');
    assert.deepEqual([s.fake.sync[6], s.fake.sync[8], read('syncHighEq')], [3, 1, 'None']);
    await write('syncHighEq', '8 kHz');
    assert.deepEqual([s.fake.sync[6], s.fake.sync[8]], [3, 3]);
    await write('syncHighEq', 'No Change');
    assert.deepEqual([s.fake.sync[6], s.fake.sync[8], read('syncLowEq')], [0, 0, 'No Change']);
    assert.equal(s.fake.sync.length, 13);
  } finally {
    await s.close();
  }
});

test('a Japanese band offers 10 mW alone, and any other band 100 mW only in the CHN mode', async () => {
  const j = await open((fake) => {
    Object.assign(fake, { band: 'DF2J', mode: '', hz: 470150000 });
    fake.v.rflv = 0;
  });
  try {
    assert.deepEqual(setting(j, 'rfPower').value.options, ['Low (10 mW)']);
    assert.equal(setting(j, 'rfPower').read(j.unit.status, 0), 'Low (10 mW)');
    assert.equal(setting(j, 'band').read(j.unit.status), 'DF2J (470.150–607.875 MHz)');
    await assert.rejects(setting(j, 'rfPower').write(j.unit, 'High (50 mW)', 1), /does not offer 50 mW/);
    assert.ok(!j.fake.log.includes('srflv'));
  } finally {
    await j.close();
  }
  const std = await open((fake) => (fake.mode = 'STD'));
  try {
    assert.deepEqual(setting(std, 'rfPower').value.options, ['Low (10 mW)', 'High (50 mW)']);
  } finally {
    await std.close();
  }
  // a unit that is at a level its kind does not offer still shows it
  const odd = await open((fake) => ((fake.mode = 'STD'), (fake.v.rflv = 2)));
  try {
    assert.equal(setting(odd, 'rfPower').value.options.length, 3);
    assert.equal(setting(odd, 'rfPower').read(odd.unit.status, 0), 'Max (100 mW)');
  } finally {
    await odd.close();
  }
});

test('user groups keep their numbers on a band without a group table, and a name loses its padding', async () => {
  const s = await open((fake) => (fake.band = 'ZZ9'));
  try {
    let sent = '';
    const { sgrch, sname } = s.fake.handlers;
    s.fake.handlers.sgrch = (p, ctx) => ((sent = ctx.raw), sgrch(p, ctx));
    await setting(s, 'group').write(s.unit, 'U1', 1);
    assert.equal(sent, '19,1 ');
    assert.equal(setting(s, 'groupChannel').read(s.unit.status, 0), 'U1 / 01');
    await assert.rejects(setting(s, 'group').write(s.unit, '03', 1), /no frequencies/);
    // a frequency a user group holds is found at its own number
    await setting(s, 'frequency').write(s.unit, 480.25, 1);
    assert.equal(sent, '19,2 ');
    s.fake.handlers.sname = (p, ctx) => ((sent = ctx.raw), sname(p, ctx));
    await setting(s, 'channelName').write(s.unit, 'AB  ', 1);
    assert.equal(sent, '"AB      " ');
    assert.equal(setting(s, 'channelName').read(s.unit.status, 0), 'AB');
    const power = setting(s, 'powerStatus');
    assert.deepEqual([power.read(s.unit.status), power.visibleWhen.in], ['', ['On', 'Off']]);
  } finally {
    await s.close();
  }
});
