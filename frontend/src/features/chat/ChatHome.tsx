/** 无会话首页（ChatGPT Web 空态适配）：一句话居中 + 下方 composer 式"粘贴会话 ID"输入。 */

import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '@/ui/primitives/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { useUiStore } from '@/core/store/ui';
import { t } from '@/core/i18n/messages';

export function ChatHome() {
  const navigate = useNavigate();
  const [id, setId] = useState('');

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const value = id.trim();
    if (!value) return;
    navigate(`/chats/${encodeURIComponent(value)}`);
  };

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
        <h1 className="uf-home__title">{t('chat.homeTitle')}</h1>
        <form className="uf-home__composer" onSubmit={submit}>
          <input
            className="uf-home__input"
            value={id}
            onChange={(event) => setId(event.target.value)}
            placeholder={t('chat.homePlaceholder')}
            aria-label={t('chat.homePlaceholder')}
          />
          <button
            type="submit"
            className="uf-sendbtn"
            disabled={!id.trim()}
            aria-label={t('common.join')}
            title={t('common.join')}
          >
            <Icon name="send" size="sm" />
          </button>
        </form>
      </div>
    </div>
  );
}
