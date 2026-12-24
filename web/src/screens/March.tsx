// The night USDC broke (#/march-2023): March 10-13, 2023, minute by minute, on what USDC really traded
// for, with the red line to drag. The rule is the contract's (lib/march.ts); a contract test runs the
// contract itself over the same prices and must give the same answers.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppBar, Choice } from '../components/Chrome';
import { fy, LineWire, Peg, Scale } from '../components/Room';
import { parse, run, timeOf, type March as Days } from '../lib/march';

/** The slippage the guard is counted with: it sells at this much under the oracles, its worst price. */
const SLIP = 0.01;
const WAITS = [30, 120, 600];
const waitText = (s: number) => (s < 60 ? `${s} s` : `${s / 60} min`);
const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** How the replay spends its ten seconds: share of the time, share of the days. Most of it on the fall. */
const PACE: [number, number][] = [[0, 0], [0.12, 13 / 84], [0.62, 23 / 84], [1, 1]];
const PLAY_MS = 10_000;
const paced = (k: number) => {
  const i = Math.max(1, PACE.findIndex(([t]) => k <= t));
  const [t0, d0] = PACE[i - 1];
  const [t1, d1] = PACE[i];
  return d0 + ((d1 - d0) * (k - t0)) / (t1 - t0);
};

const clock = (t: number) => {
  const d = new Date(t * 1000);
  return { day: DAY[d.getUTCDay()], hour: d.toISOString().slice(11, 16) };
};

/** A path through a price, one point for the first, lowest, highest and last minute of every few. */
function pathOf(series: (number | null)[], from: number, to: number) {
  const X = (i: number) => ((i / (series.length - 1)) * 100).toFixed(3);
  const step = 6;
  let d = '';
  let pen = false;
  for (let a = from; a <= to; a += step) {
    const at: number[] = [];
    for (let i = a; i < Math.min(a + step, to + 1); i++) if (series[i] !== null) at.push(i);
    if (!at.length) {
      pen = false; // no clear price: leave a gap
      continue;
    }
    const by = (f: (x: number, y: number) => boolean) => at.reduce((m, i) => (f(series[i]!, series[m]!) ? i : m), at[0]);
    const pick = [...new Set([at[0], by((x, y) => x < y), by((x, y) => x > y), at[at.length - 1]])].sort((x, y) => x - y);
    for (const i of pick) {
      d += `${pen ? 'L' : 'M'}${X(i)} ${(fy(series[i]!) * 100).toFixed(2)}`;
      pen = true;
    }
  }
  return d;
}

function useDays() {
  const [days, setDays] = useState<Days | null>(null);
  useEffect(() => {
    let live = true;
    import('../data/usdc-march-2023.txt?raw').then((f) => live && setDays(parse(f.default)), () => {});
    return () => {
      live = false;
    };
  }, []);
  return days;
}

export function March() {
  const days = useDays();
  const [line, setLine] = useState(0.97);
  const [wait, setWait] = useState(120);
  const box = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(600); // the height of the scale, in pixels
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setTall(e.contentRect.height));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  // how far the replay has got, as a share of the days; 1 when it is over
  const [head, setHead] = useState(0);
  const [plays, setPlays] = useState(0);
  const stop = useRef(() => {});

  useEffect(() => {
    if (!days) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setHead(1);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - t0) / PLAY_MS));
      setHead(paced(k));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    stop.current = () => {
      cancelAnimationFrame(raf);
      setHead(1);
    };
    return () => cancelAnimationFrame(raf);
  }, [days, plays]);

  const r = useMemo(() => (days ? run(days, line, wait) : null), [days, line, wait]);
  const low = useMemo(() => {
    if (!days) return null;
    let i = 0;
    days.price.forEach((p, k) => p !== null && p < (days.price[i] ?? 9) && (i = k));
    return { i, p: days.price[i]! };
  }, [days]);
  const paths = useMemo(() => days && { feeds: days.feeds.map((f) => pathOf(f, 0, days.n - 1)), price: pathOf(days.price, 0, days.n - 1) }, [days]);

  const over = head >= 1;
  const last = days ? days.n - 1 : 1;
  const i = Math.round(head * last);
  const X = (k: number) => (k / last) * 100;
  const now = days ? days.price[i] : null;
  const out = r?.fired != null && i >= r.fired;
  const armed = !out && now !== null && now < line;
  const exit = r?.at != null ? r.at * (1 - SLIP) : null;
  const end = days ? days.price.findLast((p) => p !== null)! : 1;
  // what $1,000 of USDC is worth at a price, in whole dollars, so that the sentence adds up
  const worth = (p: number) => Math.round(p * 1000);

  // the line's own label moves above it when there is no room between it and the price you left at
  const tight = exit !== null && (fy(exit) - fy(line)) * tall < 70;

  const tick = days ? clock(timeOf(days, i)) : null;
  const fired = days && r?.fired != null ? clock(timeOf(days, r.fired)) : null;
  const bottom = days && low ? clock(timeOf(days, low.i)) : null;

  return (
    <main className="ck mr">
      <div className="lab ck-top">
        <AppBar here="march" />

        <section className="lab-state wrap">
          <h1 className="gd-h1">
            The night USDC <em>broke.</em>
          </h1>
          <div className="mr-say" aria-live="off">
            <div className={over ? 'off' : undefined} aria-hidden={over}>
              <p className="gd-sentence">
                {tick ? `${tick.day}, ${tick.hour} UTC. ` : 'Reading the prices… '}
                {now !== null && (
                  <>
                    USDC is at <b>{now.toFixed(3)}</b>.
                  </>
                )}{' '}
                {out ? <b>You’re out.</b> : armed ? <b className="gd-red">Under your line: waiting to be sure.</b> : days && 'Your guard is watching.'}
              </p>
            </div>
            <div className={over ? undefined : 'off'} aria-hidden={!over}>
              <p className="gd-sentence">
                {fired && exit !== null ? (
                  <>
                    Your guard at <span className="gd-red">{line.toFixed(3)}</span> waits{' '}
                    <Choice value={wait} options={WAITS} show={waitText} onPick={setWait} label="How long the price must stay under your line" /> and swaps on{' '}
                    {fired.day} at {fired.hour} UTC. Every $1,000 leaves as at least <b>${worth(exit)}</b>.
                  </>
                ) : (
                  <>
                    A guard at <span className="gd-red">{line.toFixed(3)}</span> never fires here: draw your line higher.
                  </>
                )}
              </p>
              {low && bottom && exit !== null && (
                <p className="say ck-note">
                  Left alone, it was worth ${worth(low.p)} by {bottom.hour}. It came back to ${worth(end)} by Monday night, so this time the guard would
                  have cost you ${worth(end) - worth(exit)}. On Saturday nobody knew that.
                </p>
              )}
            </div>
          </div>
          <div className="acts">
            <a className="btn" href="#/guards">
              Draw a line on testnet
            </a>
            <button className="btn-text" disabled={!days} onClick={() => setPlays((n) => n + 1)}>
              Play it again
            </button>
          </div>
        </section>

        <section className="inst" aria-label="The price of USDC, March 10 to 13, 2023, and your line">
          <div className={tight ? 'faders tight' : 'faders'} ref={box}>
            <Scale box={box} />
            <Peg />
            {days && paths && (
              <div className="mr-chart" role="img" aria-label={`USDC fell from 1.000 to ${low!.p.toFixed(3)} and came back to ${end.toFixed(3)}`}>
                <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                  <defs>
                    <clipPath id="mr-seen">
                      <rect x="0" y="-10" width={X(i)} height="120" />
                    </clipPath>
                    <clipPath id="mr-before">
                      <rect x="0" y="-10" width={r?.fired != null ? X(r.fired) : 100} height="120" />
                    </clipPath>
                  </defs>
                  <g clipPath="url(#mr-seen)">
                    {paths.feeds.map((d, k) => (
                      <path key={k} className="mr-feed" d={d} />
                    ))}
                    <path className="mr-price after" d={paths.price} />
                    <path className="mr-price" d={paths.price} clipPath="url(#mr-before)" />
                    {r?.fired != null && exit !== null && <path className="mr-you" d={`M${X(r.fired)} ${fy(r.at!) * 100}V${fy(exit) * 100}H100`} />}
                  </g>
                </svg>
                {out && exit !== null && r?.fired != null && (
                  <>
                    <i className="tr-fire" style={{ left: `${X(r.fired)}%`, top: `${fy(r.at!) * 100}%` }} />
                    <span className="mr-tag you" style={{ top: `${fy(exit) * 100}%` }}>
                      you, out at {exit.toFixed(3)}
                    </span>
                  </>
                )}
                {low && i >= low.i && (
                  <span className="mr-tag low" style={{ left: `${X(low.i)}%`, top: `${fy(low.p) * 100}%` }}>
                    {low.p.toFixed(3)} without a guard
                  </span>
                )}
                {!over && now !== null && <i className={`tr-pen${now < line ? ' below' : ''}`} style={{ left: `${X(i)}%`, top: `${fy(now) * 100}%`, transition: 'none' }} />}
                {['Fri', 'Sat', 'Sun', 'Mon'].map((name, k) => (
                  <span key={name} className="mr-day" style={{ left: `${k ? ((k * 24 - 12) / 84) * 100 : 0}%` }}>
                    {name}
                    <span className="mr-date"> {10 + k}</span>
                  </span>
                ))}
              </div>
            )}
            <LineWire
              box={box}
              line={line}
              label="your line"
              onLine={(v) => {
                stop.current();
                setLine(v);
              }}
            />
          </div>
        </section>
      </div>

      <section className="mr-how wrap">
        <p>
          The last trade of every minute on Kraken, Bitstamp and Bitfinex, from noon on March 10 to the end of March 13, 2023, in UTC. Each exchange
          stands in for one oracle, and the price is their median, by the contract’s own rule. The contract runs through the same prices in{' '}
          <a href="https://github.com/noutbook2000/tripwire/blob/main/contracts/tripwire/tests/march.rs" target="_blank" rel="noreferrer">
            a test
          </a>{' '}
          and fires in the same minutes. There was no Soroban pool to ask in 2023, so the swap is counted at the guard’s worst price: {SLIP * 100}% under
          the oracles, into a coin that stayed at $1.
        </p>
      </section>
    </main>
  );
}
