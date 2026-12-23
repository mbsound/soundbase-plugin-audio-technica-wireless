// 3000 Series in-ear monitor as the adapter sees it.

import { IemUnit, MODELS, PORT } from './unit.js';
import { buildSettings, reportExtras, reportMeterExtras } from './settings.js';
import { FakeIem } from '../fake/fake-iem.js';

export const family = {
  id: 'iem',
  name: '3000 Series In-Ear Monitor',
  port: PORT,
  models: Object.values(MODELS).map((m) => ({ id: m.id, name: m.name, wire: [m.wire], channels: m.channels })),

  createUnit({ host, modelId, sim }) {
    return new IemUnit({ host, port: sim?.port ?? PORT, model: MODELS[modelId] });
  },

  async simulate() {
    const fake = await new FakeIem().start();
    fake.animate();
    return { fake, port: fake.port, stop: () => fake.stop() };
  },

  buildSettings,
  reportExtras,
  reportMeterExtras,
};
