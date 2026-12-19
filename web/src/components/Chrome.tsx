import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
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

/** A word in a sentence that can be one of a few values: a chip that opens a short list. */
export function Choice({ value, options, show, onPick, label }: { value: number; options: number[]; show: (v: number) => string; onPick: (v: number) => void; label: string }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const [shift, setShift] = useState({ x: 0, up: false });
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLSpanElement>(null);
  const id = useId();

  const openAt = (i: number) => {
    setAt(Math.max(0, Math.min(options.length - 1, i)));
    setShift({ x: 0, up: false });
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const pick = (v: number) => {
    onPick(v);
    close(true);
  };

  // keep the list on screen: nudge it left at the right edge, open it upwards near the bottom
  useLayoutEffect(() => {
    if (!open || !list.current) return;
    list.current.focus({ preventScroll: true });
    const r = list.current.getBoundingClientRect();
    const b = button.current!.getBoundingClientRect();
    const x = Math.min(0, window.innerWidth - 12 - r.right);
    const up = r.bottom > window.innerHeight - 12 && b.top - r.height - 16 > 0;
    if (x !== shift.x || up !== shift.up) setShift({ x, up });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      openAt(options.indexOf(value));
    }
  };
  const onListKey = (e: KeyboardEvent) => {
    const last = options.length - 1;
    const go: Record<string, number> = { ArrowDown: Math.min(last, at + 1), ArrowUp: Math.max(0, at - 1), Home: 0, End: last };
    if (e.key in go) {
      e.preventDefault();
      setAt(go[e.key]);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(options[at]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  return (
    <span className={open ? 'choice open' : 'choice'} ref={root}>
      <button
        ref={button}
        type="button"
        className="choice-b"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-label={`${label}: ${show(value)}`}
        onClick={() => (open ? close(false) : openAt(options.indexOf(value)))}
        onKeyDown={onButtonKey}
      >
        {show(value)}
        <svg viewBox="0 0 10 6" aria-hidden="true">
          <path d="M1 1l4 4 4-4" />
        </svg>
      </button>
      {open && (
        // spans, not ul/li: the list sits inside a sentence, and a <p> may not hold a <ul>
        <span
          ref={list}
          id={`${id}-list`}
          className={shift.up ? 'choice-list up' : 'choice-list'}
          style={shift.x ? { marginLeft: shift.x } : undefined}
          role="listbox"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={`${id}-${at}`}
          onKeyDown={onListKey}
        >
          {options.map((o, i) => (
            <span
              key={o}
              id={`${id}-${i}`}
              role="option"
              aria-selected={o === value}
              className={i === at ? 'on' : undefined}
              onPointerMove={() => setAt(i)}
              onClick={() => pick(o)}
            >
              {show(o)}
              {o === value && (
                <svg viewBox="0 0 12 10" aria-hidden="true">
                  <path d="M1 5.2l3.4 3.3L11 1.5" />
                </svg>
              )}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
