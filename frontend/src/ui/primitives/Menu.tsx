/** 无障碍菜单（role=menu）：首焦点落第一个 menuitem；↑/↓ 循环；Esc 关闭并归还焦点；Tab 不困焦点。 */

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import type { IconName } from './Icon';

export interface MenuItem {
  key: string;
  label: string;
  icon?: IconName;
  danger?: boolean;
  onSelect: () => void;
}

export interface MenuProps {
  items: MenuItem[];
  /** 视口坐标（fixed 定位） */
  x: number;
  y: number;
  onClose: () => void;
  /** Esc 关闭时归还焦点的元素（触发按钮）。 */
  returnFocusTo?: HTMLElement | null;
  ariaLabel?: string;
}

const WIDTH = 208;
const ITEM_H = 36;

export function Menu({ items, x, y, onClose, returnFocusTo, ariaLabel }: MenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  // 打开时焦点移到第一个 menuitem
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    first?.focus();
  }, []);

  // 点击菜单外关闭（不抢焦点）
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [onClose]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const nodes = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    if (!nodes.length) return;
    const idx = nodes.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      returnFocusTo?.focus();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      nodes[(idx + 1) % nodes.length]?.focus();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      nodes[(idx - 1 + nodes.length) % nodes.length]?.focus();
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      nodes[0]?.focus();
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      nodes[nodes.length - 1]?.focus();
      return;
    }
    if (event.key === 'Tab') {
      // 不把焦点困在菜单里：让浏览器自然移动焦点，然后关闭菜单（不改变焦点）。
      onClose();
    }
  };

  const left = Math.max(4, Math.min(x, window.innerWidth - WIDTH - 4));
  const height = items.length * ITEM_H + 12;
  const top = Math.max(4, Math.min(y, window.innerHeight - height - 4));

  return createPortal(
    <div
      ref={ref}
      className="uf-menu"
      role="menu"
      aria-label={ariaLabel}
      style={{ left, top, width: WIDTH }}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!ref.current?.contains(event.relatedTarget as Node)) onClose();
      }}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          className={`uf-menu__item${item.danger ? ' uf-menu__item--danger' : ''}`}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          {item.icon ? <Icon name={item.icon} size="sm" /> : null}
          <span>{item.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
