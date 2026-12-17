import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FEED_NAMES, TESTNET } from '../lib/config';
import { ago, amount, duration, fromP14, fromUnits, short, toP14, toUnits } from '../lib/format';
import {
  balances,
  cancelGuard,
  createGuard,
  DUSD,
  explain,
  faucet,
  feedPrices,
  fired,
  guardsOf,
  health,
  poke,
  preview,
  recentEvents,
  SAFE,
  setFeed,
  simulatePoke,
  tag,
  type FeedPrice,
  type Guard,
  type GuardState,
  type Health,
  type Preview,
  type TwEvent,
} from '../lib/tripwire';
import type { Sent } from '../lib/soroban';
import { connectFreighter, createTestWallet, forgetTestWallet, savedTestWallet, type Wallet } from '../lib/wallet';
import { Toast } from '../components/Chrome';
import { Wire } from '../components/Wire';

type TxItem = { id: number; label: string; status: 'pending' | 'ok' | 'failed'; hash?: string; at: number };
type Bal = { xlm: bigint; dusd: bigint; safe: bigint };
type Draft = { trigger: number; confirmSecs: number; slippageBps: number; tipBps: number; cap: string };

const LIVE: GuardState[] = ['Watching', 'Armed'];
const ONE = 100_000_000_000_000n;
const nowSec = () => Math.floor(Date.now() / 1000);

export function Try() {
  const [wallet, setWallet] = useState<Wallet | null>(() => savedTestWallet());
  const [bal, setBal] = useState<Bal | null>(null);
  const [guards, setGuards] = useState<Guard[] | null>(null);
  const [pv, setPv] = useState<Preview | null>(null);
  const [market, setMarket] = useState<Health | null>(null);
  const [dusdFeeds, setDusdFeeds] = useState<FeedPrice[]>([]);
  const [safeFeeds, setSafeFeeds] = useState<FeedPrice[]>([]);
  const [events, setEvents] = useState<TwEvent[]>([]);
  const [txs, setTxs] = useState<TxItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null);
  const [now, setNow] = useState(nowSec);
  const [draft, setDraft] = useState<Draft>({ trigger: 0.97, confirmSecs: 30, slippageBps: 300, tipBps: 10, cap: '' });
  const [flash, setFlash] = useState(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const keeperBusy = useRef(false);
  const txId = useRef(0);

  const live = useMemo(() => guards?.find((g) => LIVE.includes(tag<GuardState>(g.state))), [guards]);
  const lastFired = useMemo(
    () => guards?.filter((g) => tag<GuardState>(g.state) === 'Fired').sort((a, b) => Number(b.id - a.id))[0],
    [guards],
  );

  // flash the room red when a guard of ours fires while we watch
  const seenFired = useRef<bigint | null | undefined>(undefined);
  useEffect(() => {
    if (guards === null) return;
    const id = lastFired?.id ?? null;
    if (seenFired.current !== undefined && id !== null && id !== seenFired.current) setFlash((n) => n + 1);
    seenFired.current = id;
  }, [guards, lastFired]);

  // ───────── polling ─────────
  const refresh = useCallback(async () => {
    const w = wallet?.address;
    const [b, gs, m, df, sf] = await Promise.all([
      w ? balances(w) : Promise.resolve(null),
      w ? guardsOf(w).catch(() => [] as Guard[]) : Promise.resolve([] as Guard[]),
      health(DUSD).catch(() => null),
      feedPrices(DUSD),
      feedPrices(SAFE),
    ]);
    setBal(b);
    setGuards(w ? gs : null);
    setMarket(m);
    setDusdFeeds(df);
    setSafeFeeds(sf);
    const lg = gs.find((g) => LIVE.includes(tag<GuardState>(g.state)));
    setPv(lg ? await preview(lg.id).catch(() => null) : null);
  }, [wallet]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    const load = () => recentEvents(30).then(setEvents).catch(() => {});
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(nowSec()), 1000);
    return () => clearInterval(t);
  }, []);

  // ───────── sending ─────────
  /** Every transaction from this page goes after the previous one (one account, one sequence number). */
  const send = useCallback((label: string, fn: () => Promise<Sent>, ctx: 'tripwire' | 'faucet' | 'feed' = 'tripwire') => {
    const id = ++txId.current;
    setTxs((l) => [{ id, label, status: 'pending' as const, at: nowSec() }, ...l].slice(0, 14));
    const p = queue.current.then(async () => {
      try {
        const r = await fn();
        setTxs((l) => l.map((x) => (x.id === id ? { ...x, status: 'ok', hash: r.hash } : x)));
        return r;
      } catch (e) {
        setTxs((l) => l.map((x) => (x.id === id ? { ...x, status: 'failed' } : x)));
        setToast({ msg: explain(e, ctx), kind: 'err' });
        throw e;
      }
    });
    queue.current = p.catch(() => {});
    return p;
  }, []);

  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    try {
      await fn();
    } catch {
      /* already reported */
    } finally {
      setBusy(null);
      refresh();
    }
  };

  // ───────── auto keeper (test wallet only: it signs without prompts) ─────────
  useEffect(() => {
    if (!wallet || wallet.kind !== 'test' || !auto || !live || busy || keeperBusy.current) return;
    const id = live.id;
    keeperBusy.current = true;
    simulatePoke(wallet.address, id)
      .then(async (r) => {
        if (r === 'Armed' || r === 'Disarmed' || r === 'Fired') {
          await send(`Keeper: ${r === 'Fired' ? 'fire' : r === 'Armed' ? 'arm' : 'disarm'} guard #${id}`, () => poke(wallet, id));
          await refresh();
        }
      })
      .catch(() => {})
      .finally(() => {
        keeperBusy.current = false;
      });
  }, [pv, wallet, auto, live, busy, send, refresh]);

  // ───────── lab ─────────
  const setFeeds = async (targets: (bigint | null)[]) => {
    if (!wallet) return;
    // keep the exit coin's feeds fresh too, or Tripwire refuses to swap into it
    const day = 86_400;
    for (let i = 0; i < 3; i++) {
      const f = safeFeeds[i];
      if (!f || f.price !== ONE || nowSec() - Number(f.timestamp) > day) {
        await send(`Feed ${FEED_NAMES[i]}: SAFE → 1.000`, () => setFeed(wallet, TESTNET.feeds[i], SAFE, ONE), 'feed');
      }
    }
    for (let i = 0; i < 3; i++) {
      const t = targets[i];
      if (t === null) continue;
      const cur = dusdFeeds[i];
      if (cur && cur.price === t && nowSec() - Number(cur.timestamp) < day) continue;
      await send(`Feed ${FEED_NAMES[i]}: DUSD → ${fromP14(t).toFixed(3)}`, () => setFeed(wallet, TESTNET.feeds[i], DUSD, t), 'feed');
    }
  };

  // ───────── steps ─────────
  const lowNow = pv?.watch.ok && live ? pv.watch.price < live.trigger : false;
  const steps = [
    { k: 'Wallet', done: !!wallet },
    { k: 'Coins', done: (bal?.dusd ?? 0n) > 0n || (guards?.length ?? 0) > 0 },
    { k: 'Line', done: !!live || !!lastFired },
    { k: 'Depeg', done: !!lowNow || (!!lastFired && !live) },
    { k: 'Fire', done: !!lastFired && !live },
  ];
  const current = steps.findIndex((s) => !s.done);
  const line = live ? fromP14(live.trigger) : draft.trigger;
  const lineLabel = live ? `guard #${live.id}` : wallet ? 'your draft line' : 'example line';

  return (
    <main className="lab">
      <header className="lab-head wrap">
        <h1>Break a peg</h1>
        <div className="lab-intro">
          <p>
            DUSD is a demo dollar with three open price feeds, so you can sink it yourself. Draw a line, drag the feeds
            through it, and watch a keeper swap your DUSD for SAFE through a real Soroswap pool on Stellar testnet.
          </p>
          <ol className="rail" aria-label="Progress">
            {steps.map((s, i) => (
              <li key={s.k} className={`${s.done ? 'done' : ''}${i === current ? ' now' : ''}`}>
                <b>{s.done ? '✓' : String(i + 1).padStart(2, '0')}</b>
                {s.k}
              </li>
            ))}
          </ol>
        </div>
      </header>

      <div className="lab-grid wrap">
        <Instrument
          feeds={dusdFeeds}
          safe={safeFeeds}
          market={market}
          line={line}
          lineLabel={lineLabel}
          now={now}
          canSend={!!wallet && !busy}
          sending={busy === 'lab'}
          onSend={(t) => act('lab', () => setFeeds(t))}
        />

        <aside className="side">
          <WalletBlock
            wallet={wallet}
            bal={bal}
            busy={busy}
            onTest={() =>
              act('wallet', async () => {
                try {
                  setWallet(await createTestWallet());
                  setToast({ msg: 'Test wallet created and funded with test XLM.', kind: 'ok' });
                } catch (e) {
                  setToast({ msg: explain(e), kind: 'err' });
                }
              })
            }
            onFreighter={() =>
              act('wallet', async () => {
                try {
                  setWallet(await connectFreighter());
                } catch (e) {
                  setToast({ msg: explain(e), kind: 'err' });
                }
              })
            }
            onFaucet={() => wallet && act('faucet', () => send('Faucet: 1,000 DUSD', () => faucet(wallet, DUSD), 'faucet'))}
            onForget={() => {
              if (wallet?.kind === 'test') forgetTestWallet();
              setWallet(null);
              setGuards(null);
              setBal(null);
              seenFired.current = undefined;
            }}
          />

          {wallet && live && (
            <GuardBlock
              g={live}
              pv={pv}
              now={now}
              busy={busy}
              auto={auto}
              canAuto={wallet.kind === 'test'}
              onAuto={setAuto}
              onPoke={() => act('poke', () => send(`Keeper: poke guard #${live.id}`, () => poke(wallet, live.id)))}
              onCancel={() => act('cancel', () => send(`Cancel guard #${live.id}`, () => cancelGuard(wallet, live.id)))}
            />
          )}

          {wallet && !live && lastFired && (
            <FiredBlock
              key={String(lastFired.id)}
              g={lastFired}
              me={wallet.address}
              hash={
                events.find((e) => e.kind === 'guard_fired' && e.id === lastFired.id)?.hash ??
                txs.find((t) => t.label === `Keeper: fire guard #${lastFired.id}`)?.hash
              }
            />
          )}

          {wallet && !live && guards !== null && (
            <CreateBlock
              draft={draft}
              setDraft={setDraft}
              balance={bal?.dusd ?? 0n}
              busy={busy}
              again={!!lastFired}
              onCreate={() => {
                const capNum = draft.cap === '' ? fromUnits(bal?.dusd ?? 0n) : Number(draft.cap);
                act('create', () =>
                  send('Draw a line: DUSD → SAFE', () =>
                    createGuard(wallet, {
                      trigger: draft.trigger,
                      confirmSecs: draft.confirmSecs,
                      slippageBps: draft.slippageBps,
                      tipBps: draft.tipBps,
                      cap: toUnits(capNum),
                      days: 30,
                    }),
                  ),
                );
              }}
            />
          )}

          <section className="block">
            <header className="block-head">
              <h2>Activity</h2>
              <span>
                <i className="live" /> Tripwire on testnet
              </span>
            </header>
            <ul className="log">
              {txs.map((t) => (
                <li key={`tx${t.id}`} className={t.status}>
                  <span className="what">
                    <b>You</b> {t.label}
                    {t.status === 'failed' ? ' · failed' : t.status === 'pending' ? ' · sending…' : ''}
                  </span>
                  {t.hash ? (
                    <a href={`${TESTNET.explorer}/tx/${t.hash}`} target="_blank" rel="noreferrer">
                      {t.hash.slice(0, 6)} ↗
                    </a>
                  ) : (
                    <span className="when">{ago(now - t.at)}</span>
                  )}
                </li>
              ))}
              {events.map((e) => (
                <li key={`${e.hash}${e.kind}${e.id}`} className={e.kind}>
                  <span className="what">{describe(e, wallet?.address)}</span>
                  <a href={`${TESTNET.explorer}/tx/${e.hash}`} target="_blank" rel="noreferrer">
                    {ago(now - e.at)} ↗
                  </a>
                </li>
              ))}
              {!events.length && !txs.length && <li className="what dim">Reading recent events…</li>}
            </ul>
          </section>
        </aside>
      </div>
      {flash > 0 && <div key={flash} className="flash" aria-hidden="true" />}
      {toast && <Toast msg={toast.msg} kind={toast.kind} onClose={() => setToast(null)} />}
    </main>
  );
}

function describe(e: TwEvent, me?: string) {
  const mine = !!(e.owner && me && e.owner === me);
  const who = `${mine ? 'Your guard' : 'Guard'} #${String(e.id)}`;
  const d = e.data as Record<string, bigint | string>;
  switch (e.kind) {
    case 'guard_created':
      return (
        <>
          <b>{who}</b> line at {fromP14(d.trigger as bigint).toFixed(3)}
        </>
      );
    case 'guard_armed':
      return (
        <>
          <b>{who}</b> armed at {fromP14(d.price as bigint).toFixed(4)}
        </>
      );
    case 'guard_disarmed':
      return (
        <>
          <b>{who}</b> disarmed at {fromP14(d.price as bigint).toFixed(4)}
        </>
      );
    case 'guard_fired':
      return (
        <>
          <b>{who} fired</b> {amount(d.amount_in as bigint)} DUSD → {amount(d.amount_out as bigint)} SAFE
        </>
      );
    case 'guard_cancelled':
      return (
        <>
          <b>{who}</b> cancelled
        </>
      );
    case 'market_set':
      return <>Market listed</>;
    default:
      return <>{e.kind}</>;
  }
}

// ───────────────────────── the instrument: three feeds and the line ─────────────────────────

const HI = 1.02;
const LO = 0.86;
const fy = (p: number) => (HI - Math.min(HI, Math.max(LO, p))) / (HI - LO);
const snap = (p: number) => Math.round(Math.min(HI, Math.max(LO, p)) * 200) / 200;
const TICKS = [1.02, 1.0, 0.98, 0.96, 0.94, 0.92, 0.9, 0.88, 0.86];

function Instrument(props: {
  feeds: FeedPrice[];
  safe: FeedPrice[];
  market: Health | null;
  line: number;
  lineLabel: string;
  now: number;
  canSend: boolean;
  sending: boolean;
  onSend: (targets: (bigint | null)[]) => void;
}) {
  const { feeds, safe, market, line, lineLabel, now } = props;
  const [pending, setPending] = useState<(number | null)[]>([null, null, null]);
  const box = useRef<HTMLDivElement>(null);
  const cur = [0, 1, 2].map((i) => (feeds[i] ? fromP14(feeds[i]!.price) : null));
  const curKey = cur.join(',');

  // forget a pending value once the chain shows it
  useEffect(() => {
    setPending((p) => p.map((v, i) => (v !== null && cur[i] !== null && Math.abs(v - cur[i]!) < 1e-9 ? null : v)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curKey]);

  const priceAt = (clientY: number) => {
    const r = box.current!.getBoundingClientRect();
    return snap(HI - ((clientY - r.top) / r.height) * (HI - LO));
  };
  const setOne = (i: number, v: number) =>
    setPending((p) => p.map((x, j) => (j === i ? (cur[i] !== null && Math.abs(v - cur[i]!) < 1e-9 ? null : v) : x)));

  const median = market?.ok ? fromP14(market.price) : null;
  const statusOf = (i: number) => {
    const r = market?.readings.find((x) => x.oracle === TESTNET.feeds[i]);
    return r ? tag<string>(r.status) : 'Missing';
  };
  const changed = pending.filter((v) => v !== null).length;
  const preset = (vals: (number | null)[]) => props.onSend(vals.map((v) => (v === null ? null : toP14(v))));
  const safeAge = safe[0] ? now - Number(safe[0].timestamp) : null;

  return (
    <section className="inst" aria-label="DUSD price feeds">
      <div className="inst-top">
        <div>
          <span className="k">DUSD · median of feeds A, B, C</span>
          <div className={`inst-num${median !== null && median < line ? ' below' : ''}`}>{median === null ? '—' : median.toFixed(4)}</div>
          <span className="k">
            {market ? (market.ok ? `${market.used} of 3 feeds agree · quorum 2` : 'no quorum: the guard waits') : 'reading feeds…'}
          </span>
        </div>
        <p className="inst-hint">
          Drag a feed through the line and send it, or pick a scene below. The feeds are open on purpose; a real guard
          reads Reflector and RedStone.
        </p>
      </div>

      <div className="faders" ref={box}>
        {TICKS.map((t) => (
          <div key={t} className={`f-rule${t === 1 ? ' peg' : ''}`} style={{ top: `${fy(t) * 100}%` }}>
            <span>{t.toFixed(2)}</span>
          </div>
        ))}
        {median !== null && (
          <div className="f-median" style={{ top: `${fy(median) * 100}%` }}>
            <span>median</span>
          </div>
        )}
        <div className="f-wire" style={{ top: `${fy(line) * 100}%` }}>
          <Wire room={64} pulse={median} />
          <span className="wire-tag">
            {line.toFixed(3)} · {lineLabel}
          </span>
        </div>
        <div className="f-tracks">
          {FEED_NAMES.map((n, i) => {
            const p = cur[i];
            const q = pending[i];
            const st = statusOf(i);
            const start = (e: React.PointerEvent) => {
              if (!props.canSend) return;
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              setOne(i, priceAt(e.clientY));
            };
            const move = (e: React.PointerEvent) => {
              if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) setOne(i, priceAt(e.clientY));
            };
            const key = (e: React.KeyboardEvent) => {
              const base = q ?? p ?? 1;
              if (e.key === 'ArrowUp') setOne(i, snap(base + 0.005));
              else if (e.key === 'ArrowDown') setOne(i, snap(base - 0.005));
              else return;
              e.preventDefault();
            };
            return (
              <div
                key={n}
                className={`track${props.canSend ? ' can' : ''}`}
                onPointerDown={start}
                onPointerMove={move}
                role="slider"
                tabIndex={props.canSend ? 0 : -1}
                aria-label={`Feed ${n}`}
                aria-valuemin={LO}
                aria-valuemax={HI}
                aria-valuenow={q ?? p ?? undefined}
                onKeyDown={key}
              >
                <i className="t-rail" />
                {p !== null && (
                  <div
                    className={`knob ${st}${p < line && st === 'Used' ? ' below' : ''}${q !== null ? ' left' : ''}${p < LO ? ' off' : ''}`}
                    style={{ top: `${fy(Math.max(p, LO + 0.008)) * 100}%` }}
                  >
                    <b>{n}</b>
                    <span>
                      {p.toFixed(3)}
                      {p < LO ? ' ↓' : ''}
                    </span>
                  </div>
                )}
                {q !== null && (
                  <div className={`knob pending${q < line ? ' below' : ''}`} style={{ top: `${fy(q) * 100}%` }}>
                    <b>{n}</b>
                    <span>{q.toFixed(3)}</span>
                  </div>
                )}
                <span className="t-foot">
                  <b>Feed {n}</b>
                  {p === null ? (
                    <i>no data</i>
                  ) : (
                    <>
                      <i>{st === 'Used' ? 'in median' : st.toLowerCase()}</i>
                      <i>{ago(now - Number(feeds[i]!.timestamp))}</i>
                    </>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="inst-send">
        <button
          className="btn-line"
          disabled={!changed || !props.canSend}
          onClick={() => props.onSend(pending.map((v) => (v === null ? null : toP14(v))))}
        >
          {props.sending ? <span className="spin" /> : null}
          {changed ? `Send ${changed} new price${changed > 1 ? 's' : ''}` : 'Drag a feed to change it'}
        </button>
        {changed > 0 && (
          <button className="linkbtn" onClick={() => setPending([null, null, null])}>
            reset
          </button>
        )}
        {!props.canSend && !props.sending && <span className="dim">Create a wallet first: the feeds need a signature.</span>}
      </div>

      <div className="scenes">
        <button disabled={!props.canSend} onClick={() => preset([1, 1, 1])}>
          <b>Calm</b>
          <span>All three feeds at 1.000</span>
          <em>1.00 · 1.00 · 1.00</em>
        </button>
        <button disabled={!props.canSend} onClick={() => preset([1, 1, 0.4])}>
          <b>One feed lies</b>
          <span>Feed C says 0.40. The median drops it as an outlier.</span>
          <em>1.00 · 1.00 · 0.40</em>
        </button>
        <button className="danger" disabled={!props.canSend} onClick={() => preset([0.93, 0.93, null])}>
          <b>Depeg</b>
          <span>Feeds A and B fall to 0.93. Two of three agree.</span>
          <em>0.93 · 0.93 · —</em>
        </button>
      </div>
      <p className="mono-note">
        Exit coin SAFE: feeds at {safe.map((f) => (f ? fromP14(f.price).toFixed(2) : '—')).join(' · ')}
        {safeAge !== null ? `, set ${ago(safeAge)}` : ''}. Tripwire won't swap into a coin without fresh prices, so every
        scene refreshes them first when they are a day old.
      </p>
    </section>
  );
}

// ───────────────────────── side blocks ─────────────────────────

function WalletBlock(props: {
  wallet: Wallet | null;
  bal: Bal | null;
  busy: string | null;
  onTest: () => void;
  onFreighter: () => void;
  onFaucet: () => void;
  onForget: () => void;
}) {
  const { wallet, bal, busy } = props;
  if (!wallet)
    return (
      <section className="block">
        <header className="block-head">
          <h2>Wallet</h2>
          <span>testnet only</span>
        </header>
        <div className="choice">
          <button onClick={props.onTest} disabled={!!busy}>
            <b>{busy === 'wallet' ? 'Creating… about 10 s' : 'Create a test wallet'}</b>
            <span>A fresh testnet key kept in this browser, funded by Friendbot. Nothing to install.</span>
          </button>
          <button onClick={props.onFreighter} disabled={!!busy}>
            <b>Connect Freighter</b>
            <span>Your own Freighter wallet, switched to Testnet.</span>
          </button>
        </div>
      </section>
    );
  return (
    <section className="block">
      <header className="block-head">
        <h2>Wallet</h2>
        <span>
          {wallet.kind === 'test' ? 'test key in this browser' : 'Freighter'} ·{' '}
          <button className="linkbtn" onClick={props.onForget}>
            {wallet.kind === 'test' ? 'forget' : 'disconnect'}
          </button>
        </span>
      </header>
      <div className="wallet-row">
        <a className="addr" href={`${TESTNET.explorer}/account/${wallet.address}`} target="_blank" rel="noreferrer">
          {short(wallet.address, 6)}
        </a>
        <button className="btn-line small" onClick={props.onFaucet} disabled={!!busy}>
          {busy === 'faucet' ? <span className="spin" /> : null} Take 1,000 DUSD
        </button>
      </div>
      <dl className="bal">
        <div>
          <dt>XLM</dt>
          <dd>{bal ? amount(bal.xlm, 0) : '—'}</dd>
        </div>
        <div>
          <dt>DUSD</dt>
          <dd>{bal ? amount(bal.dusd) : '—'}</dd>
        </div>
        <div>
          <dt>SAFE</dt>
          <dd>{bal ? amount(bal.safe) : '—'}</dd>
        </div>
      </dl>
    </section>
  );
}

function CreateBlock({
  draft,
  setDraft,
  balance,
  busy,
  again,
  onCreate,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  balance: bigint;
  busy: string | null;
  again: boolean;
  onCreate: () => void;
}) {
  const set = (p: Partial<Draft>) => setDraft({ ...draft, ...p });
  const capNum = draft.cap === '' ? fromUnits(balance) : Number(draft.cap);
  const ok = capNum > 0 && Number.isFinite(capNum);
  return (
    <section className="block">
      <header className="block-head">
        <h2>{again ? 'Draw another line' : 'Draw your line'}</h2>
        <span>DUSD → SAFE via Soroswap</span>
      </header>
      <div className="field">
        <div className="label">
          Fire below <span>median of the DUSD feeds</span>
        </div>
        <div className="line-big">
          {draft.trigger.toFixed(3)}
          <small>{((1 - draft.trigger) * 100).toFixed(1)}% under the peg</small>
        </div>
        <input
          className="range"
          type="range"
          min={0.9}
          max={0.995}
          step={0.005}
          value={draft.trigger}
          onChange={(e) => set({ trigger: Number(e.target.value) })}
          aria-label="Line price"
        />
      </div>
      <div className="form-grid">
        <Opts label="Confirm for" hint="still below after" value={draft.confirmSecs} options={[0, 30, 120, 600]} show={(s) => (s === 0 ? 'none' : s < 60 ? `${s}s` : `${s / 60}m`)} onPick={(v) => set({ confirmSecs: v })} />
        <Opts label="Max slippage" hint="vs oracle value" value={draft.slippageBps} options={[100, 300, 500]} show={(s) => `${s / 100}%`} onPick={(v) => set({ slippageBps: v })} />
        <Opts label="Keeper tip" hint="of the output" value={draft.tipBps} options={[0, 10, 50]} show={(s) => `${s / 100}%`} onPick={(v) => set({ tipBps: v })} />
        <div className="field">
          <label className="label" htmlFor="cap">
            Cap <span>DUSD it may move</span>
          </label>
          <input id="cap" className="text" type="number" min={0} placeholder={amount(balance)} value={draft.cap} onChange={(e) => set({ cap: e.target.value })} />
        </div>
      </div>
      <button className="btn-fill" disabled={!!busy || !ok} onClick={onCreate}>
        {busy === 'create' ? <span className="spin" /> : null} Draw the line
      </button>
      <p className="note">
        {balance === 0n && draft.cap === ''
          ? 'You have no DUSD yet. Take 1,000 from the faucet first.'
          : `One signature creates the guard and a ${ok ? amount(toUnits(capNum)) : '—'} DUSD allowance for 30 days. Your DUSD stays in your wallet until the guard fires.`}
      </p>
    </section>
  );
}

function Opts({ label, hint, value, options, show, onPick }: { label: string; hint: string; value: number; options: number[]; show: (v: number) => string; onPick: (v: number) => void }) {
  return (
    <div className="field">
      <div className="label">
        {label} <span>{hint}</span>
      </div>
      <div className="opts" role="group" aria-label={label}>
        {options.map((o) => (
          <button key={o} className={value === o ? 'on' : ''} aria-pressed={value === o} onClick={() => onPick(o)}>
            {show(o)}
          </button>
        ))}
      </div>
    </div>
  );
}

function GuardBlock(props: {
  g: Guard;
  pv: Preview | null;
  now: number;
  busy: string | null;
  auto: boolean;
  canAuto: boolean;
  onAuto: (v: boolean) => void;
  onPoke: () => void;
  onCancel: () => void;
}) {
  const { g, pv, now, busy } = props;
  const state = tag<GuardState>(g.state);
  const trigger = fromP14(g.trigger);
  const median = pv?.watch.ok ? fromP14(pv.watch.price) : null;
  const below = median !== null && median < trigger;
  const fireAt = Number(g.armed_at) + Number(g.confirm_secs);
  const left = state === 'Armed' ? Math.max(0, fireAt - now) : 0;

  let word: string;
  let tone = '';
  let sub: string;
  if (pv && !pv.watch.ok) {
    word = state === 'Armed' ? 'Armed' : 'Unsure';
    tone = state === 'Armed' ? 'amber' : '';
    sub = 'The feeds disagree or are stale, so there is no trusted price. The guard holds until two of them agree.';
  } else if (state === 'Armed' && !below && median !== null) {
    word = 'Armed';
    tone = 'amber';
    sub = 'The price is back above the line. The next poke disarms it.';
  } else if (state === 'Armed') {
    word = left > 0 ? 'Armed' : 'Ready';
    tone = left > 0 ? 'amber' : 'red';
    sub = left > 0 ? `Fires in ${duration(left)} if the median stays below ${trigger.toFixed(3)}.` : 'The window is over. The next poke swaps.';
  } else if (below) {
    word = 'Tripped';
    tone = 'red';
    sub = 'The median is below the line. The next poke arms the guard.';
  } else {
    word = 'Watching';
    sub = `Fires if the median of the DUSD feeds stays below ${trigger.toFixed(3)} for ${duration(Number(g.confirm_secs))}.`;
  }

  return (
    <section className={`block guard ${tone}`}>
      <header className="block-head">
        <h2>Guard #{String(g.id)} · DUSD → SAFE</h2>
        <span>line {trigger.toFixed(3)}</span>
      </header>
      <div className="state-row">
        <div className={`state-word ${tone}`}>{word}</div>
        {state === 'Armed' && left > 0 && <div className="countdown">{duration(left)}</div>}
      </div>
      <p className="sub">{sub}</p>
      <dl className="kv">
        <div>
          <dt>Would move</dt>
          <dd>{pv ? amount(pv.amount_in) : '—'} DUSD</dd>
        </div>
        <div>
          <dt>Oracle value</dt>
          <dd>{pv && pv.fair_out > 0n ? amount(pv.fair_out) : '—'}</dd>
        </div>
        <div>
          <dt>Floor ({g.max_slippage_bps / 100}%)</dt>
          <dd>{pv && pv.min_out > 0n ? amount(pv.min_out) : '—'}</dd>
        </div>
        <div>
          <dt>Pool pays</dt>
          <dd>{pv && pv.quote_out > 0n ? amount(pv.quote_out) : '—'} SAFE</dd>
        </div>
      </dl>
      {pv && !pv.exit.ok && <p className="callout">SAFE has no fresh prices, so Tripwire won't swap into it. Any scene refreshes them.</p>}
      <div className="actions">
        <button className="btn-line" onClick={props.onPoke} disabled={!!busy}>
          {busy === 'poke' ? <span className="spin" /> : null} Run the keeper
        </button>
        {props.canAuto ? (
          <label className="toggle">
            <input type="checkbox" checked={props.auto} onChange={(e) => props.onAuto(e.target.checked)} />
            <i /> auto keeper
          </label>
        ) : (
          <span className="dim">Freighter asks before each poke, so the keeper runs on your click.</span>
        )}
        <button className="linkbtn push" onClick={props.onCancel} disabled={!!busy}>
          cancel guard
        </button>
      </div>
      <p className="note">
        Confirm {duration(Number(g.confirm_secs))} · slippage {g.max_slippage_bps / 100}% · tip {g.tip_bps / 100}% · cap{' '}
        {amount(g.cap)} DUSD. Anyone may poke a guard; the contract checks every step.
      </p>
    </section>
  );
}

function FiredBlock({ g, me, hash }: { g: Guard; me: string; hash?: string }) {
  const f = fired(g);
  if (!f) return null;
  return (
    <section className="fired">
      <span className="k">Guard #{String(g.id)} fired</span>
      <div className="fired-big">
        <span>{amount(f.amount_in)} DUSD</span>
        <i>→</i>
        <span>{amount(f.amount_out)} SAFE</span>
      </div>
      <p>
        At a median of {fromP14(f.price).toFixed(4)}, through the DUSD/SAFE pool on Soroswap. Keeper tip {amount(f.tip)} SAFE
        {f.keeper === me ? ', paid to you because you ran the keeper' : ''}.
      </p>
      {hash && (
        <a className="go" href={`${TESTNET.explorer}/tx/${hash}`} target="_blank" rel="noreferrer">
          The transaction <span>↗</span>
        </a>
      )}
    </section>
  );
}
