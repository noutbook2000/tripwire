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
          <a className="nav-long" href="#/march-2023">
            March 2023
          </a>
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
export function AppBar({ here, children }: { here: 'try' | 'guards' | 'check' | 'march'; children?: ReactNode }) {
  return (
    <header className="lab-bar app-bar wrap">
      <a className="brand" href="#/" aria-label="Tripwire, home">
        <Logo />
        <span className="brand-name">Tripwire</span>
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
        <a href="#/march-2023" className={here === 'march' ? 'on' : undefined} aria-current={here === 'march' ? 'page' : undefined}>
          <span className="nav-long">March 2023</span>
          <span className="nav-short">Replay</span>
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


/** What the short lists hanging under a button share: opening, closing, keys, staying on screen. */
function usePop(count: number, onPick: (i: number) => void) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const [shift, setShift] = useState({ x: 0, up: false });
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLSpanElement>(null);

  const openAt = (i: number) => {
    setAt(Math.max(0, Math.min(count - 1, i)));
    setShift({ x: 0, up: false });
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const pick = (i: number) => {
    close(true);
    onPick(i);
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

  const onButtonKey = (e: KeyboardEvent, from: number) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      openAt(from);
    }
  };
  const onListKey = (e: KeyboardEvent) => {
    const last = count - 1;
    const go: Record<string, number> = { ArrowDown: Math.min(last, at + 1), ArrowUp: Math.max(0, at - 1), Home: 0, End: last };
    if (e.key in go) {
      e.preventDefault();
      setAt(go[e.key]);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(at);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      close(false);
    }
  };
  const listClass = (base: string) => (shift.up ? `${base} up` : base);
  const listStyle = shift.x ? { marginLeft: shift.x } : undefined;

  return { open, at, setAt, root, button, list, openAt, close, pick, onButtonKey, onListKey, listClass, listStyle };
}

const Chevron = () => (
  <svg viewBox="0 0 10 6" aria-hidden="true">
    <path d="M1 1l4 4 4-4" />
  </svg>
);

/** A word in a sentence that can be one of a few values: a chip that opens a short list. */
export function Choice({ value, options, show, onPick, label }: { value: number; options: number[]; show: (v: number) => string; onPick: (v: number) => void; label: string }) {
  const pop = usePop(options.length, (i) => onPick(options[i]));
  const id = useId();
  const now = options.indexOf(value);

  return (
    <span className={pop.open ? 'choice open' : 'choice'} ref={pop.root}>
      <button
        ref={pop.button}
        type="button"
        className="choice-b"
        aria-haspopup="listbox"
        aria-expanded={pop.open}
        aria-controls={pop.open ? `${id}-list` : undefined}
        aria-label={`${label}: ${show(value)}`}
        onClick={() => (pop.open ? pop.close(false) : pop.openAt(now))}
        onKeyDown={(e) => pop.onButtonKey(e, now)}
      >
        {show(value)}
        <Chevron />
      </button>
      {pop.open && (
        // spans, not ul/li: the list sits inside a sentence, and a <p> may not hold a <ul>
        <span
          ref={pop.list}
          id={`${id}-list`}
          className={pop.listClass('choice-list')}
          style={pop.listStyle}
          role="listbox"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={`${id}-${pop.at}`}
          onKeyDown={pop.onListKey}
        >
          {options.map((o, i) => (
            <span
              key={o}
              id={`${id}-${i}`}
              role="option"
              aria-selected={o === value}
              className={i === pop.at ? 'on' : undefined}
              onPointerMove={() => pop.setAt(i)}
              onClick={() => pop.pick(i)}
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

export type MenuItem = { key: string; name: string; note?: string; dim?: boolean };

/** A button that opens a short list of things to do, such as which wallet to connect. */
export function Menu({ items, onPick, onOpen, disabled, label, children }: { items: MenuItem[]; onPick: (key: string) => void; onOpen?: () => void; disabled?: boolean; label: string; children: ReactNode }) {
  const pop = usePop(items.length, (i) => onPick(items[i].key));
  const id = useId();
  const openAt = (i: number) => {
    onOpen?.();
    pop.openAt(i);
  };

  return (
    <span className={pop.open ? 'menu open' : 'menu'} ref={pop.root}>
      <button
        ref={pop.button}
        type="button"
        className="btn"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={pop.open}
        aria-controls={pop.open ? `${id}-list` : undefined}
        onClick={() => (pop.open ? pop.close(false) : openAt(0))}
        onKeyDown={(e) => pop.onButtonKey(e, 0)}
      >
        {children}
        <Chevron />
      </button>
      {pop.open && (
        <span
          ref={pop.list}
          id={`${id}-list`}
          className={pop.listClass('choice-list menu-list')}
          style={pop.listStyle}
          role="menu"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={`${id}-${pop.at}`}
          onKeyDown={pop.onListKey}
        >
          {items.map((it, i) => (
            <span
              key={it.key}
              id={`${id}-${i}`}
              role="menuitem"
              className={[i === pop.at && 'on', it.dim && 'dim'].filter(Boolean).join(' ') || undefined}
              onPointerMove={() => pop.setAt(i)}
              onClick={() => pop.pick(i)}
            >
              {it.name}
              {it.note && <small>{it.note}</small>}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
