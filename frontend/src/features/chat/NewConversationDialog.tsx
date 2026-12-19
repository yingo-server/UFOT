/** 新建会话对话框（适配 IM）：单聊（对方用户 ID）/ 群聊（群名 + 成员用户 ID 列表）。 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog } from '@/ui/primitives/Dialog';
import { Button, Field, Tabs, TextInput } from '@/ui/primitives/controls';
import { useUiStore } from '@/core/store/ui';
import { useConvStore, conversationFromPayload } from '@/core/store/conv';
import { createConversation } from '@/core/store/bridge';
import { ConvType } from '@/core/domain/conv';
import { t } from '@/core/i18n/messages';

type Kind = 'direct' | 'group';

export function NewConversationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const [kind, setKind] = useState<Kind>('direct');
  const [target, setTarget] = useState('');
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setKind('direct');
    setTarget('');
    setTitle('');
    setMembers('');
    setError(null);
    setBusy(false);
  }, [open]);

  const submit = async () => {
    let memberIds: number[] = [];
    let convTitle = '';
    if (kind === 'direct') {
      const uid = Number(target.trim());
      if (!Number.isInteger(uid) || uid <= 0) {
        setError(t('chat.createInvalidTarget'));
        return;
      }
      memberIds = [uid];
    } else {
      convTitle = title.trim();
      memberIds = Array.from(
        new Set(
          members
            .split(/[\s,，]+/)
            .map((v) => Number(v))
            .filter((n) => Number.isInteger(n) && n > 0),
        ),
      );
      if (!convTitle || memberIds.length === 0) {
        setError(t('chat.createInvalidGroup'));
        return;
      }
    }
    setError(null);
    setBusy(true);
    try {
      const res = await createConversation({
        title: convTitle,
        convType: kind === 'group' ? ConvType.GROUP : ConvType.DIRECT,
        memberIds,
      });
      const body = (res.body ?? undefined) as Record<string, unknown> | undefined;
      if (body && typeof body === 'object') {
        const parsed = conversationFromPayload(body);
        if (parsed) useConvStore.getState().upsertFromPayload(body);
        const cid = parsed?.convId ?? Number(body.convId ?? body.conv_id ?? 0);
        if (cid) navigate(`/chats/${cid}`);
      }
      onClose();
    } catch (err) {
      console.debug('[ufot] create conversation failed', err instanceof Error ? err.message : err);
      pushToast(t('chat.createFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('chat.newChatTitle')}
      actions={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>
            {t('chat.create')}
          </Button>
        </>
      }
    >
      <div className="uf-col" style={{ gap: 'var(--sp-4)' }}>
        <Tabs<Kind>
          value={kind}
          onChange={setKind}
          ariaLabel={t('chat.newChatType')}
          options={[
            { value: 'direct', label: t('chat.typeDirect') },
            { value: 'group', label: t('chat.typeGroup') },
          ]}
        />
        {kind === 'direct' ? (
          <Field label={t('chat.targetUser')} hint={t('chat.directHint')}>
            {(id, describedBy) => (
              <TextInput
                id={id}
                value={target}
                inputMode="numeric"
                placeholder={t('chat.targetUserPlaceholder')}
                aria-describedby={describedBy}
                onChange={(event) => setTarget(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void submit();
                  }
                }}
              />
            )}
          </Field>
        ) : (
          <>
            <Field label={t('chat.groupTitle')}>
              {(id, describedBy) => (
                <TextInput
                  id={id}
                  value={title}
                  maxLength={30}
                  placeholder={t('chat.groupTitlePlaceholder')}
                  aria-describedby={describedBy}
                  onChange={(event) => setTitle(event.target.value)}
                />
              )}
            </Field>
            <Field label={t('chat.groupMembers')}>
              {(id, describedBy) => (
                <TextInput
                  id={id}
                  value={members}
                  placeholder={t('chat.groupMembersPlaceholder')}
                  aria-describedby={describedBy}
                  onChange={(event) => setMembers(event.target.value)}
                />
              )}
            </Field>
          </>
        )}
        {error ? (
          <div className="uf-formalert" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
