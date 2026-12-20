/**
 * 用户搜索框：按显示名搜索（940 op5，防抖 250ms），也可直接输入数字用户 ID。
 * 供「新建会话」与「添加群成员」复用。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@/ui/primitives/Icon';
import { Spinner, TextInput } from '@/ui/primitives/controls';
import { useProfileStore } from '@/core/store/profiles';
import { t } from '@/core/i18n/messages';
import { searchUsers, type UserHit } from './userSearch';

export interface UserSearchBoxProps {
  onPick: (user: UserHit) => void;
  /** 不展示的用户（已选 / 自己） */
  excludeIds?: readonly number[];
  placeholder?: string;
  ariaLabel?: string;
  autoFocus?: boolean;
  /** 允许把输入的数字直接当用户 ID 选用（未设显示名的用户只能这样找到） */
  allowManualId?: boolean;
  id?: string;
  'aria-describedby'?: string;
}

function initialOf(name: string): string {
  return (name || '?').trim().slice(0, 1).toUpperCase();
}

export function UserSearchBox({
  onPick,
  excludeIds = [],
  placeholder,
  ariaLabel,
  autoFocus,
  allowManualId = true,
  id,
  'aria-describedby': describedBy,
}: UserSearchBoxProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const seqRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const excluded = useMemo(() => new Set(excludeIds), [excludeIds]);

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const keyword = query.trim();
    if (!keyword) {
      seqRef.current += 1; // 作废在途响应，清空输入后不得回填旧结果
      setResults([]);
      setLoading(false);
      setFailed(false);
      return;
    }
    setLoading(true);
    setFailed(false);
    setResults([]); // 输入变化时立即清空旧结果，防止防抖窗口内误选旧候选
    const seq = ++seqRef.current;
    timerRef.current = setTimeout(() => {
      searchUsers(keyword)
        .then((hits) => {
          if (seq !== seqRef.current) return;
          setResults(hits);
          setFailed(false);
        })
        .catch(() => {
          if (seq !== seqRef.current) return;
          setResults([]);
          setFailed(true);
        })
        .finally(() => {
          if (seq === seqRef.current) setLoading(false);
        });
    }, 250);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [query]);

  const keyword = query.trim();
  const visible = results.filter((hit) => !excluded.has(hit.userId));
  const manualId = /^\d{1,20}$/.test(keyword) ? Number(keyword) : 0;
  const canManual = allowManualId && manualId > 0 && !excluded.has(manualId);
  const showEmpty = keyword.length > 0 && !loading && !failed && visible.length === 0 && !canManual;

  const pick = (hit: UserHit, remember = true) => {
    // 手输数字 ID 时只有占位名「用户 N」，不能写进资料缓存（否则真实显示名永远不拉取）。
    if (remember) useProfileStore.getState().remember(hit.userId, hit.displayName);
    onPick(hit);
    setQuery('');
    setResults([]);
    setFailed(false);
  };

  // 键盘候选：↑/↓ 在结果中移动，Enter 选高亮项（默认第一项）。
  useEffect(() => {
    setActiveIndex(0);
  }, [query, results.length]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (visible.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        return (prev + step + visible.length) % visible.length;
      });
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (loading) return; // 结果未就绪时不让回车误选
    const chosen = visible[Math.min(activeIndex, visible.length - 1)];
    if (chosen) pick(chosen);
    else if (canManual) pick({ userId: manualId, displayName: t('msg.senderN', { id: manualId }) }, false);
  };

  return (
    <div className="uf-usersearch">
      <div className="uf-usersearch__box">
        <Icon name="search" size="sm" className="uf-usersearch__icon" />
        <TextInput
          id={id}
          aria-describedby={describedBy}
          className="uf-usersearch__input"
          value={query}
          type="search"
          autoFocus={autoFocus}
          autoComplete="off"
          placeholder={placeholder ?? t('chat.searchUsersPlaceholder')}
          aria-label={ariaLabel ?? t('chat.searchUsersPlaceholder')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {loading ? <Spinner className="uf-usersearch__spin" /> : null}
      </div>

      {failed ? (
        <div className="uf-usersearch__hint uf-usersearch__hint--error" role="alert">
          {t('chat.searchFailed')}
        </div>
      ) : null}

      {visible.length > 0 || canManual ? (
        <div className="uf-usersearch__results" role="listbox" aria-label={t('chat.searchUsersAria')}>
          {visible.slice(0, 8).map((hit, index) => (
            <button
              key={hit.userId}
              type="button"
              role="option"
              aria-selected={index === activeIndex ? 'true' : 'false'}
              className="uf-userhit"
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => pick(hit)}
            >
              <span className="uf-avatar" aria-hidden="true">{initialOf(hit.displayName)}</span>
              <span className="uf-grow truncate">{hit.displayName}</span>
              <span className="uf-faint">ID {hit.userId}</span>
            </button>
          ))}
          {canManual ? (
            <button type="button" role="option" aria-selected="false" className="uf-userhit" onClick={() => pick({ userId: manualId, displayName: t('msg.senderN', { id: manualId }) }, false)}>
              <span className="uf-avatar" aria-hidden="true">#</span>
              <span className="uf-grow truncate">{t('chat.useUserId', { id: manualId })}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {showEmpty ? <div className="uf-usersearch__hint">{t('chat.searchNoResult')}</div> : null}
    </div>
  );
}

/** 头像首字（供选中用户行复用）。 */
export function userHitInitial(user: UserHit): string {
  return initialOf(user.displayName);
}
