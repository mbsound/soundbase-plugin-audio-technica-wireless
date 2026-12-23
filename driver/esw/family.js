// Engineered Sound Wireless as the adapter sees it: two receivers and two chargers.

import { EswReceiver, EswCharger, MODELS, PORT } from './unit.js';
import { buildSettings, reportExtras, reportMeterExtras } from './settings.js';
import { FakeEswReceiver, FakeEswCharger } from '../fake/fake-esw.js';

export const family = {
  id: 'esw',
  name: 'Engineered Sound Wireless',
  port: PORT,
  models: Object.values(MODELS).map((m) => ({ id: m.id, name: m.name, wire: [...m.wire], channels: m.channels })),

  createUnit({ host, modelId, sim }) {
    const model = MODELS[modelId];
    const Unit = model.kind === 'charger' ? EswCharger : EswReceiver;
    return new Unit({ host, port: sim?.port ?? PORT, model });
  },

  async simulate(modelId) {
    const model = MODELS[modelId];
    const fake = model.kind === 'charger' ? new FakeEswCharger({ model: model.name, bodies: [modelId === 'chg4' ? 1 : 2] }) : new FakeEswReceiver({ model: model.name, dante: model.dante });
    await fake.start();
    fake.animate();
    return { fake, port: fake.port, stop: () => fake.stop() };
  },

  /**
   * One charger port as the card's row: `timeToFull` is 'h:mm', `full` a battery at
   * 100 percent, `fault` an error code other than 0000.
   */
  bayView(bay) {
    const b = bay?.fitted && bay.docked ? bay.battery : null;
    const minutes = b?.minutesToFull;
    return {
      fitted: Boolean(bay?.fitted),
      occupied: Boolean(bay?.fitted && bay.docked),
      charge: Number.isFinite(b?.percent) ? b.percent : null,
      timeToFull: minutes == null ? '' : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`,
      full: b?.percent === 100,
      fault: Boolean(b?.error) && !/^0+$/.test(b.error),
    };
  },

  buildSettings,
  reportExtras,
  reportMeterExtras,
};
