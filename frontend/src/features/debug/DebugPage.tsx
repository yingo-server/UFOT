/** /debug：读取 IndexedDB 中的全部请求日志，纯文本展示，便于复制。 */

import { useEffect, useState } from 'react';
import { Button } from '@/ui/primitives/controls';
import { useConfirm } from '@/ui/primitives/confirm';
import { readDebug, clearDebug, debugText, type DebugEntry } from '@/core/debug/db';
import { t } from '@/core/i18n/messages';

export function DebugPage() {
  const [entries, setEntries] = useState<DebugEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const confirm = useConfirm();

  const load = async () => {
    setLoading(true);
    setEntries(await readDebug());
    setLoading(false);
  };

  useEffect(() => { void load(); }, []);

  const clear = async () => {
    const ok = await confirm({ message: t('debug.clearConfirm'), confirmText: t('debug.clear'), danger: true });
    if (!ok) return;
    await clearDebug();
    await load();
  };

  return (
    <div className="uf-page">
      <header className="uf-topbar">
        <span className="uf-topbar__title">{t('debug.title')}</span>
        <div className="uf-grow" />
        <Button small icon="refresh" onClick={() => void load()}>{t('debug.refresh')}</Button>
        <Button small variant="danger" onClick={() => void clear()}>{t('debug.clear')}</Button>
      </header>
      <div className="uf-page__body">
        <p className="uf-faint">{t('debug.summary', { n: entries.length })}</p>
        <pre className="uf-pre">{loading ? t('debug.loading') : debugText(entries) || t('debug.empty')}</pre>
      </div>
    </div>
  );
}
