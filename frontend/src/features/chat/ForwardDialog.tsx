/** 转发弹窗：订阅式读取会话列表，用户必须显式点选目标（禁止隐式默认）。 */

import { useEffect, useMemo, useState } from 'react';
import { Dialog } from '@/ui/primitives/Dialog';
import { Button, TextInput } from '@/ui/primitives/controls';
import { Icon } from '@/ui/primitives/Icon';
import { useConvStore } from '@/core/store/conv';
import { useAuthStore } from '@/core/store/auth';
import { useConnStore } from '@/core/store/bridge';
import { useProfileStore } from '@/core/store/profiles';
import { t } from '@/core/i18n/messages';
import { conversationTitle } from './titleUtil';

export interface ForwardDialogProps {
  open: boolean;
  /** 当前会话：不出现在候选里。 */
  convId: number;
  onClose: () => void;
  /** 确认转发到目标会话；由调用方负责发送与结果提示。 */
  onForward: (targetConvId: number) => Promise<void> | void;
}

export function ForwardDialog({ open, convId, onClose, onForward }: ForwardDialogProps) {
  const conversations = useConvStore((s) => s.conversations);
  const selfId = useAuthStore((s) => s.session?.user_id ?? 0);
  useProfileStore((s) => s.names);
  const [target, setTarget] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const online = useConnStore((s) => s.state === 'open');
  const targets = useMemo(() => {
    const kw = filter.trim().toLowerCase();
    return Object.values(conversations)
      .filter((c) => c.convId !== convId)
      .sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0))
      .filter((c) => !kw || conversationTitle(c, c.convId, selfId).toLowerCase().includes(kw));
  }, [conversations, convId, filter, selfId]);
  // 每次打开重置选择，避免残留上一次的目标。
  useEffect(() => {
    if (open) setTarget(null);
  }, [open]);

  const submit = async () => {
    if (!target || busy || !online) return;
    setBusy(true);
    try {
      await onForward(target);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('msg.forwardTitle')}
      actions={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!target || !online} loading={busy} onClick={() => void submit()}>
            {t('msg.forward')}
          </Button>
        </>
      }
    >
      <div className="uf-col" style={{ gap: 'var(--sp-2)' }}>
        <TextInput
          value={filter}
          placeholder={t('chat.forwardSearchPlaceholder')}
          aria-label={t('chat.forwardSearchPlaceholder')}
          onChange={(event) => setFilter(event.target.value)}
        />
        {!online ? <p className="uf-faint">{t('conn.disconnected')}</p> : null}
        {targets.length === 0 ? <p className="uf-faint">{t('msg.forwardNoTarget')}</p> : null}
        <div className="uf-forward__list">
        {targets.map((c) => {
          const active = target === c.convId;
          return (
            <button
              key={c.convId}
              type="button"
              className={`uf-conv${active ? ' uf-conv--active' : ''}`}
              aria-pressed={active}
              onClick={() => setTarget(c.convId)}
            >
              <span className="uf-grow truncate">{conversationTitle(c, c.convId, selfId)}</span>
              {active ? <Icon name="check" size="sm" /> : null}
            </button>
          );
        })}
        </div>
      </div>
    </Dialog>
  );
}
