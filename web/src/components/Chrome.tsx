import { useEffect, useRef, useState } from 'react';
import { TESTNET } from '../lib/config';
import { short } from '../lib/format';

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M6 6v20M26 6v20" stroke="currentColor" strokeWidth="2.2" />
      <path d="M6 17.5Q16 19.5 26 17.5" stroke="#FF3B1F" strokeWidth="2" fill="none" />
    </svg>
  );
}

export function Nav({ route }: { route: string }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  const home = route !== 'try';
  return (
    <header className={`nav${scrolled ? ' scrolled' : ''}`}>
      <div className="wrap">
        <a className="brand" href="#/">
          <Logo />
          Tripwire
        </a>
        <nav className="nav-links" aria-label="Main">
          <a className="hide-s" href={home ? '#monitor' : '#/'} onClick={(e) => home && jump(e, 'monitor')}>
            Monitor
          </a>
          <a className="hide-s" href={home ? '#how' : '#/'} onClick={(e) => home && jump(e, 'how')}>
            How it fires
          </a>
          {home ? (
            <a className="nav-lab" href="#/try">
              Testnet lab
            </a>
          ) : (
            <a className="on" href="#/">
              ← Overview
            </a>
          )}
        </nav>
      </div>
    </header>
  );
}

function jump(e: React.MouseEvent, id: string) {
  e.preventDefault();
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function Footer() {
  return (
    <footer className="foot">
      <div className="wrap">
        <span>Tripwire · testnet demo · not financial advice</span>
        <span>
          contract{' '}
          <a href={`${TESTNET.explorer}/contract/${TESTNET.tripwire}`} target="_blank" rel="noreferrer">
            {short(TESTNET.tripwire, 6)}
          </a>
        </span>
        <span>
          pool{' '}
          <a href={`${TESTNET.explorer}/contract/${TESTNET.pair}`} target="_blank" rel="noreferrer">
            {short(TESTNET.pair, 6)}
          </a>{' '}
          on Soroswap
        </span>
        <span className="push">prices: RedStone, Reflector · Stellar mainnet</span>
      </div>
    </footer>
  );
}

export function Toast({ msg, kind, onClose }: { msg: string; kind: 'ok' | 'err'; onClose: () => void }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const t = setTimeout(() => close.current(), kind === 'err' ? 9000 : 4500);
    return () => clearTimeout(t);
  }, [msg, kind]);
  return (
    <div className={`toast ${kind}`} role={kind === 'err' ? 'alert' : 'status'}>
      <span>{msg}</span>
      <button aria-label="Close" onClick={onClose}>
        ×
      </button>
    </div>
  );
}
