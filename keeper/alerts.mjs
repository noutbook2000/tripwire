// Push alerts for guard owners, through ntfy (https://ntfy.sh): a free push service with apps for
// Android and iOS and a web app, no sign-up. Each owner address has its own topic, tw-<address>,
// and the site links to it. The keeper reads Tripwire's events and posts one message for each:
// drawn, armed, stood down, sold a part, fired, cancelled.
//
// Topics on ntfy.sh are public. Anyone who knows an address can read its alerts (the same events
// are public on chain anyway), and anyone can post to it. So every alert links to its
// transaction on Stellar Expert: check it there before you act on an alert.
//
// The keeper keeps no state between runs. Each run starts 15 minutes back and skips any event
// whose alert is already on the topic (ntfy keeps messages for 12 hours).

import { scValToNative } from '@stellar/stellar-sdk';
import { dep, EXPLORER, log, read, server, short, sv } from './chain.mjs';

export const NTFY = (process.env.TRIPWIRE_NTFY || 'https://ntfy.sh').replace(/\/+$/, '');
const LOOKBACK_LEDGERS = 180; // about 15 minutes: covers the gap between two keeper runs
const PAGE = 100;
const KINDS = ['guard_created', 'guard_armed', 'guard_disarmed', 'guard_fired', 'guard_cancelled'];

/** The ntfy topic for an owner address. Topic names may be up to 64 characters; this is 59. */
export const topicFor = (owner) => `tw-${owner}`;

const NAMES = Object.fromEntries(Object.entries(dep.tokens).map(([name, a]) => [a, name]));
const coin = (a) => NAMES[a] ?? `${a.slice(0, 4)}…${a.slice(-4)}`;
const price = (p14) => (Number(p14) / 1e14).toFixed(3);
const decimals = new Map();
async function amount(token, v) {
  if (!decimals.has(token)) decimals.set(token, Number(await read(token, 'decimals', [])));
  const n = Number(v) / 10 ** decimals.get(token);
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}
function wait(secs) {
  const s = Number(secs);
  if (s % 3600 === 0) return `${s / 3600} h`;
  if (s % 60 === 0) return `${s / 60} min`;
  return `${s} s`;
}

/** Title and text for one event, or null for events that need no alert. */
export async function message(kind, g, data) {
  const w = coin(g.watch);
  const x = coin(g.exit);
  const line = price(g.trigger);
  switch (kind) {
    case 'guard_created':
      return { title: `Guard #${g.id} drawn`, text: `Watching ${w} with your line at ${line}, up to ${await amount(g.watch, g.cap)} ${w}. You will get a message here if it falls under.`, priority: 3 };
    case 'guard_armed':
      return { title: `Guard #${g.id} armed: ${w} at ${price(data.price)}`, text: `${w} is under your line at ${line}. If it stays under for ${wait(g.confirm_secs)}, Tripwire swaps it into ${x}.`, priority: 5 };
    case 'guard_disarmed':
      return { title: `Guard #${g.id} stood down`, text: `${w} is back at ${price(data.price)}, above your line at ${line}. Still watching.`, priority: 3 };
    case 'guard_fired': {
      const swap = `${await amount(g.watch, data.amount_in)} ${w} swapped for ${await amount(g.exit, data.amount_out)} ${x}${data.at ? ` on ${data.at[0]}` : ''} at ${price(data.price)}, sent to your wallet.`;
      if (!data.left) return { title: `Guard #${g.id} fired`, text: swap, priority: 5 };
      return { title: `Guard #${g.id} sold a part`, text: `${swap} No pool takes the other ${await amount(g.watch, data.left)} ${w} at a fair price in the same swap: they go next, or as the pools refill, or stay yours if ${w} comes back over your line.`, priority: 5 };
    }
    case 'guard_cancelled':
      return { title: `Guard #${g.id} cancelled`, text: `Tripwire can no longer move your ${w}: the allowance is back to zero.`, priority: 3 };
    default:
      return null;
  }
}

async function alreadySent(topic, click, title) {
  const r = await fetch(`${NTFY}/${topic}/json?poll=1&since=12h`);
  if (!r.ok) return false;
  const lines = (await r.text()).split('\n').filter(Boolean);
  return lines.some((l) => {
    try {
      const m = JSON.parse(l);
      return m.click === click && m.title === title;
    } catch {
      return false;
    }
  });
}

async function post(topic, m, click) {
  const r = await fetch(NTFY, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic, title: m.title, message: m.text, click, priority: m.priority }),
  });
  if (!r.ok) throw new Error(`ntfy answered HTTP ${r.status}`);
}

let cursor = null;

/** Posts an alert for every new Tripwire event. Returns how many it posted. */
export async function sendAlerts() {
  const filters = [{ type: 'contract', contractIds: [dep.tripwire] }];
  let req;
  if (cursor) req = { filters, cursor, limit: PAGE };
  else req = { filters, startLedger: (await server.getLatestLedger()).sequence - LOOKBACK_LEDGERS, limit: PAGE };
  let posted = 0;
  for (;;) {
    const r = await server.getEvents(req);
    for (const e of r.events) {
      const kind = String(scValToNative(e.topic[0]));
      if (!KINDS.includes(kind)) continue;
      posted += await alertFor(e, kind);
    }
    if (r.cursor) cursor = r.cursor;
    if (r.events.length < PAGE) break;
    req = { filters, cursor, limit: PAGE };
  }
  return posted;
}

async function alertFor(e, kind) {
  const id = scValToNative(e.topic[1]);
  const data = scValToNative(e.value) ?? {};
  try {
    const g = await read(dep.tripwire, 'guard', [sv.u64(id)]);
    const m = await message(kind, g, data);
    if (!m) return 0;
    const topic = topicFor(g.owner);
    const click = `${EXPLORER}/tx/${e.txHash}`;
    if (await alreadySent(topic, click, m.title)) return 0;
    await post(topic, m, click);
    log(`alert #${id} ${kind.replace('guard_', '')} sent to ${NTFY}/${topic}`);
    return 1;
  } catch (err) {
    log(`alert #${id} ${kind.replace('guard_', '')} not sent: ${short(err)}`);
    return 0;
  }
}
