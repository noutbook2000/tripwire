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
  exchange,
  guardsOf,
  health,
  latestLedger,
  poke,
  preview,
  recentEvents,
  SAFE,
  setFeed,
  sold,
  tag,
  type Guard,
  type GuardState,
  type Health,
  type Preview,
  type TwEvent,
} from '../lib/tripwire';
import type { Sent } from '../lib/soroban';
import { connectWallet, disconnect, friendbot, installed, pickTestWallet, resumeWallet, WALLETS, WalletMissing, type Wallet, type WalletId, type WalletOption } from '../lib/wallet';
import { alertsPage, alertTopic } from '../lib/alerts';
import { AppBar, Choice, Menu, Toast } from '../components/Chrome';
import { LINE_MAX, LINE_MIN, LineWire, Peg, PriceMark, PriceTrace, Scale, snap, under, useTrace } from '../components/Room';

type Bal = { xlm: bigint; dusd: bigint; safe: bigint };
type Draft = { trigger: number; cap: string; confirmSecs: number; slippageBps: number; tipBps: number; days: number };
type Tone = '' | 'amber' | 'red';

const DRAFT: Draft = { trigger: 0.97, cap: '', confirmSecs: 120, slippageBps: 300, tipBps: 10, days: 30 };
const ONE = 100_000_000_000_000n;
const LEDGER_SECS = 5;
const nowSec = () => Math.floor(Date.now() / 1000);
const wait = (s: number) => (s < 60 ? `${s} s` : `${s / 60} min`);

/** What a poke from this page did, in words. */
const POKED: Record<string, string> = {
  Healthy: 'Checked: DUSD is above your line, nothing to do.',
  Unsure: 'Checked: the DUSD feeds don’t agree, so nothing moved.',
  Armed: 'Armed: the wait has started.',
  Waiting: 'Still under your line; the wait isn’t over yet.',
  Disarmed: 'DUSD is back above your line: stood down.',
  Fired: 'Fired: swapped into SAFE.',
  FiredPart: 'Sold a part: the pool can’t take more at a fair price yet.',
};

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
  const [lineText, setLineText] = useState<string | null>(null); // the line as typed, while its field has focus
  const [work, setWork] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err'; tx?: string } | null>(null);
  const [topicShown, setTopicShown] = useState(false);
  const [missing, setMissing] = useState<WalletOption | null>(null); // the wallet picked last, if it isn't in this browser
  const [here, setHere] = useState<Partial<Record<WalletId, boolean>>>({});
  const [now, setNow] = useState(nowSec);
  const [fires, setFires] = useState(0);
  const box = useRef<HTMLDivElement>(null);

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

  // ───────── what there is ─────────
  const live = guards?.filter((g) => isLive(g, ledger)) ?? [];
  const guard = live.find((g) => g.watch === DUSD) ?? null;
  const past = guards?.filter((g) => !isLive(g, ledger)).sort((a, b) => Number(b.id - a.id)) ?? [];
  const median = dusd?.ok ? fromP14(dusd.price) : null;
  const line = guard ? fromP14(guard.trigger) : draft.trigger;
  const armed = guard !== null && tag<GuardState>(guard.state) === 'Armed';
  const trace = useTrace(dusd, armed ? 'armed' : 'watching', fires);

  // the room flashes when the guard we are looking at swaps, all at once or a part
  const watching = useRef<{ id: bigint; parts: number } | null>(null);
  useEffect(() => {
    if (guards === null) return;
    const was = watching.current;
    const g = was ? guards.find((x) => x.id === was.id) : undefined;
    const out = g && sold(g);
    if (g && out && out.parts > was!.parts) {
      setFires((n) => n + 1);
      const did = isOpen(g) ? 'has sold a part' : 'fired';
      const msg = `Guard #${g.id} ${did}: ${amount(out.amount_in)} DUSD swapped for ${amount(out.amount_out)} SAFE.`;
      // keep the link when it was this page's own poke that fired it
      setToast((t) => ({ msg, kind: 'ok', tx: t?.kind === 'ok' ? t.tx : undefined }));
    }
    watching.current = guard && { id: guard.id, parts: sold(guard)?.parts ?? 0 };
  }, [guards, guard]);

  // ───────── doing things ─────────
  const run = async <T,>(
    label: string,
    fn: () => Promise<T>,
    ctx: 'tripwire' | 'faucet' | 'feed' = 'tripwire',
    ok?: string | ((r: T) => string),
  ) => {
    if (work) return;
    setWork(label);
    try {
      const r = await fn();
      const tx = (r as Partial<Sent> | undefined)?.hash;
      if (ok) setToast({ msg: typeof ok === 'function' ? ok(r) : ok, kind: 'ok', tx });
    } catch (e) {
      // a missing wallet is explained right under the button, with a link to get it
      if (!(e instanceof WalletMissing)) setToast({ msg: explain(e, ctx), kind: 'err' });
    } finally {
      setWork(null);
      refresh();
      loadEvents();
    }
  };

  const connect = (id: WalletId) =>
    run('Connecting', async () => {
      setMissing(null);
      try {
        setWallet(await connectWallet(id));
      } catch (e) {
        if (e instanceof WalletMissing) setMissing(e.wallet);
        throw e;
      }
    });
  // which wallets are here, asked each time the list opens (an extension may have been added)
  const lookAround = () => WALLETS.forEach((w) => installed(w.id).then((ok) => setHere((h) => ({ ...h, [w.id]: ok }))));
  const walletItems = WALLETS.map((w) => ({
    key: w.id,
    name: w.name,
    note: w.web ? 'opens its own window' : here[w.id] === undefined ? '' : here[w.id] ? 'in this browser' : 'not in this browser',
    dim: !w.web && here[w.id] === false,
  }));
  const testWallet = () => run('Making a test wallet', async () => setWallet(await pickTestWallet()));
  const copyTopic = async () => {
    if (!wallet) return;
    setTopicShown(true);
    try {
      await navigator.clipboard.writeText(alertTopic(wallet.address));
      setToast({ msg: 'Topic copied. In the ntfy app, tap Subscribe and paste it.', kind: 'ok' });
    } catch {
      // some browsers refuse the clipboard: the topic is printed under the sentence instead
    }
  };
  const leave = () => {
    disconnect();
    setWallet(null);
  };
  const takeDusd = () => wallet && run('Taking DUSD', () => faucet(wallet, DUSD), 'faucet', '1,000 DUSD are in your wallet.');
  const fund = () => wallet && run('Funding', () => friendbot(wallet.address), 'tripwire', 'Funded with testnet XLM.');
  const setFeeds = (token: string, label: string) =>
    wallet &&
    run(
      label,
      async () => {
        let last: Sent | undefined;
        for (const f of TESTNET.feeds) last = await setFeed(wallet, f, token, ONE);
        return last;
      },
      'feed',
      `${token === DUSD ? 'DUSD' : 'SAFE'} set to 1.000 on all three feeds.`,
    );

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

  // ───────── the left side: one state at a time ─────────
  let state: React.ReactNode;
  let wireLabel = 'your line';
  let drag: ((v: number) => void) | undefined;

  if (!wallet) {
    state = (
      <>
        <h1 className="gd-h1">
          Guard your <em>own</em> coins.
        </h1>
        <p className="say">
          Connect a wallet on Stellar testnet and draw a line under a dollar. If it falls through, Tripwire swaps you out. Your coins
          stay in your wallet until then.
        </p>
        <div className="acts">
          <Menu items={walletItems} onPick={(id) => connect(id as WalletId)} onOpen={lookAround} disabled={!resumed || !!work} label="Wallets that work on Stellar testnet">
            {work === 'Connecting' && <span className="spin" />}
            {resumed ? 'Connect a wallet' : 'Looking for your wallet'}
          </Menu>
          <button className="btn-text" disabled={!!work} onClick={testWallet}>
            {work === 'Making a test wallet' ? 'Making one…' : 'Use a test wallet instead'}
          </button>
        </div>
        <p className="say gd-after">A test wallet is a key kept in this browser, for Stellar testnet only. Nothing to install.</p>
        {missing && (
          <p className="say gd-after">
            {missing.name} isn’t in this browser.{' '}
            <a href={missing.url} target="_blank" rel="noreferrer">
              Get {missing.name}
            </a>
            , switch it to Testnet and connect again.
          </p>
        )}
      </>
    );
  } else if (guard) {
    const p = pv[String(guard.id)] ?? null;
    const below = median !== null && median < line;
    const left = armed ? Math.max(0, Number(guard.armed_at) + Number(guard.confirm_secs) - now) : 0;
    const days = ledger ? Math.floor(((guard.expiration_ledger - ledger) * LEDGER_SECS) / 86_400) : null;
    const amt = amount(p?.amount_in ?? guard.cap, 0);
    const done = sold(guard); // a part is out already, the rest still waits
    // what one swap would do now, after the tip, and where
    const at = exchange(p?.part_at);
    const pays = p ? amount(p.part_out - (p.part_out * BigInt(guard.tip_bps)) / 10_000n) : '';
    const paysNow = p && p.watch.ok && p.exit.ok && p.amount_in > 0n && (
      <>
        {' '}
        {p.part_in === 0n ? (
          'Right now every pool pays less than your limit, so it would wait.'
        ) : p.part_in < p.amount_in ? (
          <>
            Right now {at} would take {amount(p.part_in, 0)} DUSD for <b>{pays} SAFE</b>. The rest goes in parts, wherever it pays most.
          </>
        ) : (
          <>
            Right now {amt} DUSD would get you <b>{pays} SAFE</b> on {at}.
          </>
        )}
      </>
    );

    let word = 'Watching';
    let tone: Tone = '';
    let say: React.ReactNode = (
      <>
        If DUSD stays under your line for {duration(Number(guard.confirm_secs))}, Tripwire swaps it into SAFE.{paysNow}
      </>
    );
    let canPoke = false;
    if (p && !p.watch.ok) {
      word = 'Unsure';
      say = 'The DUSD feeds disagree or are stale, so there is no price to trust. The guard holds still until two agree.';
    } else if (armed && !below) {
      [word, tone, canPoke] = ['Armed', 'amber', true];
      say = 'Back above your line. The keeper stands it down on its next check.';
    } else if (armed && left > 0) {
      [word, tone] = ['Armed', 'amber'];
      say = <>Under your line. It swaps in {duration(left)} if it stays there.{paysNow}</>;
    } else if (armed && done) {
      [word, tone, canPoke] = ['Swapping', 'red', true];
      say = (
        <>
          {amount(done.amount_in, 0)} DUSD became <b>{amount(done.amount_out)} SAFE</b>.{' '}
          {p && p.part_in > 0n
            ? `${at} can take ${amount(p.part_in, 0)} of the other ${amt} now, for ${pays} SAFE.`
            : `The other ${amt} wait until a pool pays a fair price again.`}{' '}
          If DUSD comes back over your line, the rest stays yours.
        </>
      );
    } else if (armed) {
      [word, tone, canPoke] = ['Swapping', 'red', true];
      say = <>The wait is over. The keeper swaps on its next check, or run it yourself.{paysNow}</>;
    } else if (below) {
      [word, tone, canPoke] = ['Under the line', 'red', true];
      say = 'The keeper arms it on its next check, or run it yourself.';
    }
    wireLabel = `guard #${guard.id}${days !== null ? ` · ${days} day${days === 1 ? '' : 's'} left` : ''}`;

    state = (
      <>
        <div className="read">
          <span className="sym">DUSD price</span>
          <span className={`big-num${below ? ' below' : ''}`}>{median === null ? '—' : median.toFixed(3)}</span>
        </div>
        <h1 className={`word ${tone}`}>
          {word}
          {armed && left > 0 && <small>{left}s</small>}
        </h1>
        {armed && left > 0 && (
          <div className="fuse" aria-hidden="true">
            <i style={{ width: `${(left / Number(guard.confirm_secs)) * 100}%` }} />
          </div>
        )}
        <p className="say">
          {say}
          {p && !p.exit.ok && (
            <>
              {' '}
              SAFE has no fresh price, so it won’t swap until it does.{' '}
              <button className="btn-text" disabled={!!work} onClick={() => setFeeds(SAFE, 'Refreshing SAFE prices')}>
                Refresh SAFE prices
              </button>
            </>
          )}
        </p>
        <div className="acts">
          {canPoke && (
            <button className="btn" disabled={!!work} onClick={() => run('Running the keeper', () => poke(wallet, guard.id), 'tripwire', (r) => POKED[tag<string>(r.result)] ?? 'The keeper ran.')}>
              {work === 'Running the keeper' && <span className="spin" />}
              Run the keeper now
            </button>
          )}
          <button
            className="btn-text"
            disabled={!!work}
            onClick={() => run('Cancelling', () => cancelGuard(wallet, guard.id), 'tripwire', `Guard #${guard.id} cancelled.`)}
          >
            {work === 'Cancelling' ? 'Cancelling…' : 'Cancel guard'}
          </button>
        </div>
        <p className="say gd-after gd-alerts">
          Get a push when it arms or fires, free through ntfy:{' '}
          <a href={alertsPage(wallet.address)} target="_blank" rel="noreferrer">
            open your alerts
          </a>{' '}
          in a browser, or{' '}
          <button className="btn-text" onClick={copyTopic}>
            copy your topic
          </button>{' '}
          into the ntfy app. Each change of this guard lands there within a minute.
          {topicShown && <span className="gd-topic">{alertTopic(wallet.address)}</span>}
        </p>
      </>
    );
  } else {
    drag = (v) => setDraft({ ...draft, trigger: v });
    wireLabel = 'your line';
    const set = (d: Partial<Draft>) => setDraft({ ...draft, ...d });
    const noDusd = bal !== null && bal.dusd === 0n;
    // more than the wallet holds is allowed: when it fires it moves what is there, up to this
    const over = bal !== null && !noDusd && draft.cap !== '' && capUnits > bal.dusd;
    const gap = under(draft.trigger, median);
    const typed = lineText === null ? null : readLine(lineText);
    const badLine = lineText !== null && lineText.trim() !== '' && (typed === null || typed < LINE_MIN || typed > LINE_MAX);
    const typeLine = (v: string) => {
      setLineText(v);
      const n = readLine(v);
      if (n !== null && n >= LINE_MIN && n <= LINE_MAX) set({ trigger: n });
    };
    const stepLine = (by: number) => {
      const v = snap(draft.trigger + by, LINE_MIN, LINE_MAX);
      set({ trigger: v });
      setLineText(v.toFixed(3));
    };
    const lineShown = lineText ?? draft.trigger.toFixed(3);

    let primary: React.ReactNode;
    if (funded === false)
      primary = (
        <button className="btn" disabled={!!work} onClick={fund}>
          {work === 'Funding' && <span className="spin" />}
          Fund with testnet XLM
        </button>
      );
    else if (noDusd)
      primary = (
        <button className="btn" disabled={!!work} onClick={takeDusd}>
          {work === 'Taking DUSD' && <span className="spin" />}
          Take 1,000 test DUSD
        </button>
      );
    else
      primary = (
        <button className="btn" disabled={!!work || capUnits <= 0n || guards === null} onClick={create}>
          {work === 'Guarding' && <span className="spin" />}
          {`Guard ${over ? 'up to ' : ''}${amount(capUnits, 0)} DUSD at ${draft.trigger.toFixed(3)}`}
        </button>
      );

    state = (
      <>
        <div className="read">
          <span className="sym">
            Your line
            {gap && (
              <span className="sym-gap">
                <i>, </i>
                {gap} DUSD now
              </span>
            )}
          </span>
          <label className="big-num line" htmlFor="gd-line">
            {draft.trigger.toFixed(3)}
          </label>
        </div>
        <p className="gd-sentence">
          Guard{' '}
          <input
            className="gd-amt"
            type="number"
            inputMode="decimal"
            min={0}
            aria-label="DUSD to guard"
            placeholder={bal ? amount(bal.dusd, 0) : '0'}
            value={draft.cap}
            onChange={(e) => set({ cap: e.target.value })}
            style={{ width: `calc(${Math.max(3, (draft.cap || (bal ? amount(bal.dusd, 0) : '0')).length)}ch + .8em)` }}
          />{' '}
          DUSD. If it stays under{' '}
          <input
            id="gd-line"
            className="gd-amt gd-red"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            aria-label={`Your line, from ${LINE_MIN.toFixed(3)} to ${LINE_MAX.toFixed(3)}`}
            value={lineShown}
            onFocus={(e) => {
              setLineText(draft.trigger.toFixed(3));
              e.currentTarget.select();
            }}
            onChange={(e) => typeLine(e.target.value)}
            onBlur={() => setLineText(null)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                stepLine(e.key === 'ArrowUp' ? 0.005 : -0.005);
              }
            }}
            style={{ width: `calc(${Math.max(4, lineShown.length) - 0.5}ch + .7em)` }}
          />{' '}
          for{' '}
          <span className="nb"><Choice value={draft.confirmSecs} options={[30, 120, 600]} show={wait} onPick={(v) => set({ confirmSecs: v })} label="How long" />,</span>{' '}
          swap it into SAFE.
        </p>
        {more ? (
          <p className="gd-sentence two">
            Accept up to <Choice value={draft.slippageBps} options={[100, 300, 500]} show={(b) => `${b / 100}%`} onPick={(v) => set({ slippageBps: v })} label="Slippage" />{' '}
            under the oracle price, tip the keeper{' '}
            <span className="nb"><Choice value={draft.tipBps} options={[0, 10, 50]} show={(b) => (b ? `${b / 100}%` : 'nothing')} onPick={(v) => set({ tipBps: v })} label="Keeper tip" />,</span> and
            stop after <span className="nb"><Choice value={draft.days} options={[7, 30, 90]} show={(d) => `${d} days`} onPick={(v) => set({ days: v })} label="Expires" />.</span>
          </p>
        ) : (
          <button className="btn-text gd-more" onClick={() => setMore(true)}>
            Slippage, keeper tip, expiry
          </button>
        )}
        {badLine && <p className="say gd-warn">A line goes from {LINE_MIN.toFixed(3)} to {LINE_MAX.toFixed(3)}, like 0.975.</p>}
        {over && (
          <p className="say gd-warn">
            You have {amount(bal!.dusd, 0)} DUSD. When it fires, it swaps what your wallet holds then, up to {amount(capUnits, 0)}.
          </p>
        )}
        {median !== null && median < draft.trigger && (
          <p className="say gd-warn">
            DUSD is at {median.toFixed(3)} right now, under this line, so it would swap about {duration(draft.confirmSecs)} after you sign.
            Anyone can move the demo price.{' '}
            <button className="btn-text" disabled={!!work} onClick={() => setFeeds(DUSD, 'Setting DUSD to 1.000')}>
              Set DUSD back to 1.000
            </button>
          </p>
        )}
        {safe && !safe.ok && (
          <p className="say gd-warn">
            SAFE has no fresh price, and Tripwire never swaps into a coin it can’t price.{' '}
            <button className="btn-text" disabled={!!work} onClick={() => setFeeds(SAFE, 'Refreshing SAFE prices')}>
              Refresh SAFE prices
            </button>
          </p>
        )}
        <div className="acts">
          {primary}
          {!noDusd && funded !== false && (
            <button className="btn-text" disabled={!!work} onClick={takeDusd}>
              {work === 'Taking DUSD' ? 'Taking…' : 'Take 1,000 test DUSD'}
            </button>
          )}
        </div>
        <p className="say gd-after">
          {funded === false
            ? 'A new testnet account needs a little XLM for fees. Friendbot gives it for free.'
            : `One signature on Stellar testnet. Your DUSD stays in your wallet until it fires${wallet.kind !== 'test' ? `; ${wallet.name} asks first` : ''}.`}
        </p>
      </>
    );
  }

  // on a phone the wallet line leaves the top bar and closes the screen instead
  const walletLine = wallet && (
    <p className="gd-wallet">
      <a href={`${TESTNET.explorer}/account/${wallet.address}`} target="_blank" rel="noreferrer">
        {short(wallet.address, 4)}
      </a>
      {bal && ` · ${amount(bal.safe, 0)} SAFE`}
      <button className="btn-text" onClick={leave}>
        {wallet.kind !== 'test' ? 'Disconnect' : 'Switch wallet'}
      </button>
    </p>
  );

  return (
    <main className="gd">
      <div className="lab gd-top">
        <AppBar here="guards">
          {wallet ? (
            <span className="purse">
              <a href={`${TESTNET.explorer}/account/${wallet.address}`} target="_blank" rel="noreferrer">
                {bal ? `${amount(bal.dusd, 0)} DUSD` : short(wallet.address, 4)}
                {bal && <span className="purse-more"> · {amount(bal.safe, 0)} SAFE</span>}
              </a>{' '}
              <button className="btn-text purse-out" onClick={leave}>
                {wallet.kind !== 'test' ? 'Disconnect' : 'Switch wallet'}
              </button>
            </span>
          ) : (
            <span className="purse">Stellar testnet</span>
          )}
        </AppBar>

        <section className="lab-state wrap">
          {state}
          {walletLine}
        </section>

        <section className="inst" aria-label="DUSD price and your line">
          <div className="faders" ref={box}>
            <PriceTrace trace={trace} now={now} median={median} line={line} />
            <Scale box={box} />
            <Peg />
            <PriceMark market={dusd} line={line} name="DUSD price" />
            <LineWire box={box} line={line} label={wireLabel} onLine={drag} />
          </div>
        </section>
      </div>

      {wallet && <History past={past} events={events} me={wallet.address} mine={new Set(guards?.map((g) => String(g.id)))} now={now} />}

      {fires > 0 && <div key={fires} className="flash" aria-hidden="true" />}
      {work && wallet && wallet.kind !== 'test' && (
        <div className="gd-sign">
          Check {wallet.name}: {work.toLowerCase()}…
        </div>
      )}
      {toast && <Toast msg={toast.msg} kind={toast.kind} tx={toast.tx} onClose={() => setToast(null)} />}
    </main>
  );
}

// ───────────────────────── pieces ─────────────────────────

/** What happened on chain: your past guards, or everyone's recent events. */
function History({ past, events, me, mine, now }: { past: Guard[]; events: TwEvent[] | null; me: string; mine: Set<string>; now: number }) {
  const [who, setWho] = useState<'you' | 'all' | null>(null);
  const [all, setAll] = useState(false);
  const show = who ?? (past.length ? 'you' : 'all');
  // the transaction that ended it, if it is still in the window of recent events
  const endTx = (id: bigint, kind: string) => events?.find((e) => e.kind === kind && e.id === id)?.hash;
  const isMine = (e: TwEvent) => e.owner === me || (e.kind !== 'market_set' && mine.has(String(e.id)));
  const list = events ? (all ? events : events.slice(0, 8)) : null;

  return (
    <section className="gd-hist wrap">
      <h2>
        <button className={show === 'you' ? 'on' : ''} aria-pressed={show === 'you'} onClick={() => setWho('you')}>
          Your guards
        </button>
        <button className={show === 'all' ? 'on' : ''} aria-pressed={show === 'all'} onClick={() => setWho('all')}>
          Everyone
        </button>
      </h2>
      {show === 'you' ? (
        past.length ? (
          <ul className="gd-rows">
            {past.map((g) => {
              const st = tag<GuardState>(g.state);
              const part = sold(g);
              const f = st === 'Fired' ? part : null;
              const hash = endTx(g.id, f ? 'guard_fired' : 'guard_cancelled');
              return (
                <li key={String(g.id)} className={f ? 'fired' : ''}>
                  <span className="r-id">#{String(g.id)}</span>
                  <span className="r-what">
                    {f ? (
                      <>
                        <b>Fired</b> {amount(f.amount_in)} DUSD swapped for {amount(f.amount_out)} SAFE at {fromP14(f.price).toFixed(3)}
                        {f.parts > 1 && `, in ${f.parts} parts`}
                      </>
                    ) : (
                      <>
                        <b>{st === 'Cancelled' ? 'Cancelled' : st === 'Watching' || st === 'Armed' ? 'Expired' : st}</b> {amount(g.cap, 0)} DUSD
                        at {fromP14(g.trigger).toFixed(3)}
                        {part && `, after ${amount(part.amount_in)} swapped for ${amount(part.amount_out)} SAFE`}
                      </>
                    )}
                  </span>
                  {hash ? (
                    <a href={`${TESTNET.explorer}/tx/${hash}`} target="_blank" rel="noreferrer">
                      on chain
                    </a>
                  ) : (
                    <span />
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="say">Nothing yet. Your guards land here when they fire, expire or are cancelled.</p>
        )
      ) : (
        <>
          <ul className="gd-rows">
            {list === null && <li className="dim">Reading recent events…</li>}
            {list?.length === 0 && <li className="dim">Nothing in the last 12 hours.</li>}
            {list?.map((e) => (
              <li key={`${e.hash}${e.kind}${String(e.id)}`} className={`${e.kind}${isMine(e) ? ' mine' : ''}`}>
                <span className="r-id">{e.kind === 'market_set' ? '' : `#${String(e.id)}`}</span>
                <span className="r-what">{describe(e, isMine(e))}</span>
                <a href={`${TESTNET.explorer}/tx/${e.hash}`} target="_blank" rel="noreferrer">
                  {ago(now - e.at)}
                </a>
              </li>
            ))}
          </ul>
          {events && events.length > 8 && (
            <button className="btn-text gd-more" onClick={() => setAll(!all)}>
              {all ? 'Fewer' : `All ${events.length} from the last 12 hours`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** A line as someone types it: 0.975, .975 or 97.5 (cents). Null if it is not a number. */
function readLine(v: string) {
  const t = v.trim().replace(',', '.');
  const n = Number(t);
  if (t === '' || !Number.isFinite(n)) return null;
  return Math.round((n >= 50 && n <= 100 ? n / 100 : n) * 1000) / 1000;
}

function describe(e: TwEvent, mine: boolean) {
  const d = e.data as Record<string, bigint | string>;
  const you = mine ? <em>yours</em> : null;
  switch (e.kind) {
    case 'guard_created':
      return (
        <>
          <b>Drawn</b> {d.cap !== undefined && `${amount(d.cap as bigint, 0)} DUSD `}at {fromP14(d.trigger as bigint).toFixed(3)} {you}
        </>
      );
    case 'guard_armed':
      return (
        <>
          <b>Armed</b> at {fromP14(d.price as bigint).toFixed(3)} {you}
        </>
      );
    case 'guard_disarmed':
      return (
        <>
          <b>Stood down</b> at {fromP14(d.price as bigint).toFixed(3)} {you}
        </>
      );
    case 'guard_fired':
      return (
        <>
          <b>{d.left ? 'Sold a part:' : 'Fired'}</b> {amount(d.amount_in as bigint)} DUSD swapped for {amount(d.amount_out as bigint)} SAFE on{' '}
          {exchange(d.at)}
          {d.left ? `, ${amount(d.left as bigint)} left` : ''} {you}
        </>
      );
    case 'guard_cancelled':
      return (
        <>
          <b>Cancelled</b> {you}
        </>
      );
    case 'market_set':
      return <>A coin was listed</>;
    default:
      return <>{e.kind}</>;
  }
}
