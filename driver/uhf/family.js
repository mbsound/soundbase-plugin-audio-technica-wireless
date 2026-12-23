// The UHF receivers (5000 Series, 3000 Series, 3000 Digital) as the adapter sees them.

import { UhfUnit, MODELS, PORT } from './unit.js';
import { buildSettings, reportExtras, reportMeterExtras } from './settings.js';
import { FakeUhf } from '../fake/fake-uhf.js';

export const family = {
  id: 'uhf',
  name: 'UHF Receivers',
  port: PORT,
  models: Object.values(MODELS).map((m) => ({ id: m.id, name: m.name, wire: [m.wire], channels: m.channels })),

  createUnit({ host, modelId, sim }) {
    return new UhfUnit({ host, port: sim?.port ?? PORT, model: MODELS[modelId] });
  },

  async simulate(modelId) {
    const fake = await new FakeUhf({ model: MODELS[modelId].wire }).start();
    fake.animate();
    return { fake, port: fake.port, stop: () => fake.stop() };
  },

  buildSettings,
  reportExtras,
  reportMeterExtras,
};
