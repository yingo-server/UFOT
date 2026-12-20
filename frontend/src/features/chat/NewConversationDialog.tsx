/**
 * 新建会话对话框：
 * - 单聊：按显示名搜索用户（940 op5）或直接输入用户 ID 选人；
 * - 群聊：群名 + 搜索/添加成员（可多个）。
 * 创建走 930 请求-应答，成功返回 ConvPayload 后直接进入新会话。
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog } from '@/ui/primitives/Dialog';
import { Button, Field, IconButton, TextInput } from '@/ui/primitives/controls';
import { Icon } from '@/ui/primitives/Icon';
import { UserSearchBox } from './UserSearchBox';
import { useUiStore } from '@/core/store/ui';
import { useAuthStore } from '@/core/store/auth';
import { useConvStore, conversationFromPayload } from '@/core/store/conv';
import { createConversation } from '@/core/store/bridge';
import { ConvType } from '@/core/domain/conv';
import { t } from '@/core/i18n/messages';
import type { UserHit } from './userSearch';

type Kind = 'direct' | 'group';

export function NewConversationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const selfId = useAuthStore((s) => s.session?.user_id ?? 0);
  const [kind, setKind] = useState<Kind>('direct');
  const [target, setTarget] = useState<UserHit | null>(null);
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<UserHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setKind('direct');
    setTarget(null);
    setTitle('');
    setMembers([]);
    setError(null);
    setBusy(false);
  }, [open]);

  const canSubmit =
    kind === 'direct' ? target !== null : title.trim().length > 0 && members.length > 0;

  const addMember = (user: UserHit) => {
    setError(null);
    setMembers((prev) =>
      prev.some((m) => m.userId === user.userId) ? prev : [...prev, user],
    );
  };

  const submit = async () => {
    if (busy) return;
    if (!canSubmit) {
      setError(kind === 'direct' ? t('chat.createInvalidTarget') : t('chat.createInvalidGroup'));
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await createConversation({
        title: kind === 'group' ? title.trim() : '',
        convType: kind === 'group' ? ConvType.GROUP : ConvType.DIRECT,
        memberIds: kind === 'direct' ? [target!.userId] : members.map((m) => m.userId),
      });
      const body = (res.body ?? undefined) as Record<string, unknown> | undefined;
      let cid = 0;
      if (body && typeof body === 'object') {
        const parsed = conversationFromPayload(body);
        if (parsed) {
          useConvStore.getState().upsertFromPayload(body);
          cid = parsed.convId;
        }
      }
      // 清掉侧栏筛选，否则新会话因不匹配旧关键词而“消失”。
      useConvStore.getState().setQuery('');
      onClose();
      if (cid) navigate(`/chats/${cid}`);
    } catch (err) {
      console.debug('[ufot] create conversation failed', err instanceof Error ? err.message : err);
      setError(t('chat.createFailed'));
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
          <Button
            variant="primary"
            loading={busy}
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {t('chat.create')}
          </Button>
        </>
      }
    >
      <div className="uf-col" style={{ gap: 'var(--sp-4)' }}>
        <div className="uf-tabs" role="radiogroup" aria-label={t('chat.newChatType')}>
          {(['direct', 'group'] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={kind === value}
              className="uf-tab"
              onClick={() => {
                setKind(value);
                setError(null);
              }}
            >
              {value === 'direct' ? t('chat.typeDirect') : t('chat.typeGroup')}
            </button>
          ))}
        </div>

        {kind === 'direct' ? (
          target ? (
            <div className="uf-picked">
              <span className="uf-avatar" aria-hidden="true">
                {target.displayName.trim().slice(0, 1).toUpperCase()}
              </span>
              <span className="uf-col uf-grow" style={{ minWidth: 0 }}>
                <strong className="truncate">{target.displayName}</strong>
                <span className="uf-faint">ID {target.userId}</span>
              </span>
              <IconButton
                icon="close"
                label={t('chat.changeUser')}
                onClick={() => setTarget(null)}
              />
            </div>
          ) : (
            <>
              <Field label={t('chat.pickUser')} hint={t('chat.directSearchHint')}>
                {(id, describedBy) => (
                  <UserSearchBox
                    id={id}
                    aria-describedby={describedBy}
                    onPick={setTarget}
                    excludeIds={[selfId]}
                    allowManualId
                    autoFocus
                  />
                )}
              </Field>
            </>
          )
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

            <Field label={t('chat.pickMembers')} hint={t('chat.groupMembersPlaceholder')}>
              {(id, describedBy) => (
                <>
                  {members.length > 0 ? (
                    <div className="uf-chips" aria-label={t('chat.selectedMembers', { n: members.length })}>
                      {members.map((member) => (
                        <span key={member.userId} className="uf-chip">
                          <Icon name="userRound" size="sm" />
                          <span className="truncate">{member.displayName}</span>
                          <button
                            type="button"
                            className="uf-chip__remove"
                            aria-label={`${t('chat.removeMember')}: ${member.displayName}`}
                            title={t('chat.removeMember')}
                            onClick={() => setMembers((prev) => prev.filter((m) => m.userId !== member.userId))}
                          >
                            <Icon name="close" size="sm" />
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <UserSearchBox
                    id={id}
                    aria-describedby={describedBy}
                    onPick={addMember}
                    excludeIds={[selfId, ...members.map((m) => m.userId)]}
                    allowManualId
                  />
                </>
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
