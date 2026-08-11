import { useState } from 'react';
import { SettingsTab } from './tabs/SettingsTab.js';
import { ReplayTab } from './tabs/ReplayTab.js';
import { DiagnosticsTab } from './tabs/DiagnosticsTab.js';
import { HistoryTab } from './tabs/HistoryTab.js';
import { ScenariosTab } from './tabs/ScenariosTab.js';

type TabId = 'settings' | 'history' | 'replay' | 'diagnostics' | 'scenarios';

const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'settings', label: 'Settings' },
  { id: 'history', label: 'History' },
  { id: 'replay', label: 'Replay' },
  { id: 'diagnostics', label: 'Diagnostics' },
  // renamed from "Scenarios": it was mistaken for live state during the field test
  { id: 'scenarios', label: 'UI Preview (mock data)' },
];

export function ControlApp() {
  const [tab, setTab] = useState<TabId>('settings');
  return (
    <div className="control-root">
      <header className="control-header">
        <h1>ArenaBrain</h1>
        <nav className="tabs">
          {TABS.map((t) => (
            <button
              key={t.id}
              className={tab === t.id ? 'tab tab-active' : 'tab'}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>
      <main className="control-main">
        {tab === 'settings' && <SettingsTab />}
        {tab === 'history' && <HistoryTab />}
        {tab === 'replay' && <ReplayTab />}
        {tab === 'diagnostics' && <DiagnosticsTab />}
        {tab === 'scenarios' && <ScenariosTab />}
      </main>
    </div>
  );
}
