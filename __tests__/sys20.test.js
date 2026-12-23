import { test } from 'node:test';
import assert from 'node:assert/strict';
import { family } from '../driver/sys20/family.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function open() {
  const sim = await family.simulate('r1440');
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r1440', sim });
  const identity = await unit.open();
  return { sim, unit, identity, fake: sim.fake, settings: family.buildSettings(unit), close: async () => (await unit.close(), await sim.stop()) };
}
const setting = (s, id) => s.settings.find((x) => x.id === id);

test('opens, reads the unit and its linked transmitters', async () => {
  const s = await open();
  try {
    assert.deepEqual(s.identity, { model: 'ATW-R1440', firmware: '1.0.0' });
    const st = s.unit.status;
    assert.equal(st.device.name, 'SYS20');
    assert.equal(st.channels.length, 4);
    assert.equal(st.channels[0].txModel, 'ATW-T1401');
    assert.equal(st.channels[3].linked, false);
    assert.equal(setting(s, 'volume').read(st, 0), 0);
    assert.equal(setting(s, 'eq2Freq').read(st, 0), 63);
    assert.equal(setting(s, 'compRatio').read(st, 0), '2:1');
    assert.equal(s.unit.warnings.length, 0);
  } finally {
    await s.close();
  }
});

test('meters arrive as notifications', async () => {
  const s = await open();
  try {
    let n = 0;
    s.unit.on('meters', () => (n += 1));
    await wait(700);
    assert.ok(n >= 2, `meter reports: ${n}`);
    const c = s.unit.status.channels[0];
    assert.ok(c.bars.rf >= 1 && c.bars.rf <= 7);
    assert.equal(s.unit.status.channels[3].bars.rf, 0);
  } finally {
    await s.close();
  }
});

test('writes go out in the unit\'s own numbers and are refused when out of place', async () => {
  const s = await open();
  try {
    await setting(s, 'volume').write(s.unit, -6, 2);
    assert.equal(s.fake.ch[1].chvolume, 14);
    await setting(s, 'eq3Gain').write(s.unit, 4.5, 1);
    assert.equal(s.fake.ch[0].bands[2].eqbandgain, 45);
    await setting(s, 'eq1Freq').write(s.unit, 1000, 1);
    assert.equal(setting(s, 'eq1Freq').read(s.unit.status, 0), 1000);
    await setting(s, 'deviceName').write(s.unit, 'stage l');
    assert.equal(s.fake.name, 'STAGE L');
    await setting(s, 'txGain').write(s.unit, 6, 1);
    assert.equal(s.fake.ch[0].txmicgain, 8);
    await assert.rejects(setting(s, 'txGain').write(s.unit, 6, 4), /no transmitter/);
    await assert.rejects(setting(s, 'deviceName').write(s.unit, 'way too long a name'), /up to 8/);
    await setting(s, 'identify').write(s.unit, true);
    assert.equal(s.fake.identified, 1);
    await setting(s, 'eqPreset').write(s.unit, 'WARM', 1);
    assert.equal(s.fake.ch[0].eqlastpreset, 2, 'presets are numbered from 1');
  } finally {
    await s.close();
  }
});

test('a change made elsewhere, and a transmitter linking, show up', async () => {
  const s = await open();
  try {
    s.fake.ch[2].chhpf = 1;
    s.fake.notify('chhpf', '3,1');
    s.fake.setLinked(4, 'ATW-T1407');
    await wait(300);
    const st = s.unit.status;
    assert.equal(setting(s, 'hpf').read(st, 2), 'On');
    assert.equal(st.channels[3].linked, true);
    assert.equal(st.channels[3].txModel, 'ATW-T1407');
    s.fake.setLinked(1, null);
    await wait(100);
    assert.equal(s.unit.status.channels[0].linked, false);
  } finally {
    await s.close();
  }
});

test('a unit that stops answering is reported lost; a wrong model is refused', async () => {
  const s = await open();
  try {
    s.unit.link.timeoutMs = 200;
    const lost = new Promise((r) => s.unit.once('lost', r));
    s.fake.silent = true;
    await assert.rejects(s.unit.get('busy'));
    await lost;
  } finally {
    await s.close();
  }
  const sim = await family.simulate('r1440');
  sim.fake.handlers.gmymodel = () => '"ESW-R4180       ",01';
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r1440', sim });
  await assert.rejects(unit.open(), /is a ESW-R4180/);
  await sim.stop();
});

test('address settings are staged, sent together on Apply, and the receiver restarts', async () => {
  const s = await open();
  const read = (id) => setting(s, id).read(s.unit.status);
  const write = (id, v) => setting(s, id).write(s.unit, v);
  try {
    assert.equal(setting(s, 'applyNetwork').label, 'Apply Network Settings (Restarts The Unit)');
    assert.deepEqual([read('ipMode'), read('ipAddress'), read('subnetMask'), read('gateway'), read('networkPending'), read('applyNetwork')], ['Auto', '192.0.2.20', '255.255.255.0', '192.0.2.1', 'No Changes', false]);
    await assert.rejects(write('applyNetwork', true), /no network changes are staged/);
    await assert.rejects(write('ipAddress', '192.0.2.50'), /set IP Mode to Static first/);
    await write('ipMode', 'Static');
    await assert.rejects(write('ipAddress', '192.0.2.300'), /four numbers/);
    await assert.rejects(write('ipAddress', '224.0.0.5'), /multicast/);
    await assert.rejects(write('subnetMask', '255.0.255.0'), /ones followed by zeros/);
    await assert.rejects(write('gateway', 'router'), /four numbers/);
    await write('ipAddress', '192.0.2.50');
    await write('subnetMask', '255.255.0.0');
    await write('gateway', '192.0.2.254');
    assert.deepEqual([read('ipMode'), read('ipAddress'), read('subnetMask'), read('gateway')], ['Static', '192.0.2.50', '255.255.0.0', '192.0.2.254']);
    assert.equal(read('networkPending'), 'IP Mode Static, IP Address 192.0.2.50, Subnet Mask 255.255.0.0, Gateway 192.0.2.254');
    assert.ok(!s.fake.log.includes('sipnet') && !s.fake.log.includes('rreboot'), 'nothing is sent until Apply');
    assert.equal(s.fake.net.mode, 0);
    // off drops the draft
    await write('applyNetwork', false);
    assert.deepEqual([read('ipMode'), read('ipAddress'), read('networkPending')], ['Auto', '192.0.2.20', 'No Changes']);
    await write('ipMode', 'Static');
    await write('ipAddress', '192.0.2.50');
    await write('gateway', '');
    const lost = new Promise((r) => s.unit.once('lost', r));
    await write('applyNetwork', true);
    assert.match((await lost).message, /remove it and add it again at 192\.0\.2\.50/);
    assert.deepEqual(s.fake.log.slice(-2), ['sipnet', 'rreboot'], 'one set, then the restart');
    await wait(50);
    assert.deepEqual(s.fake.net, { mode: 1, address: '192.0.2.50', mask: '255.255.255.0', gateway: '', discovery: 1, mac: '00-00-5E-00-53-20' });
    assert.equal(s.fake.restarts, 1);
  } finally {
    await s.close();
  }
});

test('a static unit goes back to an automatic address with three empty fields', async () => {
  const sim = await family.simulate('r1440');
  Object.assign(sim.fake.net, { mode: 1, address: '192.0.2.50', mask: '255.255.0.0', gateway: '192.0.2.254', discovery: 0 });
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r1440', sim });
  await unit.open();
  const settings = family.buildSettings(unit);
  const at = (id) => settings.find((x) => x.id === id);
  try {
    assert.equal(at('ipMode').read(unit.status), 'Static');
    let sent = '';
    const { sipnet } = sim.fake.handlers;
    sim.fake.handlers.sipnet = (p, ctx) => ((sent = ctx.raw), sipnet(p, ctx));
    await at('ipMode').write(unit, 'Auto');
    assert.equal(at('networkPending').read(unit.status), 'IP Mode Auto');
    const lost = new Promise((r) => unit.once('lost', r));
    await at('applyNetwork').write(unit, true);
    assert.match((await lost).message, /add it again at the address its network gives it/);
    assert.equal(sent, '0,,,,0', 'discovery goes back as the unit reported it');
    await wait(50);
    assert.deepEqual([sim.fake.net.mode, sim.fake.net.address], [0, '192.0.2.20']);
  } finally {
    await unit.close();
    await sim.stop();
  }
});

test('a static address without a mask, and a unit that refuses to restart', async () => {
  const s = await open();
  const write = (id, v) => setting(s, id).write(s.unit, v);
  try {
    s.fake.net.mask = '';
    await s.unit.readNetwork();
    await write('ipMode', 'Static');
    await assert.rejects(write('applyNetwork', true), /needs a Subnet Mask/);
    assert.ok(!s.fake.log.includes('sipnet'));
    await write('subnetMask', '255.255.255.0');
    s.fake.handlers.rreboot = () => ({ nak: 90 });
    await assert.rejects(write('applyNetwork', true), /stored, but the unit refused to restart/);
    assert.equal(s.fake.netStored.mode, 1);
    assert.equal(setting(s, 'networkPending').read(s.unit.status), 'No Changes');
  } finally {
    await s.close();
  }
});

test('every request carries receiver number 1, and another receiver\'s notifications are not this one\'s', async () => {
  const s = await open();
  try {
    const lines = [];
    const { gbusy, schvolume } = s.fake.handlers;
    const onLine = s.fake.onLine.bind(s.fake);
    s.fake.onLine = (socket, text) => (lines.push(text), onLine(socket, text));
    await s.unit.get('busy');
    await setting(s, 'volume').write(s.unit, 3, 1);
    assert.deepEqual(lines, ['gbusy O 0001 00 NC ', 'schvolume S 0001 00 NC 1,23']);
    assert.ok(gbusy && schvolume);
    assert.ok(!s.fake.log.some((t) => t.includes('@')), 'nothing was addressed to another receiver number');
    // a line from receiver 2 of the group, sent through this one
    s.fake.notifySerial = '0002';
    s.fake.notify('chhpf', '1,1');
    s.fake.notify('ststx', '4,1,"ABCDEF04",0');
    await wait(150);
    assert.equal(setting(s, 'hpf').read(s.unit.status, 0), 'Off');
    assert.equal(s.unit.status.channels[3].linked, false);
    s.fake.notifySerial = '0001';
    s.fake.notify('chhpf', '1,1');
    await wait(150);
    assert.equal(setting(s, 'hpf').read(s.unit.status, 0), 'On');
  } finally {
    await s.close();
  }
});

test('presets are numbered from 1: names, the last one recalled, and a recall', async () => {
  const s = await open();
  const read = (id, i = 0) => setting(s, id).read(s.unit.status, i);
  try {
    assert.deepEqual(s.unit.eqPresetNames, ['NEUTRAL', 'WARM', 'BRIGHT', 'USER4', 'USER5', 'USER6', 'USER7']);
    assert.deepEqual(s.unit.compPresetNames, ['VOCAL', 'SPEECH', 'USER3', 'USER4', 'USER5', 'USER6']);
    assert.ok(!s.fake.log.includes('geqpresetname@0000'));
    assert.equal(read('eqPreset'), '', 'a channel that has recalled no preset reports 0');
    let sent = '';
    const { reqrecallpreset } = s.fake.handlers;
    s.fake.handlers.reqrecallpreset = (p, ctx) => ((sent = ctx.raw), reqrecallpreset(p, ctx));
    await setting(s, 'eqPreset').write(s.unit, 'USER7', 1);
    assert.equal(sent, '1,7');
    assert.equal(read('eqPreset'), 'USER7');
    // what the preset holds is read back, not assumed
    await setting(s, 'eqPreset').write(s.unit, 'WARM', 1);
    assert.equal(read('eq1Gain'), 3);
    assert.equal(read('eqEnable'), 'On');
    await setting(s, 'compPreset').write(s.unit, 'USER6', 2);
    assert.equal(s.fake.ch[1].complastpreset, 6);
    assert.equal(read('compPreset', 1), 'USER6');
    assert.equal(read('compThreshold', 1), -35);
    assert.equal(read('compRatio', 1), '∞:1');
    await assert.rejects(setting(s, 'eqPreset').write(s.unit, 'NOPE', 1), /must be one of/);
    // a recall made at the receiver says only which preset; the channel is read again
    s.fake.recall('eq', 3, 3);
    s.fake.recall('comp', 3, 2);
    await wait(300);
    assert.equal(read('eqPreset', 2), 'BRIGHT');
    assert.equal(read('eq4Gain', 2), -2);
    assert.equal(read('compPreset', 2), 'SPEECH');
    assert.equal(read('compThreshold', 2), -15);
    // a renamed preset lands on its own number
    s.fake.notify('eqpresetname', '4,"MINE        "');
    await wait(100);
    assert.equal(s.unit.eqPresetNames[3], 'MINE');
  } finally {
    await s.close();
  }
});

test('presets that share a name, or have none, are still told apart', async () => {
  const sim = await family.simulate('r1440');
  sim.fake.eqNames = ['NEUTRAL', 'WARM', 'BRIGHT', 'USER', 'USER', '', 'USER7'];
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r1440', sim });
  await unit.open();
  try {
    const eqPreset = family.buildSettings(unit).find((x) => x.id === 'eqPreset');
    assert.deepEqual(eqPreset.value.options, ['NEUTRAL', 'WARM', 'BRIGHT', 'USER (4)', 'USER (5)', 'Preset 6', 'USER7']);
    await eqPreset.write(unit, 'USER (5)', 1);
    assert.equal(sim.fake.ch[0].eqlastpreset, 5);
    assert.equal(eqPreset.read(unit.status, 0), 'USER (5)');
  } finally {
    await unit.close();
    await sim.stop();
  }
});

test('transmitter settings follow the transmitter type, and nothing is kept of one that has gone', async () => {
  const s = await open();
  const read = (id, i) => setting(s, id).read(s.unit.status, i);
  const write = (id, v, ch) => setting(s, id).write(s.unit, v, ch);
  try {
    const modes = setting(s, 'txMuteMode').value.options;
    assert.equal(new Set(modes).size, modes.length, 'no choice is listed twice');
    // channel 1 a body-pack, channel 2 a handheld, channel 3 a boundary microphone
    assert.deepEqual([read('txMuteMode', 0), read('txLed', 0), read('txInput', 0), read('txBatteryType', 0)], ['Enabled', 'On', 'Mic', 'Alkaline']);
    assert.deepEqual([read('txInput', 1), read('txBatteryType', 1)], ['', 'Alkaline']);
    assert.deepEqual([read('txMuteMode', 2), read('txLed', 2), read('txInput', 2), read('txBatteryType', 2)], ['Toggle, Default Mute', 'Conference', '', '']);
    await write('txMuteMode', 'Touch To Mute', 3);
    assert.equal(s.fake.ch[2].txmutemode, 3);
    await write('txMuteMode', 'Disabled', 3);
    assert.equal(s.fake.ch[2].txmutemode, 4);
    await write('txMuteMode', 'Disabled', 1);
    assert.equal(s.fake.ch[0].txmutemode, 1);
    await assert.rejects(write('txMuteMode', 'Touch To Talk', 1), /must be one of: Enabled, Disabled/);
    await write('txLed', 'Standard', 3);
    assert.equal(s.fake.ch[2].txled, 0);
    await assert.rejects(write('txLed', 'Off', 3), /must be one of: Standard, Conference/);
    await assert.rejects(write('txInput', 'Inst', 2), /only the ATW-T1401/);
    await assert.rejects(write('txBatteryType', 'NiMH', 3), /only the ATW-T1401 and ATW-T1402/);
    await write('txInput', 'Inst', 1);
    assert.equal(s.fake.ch[0].txinput, 1);
    // the pack on channel 1 switches off: its values go with it
    s.fake.setLinked(1, null);
    await wait(150);
    const gone = s.unit.status.channels[0];
    assert.deepEqual([gone.linked, gone.txModel, gone.txinput, gone.txmutemode, gone.battery], [false, '', null, null, null]);
    assert.deepEqual([read('txMuteMode', 0), read('txInput', 0), read('txLed', 0), read('txModel', 0)], ['', '', '', '']);
    // a transmitter whose model cannot be read shows no shape-dependent value and takes none
    s.fake.handlers.gtxmodel = () => ({ nak: 9 });
    s.fake.ch[0].txmutemode = 3;
    s.fake.setLinked(1, 'ATW-T1407');
    await wait(300);
    assert.equal(s.unit.status.channels[0].txmutemode, 3);
    assert.deepEqual([read('txMuteMode', 0), read('txLed', 0)], ['', '']);
    await assert.rejects(write('txMuteMode', 'Enabled', 1), /model has not been read/);
    await assert.rejects(write('txLed', 'On', 1), /model has not been read/);
    assert.equal(s.fake.ch[0].txmutemode, 3);
  } finally {
    await s.close();
  }
});

test('a transmitter that unlinks while it is being read leaves nothing behind', async () => {
  const s = await open();
  try {
    // the answer to the model request is already on its way when the unlink is heard
    const { gtxmodel } = s.fake.handlers;
    s.fake.handlers.gtxmodel = (p, ctx) => {
      const reply = gtxmodel(p, ctx);
      if (p[0] === '4') {
        s.fake.ch[3].txModel = null;
        s.unit.onNotify('ststx', ['4', '0', '', '']);
      }
      return reply;
    };
    s.fake.setLinked(4, 'ATW-T1407');
    await wait(300);
    const c = s.unit.status.channels[3];
    assert.deepEqual([c.linked, c.txModel, c.txDeviceId, c.txmicgain, c.battery], [false, '', '', null, null]);
  } finally {
    await s.close();
  }
});

test('items the unit refuses do not stop it opening; a unit lost while opening is let go cleanly', async () => {
  const sim = await family.simulate('r1440');
  for (const token of ['gmyname', 'gsys20version', 'gmyid', 'grusts', 'gdial', 'gchhpf', 'geqbandq', 'gmultipairid', 'gtxmodel', 'glevelbatttx', 'gcomppresetname']) sim.fake.handlers[token] = () => ({ nak: 4 });
  delete sim.fake.handlers.gtxtimeout;
  const unit = family.createUnit({ host: '127.0.0.1', modelId: 'r1440', sim });
  try {
    assert.deepEqual(await unit.open(), { model: 'ATW-R1440', firmware: '' });
    const settings = family.buildSettings(unit);
    const st = unit.status;
    for (const x of settings) for (let i = 0; i < 4; i++) {
      const v = x.read(st, i);
      assert.ok(v !== undefined && !(typeof v === 'number' && Number.isNaN(v)), `${x.id} reads ${v}`);
      if (x.value.type === 'enum' && v !== '') assert.ok(x.value.options.includes(v), `${x.id} reads ${v}`);
    }
    assert.equal(st.channels[0].linked, true);
    assert.equal(settings.find((x) => x.id === 'compPreset').value.options.length, 6);
  } finally {
    await unit.close();
    await sim.stop();
  }

  const sim2 = await family.simulate('r1440');
  const { gcompgain } = sim2.fake.handlers;
  let stopped;
  sim2.fake.handlers.gcompgain = (p, ctx) => (p[0] === '2' ? ((stopped = sim2.stop()), null) : gcompgain(p, ctx));
  const unit2 = family.createUnit({ host: '127.0.0.1', modelId: 'r1440', sim: sim2 });
  let lost = 0;
  unit2.on('lost', () => (lost += 1));
  await assert.rejects(unit2.open(), (err) => err.unavailable === true);
  assert.equal(unit2.closed, true);
  assert.equal(unit2.listeners_.length, 0);
  assert.equal(unit2.link.socket, null);
  assert.equal(unit2.watchTimer, null);
  assert.equal(lost, 0, 'a unit that never opened is not reported lost');
  await stopped;
});
