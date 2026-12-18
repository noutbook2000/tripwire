import { useCallback, useEffect, useRef, useState } from 'react';
import { TESTNET } from '../lib/config';
import { ago, amount, duration, fromP14, short, toUnits } from '../lib/format';
import {
  accountExists,
  balances,
  cancelGuard,
  createGuard,
  DUSD,
  explain,
  faucet,
  fired,
  guardsOf,
  health,
  latestLedger,
  poke,
  preview,
  recentEvents,
  SAFE,
  setFeed,
  tag,
  type Guard,
  type GuardState,
  type Health,
  type Preview,
  type TwEvent,
} from '../lib/tripwire';
import { connectFreighter, disconnect, FreighterMissing, friendbot, pickTestWallet, resumeWallet, type Wallet } from '../lib/wallet';
import { AppBar, Toast } from '../components/Chrome';
import { Wire } from '../components/Wire';

type Bal = { xlm: bigint; dusd: bigint; safe: bigint };
type Draft = { trigger: number; cap: string; confirmSecs: number; slippageBps: number; tipBps: number; days: number };

const DRAFT: Draft = { trigger: 0.97, cap: '', confirmSecs: 120, slippageBps: 300, tipBps: 10, days: 30 };
const ONE = 100_000_000_000_000n;
const LEDGER_SECS = 5;
const nowSec = () => Math.floor(Date.now() / 1000);

const isOpen = (g: Guard) => ['Watching', 'Armed'].includes(tag<GuardState>(g.state));
/** Live = still watching and not past its expiry ledger (the contract treats an expired guard as done). */
const isLive = (g: Guard, ledger: number) => isOpen(g) && (ledger === 0 || g.expiration_ledger > ledger);

export function Guards() {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [resumed, setResumed] = useState(false);
  const [funded, setFunded] = useState<boolean | null>(null);
  const [bal, setBal] = useState<Bal | null>(null);
  const [guards, setGuards] = useState<Guard[] | null>(null);
  const [pv, setPv] = useState<Record<string, Preview>>({});
  const [dusd, setDusd] = useState<Health | null>(null);
  const [safe, setSafe] = useState<Health | null>(null);
  const [ledger, setLedger] = useState(0);
  const [events, setEvents] = useState<TwEvent[] | null>(null);
  const [draft, setDraft] = useState(DRAFT);
  const [more, setMore] = useState(false);
  const [work, setWork] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null);
  const [noFreighter, setNoFreighter] = useState(false);
  const [now, setNow] = useState(nowSec);

  useEffect(() => {
    resumeWallet().then((w) => {
      setWallet(w);
      setResumed(true);
    });
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(nowSec()), 1000);
    return () => clearInterval(t);
  }, []);

  // ───────── reading the chain ─────────
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const refresh = useCallback(async () => {
    const w = walletRef.current?.address;
    const [d, s, l, mine] = await Promise.all([
      health(DUSD).catch(() => null),
      health(SAFE).catch(() => null),
      latestLedger().catch(() => 0),
      w ? Promise.all([accountExists(w), balances(w), guardsOf(w).catch(() => null)]) : Promise.resolve(null),
    ]);
    if (walletRef.current?.address !== w) return; // the wallet changed while we read
    setDusd(d);
    setSafe(s);
    if (l) setLedger(l);
    if (!mine) {
      setFunded(null);
      setBal(null);
      setGuards(null);
      setPv({});
      return;
    }
    const [ex, b, gs] = mine;
    setFunded(ex);
    setBal(b);
    if (!gs) return;
    setGuards(gs);
    const open = gs.filter(isOpen);
    const ps = await Promise.all(open.map((g) => preview(g.id).catch(() => null)));
    setPv(Object.fromEntries(open.flatMap((g, i) => (ps[i] ? [[String(g.id), ps[i]!]] : []))));
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 6000);
    return () => clearInterval(t);
  }, [refresh, wallet]);

  const loadEvents = useCallback(() => recentEvents(30).then(setEvents).catch(() => {}), []);
  useEffect(() => {
    loadEvents();
    const t = setInterval(loadEvents, 20000);
    return () => clearInterval(t);
  }, [loadEvents]);

  // ───────── doing things ─────────
  const run = async (label: string, fn: () => Promise<unknown>, ctx: 'tripwire' | 'faucet' | 'feed' = 'tripwire', ok?: string) => {
    if (work) return;
    setWork(label);
    try {
      await fn();
      if (ok) setToast({ msg: ok, kind: 'ok' });
    } catch (e) {
      // a missing Freighter is explained right under the button, with a link to get it
      if (!(e instanceof FreighterMissing)) setToast({ msg: explain(e, ctx), kind: 'err' });
    } finally {
      setWork(null);
      refresh();
      loadEvents();
    }
  };

  const connect = () =>
    run('Connecting', async () => {
      try {
        setWallet(await connectFreighter());
        setNoFreighter(false);
      } catch (e) {
        if (e instanceof FreighterMissing) setNoFreighter(true);
        throw e;
      }
    });
  const testWallet = () => run('Making a test wallet', async () => setWallet(await pickTestWallet()));
  const leave = () => {
    disconnect();
    setWallet(null);
  };

  const live = guards?.filter((g) => isLive(g, ledger)) ?? [];
  const liveOnDusd = live.find((g) => g.watch === DUSD);
  const past = guards?.filter((g) => !isLive(g, ledger)).sort((a, b) => Number(b.id - a.id)) ?? [];
  const fireTx = (id: bigint) => events?.find((e) => e.kind === 'guard_fired' && e.id === id)?.hash;
  // some events carry only the guard's number, so "yours" is also told by your guards' numbers
  const myIds = new Set(guards?.map((g) => String(g.id)));
  const isMine = (e: TwEvent) => e.owner === wallet?.address || (e.kind !== 'market_set' && myIds.has(String(e.id)));
  const median = dusd?.ok ? fromP14(dusd.price) : null;

  const capUnits = draft.cap === '' ? (bal?.dusd ?? 0n) : toUnits(Number(draft.cap) || 0);
  const create = () =>
    wallet &&
    run(
      'Guarding',
      () =>
        createGuard(wallet, {
          trigger: draft.trigger,
          confirmSecs: draft.confirmSecs,
          slippageBps: draft.slippageBps,
          tipBps: draft.tipBps,
          cap: capUnits,
          days: draft.days,
        }),
      'tripwire',
      `Guard drawn at ${draft.trigger.toFixed(3)}.`,
    );
  const setFeeds = (token: string, label: string) =>
    wallet &&
    run(
      label,
      async () => {
        for (const f of TESTNET.feeds) await setFeed(wallet, f, token, ONE);
      },
      'feed',
    );

  return (
    <main className="gd">
      <AppBar here="guards" />

      {!wallet ? (
        <section className="gd-hello">
          <div className="gd-wire" aria-hidden="true">
            <Wire room={90} pulse={resumed ? 1 : undefined} />
          </div>
          <div className="wrap gd-hello-in">
            <h1>
              Guard your <em>own</em> coins.
            </h1>
            <p className="say">
              Connect your wallet on Stellar testnet and draw a line under a dollar. If it falls through, Tripwire swaps you out. Your
              coins stay in your wallet until then.
            </p>
            <div className="acts">
              <button className="btn" disabled={!resumed || !!work} onClick={connect}>
                {work === 'Connecting' && <span className="spin" />}
                {resumed ? 'Connect Freighter' : 'Looking for your wallet'}
              </button>
              <button className="btn-text" disabled={!!work} onClick={testWallet}>
                {work === 'Making a test wallet' ? 'Making one…' : 'Use a test wallet instead'}
              </button>
            </div>
            {noFreighter && (
              <p className="gd-hint">
                Freighter isn’t in this browser.{' '}
                <a href="https://www.freighter.app" target="_blank" rel="noreferrer">
                  Get Freighter ↗
                </a>
                , switch it to Testnet and connect again. Or use a test wallet: nothing to install.
              </p>
            )}
          </div>
        </section>
      ) : (
        <div className="gd-cols wrap">
          {/* ───── left: your money and a new line ───── */}
          <section className="gd-left">
            <div className="gd-purse">
              <span className="gd-kind">
                {wallet.kind === 'freighter' ? 'Freighter' : 'Test wallet in this browser'} ·{' '}
                <a href={`${TESTNET.explorer}/account/${wallet.address}`} target="_blank" rel="noreferrer">
                  {short(wallet.address, 4)} ↗
                </a>{' '}
                ·{' '}
                <button className="btn-text" onClick={leave}>
                  {wallet.kind === 'freighter' ? 'Disconnect' : 'Switch wallet'}
                </button>
              </span>
              <span className="gd-bal">
                {bal ? amount(bal.dusd) : '—'} <small>DUSD</small>
              </span>
              <span className="gd-bal two">
                {bal ? amount(bal.safe) : '—'} <small>SAFE</small>
              </span>
              <div className="acts">
                {funded === false ? (
                  <button className="btn" disabled={!!work} onClick={() => run('Funding', () => friendbot(wallet.address), 'tripwire', 'Funded with testnet XLM.')}>
                    {work === 'Funding' && <span className="spin" />}
                    Fund with testnet XLM
                  </button>
                ) : (
                  <button className="btn-text" disabled={!!work} onClick={() => run('Taking DUSD', () => faucet(wallet, DUSD), 'faucet', '1,000 DUSD are in your wallet.')}>
                    {work === 'Taking DUSD' ? 'Taking…' : 'Take 1,000 test DUSD'}
                  </button>
                )}
              </div>
              {funded === false && <p className="gd-hint">A new testnet account needs a little XLM for fees. Friendbot gives it for free.</p>}
            </div>

            {liveOnDusd ? (
              <p className="gd-hint big">You have a live guard on DUSD. Cancel it to draw a different line: one live guard per coin.</p>
            ) : (
              <div className="gd-form">
                <h2>Draw a line</h2>
                <div className="gd-line">
                  <span className="gd-line-num">{draft.trigger.toFixed(3)}</span>
                  <span className="gd-line-sub">{((1 - draft.trigger) * 100).toFixed(1)}% under $1</span>
                </div>
                <input
                  className="line-range"
                  type="range"
                  min={0.9}
                  max={0.995}
                  step={0.005}
                  value={draft.trigger}
                  onChange={(e) => setDraft({ ...draft, trigger: Number(e.target.value) })}
                  aria-label="Your line"
                />
                <label className="gd-field">
                  <span>Move up to</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    placeholder={bal ? amount(bal.dusd, 0).replace(/,/g, '') : '0'}
                    value={draft.cap}
                    onChange={(e) => setDraft({ ...draft, cap: e.target.value })}
                  />
                  <span>DUSD</span>
                </label>
                <p className="gd-row">
                  <span>Swap into</span> SAFE, through Soroswap
                </p>
                <Pick
                  label="Wait below the line"
                  value={draft.confirmSecs}
                  options={[30, 120, 600]}
                  show={(s) => (s < 60 ? `${s} s` : `${s / 60} min`)}
                  onPick={(v) => setDraft({ ...draft, confirmSecs: v })}
                />
                {more && (
                  <>
                    <Pick label="Max slippage" value={draft.slippageBps} options={[100, 300, 500]} show={(b) => `${b / 100}%`} onPick={(v) => setDraft({ ...draft, slippageBps: v })} />
                    <Pick label="Keeper tip" value={draft.tipBps} options={[0, 10, 50]} show={(b) => (b ? `${b / 100}%` : 'none')} onPick={(v) => setDraft({ ...draft, tipBps: v })} />
                    <Pick label="Expires in" value={draft.days} options={[7, 30, 90]} show={(d) => `${d} days`} onPick={(v) => setDraft({ ...draft, days: v })} />
                  </>
                )}
                <button className="btn-text gd-more" onClick={() => setMore(!more)}>
                  {more ? 'Fewer settings' : 'More settings'}
                </button>

                {median !== null && median < draft.trigger && (
                  <p className="gd-hint">
                    DUSD is at {median.toFixed(3)} right now, under this line, so the guard would fire about{' '}
                    {duration(draft.confirmSecs)} after you draw it. The demo price is shared: anyone can move it in the demo.{' '}
                    <button className="btn-text" disabled={!!work} onClick={() => setFeeds(DUSD, 'Setting DUSD to 1.000')}>
                      Set DUSD back to 1.000
                    </button>
                  </p>
                )}
                {safe && !safe.ok && (
                  <p className="gd-hint">
                    SAFE has no fresh price, and Tripwire never swaps into a coin it can’t price.{' '}
                    <button className="btn-text" disabled={!!work} onClick={() => setFeeds(SAFE, 'Refreshing SAFE prices')}>
                      Refresh SAFE prices
                    </button>
                  </p>
                )}

                <div className="acts">
                  <button className="btn" disabled={!!work || capUnits <= 0n || funded === false} onClick={create}>
                    {work === 'Guarding' && <span className="spin" />}
                    {capUnits > 0n ? `Guard ${amount(capUnits, 0)} DUSD at ${draft.trigger.toFixed(3)}` : 'Take some DUSD first'}
                  </button>
                </div>
                <p className="gd-note">
                  One signature creates the guard and lets Tripwire move up to {amount(capUnits, 0)} DUSD for {draft.days} days. Your DUSD stays
                  in your wallet until it fires.
                  {wallet.kind === 'freighter' && ' Freighter will ask you to sign.'}
                </p>
              </div>
            )}
          </section>

          {/* ───── right: your guards and what happens on chain ───── */}
          <section className="gd-right">
            <h2>Your guards</h2>
            {guards === null ? (
              <p className="gd-hint">Reading the chain…</p>
            ) : !live.length && !past.length ? (
              <p className="gd-hint big">No guards yet. Draw your first line.</p>
            ) : null}
            {live.map((g) => (
              <GuardView
                key={String(g.id)}
                g={g}
                pv={pv[String(g.id)] ?? null}
                now={now}
                ledger={ledger}
                busy={!!work}
                onCancel={() => run('Cancelling', () => cancelGuard(wallet, g.id), 'tripwire', `Guard #${g.id} cancelled.`)}
                onPoke={() => run('Running the keeper', () => poke(wallet, g.id))}
              />
            ))}
            {past.length > 0 && (
              <ul className="gd-past">
                {past.map((g) => (
                  <PastRow key={String(g.id)} g={g} ledger={ledger} hash={fireTx(g.id)} />
                ))}
              </ul>
            )}

            <h2 className="gd-h2-feed">Live on testnet</h2>
            <ul className="gd-feed">
              {events === null && <li className="dim">Reading recent events…</li>}
              {events?.length === 0 && <li className="dim">Nothing in the last 12 hours.</li>}
              {events?.map((e) => (
                <li key={`${e.hash}${e.kind}${String(e.id)}`} className={`${e.kind}${isMine(e) ? ' mine' : ''}`}>
                  <span>{describe(e, isMine(e))}</span>
                  <a href={`${TESTNET.explorer}/tx/${e.hash}`} target="_blank" rel="noreferrer">
                    {ago(now - e.at)} ↗
                  </a>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}

      {work && wallet?.kind === 'freighter' && <div className="gd-sign">Check Freighter: {work.toLowerCase()}…</div>}
      {toast && <Toast msg={toast.msg} kind={toast.kind} onClose={() => setToast(null)} />}
    </main>
  );
}

// ───────────────────────── pieces ─────────────────────────

function Pick({ label, value, options, show, onPick }: { label: string; value: number; options: number[]; show: (v: number) => string; onPick: (v: number) => void }) {
  return (
    <div className="gd-row" role="group" aria-label={label}>
      <span>{label}</span>
      {options.map((o) => (
        <button key={o} className={`pick${o === value ? ' on' : ''}`} aria-pressed={o === value} onClick={() => onPick(o)}>
          {show(o)}
        </button>
      ))}
    </div>
  );
}

/** Where the price sits against your line, from 0.90 to 1.02. */
function Gauge({ line, price }: { line: number; price: number | null }) {
  const x = (p: number) => `${((Math.min(1.02, Math.max(0.9, p)) - 0.9) / 0.12) * 100}%`;
  return (
    <div className="gauge" aria-hidden="true">
      <i className="g-rail" />
      <i className="g-peg" style={{ left: x(1) }}>
        <span>$1</span>
      </i>
      <i className="g-line" style={{ left: x(line) }} />
      {price !== null && <i className={`g-dot${price < line ? ' below' : ''}`} style={{ left: x(price) }} />}
    </div>
  );
}

function GuardView(props: { g: Guard; pv: Preview | null; now: number; ledger: number; busy: boolean; onCancel: () => void; onPoke: () => void }) {
  const { g, pv, now, ledger } = props;
  const state = tag<GuardState>(g.state);
  const line = fromP14(g.trigger);
  const price = pv?.watch.ok ? fromP14(pv.watch.price) : null;
  const below = price !== null && price < line;
  const fireAt = Number(g.armed_at) + Number(g.confirm_secs);
  const left = state === 'Armed' ? Math.max(0, fireAt - now) : 0;
  const daysLeft = ledger ? ((g.expiration_ledger - ledger) * LEDGER_SECS) / 86_400 : null;
  const getOut = pv && pv.quote_out > 0n ? pv.quote_out - (pv.quote_out * BigInt(g.tip_bps)) / 10_000n : null;

  let word = 'Watching';
  let tone = '';
  let say = `Swaps into SAFE if DUSD stays under ${line.toFixed(3)} for ${duration(Number(g.confirm_secs))}.`;
  let canPoke = false;
  if (pv && !pv.watch.ok) {
    word = 'Unsure';
    say = 'The DUSD feeds disagree or are stale, so there’s no price to trust. It holds still until two agree.';
  } else if (state === 'Armed' && !below) {
    word = 'Armed';
    tone = 'amber';
    say = 'Back above the line. The keeper stands it down on its next check.';
    canPoke = true;
  } else if (state === 'Armed' && left > 0) {
    word = 'Armed';
    tone = 'amber';
    say = `Under the line. It swaps in ${duration(left)} if it stays there.`;
  } else if (state === 'Armed') {
    word = 'Swapping';
    tone = 'red';
    say = 'The wait is over. The keeper swaps on its next check, or run it yourself.';
    canPoke = true;
  } else if (below) {
    word = 'Under the line';
    tone = 'red';
    say = 'The keeper arms it on its next check, or run it yourself.';
    canPoke = true;
  }

  return (
    <article className={`gv ${tone}`}>
      <div className="gv-top">
        <span>
          #{String(g.id)} · {amount(pv?.amount_in ?? g.cap, 0)} DUSD → SAFE
        </span>
        <button className="btn-text" disabled={props.busy} onClick={props.onCancel}>
          Cancel
        </button>
      </div>
      <h3 className={`word ${tone}`}>
        {word}
        {state === 'Armed' && left > 0 && <small>{left}s</small>}
      </h3>
      {state === 'Armed' && left > 0 && (
        <div className="fuse" aria-hidden="true">
          <i style={{ width: `${(left / Number(g.confirm_secs)) * 100}%` }} />
        </div>
      )}
      <Gauge line={line} price={price} />
      <p className="gv-say">{say}</p>
      <dl className="gv-facts">
        <div>
          <dt>Your line</dt>
          <dd>{line.toFixed(3)}</dd>
        </div>
        <div>
          <dt>DUSD now</dt>
          <dd className={below ? 'below' : ''}>{price === null ? '—' : price.toFixed(4)}</dd>
        </div>
        <div>
          <dt>If it fired now</dt>
          <dd>{getOut === null ? '—' : `${amount(getOut)} SAFE`}</dd>
        </div>
        <div>
          <dt>Expires</dt>
          <dd>{daysLeft === null ? '—' : daysLeft >= 1 ? `in ${Math.floor(daysLeft)} days` : 'today'}</dd>
        </div>
      </dl>
      {pv && !pv.exit.ok && <p className="gd-hint">SAFE has no fresh price right now, so it won’t swap until it does.</p>}
      {canPoke && (
        <div className="acts">
          <button className="btn" disabled={props.busy} onClick={props.onPoke}>
            Run the keeper now
          </button>
        </div>
      )}
    </article>
  );
}

function PastRow({ g, ledger, hash }: { g: Guard; ledger: number; hash?: string }) {
  const f = fired(g);
  const state = tag<GuardState>(g.state);
  const what = f ? 'Fired' : state === 'Cancelled' ? 'Cancelled' : ledger && g.expiration_ledger <= ledger ? 'Expired' : state;
  return (
    <li className={f ? 'fired' : ''}>
      <span className="gp-id">#{String(g.id)}</span>
      <span className="gp-what">{what}</span>
      <span className="gp-more">
        {f ? (
          <>
            {amount(f.amount_in)} DUSD → {amount(f.amount_out)} SAFE at {fromP14(f.price).toFixed(4)}
          </>
        ) : (
          <>line {fromP14(g.trigger).toFixed(3)}</>
        )}
      </span>
      {hash ? (
        <a href={`${TESTNET.explorer}/tx/${hash}`} target="_blank" rel="noreferrer">
          tx ↗
        </a>
      ) : (
        <span />
      )}
    </li>
  );
}

function describe(e: TwEvent, mine: boolean) {
  const who = `${mine ? 'Your guard' : 'Guard'} #${String(e.id)}`;
  const d = e.data as Record<string, bigint | string>;
  switch (e.kind) {
    case 'guard_created':
      return (
        <>
          <b>{who}</b> drawn at {fromP14(d.trigger as bigint).toFixed(3)}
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
          <b>{who}</b> stood down at {fromP14(d.price as bigint).toFixed(4)}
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
      return <>A coin was listed</>;
    default:
      return <>{e.kind}</>;
  }
}
