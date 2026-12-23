// System 20 PRO as the adapter sees it.

import { Sys20Unit, MODELS, PORT } from './unit.js';
import { buildSettings, reportExtras, reportMeterExtras } from './settings.js';
import { FakeSys20 } from '../fake/fake-sys20.js';

export const family = {
  id: 'sys20',
  name: 'System 20 PRO',
  port: PORT,
  models: Object.values(MODELS).map((m) => ({ id: m.id, name: m.name, wire: [m.wire], channels: m.channels })),

  createUnit({ host, modelId, sim }) {
    return new Sys20Unit({ host, port: sim?.port ?? PORT, model: MODELS[modelId] });
  },

  async simulate() {
    const fake = await new FakeSys20().start();
    fake.animate();
    return { fake, port: fake.port, stop: () => fake.stop() };
  },

  buildSettings,
  reportExtras,
  reportMeterExtras,
};
