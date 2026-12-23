// The D50 Series as the adapter sees it: receivers, and chargers as devices of their own.

import { D50Receiver, RECEIVERS, PORT } from './unit.js';
import { D50Charger, CHARGERS } from './charger.js';
import { buildSettings, reportExtras, reportMeterExtras } from './settings.js';
import { FakeD50Receiver, FakeD50Charger } from '../fake/fake-d50.js';

const MODELS = { ...RECEIVERS, ...CHARGERS };

export const family = {
  id: 'd50',
  name: 'D50 Series',
  port: PORT,
  models: Object.values(MODELS).map((m) => ({ id: m.id, name: m.name, wire: [m.wire], channels: m.channels })),

  createUnit({ host, modelId, sim }) {
    const model = MODELS[modelId];
    const Unit = model.charger ? D50Charger : D50Receiver;
    return new Unit({ host, port: sim?.port ?? PORT, model });
  },

  async simulate(modelId, opts = {}) {
    const model = MODELS[modelId];
    const fake = await (model.charger ? new FakeD50Charger({ model, units: opts.units ?? 2 }) : new FakeD50Receiver({ model })).start();
    fake.animate();
    return { fake, port: fake.port, stop: () => fake.stop() };
  },

  /**
   * One charger port as the card's row: `timeToFull` is 'h:mm' (9959 is the charger's
   * "not known"), `full` a battery at 100 percent, `fault` an error code other than 0000.
   * A dock adapter's battery cannot be read as a percentage.
   */
  bayView(bay) {
    const occupied = Boolean(bay?.present && bay.occupied);
    const time = occupied && /^\d{4}$/.test(bay.timeToFull ?? '') && bay.timeToFull !== '9959' ? bay.timeToFull : '';
    return {
      fitted: Boolean(bay?.present),
      occupied,
      charge: occupied && Number.isFinite(bay.battery) ? bay.battery : null,
      timeToFull: time ? `${Number(time.slice(0, 2))}:${time.slice(2)}` : '',
      full: occupied && bay.battery === 100,
      fault: occupied && Boolean(bay.error),
    };
  },

  buildSettings,
  reportExtras,
  reportMeterExtras,
};
