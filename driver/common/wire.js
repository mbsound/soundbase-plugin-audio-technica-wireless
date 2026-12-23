// The line format every Audio-Technica control port speaks.
//
//   request       <token> <S|O> <serial> <unit> <cont> <params>\r
//   reply         <token> <serial> <unit> <cont> <data | ACK | NAK nn>\r
//   notification  MD <token> <serial> <unit> <cont> <data>\r      (one per UDP datagram)
//
// <token> is the command name with its type letter in front (g get, s set, r request,
// n notification); <params> are joined with commas, text in double quotes and padded
// with spaces to a fixed width.

export const CR = '\r';

/** Text as a parameter: cut or padded to `width`, in double quotes. */
export function quoted(text, width) {
  const s = String(text ?? '');
  return `"${width ? s.slice(0, width).padEnd(width, ' ') : s}"`;
}

/** A request line. `handshake` is O for a get and S for anything else. */
export function buildLine(token, params = [], { handshake, serial = '0000', unit = '00', trailingSpace = false } = {}) {
  const h = handshake ?? (token[0] === 'g' ? 'O' : 'S');
  const body = params.join(',');
  return `${token} ${h} ${serial} ${unit} NC ${body}${trailingSpace && body ? ' ' : ''}${CR}`;
}

/** Split a data field on commas, keeping quoted text whole; quotes and trailing padding are dropped. */
export function splitParams(data) {
  const out = [];
  let cur = '';
  let inQuote = false;
  let wasQuoted = false;
  const push = () => {
    out.push(wasQuoted ? cur.replace(/\s+$/, '') : cur.trim());
    cur = '';
    wasQuoted = false;
  };
  for (const ch of String(data ?? '')) {
    if (ch === '"') {
      inQuote = !inQuote;
      wasQuoted = true;
    } else if (ch === ',' && !inQuote) push();
    else cur += ch;
  }
  if (cur !== '' || wasQuoted || out.length) push();
  return out;
}

/**
 * One received line: { md, token, serial, unit, cont, data, ack, nak }.
 * `nak` is the code as a number; null for a line that is not in this format.
 */
export function parseLine(text) {
  let s = String(text ?? '').replace(/[\r\n]+$/, '');
  let md = false;
  if (s.startsWith('MD ')) {
    md = true;
    s = s.slice(3);
  }
  const m = /^(\S+) (\S{1,4}) (\S{1,2}) (NC|CS|CM|CE|SE)(?: (.*))?$/s.exec(s);
  if (!m) return null;
  const data = (m[5] ?? '').replace(/ +$/, '');
  const nak = /^NAK\s*(\d+)?$/.exec(data);
  return { md, token: m[1], serial: m[2], unit: m[3], cont: m[4], data, ack: data === 'ACK', nak: nak ? Number(nak[1] ?? 0) : null };
}

/** What a refusal code means. */
export const NAK_TEXT = Object.freeze({
  1: 'syntax error',
  2: 'the unit does not know this command',
  4: 'a value is out of range',
  5: 'the unit could not send on its notification socket',
  7: 'the charger could not reach its second processor',
  8: 'the receiver could not reach its signal processor',
  9: 'the transmitter did not answer',
  11: 'the transmitter was removed',
  60: 'the radio module reported an error',
  61: 'the transmitter is not linked',
  62: 'this transmitter type does not have that setting',
  70: 'internal error',
  80: 'Dante module error',
  90: 'the unit is busy',
  98: 'storage fault',
  99: 'internal error',
});

/** A command the unit refused. */
export class NakError extends Error {
  constructor(token, code) {
    super(`${token} was refused: ${NAK_TEXT[code] ?? 'refused'} (NAK ${String(code).padStart(2, '0')})`);
    this.code = code;
    this.token = token;
    this.refused = true;
  }
}

export const isIpv4 = (s) => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(String(s ?? '').trim());
export const isMulticast = (s) => isIpv4(s) && Number(String(s).split('.')[0]) >= 224 && Number(String(s).split('.')[0]) <= 239;
