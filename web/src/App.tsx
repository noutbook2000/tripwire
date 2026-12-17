import { Component, useEffect, useState, type ReactNode } from 'react';
import { Footer, Nav } from './components/Chrome';
import { Home } from './screens/Home';
import { Try } from './screens/Try';

const routeOf = (h: string) => (h.startsWith('#/try') ? 'try' : 'home');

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
    document.title = route === 'try' ? 'Tripwire · testnet demo' : 'Tripwire · depeg guard for Stellar stablecoins';
  }, [route]);
  return (
    <>
      <Nav route={route} />
      <Boundary key={route}>{route === 'try' ? <Try /> : <Home />}</Boundary>
      <Footer />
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
      <main className="wrap" style={{ padding: '140px 0 120px' }}>
        <h1 className="sec-title">Something broke on this page.</h1>
        <p className="muted">
          Reload to try again. Your coins and guards live on chain, so nothing is lost.{' '}
          <button className="linkbtn" onClick={() => location.reload()}>
            reload
          </button>
        </p>
      </main>
    );
  }
}
