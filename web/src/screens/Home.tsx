import { useEffect, useRef, useState } from 'react';
import { loadBoard, type Board, type CoinReading } from '../lib/mainnet';
import { TESTNET } from '../lib/config';
import { Wire } from '../components/Wire';

const REPO = 'https://github.com/noutbook2000/tripwire';

/** The hero's vertical price scale: prices near 1.000 hang high, the line sits low. */
const TOP = 1.017;
const BOT = 0.964;
const LINE = 0.97;
const yf = (p: number) => (TOP - Math.min(TOP, Math.max(BOT, p))) / (TOP - BOT);

function useBoard() {
  const [board, setBoard] = useState<Board | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      loadBoard()
        .then((b) => alive && setBoard(b))
        .catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return board;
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
      { threshold: 0.3 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, inView] as const;
}

export function Home() {
  const board = useBoard();
  return (
    <main className="home">
      <Hero board={board} />
      <How />
      <Trust />
      <End />
    </main>
  );
}

// ───────────────────────── 1. the line ─────────────────────────

const PLACEHOLDER = ['USDC', 'PYUSD', 'USDT0', 'USDe', 'EURC'].map(
  (sym) => ({ coin: { sym }, price: null, sources: [] }) as unknown as CoinReading,
);

function Hero({ board }: { board: Board | null }) {
  const coins = board?.coins ?? PLACEHOLDER;
  return (
    <section className="screen hero">
      <p className="live-tag wrap">
        <i className="dot" /> Live from Stellar mainnet
      </p>
      <div className="wall" role="img" aria-label={coins.map((c) => `${c.coin.sym} ${c.price?.toFixed(4) ?? ''}`).join(', ')}>
        <div className="wall-wire" style={{ top: `${yf(LINE) * 100}%` }}>
          <Wire room={110} scrollPluck pluckOnMount pulse={board?.at} />
          <span className="wire-tag">0.970</span>
        </div>
        <div className="wall-cols wrap">
          {coins.map((c, i) => (
            <Hang key={c.coin.sym} c={c} i={i} />
          ))}
        </div>
      </div>
      <div className="hero-foot wrap">
        <h1>
          If a dollar falls through the line, <em>you’re out.</em>
        </h1>
        <a className="btn" href="#/try">
          Break a peg <span>→</span>
        </a>
      </div>
    </section>
  );
}

function Hang({ c, i }: { c: CoinReading; i: number }) {
  const p = c.price;
  const used = c.sources.filter((s) => s.status === 'used' && s.price !== null);
  return (
    <div className="col" style={{ ['--i' as string]: i }}>
      <div className={`hang${p === null ? ' loading' : ''}`} style={{ top: `${yf(p ?? 1) * 100}%` }} tabIndex={0}>
        <span className="sym">{c.coin.sym}</span>
        <span className="num">{p === null ? '1.0000' : p.toFixed(4)}</span>
        {used.length > 0 && <span className="src">{used.map((s) => `${s.label} ${s.price!.toFixed(4)}`).join('  ·  ')}</span>}
      </div>
    </div>
  );
}

// ───────────────────────── 2. how ─────────────────────────

const PATH: [number, number][] = [
  [0, 1.0], [5, 1.001], [10, 0.999], [14, 1.0], [18, 0.994], [22, 0.999], [27, 0.997], [32, 0.99],
  [36, 0.982], [40, 0.974], [43, 0.968], [47, 0.962], [51, 0.957], [55, 0.953],
];
const AFTER: [number, number][] = [[55, 0.953], [62, 0.925], [70, 0.89], [78, 0.875], [88, 0.83], [100, 0.8]];
const KEPT: [number, number][] = [[55, 0.953], [100, 0.953]];
const ARM_T = 42;
const FIRE_T = 55;

function How() {
  const [ref, inView] = useInView<HTMLElement>();
  const W = 1200;
  const H = 420;
  const x = (t: number) => (t / 100) * W;
  const y = (p: number) => 20 + ((1.01 - p) / (1.01 - 0.79)) * (H - 40);
  const d = (pts: [number, number][]) => pts.map(([t, p], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)} ${y(p).toFixed(1)}`).join(' ');
  return (
    <section ref={ref} className={`screen how${inView ? ' in' : ''}`} id="how">
      <figure className="how-fig wrap">
        <div className="plot">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            role="img"
            aria-label="A price falls through the line. The guard waits, then swaps out before the fall continues."
          >
            <line className="h-line" x1={0} x2={W} y1={y(LINE)} y2={y(LINE)} />
            <path className="h-after" d={d(AFTER)} />
            <g className="reveal">
              <path className="h-path" d={d(PATH)} />
              <path className="h-kept" d={d(KEPT)} />
            </g>
          </svg>
          <i className="h-dot d1" style={{ left: '4%', top: `${(y(LINE) / H) * 100}%` }} />
          <i className="h-dot d2" style={{ left: `${ARM_T}%`, top: `${(y(LINE) / H) * 100}%` }} />
          <i className="h-dot d3" style={{ left: `${FIRE_T}%`, top: `${(y(0.953) / H) * 100}%` }} />
          <span className="h-label kept" style={{ top: `${(y(0.953) / H) * 100}%` }}>
            you, in SAFE
          </span>
          <span className="h-label after">without Tripwire</span>
        </div>
      </figure>
      <ol className="steps wrap">
        <li>
          <b>1</b>
          <h3>Draw a line</h3>
          <p>Pick a price. Your coins stay in your wallet.</p>
        </li>
        <li>
          <b>2</b>
          <h3>It waits for proof</h3>
          <p>Independent oracles must agree it’s below, and stay below.</p>
        </li>
        <li>
          <b>3</b>
          <h3>You’re out</h3>
          <p>It swaps into the coin you chose, at a fair price or not at all.</p>
        </li>
      </ol>
    </section>
  );
}

// ───────────────────────── 3. trust ─────────────────────────

function Trust() {
  const [ref, inView] = useInView<HTMLElement>();
  return (
    <section ref={ref} className={`screen trust wrap${inView ? ' in' : ''}`}>
      <p>Your coins stay in your wallet until it fires.</p>
      <p>One lying oracle can’t set it off.</p>
      <p>Nobody can change your rules. Not even us.</p>
    </section>
  );
}

// ───────────────────────── 4. go ─────────────────────────

function End() {
  return (
    <section className="screen end">
      <a className="end-go wrap" href="#/try">
        Break a peg <span>→</span>
      </a>
      <div className="end-wire">
        <Wire room={90} />
      </div>
      <footer className="end-foot wrap">
        <a href={REPO} target="_blank" rel="noreferrer">
          GitHub ↗
        </a>
        <a href={`${TESTNET.explorer}/contract/${TESTNET.tripwire}`} target="_blank" rel="noreferrer">
          Contract ↗
        </a>
        <span>Testnet demo. Not financial advice.</span>
      </footer>
    </section>
  );
}
