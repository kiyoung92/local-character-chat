import { StatusPage } from './features/status/StatusPage';
import { ThemeToggle } from './theme/ThemeToggle';
import { useTheme } from './theme/useTheme';

export function App() {
  const { preference, resolved, setPreference } = useTheme();

  return (
    <div className="app">
      <header className="app-header">
        <h1 className="app-header__title">로컬 캐릭터 채팅</h1>
        <ThemeToggle preference={preference} resolved={resolved} onChange={setPreference} />
      </header>
      <main className="app-main">
        <StatusPage />
      </main>
    </div>
  );
}
