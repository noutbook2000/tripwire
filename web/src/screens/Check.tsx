// Check a wallet (#/check): paste any Stellar address and see what a depeg would cost it, and what a
// guard would keep. Read-only and on mainnet: balances come from Horizon, prices from the same
// oracles and rule as the home page, and what a guard could sell from the pools themselves (see
// lib/depth.ts). Nothing is signed and no wallet is connected.
import { useEffect, useRef, useState } from 'react';
import { AppBar, Choice } from '../components/Chrome';
import { fy, LineWire, Peg, Scale } from '../components/Room';
import { depthOf, loadPools, type Pool } from '../lib/depth';
import { amount, short } from '../lib/format';
import { accountOf, holdingsOf, loadBoard, type Board, type Holding, type PegStatus } from '../lib/mainnet';

/** Falls to try, with the two well-known lows on the list. */
const FALLS = [0.95, 0.9, 0.87];
const LOWS: Record<string, string> = {
  '0.95': 'About where USDT bottomed in May 2022.',
  '0.87': 'About where USDC bottomed in March 2023, after sliding for hours.',
};
/** The slippage assumed for a guard's swap: the lowest a guard on the site can ask for. */
const SLIP = 0.01;
/** A large, publicly labelled exchange wallet (Stellar Expert's directory), for people with no mainnet wallet. */
const EXAMPLE = 'GAQZU7Y7GB3E4XOA3ZXEZDOTIEIWQRYOAIVJ6STY2YTUQAGZL3GYJCXG';
const EXPERT = 'https://stellar.expert/explorer/public/account';

const WORD: Record<PegStatus, string> = { peg: 'on peg', drift: 'drifting', depeg: 'off peg', unknown: 'no clear price' };

type Row = {
  h: Holding;
  price: number | null;
  status: PegStatus;
  cur: '$' | '€';
  value: number;
  /** Worth of what the pools would take now: on any exchange, and on the one Tripwire uses. */
  sells: number;
  soroswap: number;
  alone: number;
  guarded: number;
};

/**
 * What each coin is worth now, and what it would lose at `fall` left alone and guarded at `line`.
 * Only what the pools would take now counts as guarded; the rest is counted as falling all the way.
 */
function figure(held: Holding[], board: Board, pools: Pool[], fall: number, line: number): Row[] {
  const dollars = (sym: string) => {
    const r = board.coins.find((c) => c.coin.sym === sym);
    return (r?.price ?? 1) * (r?.coin.peg === 'EUR' ? (board.eurUsd ?? NaN) : 1);
  };
  return held.map((h) => {
    const r = board.coins.find((c) => c.coin.sym === h.coin.sym);
    const price = r?.price ?? null;
    const p = price ?? 1; // no clear price: count it at its peg
    // EUR coins are counted in dollars when the EUR/USD rate is known, otherwise in euros on their own
    const fx = h.coin.peg === 'EUR' ? board.eurUsd : 1;
    const cur = fx === null ? '€' : '$';
    const k = h.balance * (fx ?? 1);
    // a guard swaps when the price passes under the line: at the line, or now if it is already under
    const fires = fall < line;
    const exit = Math.min(line, p) * (1 - SLIP);
    const share = (venue?: 'Soroswap') => Math.min(1, depthOf(pools, h.coin.sym, dollars, SLIP, venue) / h.balance);
    const out = share();
    const lost = Math.max(0, p - fall);
    return {
      h,
      price,
      status: r?.status ?? 'unknown',
      cur,
      value: k * p,
      sells: k * p * out,
      soroswap: k * p * share('Soroswap'),
      alone: k * lost,
      guarded: fires ? k * (out * Math.max(0, p - exit) + (1 - out) * lost) : k * lost,
    };
  });
}

const money = (v: number, cur: string) => `${cur}${amount(v, v >= 100 ? 0 : 2)}`;

/** How much of the wallet could leave right now. */
function Depth({ all, sells, soroswap }: { all: number; sells: number; soroswap: number }) {
  const whole = sells > all * 0.995;
  return (
    <p className="say ck-note">
      {whole ? (
        <>Stellar’s deepest pools would take all of it now, within {SLIP * 100}%.</>
      ) : (
        <>
          Stellar’s deepest pools would take <b>{money(sells, '$')}</b> of it now, within {SLIP * 100}%. The rest would leave in parts as they refill, and
          isn’t counted as guarded.
        </>
      )}{' '}
      {soroswap < sells * 0.995 && (
        <>
          Tripwire swaps through Soroswap today, which would take {money(soroswap, '$')}. The depth is on Aquarius: that comes before mainnet.
        </>
      )}
    </p>
  );
}

export function Check() {
  const start = decodeURIComponent(location.hash.replace(/^#\/check\/?/, ''));
  const [text, setText] = useState(start);
  const [account, setAccount] = useState<string | null>(null);
  const [held, setHeld] = useState<Holding[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [say, setSay] = useState<string | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [pools, setPools] = useState<Pool[] | null>(null);
  const [fall, setFall] = useState(0.87);
  const [line, setLine] = useState(0.97);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    const read = () => {
      loadBoard().then((b) => live && setBoard(b), () => {});
      loadPools().then((p) => live && setPools(p), () => {});
    };
    read();
    const t = setInterval(read, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);

  const check = async (raw: string) => {
    const a = accountOf(raw);
    if (!a) {
      setSay('That is not a Stellar address. It starts with G and has 56 characters.');
      return;
    }
    setBusy(true);
    setSay(null);
    try {
      const h = await holdingsOf(a);
      if (h === null) {
        setSay('No account at that address on Stellar mainnet.');
        return;
      }
      setAccount(a);
      setHeld(h.filter((x) => x.balance > 0));
      setText(a);
      history.replaceState(null, '', `#/check/${a}`);
    } catch {
      setSay('Horizon, the public Stellar API, did not answer. Try again in a minute.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (start) check(start);
    // only the address the page opened with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const again = () => {
    setAccount(null);
    setHeld(null);
    setText('');
    history.replaceState(null, '', '#/check');
  };

  const rows = held && board && pools ? figure(held, board, pools, fall, line) : null;
  const usd = rows?.filter((r) => r.cur === '$') ?? [];
  const sum = (k: 'value' | 'sells' | 'soroswap' | 'alone' | 'guarded') => usd.reduce((s, r) => s + r[k], 0);
  const kept = rows ? sum('alone') - sum('guarded') : null;
  const fires = fall < line;

  // ───────── the left side ─────────
  let state: React.ReactNode;
  if (!account || !held) {
    state = (
      <>
        <h1 className="gd-h1">
          What would a depeg <em>cost</em> you?
        </h1>
        <p className="say">Paste a Stellar address. Tripwire reads its stablecoins and their live prices on mainnet. Nothing to sign or connect.</p>
        <form
          className="ck-form"
          onSubmit={(e) => {
            e.preventDefault();
            check(text);
          }}
        >
          <input
            className="ck-addr"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="G…"
            aria-label="Stellar address"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="characters"
          />
          <button className="btn" disabled={busy || !text.trim()}>
            {busy && <span className="spin" />}
            {busy ? 'Reading' : 'Check'}
          </button>
        </form>
        {say && <p className="say ck-say">{say}</p>}
        <p className="say ck-or">
          No mainnet wallet?{' '}
          <button className="btn-text" disabled={busy} onClick={() => check(EXAMPLE)}>
            Try a large exchange wallet
          </button>
        </p>
      </>
    );
  } else {
    const total = rows ? money(sum('value'), '$') : null;
    state = (
      <>
        <div className="ck-sum">
          <span className="sym">
            <a href={`${EXPERT}/${account}`} target="_blank" rel="noreferrer">
              {short(account, 4)}
            </a>{' '}
            on Stellar mainnet
          </span>
          {held.length === 0 ? (
            <p className="gd-sentence">
              No stablecoins here that Tripwire watches: USDC, PYUSD, USDT0, USDe and EURC.
            </p>
          ) : (
            // the digits fill the column: about a third of an em each in this face
            <span className="ck-total" style={{ fontSize: `min(132px, ${(280 / Math.max(5, (total ?? '$0,000').length)).toFixed(1)}cqi)` }}>
              {total ?? '…'}
            </span>
          )}
        </div>
        {held.length > 0 && (
          <>
            <p className="gd-sentence">
              {rows ? `in ${held.length === 1 ? held[0].coin.sym : `${held.length} stablecoins`}. ` : 'Reading live prices… '}
              If {held.length === 1 ? 'it' : 'they'} fell to{' '}
              <span className="ck-tie">
                <Choice value={fall} options={FALLS} show={(v) => v.toFixed(3)} onPick={setFall} label="Fall to" />,
              </span>{' '}
              you would lose{' '}
              <b>{rows ? money(sum('alone'), '$') : '…'}</b>.{' '}
              {fires ? (
                <>
                  Guarded at <span className="gd-red">{line.toFixed(3)}</span>, about <b className="gd-red">{rows ? money(sum('guarded'), '$') : '…'}</b>.
                </>
              ) : (
                <>
                  A guard at <span className="gd-red">{line.toFixed(3)}</span> would not fire: draw your line higher.
                </>
              )}
            </p>
            {rows && fires && <Depth all={sum('value')} sells={sum('sells')} soroswap={sum('soroswap')} />}
            <p className="say ck-note">
              {LOWS[fall.toFixed(2)] ?? ''} A sudden gap would swap lower. {fall === 0.87 && <a href="#/march-2023">Watch that night</a>}
            </p>
          </>
        )}
        <div className="acts">
          {held.length > 0 && (
            <a className="btn" href="#/guards">
              Draw a line on testnet
            </a>
          )}
          <button className="btn-text" onClick={again}>
            Check another
          </button>
        </div>
      </>
    );
  }

  const band = fires
    ? kept !== null && account && held?.length
      ? `a guard keeps ${money(Math.max(0, kept), '$')}`
      : `a guard keeps ${((line * (1 - SLIP) - fall) * 100).toFixed(1)}¢ of every dollar it sells`
    : null;

  return (
    <main className="ck">
      <div className="lab ck-top">
        <AppBar here="check">
          <span className="purse">Stellar mainnet · read-only</span>
        </AppBar>

        <section className="lab-state wrap">{state}</section>

        <section className="inst" aria-label="A fall in price and your line">
          <div className="faders" ref={box}>
            <Scale box={box} />
            <Peg />
            {fires && (
              <div className="ck-kept" style={{ top: `${fy(line) * 100}%`, height: `${(fy(fall) - fy(line)) * 100}%` }}>
                {band && <span>{band}</span>}
              </div>
            )}
            <div className="ck-fall" style={{ top: `${fy(fall) * 100}%` }}>
              <span className="f-tag">
                {fall.toFixed(3)}
                <em>if it fell here</em>
              </span>
            </div>
            <LineWire box={box} line={line} label="your line" onLine={setLine} />
          </div>
        </section>
      </div>

      {rows && rows.length > 0 && (
        <section className="gd-hist wrap">
          <h2>
            <span className="ck-h2">In this wallet</span>
          </h2>
          <ul className="gd-rows ck-rows">
            {rows.map((r) => (
              <li key={r.h.coin.sym}>
                <span className="r-id">{r.h.coin.sym}</span>
                <span>
                  <b>{amount(r.h.balance, 2)}</b> at {r.price === null ? '—' : `${r.h.coin.peg === 'EUR' ? '€' : '$'}${r.price.toFixed(3)}`},{' '}
                  {WORD[r.status]}
                  {r.cur === '€' ? ' (in euros: no EUR/USD rate right now)' : `, ${money(r.sells, '$')} could leave now`}
                </span>
                <span className="ck-loss">
                  {money(r.alone, r.cur)} left alone
                  {fires && (
                    <>
                      {' · '}
                      <em>{money(r.guarded, r.cur)} guarded</em>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
