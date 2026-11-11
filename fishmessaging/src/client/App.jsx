import { useEffect } from 'react';
import { AuthScreen } from './components/AuthScreen.jsx';
import { Messenger } from './components/Messenger.jsx';
import { Brand, Spinner, Toasts } from './components/ui.jsx';
import { boot, retryConnection, useStore } from './store.js';

export function App() {
  const phase = useStore((s) => s.phase);

  useEffect(() => {
    void boot();
  }, []);

  return (
    <>
      {phase === 'booting' && (
        <div className="splash">
          <Brand size={44} />
          <Spinner label="Starting FishMessaging" />
        </div>
      )}
      {phase === 'unreachable' && (
        <div className="splash">
          <Brand size={44} />
          <p className="splash-text">Can’t reach FishMessaging right now. Check your connection, then try again.</p>
          <button type="button" className="button button-primary" onClick={() => void retryConnection()}>
            Try again
          </button>
        </div>
      )}
      {phase === 'signedOut' && <AuthScreen />}
      {phase === 'signedIn' && <Messenger />}
      <Toasts />
    </>
  );
}
