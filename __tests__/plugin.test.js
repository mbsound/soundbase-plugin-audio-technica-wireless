// The adapter through the real shell over HTTP, against the simulated units.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SSE_EVENTS } from '@soundbase/plugin-contract';
import { PRODUCTS, productId, discoverDevices, shutdownDiscovery, getSimulator } from '../adapter.js';

const manifest = JSON.parse(readFileSync(new URL('../soundbase-plugin.json', import.meta.url), 'utf8'));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const handle = await (await import('../main.js')).default;

const request = async (method, path, body) => {
  const res = await fetch(`${handle.url}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

async function openEvents() {
  const controller = new AbortController();
  const res = await fetch(`${handle.url}/events`, { signal: controller.signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const records = [];
  let buffer = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (frame.startsWith(':')) continue;
          const event = /^event: (.*)$/m.exec(frame)?.[1];
          const data = /^data: (.*)$/m.exec(frame)?.[1];
          records.push({ event, data: data ? JSON.parse(data) : null });
        }
      }
    } catch {}
  })();
  return { records, close: () => controller.abort() };
}

const waitFor = async (predicate, timeoutMs = 5000, what = 'condition') => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hit = await predicate();
    if (hit) return hit;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${what}`);
};

const latest = (s, id, key) =>
  s.records
    .filter((r) => r.event === SSE_EVENTS.DEVICE_STATE && r.data.deviceId === id)
    .flatMap((r) => r.data.patches)
    .filter((p) => p.key === key)
    .at(-1)?.value;

test.before(async () => {
  // the shell's own discovery reads the saved config: keep the simulators on, the network off
  const r = await request('PUT', '/config', { values: { simulate: true, discover: false } });
  assert.ok(r.status < 300, JSON.stringify(r.body));
});

test.after(async () => {
  await shutdownDiscovery();
  await handle.close();
});

test('every product the adapter can announce is declared in the manifest, and nothing else', () => {
  assert.deepEqual(manifest.products.map((p) => p.deviceTypeId).sort(), [...PRODUCTS].sort());
  for (const p of manifest.products) {
    assert.equal(p.manufacturer.id, 'audio-technica');
    assert.equal(p.model.id, p.deviceTypeId.split('/')[1]);
    // shown after the manufacturer's name, so it must not repeat it
    assert.equal(p.model.displayName, p.model.name);
    assert.doesNotMatch(p.model.displayName, /Audio-Technica/i);
  }
});

test('one simulated unit per product, each at its own address', async () => {
  const on = await discoverDevices({ simulate: true, discover: false });
  assert.deepEqual(on.map((d) => d.product).sort(), [...PRODUCTS].sort());
  assert.equal(new Set(on.map((d) => d.transport.host)).size, on.length);
  // clear of 127.0.0.1, where other plugins' simulated devices sit
  assert.ok(on.every((d) => d.transport.host.startsWith('127.0.60.')));
});

async function addSim(modelId) {
  const id = `sim:${modelId}`;
  const added = await request('POST', '/devices', { id, product: productId(modelId), config: {} });
  assert.ok([200, 201].includes(added.status), JSON.stringify(added.body));
  const row = await waitFor(async () => {
    const d = (await request('GET', '/devices')).body.devices.find((x) => x.id === id);
    return d?.status.status === 'ok' ? d : null;
  }, 15_000, `${modelId} to open`);
  const path = `/devices/${encodeURIComponent(id)}`;
  const cmd = (propertyId, value, channelIndex) => request('POST', `${path}/commands`, { requestId: `t-${Math.random().toString(36).slice(2)}`, propertyId, value, ...(channelIndex ? { channelIndex } : {}) });
  return { id, row, cmd, remove: () => request('DELETE', path) };
}

const titleCase = (row) => {
  for (const p of row.properties) assert.ok(p.label.split(' ').every((w) => !/^[a-z]/.test(w)), `"${p.label}" is not Title Case`);
};

for (const product of manifest.products) {
  const modelId = product.model.id;
  test(`${modelId}: opens through the shell with its channels, Title Case settings and meters`, async () => {
    const stream = await openEvents();
    const { id, row, remove } = await addSim(modelId);
    try {
      assert.equal(row.channelCount, product.traits.channelCount);
      titleCase(row);
      assert.ok(row.properties.length > 3);
      await waitFor(() => latest(stream, id, 'meters'), 6000, 'meters');
      assert.match(latest(stream, id, 'x.audio-technica.ipAddress'), /^127\.0\.60\.\d+$/);
      assert.deepEqual(latest(stream, id, 'connection'), { connected: true });
    } finally {
      await remove();
      stream.close();
    }
  });
}

test('ATW-R1440: settings and writes', async () => {
  const stream = await openEvents();
  const { id, row, cmd, remove } = await addSim('r1440');
  try {
    const props = new Map(row.properties.map((p) => [p.id, p]));
    for (const p of ['deviceName', 'rfMode', 'volume', 'hpf', 'eqEnable', 'eq1Freq', 'compRatio', 'txGain', 'levelNotification']) assert.equal(props.get(p)?.access, 'readWrite', p);
    for (const p of ['macAddress', 'firmware', 'system20Id', 'txModel']) assert.equal(props.get(p)?.access, 'readOnly', p);
    await waitFor(() => latest(stream, id, 'x.audio-technica.rfBar')?.channels?.[1] > 0, 6000, 'RF bar');
    assert.equal(latest(stream, id, 'x.audio-technica.txSummary').channels[4], 'No Transmitter');
    assert.equal(latest(stream, id, 'deviceProperties').firmwareVersion, '1.0.0');
    assert.equal((await cmd('volume', -5, 2)).status, 202);
    await waitFor(() => latest(stream, id, 'x.audio-technica.volume')?.channels?.[2] === -5, 5000, 'volume');
    assert.equal(getSimulator('r1440').fake.ch[1].chvolume, 15);
    assert.equal((await cmd('txGain', 4, 4)).status, 400);
    await cmd('deviceName', 'foh', undefined);
    await waitFor(() => latest(stream, id, 'deviceName') === 'FOH', 5000, 'name');
  } finally {
    await remove();
    stream.close();
  }
});
