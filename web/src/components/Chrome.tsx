import { useEffect, useRef, type ReactNode } from 'react';
import { TESTNET } from '../lib/config';

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M6 6v20M26 6v20" stroke="currentColor" strokeWidth="2.2" />
      <path d="M6 17.5Q16 19.5 26 17.5" stroke="#FF3B1F" strokeWidth="2" fill="none" />
    </svg>
  );
}

export function Nav() {
  return (
    <header className="nav">
      <div className="wrap">
        <a className="brand" href="#/">
          <Logo />
          Tripwire
        </a>
        <nav className="nav-links">
          <a href="#/check">
            Check<span className="nav-long"> a wallet</span>
          </a>
          <a href="#/guards">Your guards</a>
          <a className="nav-go" href="#/try">
            Demo
          </a>
        </nav>
      </div>
    </header>
  );
}

/** The bar on the app pages: home, the two places you can go, and what the page adds on the right. */
export function AppBar({ here, children }: { here: 'try' | 'guards' | 'check'; children?: ReactNode }) {
  return (
    <header className="lab-bar app-bar wrap">
      <a className="brand" href="#/">
        <Logo />
        Tripwire
      </a>
      <nav className="app-nav">
        <a href="#/try" className={here === 'try' ? 'on' : undefined} aria-current={here === 'try' ? 'page' : undefined}>
          Demo
        </a>
        <a href="#/guards" className={here === 'guards' ? 'on' : undefined} aria-current={here === 'guards' ? 'page' : undefined}>
          Your guards
        </a>
        <a href="#/check" className={here === 'check' ? 'on' : undefined} aria-current={here === 'check' ? 'page' : undefined}>
          Check<span className="nav-long"> a wallet</span>
        </a>
      </nav>
      {children}
    </header>
  );
}

/** A short message at the bottom of the screen; with `tx`, a link to that transaction in the explorer. */
export function Toast({ msg, kind, tx, onClose }: { msg: string; kind: 'ok' | 'err'; tx?: string; onClose: () => void }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const t = setTimeout(() => close.current(), kind === 'err' ? 9000 : tx ? 8000 : 4500);
    return () => clearTimeout(t);
  }, [msg, kind, tx]);
  return (
    <div className={`toast ${kind}`} role={kind === 'err' ? 'alert' : 'status'}>
      <span>
        {msg}
        {tx && (
          <>
            {' '}
            <a href={`${TESTNET.explorer}/tx/${tx}`} target="_blank" rel="noreferrer">
              On chain
            </a>
          </>
        )}
      </span>
      <button onClick={onClose}>Close</button>
    </div>
  );
}

/** A word in a sentence that can be one of a few values. */
export function Choice({ value, options, show, onPick, label }: { value: number; options: number[]; show: (v: number) => string; onPick: (v: number) => void; label: string }) {
  return (
    // a plain menu: one value in the sentence, the others a click away
    <span className="choice">
      {/* sizes the menu to the value shown, not to its longest option */}
      <span className="choice-v" aria-hidden="true">
        {show(value)}
      </span>
      <select aria-label={label} value={value} onChange={(e) => onPick(Number(e.target.value))}>
        {options.map((o) => (
          <option key={o} value={o}>
            {show(o)}
          </option>
        ))}
      </select>
      <svg viewBox="0 0 10 6" aria-hidden="true">
        <path d="M1 1l4 4 4-4" />
      </svg>
    </span>
  );
}
