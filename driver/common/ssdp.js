// Finding units: an SSDP search on every network interface, then each answer's
// description file, which names the manufacturer, the model and the device type.

import dgram from 'node:dgram';
import http from 'node:http';
import os from 'node:os';

export const DEVICE_TYPE = 'urn:schemas-upnp-org:device:ATCUDevice:1';
const SEARCH = ['M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"', 'MX: 1', 'ST: ssdp:all', 'USER-AGENT: UPnP/1.1', '', ''].join('\r\n');

function fetchText(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let req;
    // the whole fetch has this long, however slowly an answer trickles in
    const deadline = setTimeout(() => {
      reject(new Error('timed out'));
      req?.destroy();
    }, timeoutMs);
    const fail = (err) => {
      clearTimeout(deadline);
      reject(err);
    };
    try {
      req = http.get(url, { timeout: timeoutMs, agent: false }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          req.destroy();
          return fail(new Error(`HTTP ${res.statusCode}`));
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => {
          body += d;
          if (body.length > 200_000) {
            fail(new Error('description too large'));
            req.destroy();
          }
        });
        res.on('error', fail);
        res.on('aborted', () => fail(new Error('the answer was cut short')));
        res.on('end', () => {
          clearTimeout(deadline);
          resolve(body);
        });
        return undefined;
      });
    } catch (err) {
      return fail(err); // a location that is not a usable URL
    }
    req.on('timeout', () => {
      fail(new Error('timed out'));
      req.destroy();
    });
    req.on('error', fail);
    return undefined;
  });
}

const element = (xml, name) => new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(xml)?.[1] ?? '';

/** The units a description file declares: [{ host, modelName }]. */
export function unitsInDescription(xml, host) {
  const out = [];
  for (const block of String(xml).split(/<device>/).slice(1)) {
    if (element(block, 'deviceType') !== DEVICE_TYPE) continue;
    const modelName = element(block, 'modelName');
    if (modelName) out.push({ host, modelName, manufacturer: element(block, 'manufacturer') });
  }
  return out;
}

/** Ask one address for its description, on the paths these units serve it from. */
export async function describe(host, timeoutMs = 3000) {
  for (const url of [`http://${host}:80/upnp/device.xml`, `http://${host}:49500/devdesc.xml`, `http://${host}:80/devdesc.xml`]) {
    try {
      const units = unitsInDescription(await fetchText(url, timeoutMs), host);
      if (units.length) return units;
    } catch {
      /* try the next path */
    }
  }
  return [];
}

/** One search round: every unit that answers within `waitMs`. */
export async function search({ waitMs = 2500, report = {} } = {}) {
  const locations = new Set();
  const sockets = [];
  const addrs = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  report.interfaces = addrs;
  await Promise.all(
    addrs.map(
      (addr) =>
        new Promise((resolve) => {
          const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
          sockets.push(s);
          s.on('error', () => resolve());
          s.on('message', (msg) => {
            const text = msg.toString('utf8');
            if (!/^HTTP\/1\.1 200 OK/.test(text)) return;
            const loc = /^LOCATION:\s*(\S+)/im.exec(text)?.[1];
            if (loc && /\.xml$/i.test(loc)) locations.add(loc);
          });
          s.bind(0, addr, () => {
            try {
              s.setMulticastInterface(addr);
              s.send(SEARCH, 1900, '239.255.255.250', () => resolve());
            } catch {
              resolve();
            }
          });
        }),
    ),
  );
  await new Promise((r) => setTimeout(r, waitMs));
  for (const s of sockets) {
    try {
      s.close();
    } catch {
      /* closed already */
    }
  }
  const found = new Map();
  await Promise.all(
    [...locations].map(async (loc) => {
      try {
        const host = new URL(loc).hostname;
        for (const u of unitsInDescription(await fetchText(loc, 3000), host)) found.set(`${u.host}/${u.modelName}`, u);
      } catch {
        /* an answer whose description cannot be read is not a unit */
      }
    }),
  );
  report.answers = locations.size;
  return [...found.values()];
}

// One search serves every caller that asks within a short time.
let shared = null;
export function sharedSearch(report) {
  const now = Date.now();
  if (!shared || now - shared.at > 4000) {
    const own = {};
    shared = { at: now, report: own, promise: search({ report: own }) };
  }
  const { promise, report: found } = shared;
  return promise.then((units) => {
    if (report) Object.assign(report, found);
    return units;
  });
}
