import { useEffect, useRef, useState } from 'react';
import { loadBoard, type Board, type CoinReading } from '../lib/mainnet';
import { ago, bps } from '../lib/format';
import { TESTNET } from '../lib/config';
import { Sparkline } from '../components/Charts';
import { Wire } from '../components/Wire';

const STATUS_TEXT = { peg: 'On peg', drift: 'Wobbling', depeg: 'Off peg', unknown: 'No quorum' } as const;

/** The hero's vertical price scale. */
const TOP = 1.012;
const BOT = 0.958;
const LINE = 0.97;
const yf = (p: number) => (TOP - Math.min(TOP, Math.max(BOT, p))) / (TOP - BOT);

function useBoard() {
  const [board, setBoard] = useState<Board | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    let alive = true;
    const load = () =>
      loadBoard()
        .then((b) => alive && (setBoard(b), setErr(null)))
        .catch((e) => alive && setErr(String(e?.message ?? e)));
    load();
    const t = setInterval(load, 60_000);
    const c = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => {
      alive = false;
      clearInterval(t);
      clearInterval(c);
    };
  }, []);
  return { board, err, now };
}

/** True once the element has scrolled into view. */
function useInView<T extends Element>() {
  const ref = useRef<T>(null);
  const [inView, setIn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setIn(true);
          io.disconnect();
        }
      },
      { threshold: 0.25 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, inView] as const;
}

const fmt = (p: number | null) => (p === null ? '—' : p.toFixed(4));

export function Home() {
  const { board, err, now } = useBoard();
  return (
    <main>
      <Hero board={board} err={err} now={now} />
      <TheBoard board={board} />
      <Lifecycle />
      <Never />
      <section className="cta-big">
        <a href="#/try">
          <span className="cta-word">Break a peg</span>
          <span className="cta-arrow">→</span>
        </a>
        <p className="mono-note wrap">Stellar testnet · nothing to install · a test wallet in one click</p>
      </section>
    </main>
  );
}

// ───────────────────────── hero ─────────────────────────

function Hero({ board, err, now }: { board: Board | null; err: string | null; now: number }) {
  const coins = board?.coins ?? [];
  return (
    <section className="hero">
      <div className="hero-meta wrap">
        <span>
          <i className="live" /> Stellar mainnet, live
        </span>
        <span className="dim">
          {board
            ? `median of RedStone and Reflector · read ${ago(now - board.at)}`
            : err
              ? 'oracles unreachable, retrying'
              : 'reading oracles…'}
        </span>
        <span className="dim right">USD · EURC in EUR</span>
      </div>

      <div className="wall" role="img" aria-label={coins.map((c) => `${c.coin.sym} ${fmt(c.price)}`).join(', ') || 'Loading prices'}>
        {[1.01, 1.0, 0.99, 0.98, 0.96].map((t) => (
          <div key={t} className={`wall-rule${t === 1 ? ' peg' : ''}`} style={{ top: `${yf(t) * 100}%` }}>
            <span>{t === 1 ? '1.000 peg' : t.toFixed(3)}</span>
          </div>
        ))}
        <div className="wall-wire" style={{ top: `${yf(LINE) * 100}%` }}>
          <Wire room={96} scrollPluck pluckOnMount pulse={board?.at} />
          <span className="wire-tag">0.970 · the line</span>
        </div>
        <div className="wall-cols wrap">
          {(coins.length ? coins : PLACEHOLDER).map((c, i) => (
            <Hang key={c.coin.sym} c={c} i={i} loading={!coins.length} />
          ))}
        </div>
      </div>

      <div className="hero-copy wrap">
        <h1>
          If a dollar falls through the line, <em>Tripwire</em> gets you out.
        </h1>
        <div className="hero-side">
          <p>
            A depeg guard for stablecoins on Stellar. Your coins stay in your wallet. When independent oracles agree a
            coin is below your line, anyone can trigger the swap into the coin you chose, at a fair price or not at all.
          </p>
          <div className="links">
            <a className="go" href="#/try">
              Break a peg on testnet <span>→</span>
            </a>
            <a className="go quiet" href={`${TESTNET.explorer}/contract/${TESTNET.tripwire}`} target="_blank" rel="noreferrer">
              The contract <span>↗</span>
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

const PLACEHOLDER = ['USDC', 'PYUSD', 'USDT0', 'USDe', 'EURC'].map(
  (sym) => ({ coin: { sym, issuer: '', peg: 'USD' }, price: 1, devBps: null, status: 'unknown' }) as unknown as CoinReading,
);

function Hang({ c, i, loading }: { c: CoinReading; i: number; loading: boolean }) {
  const p = c.price;
  const at = yf(p ?? 1.0);
  const room = p === null ? null : ((p - LINE) / p) * 100;
  return (
    <div className="col" style={{ ['--i' as string]: i }}>
      <div className={`hang${loading ? ' loading' : ''}${c.status === 'depeg' ? ' below' : ''}`} style={{ top: `${at * 100}%` }}>
        <div className="hang-label">
          <b>{c.coin.sym}</b> <span>{c.coin.issuer}</span>
        </div>
        <div className="num">{loading ? '0.0000' : fmt(p)}</div>
      </div>
      {!loading && p !== null && p > LINE && (
        <div className="drop" style={{ top: `${at * 100}%`, height: `${(yf(LINE) - at) * 100}%` }}>
          <span>{room!.toFixed(1)}% above</span>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── board ─────────────────────────

function TheBoard({ board }: { board: Board | null }) {
  return (
    <section className="board-sec wrap" id="monitor">
      <header className="sec-head">
        <h2>Read straight from mainnet oracles</h2>
        <p>
          Every price here comes from RedStone and Reflector contracts on Stellar mainnet, read by simulation: free,
          read-only, refreshed each minute. The rule is the contract's own. Stale and missing feeds are ignored, a feed
          more than 2% from the others is dropped, and the median of the rest decides.
        </p>
      </header>
      <div className="board" role="table" aria-label="Stablecoin prices">
        <div className="brow head" role="row">
          <span role="columnheader">Coin</span>
          <span role="columnheader">Median</span>
          <span role="columnheader">vs peg</span>
          <span role="columnheader">Sources</span>
          <span role="columnheader">Last 100 min</span>
          <span role="columnheader">State</span>
        </div>
        {board
          ? board.coins.map((c) => <BoardRow key={c.coin.sym} c={c} />)
          : [0, 1, 2, 3, 4].map((i) => (
              <div className="brow skel" key={i} role="row">
                <span />
              </div>
            ))}
      </div>
      <p className="mono-note">
        EURC is measured against the euro (Reflector FX). Stellar DEX prices come in USDC and are converted with USDC's
        own median. USDe has one feed on Stellar today, so it shows as a single source.
      </p>
    </section>
  );
}

function BoardRow({ c }: { c: CoinReading }) {
  return (
    <div className={`brow ${c.status}`} role="row">
      <span className="b-coin" role="cell">
        <b>{c.coin.sym}</b>
        <small>
          {c.coin.issuer} · vs {c.coin.peg}
        </small>
      </span>
      <span className="b-num" role="cell">
        {fmt(c.price)}
      </span>
      <span className={`b-dev${c.devBps !== null && c.devBps < 0 ? ' neg' : ''}`} role="cell">
        {bps(c.devBps)}
      </span>
      <span className="b-src" role="cell">
        {c.sources.map((s) => (
          <span key={s.label} className={`src ${s.status}`} title={s.note ?? s.status}>
            <i>{s.label}</i>
            <b>{s.price === null ? '—' : s.price.toFixed(4)}</b>
            <em>{s.status === 'used' ? (s.ageSec === null ? '' : ago(s.ageSec)) : s.status}</em>
          </span>
        ))}
      </span>
      <span className="b-trace" role="cell">
        <Sparkline points={c.history} color="currentColor" />
      </span>
      <span className="b-state" role="cell">
        <i />
        {STATUS_TEXT[c.status]}
        <small>
          {c.used} of {c.sources.length} feeds
        </small>
      </span>
    </div>
  );
}

// ───────────────────────── how a guard fires ─────────────────────────

/** An illustrative price path: a wobble, a slide through the line, and the crash it avoided. */
const PATH: [number, number][] = [
  [0, 1.0], [4, 1.001], [8, 0.999], [12, 1.0], [15, 0.992], [18, 0.999], [22, 1.001], [26, 0.998], [30, 0.996],
  [34, 0.989], [38, 0.981], [41, 0.974], [43, 0.969], [46, 0.963], [50, 0.958], [53, 0.955], [56, 0.951],
];
const AFTER: [number, number][] = [[56, 0.951], [62, 0.93], [68, 0.9], [74, 0.87], [80, 0.86], [88, 0.82], [100, 0.79]];
const ARM_T = 42.6;
const FIRE_T = 56;

function Lifecycle() {
  const [ref, inView] = useInView<HTMLElement>();
  const W = 1200;
  const H = 440;
  const R = 70;
  const T = 30;
  const B = 40;
  const x = (t: number) => (t / 100) * (W - R);
  const y = (p: number) => T + ((1.012 - p) / (1.012 - 0.77)) * (H - T - B);
  const d = (pts: [number, number][]) =>
    pts.map(([t, p], i) => `${i ? 'L' : 'M'} ${x(t).toFixed(1)} ${y(p).toFixed(1)}`).join(' ');
  const steps = [
    { h: 'Draw the line', p: 'Pick the coin to protect, the coin to flee into, a price and a cap. One signature; your coins stay where they are.' },
    { h: 'Armed', p: 'A keeper reads the oracles. When the median of fresh, agreeing feeds drops below your line, the guard arms.' },
    { h: 'Still below?', p: 'It waits out your confirmation window. If the price climbs back, it disarms and nothing moves.' },
    { h: 'Out', p: 'Still below: the next poke swaps through Soroswap for at least the oracle value minus your slippage, or reverts.' },
  ];
  const marks: [number, number][] = [
    [3, y(LINE)],
    [ARM_T, y(LINE)],
    [(ARM_T + FIRE_T) / 2, T + 24],
    [FIRE_T, y(0.951)],
  ];
  return (
    <section ref={ref} className={`life wrap${inView ? ' in' : ''}`} id="how">
      <header className="sec-head">
        <h2>How a guard fires</h2>
        <p>An illustration, not live data. The contract runs the same four steps on chain, and anyone may run the keeper.</p>
      </header>
      <figure className="life-fig">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="A price slides below the line, the guard arms, waits, then swaps">
          <defs>
            <pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line className="lf-hatch" x1="0" y1="0" x2="0" y2="8" />
            </pattern>
          </defs>
          <line className="lf-peg" x1={0} x2={x(100)} y1={y(1)} y2={y(1)} />
          <text className="lf-axis" x={W - R + 12} y={y(1) + 4}>
            1.000
          </text>
          <rect className="lf-window" x={x(ARM_T)} y={T} width={x(FIRE_T) - x(ARM_T)} height={H - T - B} />
          <line className="lf-edge" x1={x(ARM_T)} x2={x(ARM_T)} y1={T} y2={H - B} />
          <line className="lf-line" x1={0} x2={x(100)} y1={y(LINE)} y2={y(LINE)} />
          <text className="lf-axis red" x={W - R + 12} y={y(LINE) + 4}>
            0.970
          </text>
          <path className="lf-after" d={d(AFTER)} pathLength={1} />
          <path className="lf-path" d={d(PATH)} pathLength={1} />
          <text className="lf-note" x={x(82)} y={y(0.84) - 16}>
            without a guard
          </text>
          <line className="lf-fire" x1={x(FIRE_T)} x2={x(FIRE_T)} y1={T} y2={H - B} />
          {marks.map(([t, yy], i) => (
            <g key={i} className={`lf-mark m${i + 1}`} transform={`translate(${x(t)} ${yy})`}>
              <circle r={14} />
              <text y={5} textAnchor="middle">
                {i + 1}
              </text>
            </g>
          ))}
          <text className="lf-tick" x={x(ARM_T)} y={H - 12} textAnchor="middle">
            armed
          </text>
          <text className="lf-tick red" x={x(FIRE_T) + 10} y={H - 12}>
            fired · 1,000 DUSD → 976.45 SAFE
          </text>
        </svg>
      </figure>
      <ol className="life-steps">
        {steps.map((s, i) => (
          <li key={s.h}>
            <b>{i + 1}</b>
            <h3>{s.h}</h3>
            <p>{s.p}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ───────────────────────── guarantees ─────────────────────────

const NEVER = [
  ['Hold your coins', 'It only has an allowance, capped and expiring. Cancelling sets it back to zero.', 'cancel_revokes_the_allowance'],
  ['Fire on one bad feed', 'A broken, stale or lying oracle is dropped. A quorum of agreeing feeds is required.', 'one_rogue_feed_cannot_fire'],
  ['Change your rules', 'A guard copies its oracle set when created. Later admin changes reach only new guards.', 'admin_changes_do_not_touch_existing_guards'],
  ['Jump into a sinking ship', 'If the exit coin is itself below the line or has no fresh price, the guard waits.', 'will_not_flee_into_a_sinking_exit'],
  ['Sell below a floor', 'The pool must pay at least the oracle value minus your slippage, or the whole swap reverts.', 'a_bad_pool_price_reverts_and_keeps_the_guard_armed'],
  ['Move more than you hold', 'It moves the smallest of your balance, your allowance and your cap.', 'moves_only_what_the_owner_still_has'],
];

function Never() {
  return (
    <section className="never wrap">
      <header className="sec-head">
        <h2>What it will never do</h2>
        <p>Each line is enforced by the contract and pinned by a unit test: 31 tests, all passing.</p>
      </header>
      <ol className="never-list">
        {NEVER.map(([h, p, t], i) => (
          <li key={t}>
            <span className="nv-n">{String(i + 1).padStart(2, '0')}</span>
            <h3>{h}</h3>
            <p>{p}</p>
            <code>{t}</code>
          </li>
        ))}
      </ol>
    </section>
  );
}
