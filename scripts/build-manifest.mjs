#!/usr/bin/env node
// Write the manifest's `products` from driver/families.js and driver/products.js.
//
//   node scripts/build-manifest.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { FAMILIES } from '../driver/families.js';
import { PRODUCTS } from '../driver/products.js';

const url = new URL('../soundbase-plugin.json', import.meta.url);
const manifest = JSON.parse(readFileSync(url, 'utf8'));
const products = [];
for (const family of FAMILIES) {
  for (const model of family.models) {
    const p = PRODUCTS[model.id];
    if (!p) throw new Error(`driver/products.js has no entry for ${model.id}`);
    products.push({
      deviceTypeId: `plugin:${manifest.id}/${model.id}`,
      manufacturer: { id: 'audio-technica', name: 'Audio-Technica', logo: { light: 'logos/audio-technica-light.svg', dark: 'logos/audio-technica-dark.svg' } },
      // the host shows the manufacturer's name in front of this
      model: { id: model.id, name: model.name, displayName: model.name },
      family: p.family,
      capabilities: p.capabilities,
      traits: p.traits,
      ...(p.channelName ? { channelName: p.channelName } : {}),
      layout: p.layout,
    });
  }
}
const extra = Object.keys(PRODUCTS).filter((id) => !products.some((p) => p.model.id === id));
if (extra.length) throw new Error(`driver/products.js describes models no family has: ${extra.join(', ')}`);
manifest.products = products;
writeFileSync(url, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${products.length} products`);
