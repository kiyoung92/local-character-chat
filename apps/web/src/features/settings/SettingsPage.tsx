import { PersonaSection } from './personas/PersonaSection';

// 설정 화면. 현재는 페르소나 관리만 있다.
export function SettingsPage() {
  return (
    <section aria-labelledby="settings-page-title" className="flex flex-col gap-6">
      <h2 id="settings-page-title" className="m-0 text-2xl font-bold">
        설정
      </h2>
      <PersonaSection />
    </section>
  );
}
