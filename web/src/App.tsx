import { Component, useEffect, useState, type ReactNode } from 'react';
import { Nav } from './components/Chrome';
import { Home } from './screens/Home';
import { Try } from './screens/Try';
import { Guards } from './screens/Guards';
import { Check } from './screens/Check';
import { March } from './screens/March';

type Route = 'home' | 'try' | 'guards' | 'check' | 'march';
const routeOf = (h: string): Route =>
  h.startsWith('#/try') ? 'try' : h.startsWith('#/guards') ? 'guards' : h.startsWith('#/check') ? 'check' : h.startsWith('#/march-2023') ? 'march' : 'home';
const TITLES: Record<Route, string> = {
  home: 'Tripwire · depeg guard for Stellar stablecoins',
  try: 'Tripwire · testnet demo',
  guards: 'Tripwire · your guards',
  check: 'Tripwire · check a wallet',
  march: 'Tripwire · the night USDC broke',
};

export function App() {
  const [route, setRoute] = useState(() => routeOf(location.hash));
  useEffect(() => {
    const on = () => {
      const r = routeOf(location.hash);
      // in-page anchors (#monitor, #how) keep the current page
      if (location.hash.startsWith('#/') || location.hash === '') {
        setRoute(r);
        window.scrollTo({ top: 0 });
      }
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    document.title = TITLES[route];
  }, [route]);
  return (
    <>
      {route === 'home' && <Nav />}
      <Boundary key={route}>{route === 'try' ? <Try /> : route === 'guards' ? <Guards /> : route === 'check' ? <Check /> : route === 'march' ? <March /> : <Home />}</Boundary>
    </>
  );
}

/** Keeps a rendering bug from blanking the whole page. */
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="wrap oops">
        <h1>Something broke on this page.</h1>
        <p>
          Reload to try again. Your coins and guards live on chain, so nothing is lost.{' '}
          <button className="btn-text" onClick={() => location.reload()}>
            reload
          </button>
        </p>
      </main>
    );
  }
}
