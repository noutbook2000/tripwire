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
function useInView<T extends Element>(threshold = 0.3) {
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
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, inView] as const;
}

/** Calls back on every animation frame while the page scrolls or resizes. */
function useScrollFrame(cb: () => void) {
  const fn = useRef(cb);
  fn.current = cb;
  useEffect(() => {
    let raf = 0;
    const on = () => {
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          fn.current();
        });
    };
    on();
    window.addEventListener('scroll', on, { passive: true });
    window.addEventListener('resize', on);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', on);
      window.removeEventListener('resize', on);
    };
  }, []);
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** A number whose digits roll into place, like a mechanical counter. */
function Odo({ text, delay = 0 }: { text: string; delay?: number }) {
  const [shown, setShown] = useState('0.0000');
  useEffect(() => {
    const t = window.setTimeout(() => setShown(text), 60);
    return () => clearTimeout(t);
  }, [text]);
  return (
    <span className="num odo" aria-hidden="true">
      {[...shown].map((ch, i) =>
        /\d/.test(ch) ? (
          <span className="odo-d" key={i}>
            <span className="odo-w">{ch}</span>
            <span className="odo-s" style={{ transform: `translate(-50%, ${-Number(ch) * 10}%)`, transitionDelay: `${delay + i * 70}ms` }}>
              {DIGITS.map((d) => (
                <span key={d}>{d}</span>
              ))}
            </span>
          </span>
        ) : (
          <span className="odo-c" key={i}>
            {ch}
          </span>
        ),
      )}
    </span>
  );
}
const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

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
      <div className="wall" role="img" aria-label={coins.map((c) => `${c.coin.sym} ${c.price?.toFixed(4) ?? ''}`).join(', ')}>
        <div className="wall-wire" style={{ top: `${yf(LINE) * 100}%` }}>
          <Wire room={110} scrollPluck pluckOnMount pulse={board?.at} />
          <span className="wire-tag">
            0.970<em>your line</em>
          </span>
        </div>
        <div className="wall-cols wrap">
          {coins.map((c, i) => (
            <Hang key={c.coin.sym} c={c} i={i} />
          ))}
        </div>
      </div>
      <div className="hero-foot wrap">
        <div className="hero-copy">
          <h1>
            If a dollar falls through the line, <em>you’re out.</em>
          </h1>
          <p className="hero-say">
            Tripwire watches your stablecoins on Stellar. Draw a line under the price; if a coin falls through it, Tripwire swaps it for
            one you trust. Your coins stay in your wallet until then.
          </p>
        </div>
        <div className="home-acts">
          <a className="btn" href="#/try">
            Try the demo
          </a>
          <a className="btn-text" href="#/guards">
            Guard your own coins
          </a>
        </div>
      </div>
    </section>
  );
}

function Hang({ c, i }: { c: CoinReading; i: number }) {
  const p = c.price;
  const used = c.sources.filter((s) => s.status === 'used' && s.price !== null);
  return (
    <div className="col" style={{ ['--i' as string]: i }}>
      <div
        className={`hang${p === null ? ' loading' : ''}`}
        style={{ top: `${yf(p ?? 1) * 100}%`, ['--d' as string]: Math.max(0, yf(LINE) - yf(p ?? 1)) }}
        tabIndex={0}
      >
        {/* how far this dollar is above the line */}
        <i className="thread" aria-hidden="true" />
        <span className="sym">{c.coin.sym}</span>
        <Odo text={p === null ? '1.0000' : p.toFixed(4)} delay={i * 90} />
        {used.length > 0 && <span className="src">{used.map((s) => `${s.label} ${s.price!.toFixed(4)}`).join('\n')}</span>}
      </div>
    </div>
  );
}

// ───────────────────────── 2. how: the page scroll is the clock ─────────────────────────

const PATH: [number, number][] = [
  [0, 1.0], [5, 1.001], [10, 0.999], [14, 1.0], [18, 0.994], [22, 0.999], [27, 0.997], [32, 0.99],
  [36, 0.982], [40, 0.974], [43, 0.968], [47, 0.962], [51, 0.957], [55, 0.953],
];
const AFTER: [number, number][] = [[55, 0.953], [62, 0.925], [70, 0.89], [78, 0.875], [88, 0.83], [100, 0.8]];
const KEPT: [number, number][] = [[55, 0.953], [100, 0.953]];
const MARKET = [...PATH, ...AFTER.slice(1)];
const ARM_T = 42.6;
const FIRE_T = 55;

function priceAt(t: number) {
  for (let i = 1; i < MARKET.length; i++) {
    const [t1, p1] = MARKET[i];
    if (t <= t1) {
      const [t0, p0] = MARKET[i - 1];
      return p0 + ((p1 - p0) * (t - t0)) / (t1 - t0 || 1);
    }
  }
  return MARKET[MARKET.length - 1][1];
}

const STEPS = [
  { h: 'Draw a line', p: 'Pick a price. Your coins stay in your wallet.' },
  { h: 'It waits for proof', p: 'Independent oracles must agree it’s below, and stay below.' },
  { h: 'You’re out', p: 'It swaps into the coin you chose, at a fair price or not at all.' },
];

function How() {
  const ref = useRef<HTMLElement>(null);
  const [p, setP] = useState(0);
  useScrollFrame(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const span = r.height - window.innerHeight;
    setP(Math.round((span > 0 ? clamp01(-r.top / span) : 1) * 1000) / 1000);
  });
  // each of the three steps gets a third of the scroll, however long it lasts on the chart
  const q = clamp01((p - 0.06) / 0.8) * 3;
  const tq = q < 1 ? q * ARM_T : q < 2 ? ARM_T + (q - 1) * (FIRE_T - ARM_T) : FIRE_T + (q - 2) * (100 - FIRE_T);
  const t = Math.round(tq * 10) / 10;
  const step = t < ARM_T ? 0 : t < FIRE_T ? 1 : 2;
  const price = priceAt(t);
  // close up on the peg while it holds, then pull back to show the fall it skipped
  const back = clamp01((t - FIRE_T) / 22);
  const lo = 0.938 - (0.938 - 0.79) * (back * back * (3 - 2 * back));
  const W = 1200;
  const H = 420;
  const x = (v: number) => (v / 100) * W;
  const y = (v: number) => 20 + ((1.008 - v) / (1.008 - lo)) * (H - 40);
  const d = (pts: [number, number][]) => pts.map(([a, b], i) => `${i ? 'L' : 'M'}${x(a).toFixed(1)} ${y(b).toFixed(1)}`).join(' ');
  const pct = (v: number) => `${(y(v) / H) * 100}%`;
  return (
    <section ref={ref} className={`how s${step}`} id="how">
      <div className="how-stage">
        <div className="how-steps wrap" aria-live="polite">
          {STEPS.map((s, i) => (
            <div key={s.h} className={`how-step${i === step ? ' on' : i < step ? ' past' : ''}`} aria-hidden={i !== step}>
              <h3>
                <b>{i + 1}</b>
                {s.h}
              </h3>
              <p>{s.p}</p>
            </div>
          ))}
        </div>
        <figure className="how-fig wrap">
          <div className="plot">
            {/* the same wire as on top of the page, edge to edge; it snaps when the guard fires */}
            <div className="h-wire" style={{ top: pct(LINE), clipPath: `inset(-60px ${(1 - clamp01(p / 0.07)) * 100}% -60px 0)` }}>
              <Wire room={110} pulse={step === 2 ? 'fired' : undefined} strength={9} />
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="A price falls through the line. The guard waits, then swaps out before the fall continues.">
              <defs>
                <clipPath id="how-clip">
                  <rect x={-10} y={-40} width={x(t) + 10} height={H + 80} />
                </clipPath>
              </defs>
              {t > ARM_T && <line className="h-wait" x1={x(ARM_T)} x2={x(Math.min(t, FIRE_T))} y1={y(LINE)} y2={y(LINE)} />}
              <g clipPath="url(#how-clip)">
                <path className="h-path" d={d(PATH)} />
                <path className="h-after" d={d(AFTER)} />
                <path className="h-kept" d={d(KEPT)} />
              </g>
            </svg>
            <i className={`h-dot arm${t >= ARM_T ? ' on' : ''}${step === 1 ? ' wait' : ''}`} style={{ left: `${ARM_T}%`, top: pct(LINE) }} />
            <i className={`h-dot fire${t >= FIRE_T ? ' on' : ''}`} style={{ left: `${FIRE_T}%`, top: pct(0.953) }} />
            <span className={`h-you${t > FIRE_T + 10 ? ' on' : ''}`} style={{ left: `${t}%`, top: pct(0.953) }}>
              you, in SAFE
            </span>
            <div className={`h-tip${price < LINE ? ' below' : ''}${t > 82 ? ' flip' : ''}`} style={{ left: `${t}%`, top: pct(price) }}>
              <i />
              <span>
                {price.toFixed(4)}
                {t > FIRE_T + 6 && <small>without Tripwire</small>}
              </span>
            </div>
          </div>
        </figure>
      </div>
    </section>
  );
}

// ───────────────────────── 3. trust: read it by scrolling ─────────────────────────

type Bit = { text: string; kind?: 'fire' | 'liar' | 'us' };
const TRUST: Bit[][] = [
  [{ text: 'Your coins stay in your wallet' }, { text: 'until it fires.', kind: 'fire' }],
  [{ text: 'One' }, { text: 'lying', kind: 'liar' }, { text: 'oracle can’t set it off.' }],
  [{ text: 'Nobody can change your rules.' }, { text: 'Not even us.', kind: 'us' }],
];

/** A line drawn in the block's own coordinates, starting at the left edge of the window. */
type Trace = { left: number; w: number; h: number; d: string; dots: { x: number; y: number }[]; key: string };

// how far each swing of the lie detector goes, as a share of its widest
const SWING = [0.35, 0.9, 0.5, 1, 0.25, 0.8, 0.45, 0.95, 0.3, 0.7, 1, 0.55];

function traceFor(b: number, block: HTMLElement): Trace | null {
  const words = block.querySelectorAll<HTMLElement>(b === 0 ? '.k-fire .w' : b === 1 ? '.k-liar .w' : '.k-us .w');
  if (!words.length) return null;
  const r = block.getBoundingClientRect();
  const first = words[0].getBoundingClientRect();
  const last = words[words.length - 1].getBoundingClientRect();
  const fs = parseFloat(getComputedStyle(words[0]).fontSize);
  const top = (v: number) => v - r.top;
  let d: string;
  let dots: { x: number; y: number }[];
  if (b === 1) {
    // a lie detector: flat, then wilder and wilder until it reaches the line with the liar on it
    const lead = block.querySelector<HTMLElement>('.w')!.getBoundingClientRect();
    const y = top((first.top + first.bottom) / 2) + fs * 0.06;
    const end = lead.left - fs * 0.3;
    const x0 = end * 0.4;
    const n = Math.max(8, Math.min(30, Math.round((end - x0) / (fs * 0.3))));
    const step = (end - fs * 0.35 - x0) / n;
    const pts = Array.from({ length: n }, (_, i) => {
      const k = (i + 1) / n;
      const a = fs * 0.46 * (0.12 + 0.88 * k ** 1.5) * SWING[i % SWING.length] * (i % 2 ? 1 : -1);
      return `L${(x0 + step * (i + 1)).toFixed(1)} ${(y + a).toFixed(1)}`;
    });
    d = `M0 ${y.toFixed(1)} H${x0.toFixed(1)} ${pts.join(' ')} L${(end - fs * 0.2).toFixed(1)} ${y.toFixed(1)} H${end.toFixed(1)}`;
    dots = [{ x: end, y }];
  } else {
    // a line run in from the edge, under the last words
    const y = top(last.bottom) - fs * (b === 0 ? 0.16 : 0.12);
    const end = last.right - fs * 0.26;
    d = `M0 ${y.toFixed(1)} H${end.toFixed(1)}`;
    dots = b === 2 ? [{ x: first.left - fs * 0.08, y }, { x: end, y }] : [{ x: end, y }];
  }
  const w = Math.max(...dots.map((p) => p.x)) + 24;
  return { left: -r.left, w, h: r.height + 40, d, dots, key: d };
}

function Trust() {
  const blocks = useRef<(HTMLParagraphElement | null)[]>([]);
  const [fill, setFill] = useState([0, 0, 0]);
  const [traces, setTraces] = useState<(Trace | null)[]>([null, null, null]);
  const measure = () => {
    const next = blocks.current.map((el, b) => (el ? traceFor(b, el) : null));
    setTraces((t) => (t.every((v, i) => v?.key === next[i]?.key && v?.left === next[i]?.left) ? t : next));
  };
  useScrollFrame(() => {
    const vh = window.innerHeight;
    const next = blocks.current.map((el) => {
      if (!el) return 0;
      const r = el.getBoundingClientRect();
      return Math.round(clamp01((vh * 0.92 - r.top) / (vh * 0.5)) * 100) / 100;
    });
    setFill((f) => (f.every((v, i) => v === next[i]) ? f : next));
    measure();
  });
  // each line arrives with its words: the lie detector before "lying", the others under the last word
  const drawn = (b: number) => clamp01(fill[b] / (b === 1 ? 0.3 : 0.92));
  useEffect(() => {
    document.fonts?.ready.then(measure);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <section className="trust wrap">
      {TRUST.map((bits, b) => {
        const words = bits.flatMap((bit) => bit.text.split(' ').map((w) => ({ w, kind: bit.kind })));
        const lit = fill[b] * (words.length + 1);
        let n = 0;
        return (
          <p key={b} ref={(el) => void (blocks.current[b] = el)} className={`t t${b + 1}${fill[b] >= 1 ? ' done' : ''}`}>
            {traces[b] && (
              <svg
                className={`t-trace k${b + 1}${drawn(b) >= 1 ? ' end' : ''}`}
                style={{ left: traces[b]!.left, width: traces[b]!.w, height: traces[b]!.h }}
                viewBox={`0 0 ${traces[b]!.w} ${traces[b]!.h}`}
                aria-hidden="true"
              >
                <path d={traces[b]!.d} pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - drawn(b)} />
                {traces[b]!.dots.map((p, i) => (
                  <circle key={i} cx={p.x} cy={p.y} r={b === 2 ? 6 : 5} />
                ))}
              </svg>
            )}
            {bits.map((bit, k) => (
              <span key={k} className={bit.kind ? `k-${bit.kind}` : undefined}>
                {bit.text.split(' ').map((w, j) => {
                  const on = lit > ++n;
                  return (
                    <span key={j} className={`w${on ? ' on' : ''}`}>
                      {bit.kind === 'liar'
                        ? [...w].map((ch, c) => (
                            <span key={c} className="lt" style={{ ['--c' as string]: c }}>
                              {ch}
                            </span>
                          ))
                        : w}{' '}
                    </span>
                  );
                })}
              </span>
            ))}
          </p>
        );
      })}
    </section>
  );
}

// ───────────────────────── 4. go: the line cuts the words ─────────────────────────

function End() {
  const [ref, inView] = useInView<HTMLElement>(0.5);
  const [kick, setKick] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (inView) setKick(Date.now());
  }, [inView]);
  return (
    <section ref={ref} className={`screen end${inView ? ' in' : ''}`}>
      <div className="end-stage">
        <a className="end-go wrap" href="#/try" onMouseEnter={() => setKick(Date.now())} aria-label="Break a peg: try the testnet demo">
          <span className="eg top" aria-hidden="true">
            Break a peg
          </span>
          <span className="eg bot" aria-hidden="true">
            Break a peg
          </span>
        </a>
        <div className="end-wire">
          <Wire room={90} pulse={kick} />
        </div>
      </div>
      <div className="end-more wrap">
        <p>
          Crash a test dollar yourself and watch Tripwire get you out. <span>Free, on Stellar testnet. No wallet needed.</span>
          <a href="#/march-2023">Watch the night USDC really broke</a>
        </p>
        <div className="home-acts">
          <a className="btn" href="#/try">
            Try the demo
          </a>
          <a className="btn-text" href="#/guards">
            Guard your own coins
          </a>
        </div>
      </div>
      <footer className="end-foot wrap">
        <a href={REPO} target="_blank" rel="noreferrer">
          GitHub
        </a>
        <a href={`${TESTNET.explorer}/contract/${TESTNET.tripwire}`} target="_blank" rel="noreferrer">
          Contract
        </a>
        <span>Testnet demo. Not financial advice.</span>
      </footer>
    </section>
  );
}
