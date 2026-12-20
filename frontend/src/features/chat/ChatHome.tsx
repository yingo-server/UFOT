/**
 * 会话首页（/chats）：
 * - 有会话：直接进入最近的一个（置顶优先）——用户不需要在空白页里再点一次；
 * - 还没有会话：品牌标记 + 「开始一段对话」+ 新建会话（主操作）/ 通过会话 ID 加入（次级）。
 */

import { useMemo, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Button, IconButton, Spinner, TextInput } from '@/ui/primitives/controls';
import { BrandMark } from '@/ui/primitives/BrandMark';
import { NewConversationDialog } from './NewConversationDialog';
import { useConvStore } from '@/core/store/conv';
import { useProfileStore } from '@/core/store/profiles';
import { useUiStore } from '@/core/store/ui';
import { connectWs, useConnStore } from '@/core/store/bridge';
import { useAuthStore } from '@/core/store/auth';
import { t } from '@/core/i18n/messages';

export function ChatHome() {
  const navigate = useNavigate();
  const conversations = useConvStore((s) => s.conversations);
  const order = useConvStore((s) => s.order);
  const loaded = useConvStore((s) => s.loaded);
  const listLoading = useConvStore((s) => s.loading);
  const connState = useConnStore((s) => s.state);
  const profileNames = useProfileStore((s) => s.names);

  const [newOpen, setNewOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [joinId, setJoinId] = useState('');

  const items = useMemo(
    () =>
      order
        .map((id) => conversations[id])
        .filter((c): c is NonNullable<typeof c> => Boolean(c))
        .sort((a, b) => {
          if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
          return (b.lastActivity ?? b.lastSeq ?? 0) - (a.lastActivity ?? a.lastSeq ?? 0);
        }),
    // profileNames 仅用于触发重排（名称到达后标题会重算）
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [order, conversations, profileNames],
  );

  // 会话列表已加载且有会话：直接打开最近的一个。
  if (loaded && items.length > 0) {
    return <Navigate to={`/chats/${items[0]!.convId}`} replace />;
  }

  const retry = () => {
    const token = useAuthStore.getState().session?.access_token ?? null;
    if (token) connectWs(token);
    window.dispatchEvent(new Event('ufot:reload-convs'));
  };

  const join = (event?: FormEvent) => {
    event?.preventDefault();
    const value = joinId.trim().replace(/^#?\/?chats\//, '');
    if (!/^\d+$/.test(value)) return;
    navigate(`/chats/${value}`);
  };

  // 首次会话列表：连接建立中或正在拉列表 → 加载；已拉完但失败/断线 → 失败+重试（不再无限转圈）。
  const loadingList = !loaded && (listLoading || connState === 'open' || connState === 'connecting' || connState === 'reconnecting');
  const listFailed = !loaded && !loadingList;

  return (
    <div className="uf-chat">
      <header className="uf-chatbar">
        <IconButton
          icon="menu"
          label={t('chat.openSidebar')}
          className="uf-only-mobile"
          onClick={() => useUiStore.getState().setSidebarOpen(true)}
        />
      </header>

      <div className="uf-home">
        <div className="uf-home__brand">
          <BrandMark size={40} className="uf-home__mark" />
          <h1 className="uf-home__title">{t('chat.homeTitle')}</h1>
          <p className="uf-home__subtitle">{t('chat.homeSubtitle')}</p>
        </div>

        {loadingList ? (
          <div className="uf-home__loading" aria-live="polite">
            <Spinner />
          </div>
        ) : (
          <div className="uf-home__actions">
            <Button variant="primary" icon="compose" onClick={() => setNewOpen(true)}>
              {t('chat.startNew')}
            </Button>
            <Button
              icon="hash"
              onClick={() => setJoinOpen((v) => !v)}
              aria-expanded={joinOpen}
            >
              {t('chat.joinById')}
            </Button>
          </div>
        )}

        {joinOpen ? (
          <form className="uf-home__join" onSubmit={join}>
            <TextInput
              value={joinId}
              inputMode="numeric"
              autoFocus
              placeholder={t('chat.joinByIdPlaceholder')}
              aria-label={t('chat.joinById')}
              onChange={(event) => setJoinId(event.target.value)}
            />
            <Button variant="primary" type="submit" disabled={!joinId.trim()} aria-label={t('chat.joinByIdGo')}>
              {t('chat.joinByIdGo')}
            </Button>
          </form>
        ) : null}

        {listFailed ? (
          <div className="uf-home__hint" role="alert">
            <span>{t('chat.listFailed')}</span>{' '}
            <Button type="button" small onClick={retry}>
              {t('common.retry')}
            </Button>
          </div>
        ) : null}
      </div>

      <NewConversationDialog open={newOpen} onClose={() => setNewOpen(false)} />
    </div>
  );
}
