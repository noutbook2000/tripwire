import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FEED_NAMES, TESTNET } from '../lib/config';
import { amount, fromP14, toP14, toUnits } from '../lib/format';
import {
  balances,
  createGuard,
  DUSD,
  explain,
  faucet,
  feedPrices,
  fired,
  guardsOf,
  health,
  poke,
  recentEvents,
  SAFE,
  setFeed,
  simulatePoke,
  swapBack,
  tag,
  type FeedPrice,
  type Guard,
  type GuardState,
  type Health,
} from '../lib/tripwire';
import type { Sent } from '../lib/soroban';
import { createTestWallet, savedTestWallet, type Wallet } from '../lib/wallet';
import { Logo, Toast } from '../components/Chrome';
import { Wire } from '../components/Wire';

type Bal = { xlm: bigint; dusd: bigint; safe: bigint };
type Phase = 'start' | 'ready' | 'guarded' | 'below' | 'unsure' | 'armed' | 'out';

const LIVE: GuardState[] = ['Watching', 'Armed'];
const ONE = 100_000_000_000_000n;
const CONFIRM_SECS = 30;
const STEPS = ['Guard', 'Crash', 'Out'];
/** Which of the three steps each phase is on (3 = all done). */
const STEP: Record<Phase, number> = { start: 0, ready: 0, guarded: 1, unsure: 1, below: 2, armed: 2, out: 3 };
/** How far "Guard" has got, by what the page is doing right now. */
const GUARD_STAGE: [string, number][] = [
  ['Creating', 0.15],
  ['Taking', 0.35],
  ['Swapping', 0.35],
  ['Refreshing', 0.55],
  ['Setting', 0.7],
  ['Guarding', 0.88],
];

// ───────── the price as it moves, kept for the chart (this tab only) ─────────
type Sample = { t: number; p: number | null; ph: Phase };
type Mark = { t: number; p: number };
type Trace = { s: Sample[]; m: Mark[] };
const TRACE_KEY = 'tripwire.lab.trace.v1';
const SPAN = 180; // seconds of history on the chart
const KEEP = 900;
const loadTrace = (): Trace => {
  try {
    const v = JSON.parse(sessionStorage.getItem(TRACE_KEY) ?? 'null');
    if (v && Array.isArray(v.s) && Array.isArray(v.m)) return v;
  } catch {
    /* nothing kept */
  }
  return { s: [], m: [] };
};
const keepTrace = (t: Trace) => {
  try {
    sessionStorage.setItem(TRACE_KEY, JSON.stringify(t));
  } catch {
    /* storage full or blocked: the chart just starts over next time */
  }
};
const nowSec = () => Math.floor(Date.now() / 1000);

export function Try() {
  const [wallet, setWallet] = useState<Wallet | null>(() => savedTestWallet());
  const [bal, setBal] = useState<Bal | null>(null);
  const [guards, setGuards] = useState<Guard[] | null>(null);
  const [market, setMarket] = useState<Health | null>(null);
  const [dusdFeeds, setDusdFeeds] = useState<FeedPrice[]>([]);
  const [safeFeeds, setSafeFeeds] = useState<FeedPrice[]>([]);
  const [fireTx, setFireTx] = useState<Record<string, string>>({});
  const [work, setWork] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null);
  const [now, setNow] = useState(nowSec);
  const [line, setLine] = useState(0.97);
  const [pending, setPending] = useState<(number | null)[]>([null, null, null]);
  const [flash, setFlash] = useState(0);
  const [trace, setTrace] = useState<Trace>(loadTrace);
  const [guarding, setGuarding] = useState(false);
  const [guardProg, setGuardProg] = useState(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const keeperBusy = useRef(false);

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

  // ───────── reading the chain ─────────
  // Reads always use the wallet of the latest render, even when called from an older closure
  // (Start makes the wallet and then refreshes in the same click).
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const refresh = useCallback(async () => {
    const w = walletRef.current?.address;
    const [b, gs, m, df, sf] = await Promise.all([
      w ? balances(w) : Promise.resolve(null),
      w ? guardsOf(w).catch(() => null) : Promise.resolve(null),
      health(DUSD).catch(() => null),
      feedPrices(DUSD),
      feedPrices(SAFE),
    ]);
    if (walletRef.current?.address !== w) return; // the wallet changed while we read: drop it
    setBal(b);
    if (gs || !w) setGuards(gs);
    setMarket(m);
    setDusdFeeds(df);
    setSafeFeeds(sf);
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh, wallet]);

  useEffect(() => {
    const t = setInterval(() => setNow(nowSec()), 1000);
    return () => clearInterval(t);
  }, []);

  // the hash of the swap, for the "Out" screen
  const firedId = lastFired ? String(lastFired.id) : null;
  const haveHash = firedId ? !!fireTx[firedId] : true;
  useEffect(() => {
    if (!firedId || haveHash) return;
    let alive = true;
    const look = () =>
      recentEvents(60)
        .then((evs) => {
          const e = evs.find((x) => x.kind === 'guard_fired' && String(x.id) === firedId);
          if (alive && e) setFireTx((m) => ({ ...m, [firedId]: e.hash }));
        })
        .catch(() => {});
    look();
    const t = setInterval(look, 8000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [firedId, haveHash]);

  // ───────── sending ─────────
  /** One account, one sequence number: every transaction waits for the one before it. */
  /** Queues a transaction (one at a time per wallet). A null label runs it in the background, without a word. */
  const send = useCallback((label: string | null, fn: () => Promise<Sent>, ctx: 'tripwire' | 'faucet' | 'feed' = 'tripwire') => {
    const p = queue.current.then(async () => {
      if (label) setWork(label);
      try {
        return await fn();
      } catch (e) {
        if (label !== null) setToast({ msg: explain(e, ctx), kind: 'err' });
        throw e;
      }
    });
    queue.current = p.catch(() => {});
    return p;
  }, []);

  const run = async (fn: () => Promise<unknown>) => {
    if (work) return;
    setWork('…');
    try {
      await fn();
    } catch {
      /* already shown */
    } finally {
      setWork(null);
      refresh();
    }
  };

  // ───────── the keeper runs in the page ─────────
  useEffect(() => {
    if (!wallet || !live || work || keeperBusy.current) return;
    const id = live.id;
    keeperBusy.current = true;
    simulatePoke(wallet.address, id)
      .then(async (r) => {
        if (r === 'Armed' || r === 'Disarmed' || r === 'Fired') {
          // The page keeps the guard too, in the background. The keeper on GitHub may get there
          // first; then this poke fails harmlessly and the refresh shows what happened.
          await send(null, () => poke(wallet, id)).catch(() => {});
          await refresh();
        }
      })
      .catch(() => {})
      .finally(() => {
        keeperBusy.current = false;
      });
  }, [market, wallet, live, work, send, refresh]);

  // ───────── demo moves ─────────
  const setFeeds = async (w: Wallet, targets: (bigint | null)[]) => {
    // the exit coin needs fresh prices too, or Tripwire refuses to swap into it
    const day = 86_400;
    for (let i = 0; i < 3; i++) {
      const f = safeFeeds[i];
      if (!f || f.price !== ONE || nowSec() - Number(f.timestamp) > day) {
        await send(`Refreshing SAFE feed ${FEED_NAMES[i]}`, () => setFeed(w, TESTNET.feeds[i], SAFE, ONE), 'feed');
      }
    }
    for (let i = 0; i < 3; i++) {
      const t = targets[i];
      if (t === null) continue;
      const cur = dusdFeeds[i];
      if (cur && cur.price === t && nowSec() - Number(cur.timestamp) < day) continue;
      await send(`Setting feed ${FEED_NAMES[i]} to ${fromP14(t).toFixed(2)}`, () => setFeed(w, TESTNET.feeds[i], DUSD, t), 'feed');
    }
  };

  const guardUp = async (w: Wallet) => {
    let b = await balances(w.address);
    if (b.dusd < toUnits(1)) {
      if (b.safe >= toUnits(1)) await send('Swapping SAFE back to DUSD', () => swapBack(w, b.safe));
      else await send('Taking 1,000 DUSD', () => faucet(w, DUSD), 'faucet');
      b = await balances(w.address);
    }
    await setFeeds(w, [ONE, ONE, ONE]);
    await send(`Guarding at ${line.toFixed(3)}`, () =>
      createGuard(w, { trigger: line, confirmSecs: CONFIRM_SECS, slippageBps: 300, tipBps: 10, cap: b.dusd, days: 30 }),
    );
  };

  const start = () =>
    run(async () => {
      setGuarding(true);
      try {
        setWork('Creating a test wallet');
        let w = wallet;
        if (!w) {
          try {
            w = await createTestWallet();
          } catch (e) {
            setToast({ msg: explain(e), kind: 'err' });
            throw e;
          }
          setWallet(w);
        }
        await guardUp(w);
      } finally {
        setGuarding(false);
      }
    });

  const feeds = (vals: (number | null)[]) => wallet && run(() => setFeeds(wallet, vals.map((v) => (v === null ? null : toP14(v)))));

  // ───────── where we are ─────────
  const median = market?.ok ? fromP14(market.price) : null;
  const trigger = live ? fromP14(live.trigger) : line;
  const fireAt = live ? Number(live.armed_at) + Number(live.confirm_secs) : 0;
  const left = Math.max(0, fireAt - now);
  const outlier = market?.readings.some((r) => tag<string>(r.status) === 'Outlier');
  const liars = FEED_NAMES.flatMap((n, i) => {
    const r = market?.readings.find((x) => x.oracle === TESTNET.feeds[i]);
    return r && tag<string>(r.status) === 'Outlier' ? [{ n, p: fromP14(r.price) }] : [];
  });

  let phase: Phase;
  if (!wallet || guards === null) phase = 'start';
  else if (live && tag<GuardState>(live.state) === 'Armed') phase = 'armed';
  else if (live && median === null) phase = 'unsure';
  else if (live && median !== null && median < trigger) phase = 'below';
  else if (live) phase = 'guarded';
  else if (lastFired) phase = 'out';
  else phase = 'ready';

  // one sample per read of the chain; a mark where a guard of ours fired
  useEffect(() => {
    if (!market) return;
    const t = nowSec();
    setTrace((tr) => {
      const next = { s: [...tr.s.filter((x) => x.t > t - KEEP), { t, p: median, ph: phase }], m: tr.m.filter((x) => x.t > t - KEEP) };
      keepTrace(next);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market]);
  useEffect(() => {
    if (!flash || median === null) return;
    const t = nowSec();
    setTrace((tr) => {
      const next = { ...tr, m: [...tr.m, { t, p: median }] };
      keepTrace(next);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flash]);

  // the line between two steps fills as the work gets done
  useEffect(() => {
    setGuardProg((g) => (guarding ? Math.max(g, GUARD_STAGE.find(([k]) => work?.startsWith(k))?.[1] ?? 0.05) : 0));
  }, [guarding, work]);
  const step = guarding ? 0 : STEP[phase];
  const fillTo = (i: number) =>
    i <= step ? 1 : i > step + 1 ? 0 : guarding ? guardProg : step === 1 && work?.startsWith('Setting') ? 0.5 : 0;
  const confirm = live ? Number(live.confirm_secs) : CONFIRM_SECS;

  const changed = pending.filter((v) => v !== null).length;
  const canDrag = !!wallet && !work && phase !== 'start';
  const rec = lastFired ? fired(lastFired) : null;
  const hash = lastFired ? fireTx[String(lastFired.id)] : undefined;

  const copy: Record<Phase, { word: string; tone: string; text: string }> = {
    start: { word: '', tone: '', text: 'Take 1,000 test dollars, guard them, then crash their price yourself. Free, nothing to install.' },
    ready: { word: 'Unguarded', tone: '', text: 'Drag the red line to your price, then guard your DUSD.' },
    guarded: {
      word: 'Guarded',
      tone: '',
      text:
        liars.length === 1
          ? `Feed ${liars[0].n} says ${liars[0].p.toFixed(3)}, far from the other two. It’s ignored: one feed can’t move the price.`
          : liars.length > 1
            ? `Feeds ${liars.map((l) => l.n).join(' and ')} are ignored: they’re too far from the rest.`
            : `${amount(live?.cap ?? 0n, 0)} DUSD guarded at ${trigger.toFixed(3)}. Now crash the price, or drag two feeds under the red line.`,
    },
    below: { word: 'Below', tone: 'amber', text: 'Two feeds agree it’s under the line. Arming.' },
    unsure: { word: 'Unsure', tone: '', text: 'The feeds disagree, so there’s no price to trust. It holds still.' },
    armed: {
      word: 'Armed',
      tone: 'amber',
      text:
        median !== null && median >= trigger
          ? 'Back above the line. It stands down.'
          : left > 0
            ? 'Waiting to be sure it stays below.'
            : 'Swapping you out.',
    },
    out: {
      word: 'Out',
      tone: 'red',
      text: 'Swapped into SAFE through Soroswap, at a fair price.',
    },
  };
  const moved = FEED_NAMES.filter((_, i) => pending[i] !== null);
  const c =
    moved.length && !work
      ? {
          ...copy[phase],
          text:
            moved.length === 1
              ? `You moved feed ${moved[0]} to ${pending[FEED_NAMES.indexOf(moved[0])]!.toFixed(3)}. It counts once you send it.`
              : `You moved feeds ${moved.join(' and ')}. They count once you send them.`,
        }
      : copy[phase];

  let primary: { label: string; onClick?: () => void; off?: boolean };
  let secondary: { label: string; onClick: () => void } | null = null;
  if (work) primary = { label: work === '…' ? 'Working' : work, off: true };
  else if (wallet && guards === null) primary = { label: 'Reading the chain', off: true };
  else if (changed)
    primary = {
      label: `Send ${changed} new price${changed > 1 ? 's' : ''}`,
      onClick: () => {
        const vals = pending.slice();
        setPending([null, null, null]);
        feeds(vals);
      },
    };
  else if (phase === 'start') primary = { label: 'Start', onClick: start };
  else if (phase === 'ready' || phase === 'out') primary = { label: phase === 'out' ? 'Run it again' : 'Guard my DUSD', onClick: start };
  else if (phase === 'guarded') {
    primary = { label: 'Crash the price', onClick: () => feeds([0.93, 0.93, null]) };
    secondary = outlier ? { label: 'Calm it', onClick: () => feeds([1, 1, 1]) } : { label: 'Make one feed lie', onClick: () => feeds([1, 1, 0.4]) };
  } else if (phase === 'below') primary = { label: 'Arming', off: true };
  else if (phase === 'unsure') primary = { label: 'Calm the price', onClick: () => feeds([1, 1, 1]) };
  else {
    primary = { label: left > 0 ? `Firing in ${left}s` : 'Firing', off: true };
    secondary = { label: 'Calm it', onClick: () => feeds([1, 1, 1]) };
  }
  if (changed && !work) secondary = { label: 'Undo', onClick: () => setPending([null, null, null]) };

  return (
    <main className={`lab phase-${phase}`}>
      <header className="lab-bar wrap">
        <a className="brand" href="#/">
          <Logo />
          Tripwire
        </a>
        {wallet && bal ? (
          <a className="purse" href={`${TESTNET.explorer}/account/${wallet.address}`} target="_blank" rel="noreferrer">
            {amount(bal.dusd, 0)} DUSD · {amount(bal.safe, 0)} SAFE
          </a>
        ) : (
          <span className="purse">Stellar testnet</span>
        )}
      </header>

      <section className="lab-state wrap">
        <ol className="steps" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li
              key={s}
              className={i < step ? 'done' : i === step ? 'now' : undefined}
              aria-current={i === step ? 'step' : undefined}
              style={{ '--fill': fillTo(i) } as React.CSSProperties}
            >
              <b>{i + 1}</b>
              {s}
            </li>
          ))}
        </ol>
        <div className="read">
          <span className="sym">DUSD price</span>
          <span className={`big-num${median !== null && median < trigger ? ' below' : ''}`}>{median === null ? '—' : median.toFixed(4)}</span>
        </div>
        {phase === 'out' && rec ? (
          <div className="out">
            <span>
              {amount(rec.amount_in, 0)} DUSD <i>→</i>
            </span>
            <span>{amount(rec.amount_out)} SAFE</span>
          </div>
        ) : (
          c.word && (
            <h1 className={`word ${c.tone}`}>
              {c.word}
              {phase === 'armed' && left > 0 && <small>{left}s</small>}
            </h1>
          )
        )}
        {phase === 'armed' && left > 0 && (
          <div className="fuse" aria-hidden="true">
            <i style={{ width: `${(left / confirm) * 100}%` }} />
          </div>
        )}
        {phase === 'start' && <h1 className="word">Break a peg</h1>}
        <p className="say">
          {c.text}
          {phase === 'out' && hash && !moved.length && (
            <>
              {' '}
              <a href={`${TESTNET.explorer}/tx/${hash}`} target="_blank" rel="noreferrer">
                See it on chain ↗
              </a>
            </>
          )}
        </p>
        <div className="acts">
          <button className="btn" disabled={primary.off} onClick={primary.onClick}>
            {primary.off && <span className="spin" />}
            {primary.label}
          </button>
          {secondary && (
            <button className="btn-text" onClick={secondary.onClick}>
              {secondary.label}
            </button>
          )}
        </div>
      </section>

      <Instrument
        feeds={dusdFeeds}
        market={market}
        line={trigger}
        lineLocked={!!live}
        onLine={(v) => setLine(v)}
        pending={pending}
        setPending={setPending}
        canDrag={canDrag}
        trace={trace}
        now={now}
      />

      {flash > 0 && <div key={flash} className="flash" aria-hidden="true" />}
      {toast && <Toast msg={toast.msg} kind={toast.kind} onClose={() => setToast(null)} />}
    </main>
  );
}

// ───────────────────────── the instrument: three feeds and the line ─────────────────────────

const HI = 1.02;
const LO = 0.86;
const fy = (p: number) => (HI - Math.min(HI, Math.max(LO, p))) / (HI - LO);
const snap = (p: number, lo = LO, hi = HI) => Math.round(Math.min(hi, Math.max(lo, p)) * 200) / 200;

function Instrument(props: {
  feeds: FeedPrice[];
  market: Health | null;
  line: number;
  lineLocked: boolean;
  onLine: (v: number) => void;
  pending: (number | null)[];
  setPending: (f: (p: (number | null)[]) => (number | null)[]) => void;
  canDrag: boolean;
  trace: Trace;
  now: number;
}) {
  const { feeds, market, line, pending, setPending } = props;
  const box = useRef<HTMLDivElement>(null);
  const cur = [0, 1, 2].map((i) => (feeds[i] ? fromP14(feeds[i]!.price) : null));
  const curKey = cur.join(',');

  // forget a pending value once the chain shows it
  useEffect(() => {
    setPending((p) => p.map((v, i) => (v !== null && cur[i] !== null && Math.abs(v - cur[i]!) < 1e-9 ? null : v)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curKey]);

  const priceAt = (clientY: number, lo = LO, hi = HI) => {
    const r = box.current!.getBoundingClientRect();
    return snap(HI - ((clientY - r.top) / r.height) * (HI - LO), lo, hi);
  };
  const setOne = (i: number, v: number) =>
    setPending((p) => p.map((x, j) => (j === i ? (cur[i] !== null && Math.abs(v - cur[i]!) < 1e-9 ? null : v) : x)));
  const statusOf = (i: number) => {
    const r = market?.readings.find((x) => x.oracle === TESTNET.feeds[i]);
    return r ? tag<string>(r.status) : 'Missing';
  };

  const lineDrag = !props.lineLocked;
  const grabLine = (e: React.PointerEvent) => {
    if (!lineDrag) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const moveLine = (e: React.PointerEvent) => {
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) props.onLine(priceAt(e.clientY, 0.9, 0.995));
  };

  const median = market?.ok ? fromP14(market.price) : null;

  return (
    <section className="inst" aria-label="DUSD price feeds">
      <div className="faders" ref={box}>
        <PriceTrace trace={props.trace} now={props.now} median={median} line={line} />
        <div className="f-peg" style={{ top: `${fy(1) * 100}%` }}>
          <span>$1</span>
        </div>
        {market?.ok && (
          <div className={`f-price${fromP14(market.price) < line ? ' below' : ''}`} style={{ top: `${fy(fromP14(market.price)) * 100}%` }}>
            <span className="f-tag">
              {fromP14(market.price).toFixed(3)}
              <em>middle of 3 feeds</em>
            </span>
          </div>
        )}
        <div className="f-tracks">
          {FEED_NAMES.map((n, i) => {
            const p = cur[i];
            const q = pending[i];
            const st = statusOf(i);
            const start = (e: React.PointerEvent) => {
              if (!props.canDrag) return;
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
                className={`track${props.canDrag ? ' can' : ''}`}
                onPointerDown={start}
                onPointerMove={move}
                role="slider"
                tabIndex={props.canDrag ? 0 : -1}
                aria-label={`Feed ${n}`}
                aria-valuemin={LO}
                aria-valuemax={HI}
                aria-valuenow={q ?? p ?? undefined}
                onKeyDown={key}
              >
                <i className="t-rail" />
                <span className="t-name">Feed {n}</span>
                {p !== null && (
                  <div
                    className={`knob ${st}${p < line && st === 'Used' ? ' below' : ''}${q !== null ? ' left' : ''}`}
                    style={{ top: `${fy(Math.max(p, LO + 0.008)) * 100}%` }}
                  >
                    <b>{n}</b>
                    <span>
                      {p.toFixed(3)}
                      {q !== null ? <em>on chain</em> : st === 'Outlier' && <em>ignored</em>}
                    </span>
                  </div>
                )}
                {q !== null && (
                  <div className={`knob pending${q < line ? ' below' : ''}`} style={{ top: `${fy(q) * 100}%` }}>
                    <b>{n}</b>
                    <span>
                      {q.toFixed(3)}
                      <em>not sent</em>
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div
          className={`f-wire${lineDrag ? ' can' : ''}`}
          style={{ top: `${fy(line) * 100}%` }}
          onPointerDown={grabLine}
          onPointerMove={moveLine}
          role={lineDrag ? 'slider' : undefined}
          aria-label={lineDrag ? 'Your line' : undefined}
          aria-valuenow={line}
          tabIndex={lineDrag ? 0 : -1}
          onKeyDown={(e) => {
            if (!lineDrag) return;
            if (e.key === 'ArrowUp') props.onLine(snap(line + 0.005, 0.9, 0.995));
            else if (e.key === 'ArrowDown') props.onLine(snap(line - 0.005, 0.9, 0.995));
          }}
        >
          <Wire room={64} pulse={line} />
          <span className="wire-tag f-tag">
            {line.toFixed(3)}
            <em>{lineDrag ? 'your line · drag' : 'your line'}</em>
          </span>
        </div>
      </div>
    </section>
  );
}

// ───────────────────────── the chart: the price Tripwire trusts, over the last minutes ─────────────────────────

function PriceTrace({ trace, now, median, line }: { trace: Trace; now: number; median: number | null; line: number }) {
  const X = (t: number) => Math.max(0, 100 - ((now - t) / SPAN) * 100);
  const Y = (p: number) => fy(p) * 100;
  const s = trace.s;
  const inside = s.findIndex((x) => now - x.t <= SPAN);
  // the last sample before the window starts the line at the left edge
  const seen = inside === -1 ? s.slice(-1) : s.slice(Math.max(0, inside - 1));

  // steps, not slopes: a feed jumps when its new price lands
  const d = { line: '', armed: '' };
  seen.forEach((a, i) => {
    if (a.p === null) return;
    const b = seen[i + 1];
    let seg = `M${X(a.t)} ${Y(a.p)}H${b ? X(b.t) : 100}`;
    if (b && b.p !== null) seg += `V${Y(b.p)}`;
    d[a.ph === 'armed' ? 'armed' : 'line'] += seg;
  });
  const lead = seen[0];
  const before = lead && lead.p !== null && X(lead.t) > 0 ? `M0 ${Y(lead.p)}H${X(lead.t)}` : '';
  const marks = trace.m.filter((m) => now - m.t <= SPAN);

  return (
    <div className="f-trace" aria-hidden="true">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        {before && <path className="tr-before" d={before} />}
        {d.line && <path className="tr-line" d={d.line} />}
        {d.armed && <path className="tr-armed" d={d.armed} />}
      </svg>
      {marks.map((m) => (
        <span key={m.t} className="tr-fire" style={{ left: `${X(m.t)}%`, top: `${Y(m.p)}%` }}>
          <em>swapped to SAFE</em>
        </span>
      ))}
      {median !== null && <i className={`tr-pen${median < line ? ' below' : ''}`} style={{ top: `${Y(median)}%` }} />}
      <span className="tr-name">Last 3 minutes</span>
    </div>
  );
}
