// Every device family the plugin drives. Each entry: { id, name, port, models,
// createUnit, simulate, buildSettings, reportExtras, reportMeterExtras }.
// A model lists the names its units announce themselves by (`wire`).

import { family as uhf } from './uhf/family.js';
import { family as iem } from './iem/family.js';
import { family as d50 } from './d50/family.js';
import { family as sys20 } from './sys20/family.js';
import { family as esw } from './esw/family.js';

export const FAMILIES = Object.freeze([uhf, iem, d50, sys20, esw]);
