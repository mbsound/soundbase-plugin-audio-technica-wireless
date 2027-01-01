// The adapter itself (no HTTP): lifecycle, failure handling, and that what it
// reports is what the manifest declares.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMonitoringAdapter, discoverDevices, shutdownDiscovery, getSimulator, sessionUnit, simAddress, productId, PRODUCTS } from '../adapter.js';

const manifest = JSON.parse(readFileSync(new URL('../soundbase-plugin.json', import.meta.url), 'utf8'));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000, what = 'condition') => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = fn();
    if (hit) return hit;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${what}`);
};

function open(modelId) {
  const state = new Map();
  const warnings = [];
  const adapter = createMonitoringAdapter({ id: `sim:${modelId}`, product: productId(modelId) }, { simulate: true });
  adapter.onState = (key, value) => state.set(key, value);
  adapter.onWarnings = (w) => warnings.push(...w);
  return { adapter, state, warnings };
}
const status = async (p) => {
  try {
    await p;
    return 202;
  } catch (err) {
    return err.status ?? err;
  }
};

test.before(() => discoverDevices({ simulate: true, discover: false }));
test.after(() => shutdownDiscovery());

const models = PRODUCTS.map((p) => p.split('/')[1]);

for (const modelId of models) {
  test(`${modelId}: every card row is bound to something this model reports, in the declared scope`, async () => {
    const { adapter, state } = open(modelId);
    try {
      await adapter.open();
      await until(() => state.has('meters'), 6000, 'meters');
      await delay(600);
      const product = manifest.products.find((p) => p.model.id === modelId);
      // an extension key is `x.<plugin>.<name>`; anything after that is a path inside its value
      const split = (bind) => {
        const parts = bind.split('.');
        const at = bind.startsWith('x.') ? 3 : 1;
        return [parts.slice(0, at).join('.'), parts.slice(at)];
      };
      const check = (bind, slot, what) => {
        const [key, path] = split(bind);
        assert.ok(state.has(key), `${modelId}: card ${what} ${bind}, which is never reported`);
        const value = state.get(key);
        const perChannel = value && typeof value === 'object' && 'channels' in value;
        // a channel row reads a channel's value, a device row the device's
        if (key.startsWith('x.')) assert.equal(perChannel ? 'channel' : 'device', slot, `${modelId}: the ${slot} row ${what} ${bind}, which is reported per ${perChannel ? 'channel' : 'device'}`);
        if (!path.length) return;
        const values = perChannel ? Object.values(value.channels) : [value];
        assert.ok(values.some((v) => path.reduce((at, step) => at?.[step], v) !== undefined), `${modelId}: card ${what} ${bind}, but nothing reported has ${path.join('.')}`);
      };
      for (const [slot, nodes] of [['channel', product.layout.channel], ['device', product.layout.device]]) {
        for (const node of nodes) {
          // what a row shows, what its label is taken from, and what decides whether it is drawn at all
          if (node.bind) check(node.bind, slot, 'binds');
          if (node.labelFrom?.bind) check(node.labelFrom.bind, slot, 'labels from');
          if (node.visibleWhen?.bind) check(node.visibleWhen.bind, slot, 'is shown by');
          if (node.type === 'meter') {
            assert.ok(node.scale && node.scale.max > node.scale.min, `${modelId}: meter ${node.bind} has no scale of its own`);
            assert.equal(node.scale.ticks ?? node.scale.labels ?? node.ticks ?? node.tickLabels, undefined, `${modelId}: meter ${node.bind} has tick labels`);
          }
          if (node.label) assert.ok(node.label.split(' ').every((w) => !/^[a-z]/.test(w)), `${modelId}: "${node.label}" is not Title Case`);
          // a cell on a channel's card has room for about eight characters
          if (slot === 'channel' && node.type === 'value' && !node.region && node.format === 'text') {
            const [key, path] = split(node.bind);
            for (const v of Object.values(state.get(key).channels ?? {})) {
              const shown = String(path.reduce((at, step) => at?.[step], v) ?? '');
              assert.ok([...shown].length <= 8, `${modelId}: "${shown}" (${node.label}) is too long for a card cell`);
            }
          }
        }
      }
      const declared = new Map(manifest.stateKeys.filter((k) => typeof k === 'object').map((k) => [k.key, k.scope]));
      for (const [key, value] of state) {
        if (!key.startsWith('x.')) continue;
        assert.ok(declared.has(key), `${key} is reported but not declared`);
        const scope = value && typeof value === 'object' && 'channels' in value ? 'channel' : 'device';
        assert.equal(scope, declared.get(key), `${key} is reported per ${scope}`);
      }
    } finally {
      await adapter.close();
    }
  });

  test(`${modelId}: wrong kinds of value are turned away without a change`, async () => {
    const { adapter } = open(modelId);
    try {
      const { properties } = await adapter.open();
      for (const p of properties.filter((x) => x.access === 'readWrite')) {
        for (const value of [null, {}, true, ['x'], 'definitely not an option \u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9\u00e9']) {
          if (p.value.type === 'string' && typeof value === 'string') continue;
          if (p.value.type === 'boolean' && typeof value === 'boolean') continue;
          const code = await status(adapter.setProperty({ propertyId: p.id, value, ...(p.scope === 'channel' ? { channelIndex: 1 } : {}) }));
          assert.ok(code === 400 || code === 409, `${modelId} ${p.id} took ${JSON.stringify(value)} (${code})`);
        }
      }
      for (const p of properties.filter((x) => x.access === 'readOnly').slice(0, 2)) {
        assert.equal(await status(adapter.setProperty({ propertyId: p.id, value: 'x', channelIndex: 1 })), 400);
      }
      assert.equal(await status(adapter.setProperty({ propertyId: 'nope', value: 1 })), 400);
      assert.equal(await status(adapter.setProperty({ propertyId: 'frequency', value: 500, channelIndex: 99 })), 400);
    } finally {
      await adapter.close();
    }
  });
}

for (const modelId of models) {
  test(`${modelId}: what the catalog says it can do is what it does`, async () => {
    const { adapter, state } = open(modelId);
    try {
      const { properties } = await adapter.open();
      await until(() => state.has('meters'), 6000, 'meters');
      await delay(300);
      const product = manifest.products.find((p) => p.model.id === modelId);
      const can = product.capabilities ?? {};
      const writable = (key) => properties.find((p) => p.stateBinding.key === key && !p.stateBinding.path && p.access === 'readWrite');
      // a charger's card is named by the plugin, as the host expects of a charger
      if (!product.traits.isCharger) assert.equal(Boolean(can.name), Boolean(writable('channelName')), `${modelId}: name`);
      assert.equal(Boolean(can.frequency), Boolean(writable('frequency')), `${modelId}: frequency`);
      assert.equal(Boolean(can.identify), properties.some((p) => p.role === 'identify' && p.access === 'readWrite'), `${modelId}: identify`);
      // a battery is a real percentage or it is not claimed
      const percents = Object.values(state.get('battery')?.channels ?? {}).filter((b) => Number.isFinite(b?.percent));
      assert.equal(Boolean(can.battery), percents.length > 0, `${modelId}: battery`);
      // the rule the host holds a new name to is the one the unit's own setting has
      assert.equal(product.channelName?.maxLength, writable('channelName')?.value.maxLength, `${modelId}: channel name length`);
      assert.equal(state.get('deviceProperties').model, product.model.name);
    } finally {
      await adapter.close();
    }
  });
}

test('a warning a unit raises after it has opened is shown, and withdrawn when the unit withdraws it', async () => {
  const { adapter } = open('r1440');
  const lists = [];
  adapter.onWarnings = (list) => lists.push(list.map((w) => w.message));
  try {
    await adapter.open();
    const unit = sessionUnit('sim:r1440');
    const before = lists.at(-1) ?? [];
    unit.warnings.push('Something Worth Knowing.');
    await until(() => lists.at(-1)?.includes('Something Worth Knowing.'), 4000, 'the warning');
    unit.warnings.splice(unit.warnings.indexOf('Something Worth Knowing.'), 1);
    await until(() => !lists.at(-1)?.includes('Something Worth Knowing.'), 4000, 'the warning to go');
    assert.deepEqual(lists.at(-1), before);
    const sent = lists.length;
    await delay(2500);
    assert.equal(lists.length, sent); // an unchanged list is not sent again
  } finally {
    await adapter.close();
  }
});

test('two users of one device share its session; one leaving takes only its own listeners with it', async () => {
  const a = open('r1440');
  const b = open('r1440');
  try {
    await Promise.all([a.adapter.open(), b.adapter.open()]);
    const unit = sessionUnit('sim:r1440');
    assert.equal(unit.listenerCount('status'), 2);
    await b.adapter.close();
    assert.equal(sessionUnit('sim:r1440'), unit);
    assert.equal(unit.closed, false);
    assert.equal(unit.listenerCount('status'), 1);
    assert.equal(unit.listenerCount('meters'), 1);
    assert.equal(await status(a.adapter.setProperty({ propertyId: 'volume', value: 2, channelIndex: 1 })), 202);
    assert.equal(await status(b.adapter.setProperty({ propertyId: 'volume', value: 2, channelIndex: 1 })), 503);
  } finally {
    await a.adapter.close();
    await b.adapter.close();
  }
  assert.equal(sessionUnit('sim:r1440'), null);
});

test('a charger whose unit goes stops flashing its dots, shows offline, and picks up again', async () => {
  const { adapter } = open('chg6');
  const BLINK = 'x.audio-technica.blink';
  const seen = [];
  adapter.onState = (key, value) => {
    if (key === BLINK) seen.push(value.channels[0]);
    if (key === 'connection') seen.push(value.connected ? 'online' : 'offline');
  };
  try {
    await adapter.open();
    const unit = sessionUnit('sim:chg6');
    // every fitted bay holds a battery that is half charged: its dot flashes
    for (const bay of unit.status.channels) Object.assign(bay, { present: true, occupied: true, battery: 60, error: 0 });
    unit.emit('status', unit.status);
    await until(() => seen.includes(true), 3000, 'a flash');
    unit.fail(Object.assign(new Error('gone'), { unavailable: true }));
    const at = seen.indexOf('offline');
    assert.ok(at > 0);
    assert.equal(seen.slice(0, at).filter((x) => typeof x === 'boolean').at(-1), false); // put out before it shows offline
    await delay(700);
    assert.deepEqual(seen.slice(at + 1), []); // and nothing flashes while it is away
    await until(() => seen.includes('online', at), 5000, 'the charger to come back');
  } finally {
    await adapter.close();
  }
});

test('a unit added by hand at a simulator\'s address is that simulator, and keeps the simulators up', async () => {
  const state = new Map();
  const adapter = createMonitoringAdapter({ id: `net:${simAddress('t3205')}`, product: productId('t3205') }, { simulate: false });
  adapter.onState = (key, value) => state.set(key, value);
  try {
    await adapter.open();
    assert.equal(state.get('x.audio-technica.ipAddress'), simAddress('t3205'));
    await discoverDevices({ simulate: false, discover: false }); // the setting is off, but a simulated device is open
    assert.ok(getSimulator('t3205'));
    assert.deepEqual(state.get('connection'), { connected: true });
  } finally {
    await adapter.close();
  }
  await discoverDevices({ simulate: true, discover: false }); // as the tests after this one expect
});

test('a charger card is headed by its model without the series prefix', async () => {
  for (const [modelId, header] of [['chg6', 'CHG6'], ['chg7', 'CHG7'], ['chg4', 'CHG4'], ['chg5', 'CHG5']]) {
    const { adapter, state } = open(modelId);
    try {
      await adapter.open();
      assert.equal(state.get('channelName').channels[0], header);
    } finally {
      await adapter.close();
    }
  }
});

test('a device removed while it is connecting leaves no session behind', async () => {
  const { adapter } = open('r1440');
  const opening = adapter.open();
  await adapter.close();
  await assert.rejects(opening);
  const fake = getSimulator('r1440').fake;
  await delay(400);
  assert.equal(fake.sockets.size, 0);
});

test('a unit that goes quiet shows offline, comes back by itself, and refuses changes meanwhile as unavailable', async () => {
  const { adapter, state } = open('r1440');
  const fake = getSimulator('r1440').fake;
  try {
    await adapter.open();
    assert.deepEqual(state.get('connection'), { connected: true });
    fake.silent = true;
    // a change that gets no answer is what shows the unit is gone
    assert.equal(await status(adapter.setProperty({ propertyId: 'volume', value: 3, channelIndex: 1 })), 503);
    await until(() => state.get('connection')?.connected === false, 15_000, 'offline');
    assert.equal(await status(adapter.setProperty({ propertyId: 'volume', value: 3, channelIndex: 1 })), 503);
    fake.silent = false;
    await until(() => state.get('connection')?.connected === true, 20_000, 'reconnect');
    assert.equal(await status(adapter.setProperty({ propertyId: 'volume', value: 3, channelIndex: 1 })), 202);
  } finally {
    fake.silent = false;
    await adapter.close();
  }
});

test('changes sent together are applied one after another', async () => {
  const { adapter, state } = open('r1440');
  try {
    await adapter.open();
    const results = await Promise.all([-3, 0, 4, 7].map((n) => status(adapter.setProperty({ propertyId: 'volume', value: n, channelIndex: 1 }))));
    assert.deepEqual(results, [202, 202, 202, 202]);
    assert.equal(state.get('x.audio-technica.volume').channels[1], 7);
  } finally {
    await adapter.close();
  }
});

test('simulators start once however many ask, and stay while a simulated device is open', async () => {
  await shutdownDiscovery();
  await delay(300); // sockets finish closing
  const handles = () => process._getActiveHandles().length;
  const before = handles();
  await Promise.all([discoverDevices({ simulate: true, discover: false }), discoverDevices({ simulate: true, discover: false }), discoverDevices({ simulate: true, discover: false })]);
  const once = handles() - before;
  await shutdownDiscovery();
  await delay(300);
  assert.equal(handles(), before); // everything a start opened is closed again
  await discoverDevices({ simulate: true, discover: false });
  assert.equal(handles() - before, once);
  const { adapter, state } = open('r1440');
  try {
    await adapter.open();
    // the setting is turned off while the device is still added
    await discoverDevices({ simulate: false, discover: false });
    await delay(1500);
    assert.deepEqual(state.get('connection'), { connected: true });
    assert.ok(getSimulator('r1440'));
  } finally {
    await adapter.close();
  }
  assert.deepEqual(await discoverDevices({ simulate: false, discover: false }), []);
  assert.equal(getSimulator('r1440'), null);
});
