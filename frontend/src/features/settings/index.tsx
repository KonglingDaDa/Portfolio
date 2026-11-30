import { FoundationPage } from '../../components/layout/FoundationPage';
import { useAppShell } from '../../components/layout/AppShellContext';

export function SettingsPage() {
  const { prefs, prefsReady, savingPrefs, updatePrefs } = useAppShell();
  return (
    <FoundationPage label="工作区 / SETTINGS" title="设置与数据中心" description="管理界面偏好、品种规格和本地数据。">
      <div className="panel settings-panel">
        <div><h2>股票投资板块</h2><p id="stocks-visibility-hint">只改变侧边栏入口，不会删除股票账本。</p></div>
        <label className="setting-control">
          <input type="checkbox" checked={prefs.show_stocks_section} disabled={!prefsReady || savingPrefs}
            aria-describedby="stocks-visibility-hint" onChange={(event) => void updatePrefs({ show_stocks_section: event.target.checked })} />
          显示股票投资
        </label>
      </div>
      <p className="foundation-label"><span />工程骨架 · 品种、纪律和备份管理尚未接入</p>
    </FoundationPage>
  );
}
