/** 图片灯箱：全屏查看，点击遮罩 / 关闭按钮 / Esc 退出，退出后归还焦点。
 *  增强：点击图片切换 1x / 2x 放大（transform origin 跟随点击点），放大后可拖动平移。 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/core/i18n/messages';
import { Icon } from '@/ui/primitives/Icon';

export function ImageLightbox({ url, alt, onClose }: { url: string; alt: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [origin, setOrigin] = useState('50% 50%');
  // 放大后的拖动偏移（按百分比，避免依赖图片实际像素尺寸）。
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null);
  const draggedRef = useRef(false);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = 'hidden';
    closeRef.current?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      root.style.overflow = previousOverflow;
      previous?.focus?.();
    };
  }, [onClose]);

  // 状态重置：缩放切换时清偏移；关闭后由父组件卸载，无需额外清理。
  useEffect(() => {
    if (!zoomed) setOffset({ x: 0, y: 0 });
  }, [zoomed]);

  const toggleZoom = (event: React.MouseEvent) => {
    if (draggedRef.current) {
      draggedRef.current = false;
      return;
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * 100;
    const y = ((event.clientY - rect.top) / rect.height) * 100;
    setOrigin(`${Math.round(x)}% ${Math.round(y)}%`);
    setZoomed((v) => !v);
  };

  const onPointerDown = (event: React.PointerEvent) => {
    if (!zoomed) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    draggedRef.current = false;
    dragRef.current = { startX: event.clientX, startY: event.clientY, baseX: offset.x, baseY: offset.y };
  };
  const onPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (Math.abs(event.clientX - drag.startX) > 6 || Math.abs(event.clientY - drag.startY) > 6) {
      draggedRef.current = true;
    }
    setOffset({
      x: drag.baseX + ((event.clientX - drag.startX) / rect.width) * 100,
      y: drag.baseY + ((event.clientY - drag.startY) / rect.height) * 100,
    });
  };
  const onPointerUp = () => {
    dragRef.current = null;
  };

  return createPortal(
    <div
      className="uf-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <button
        ref={closeRef}
        type="button"
        className="uf-lightbox__close uf-iconbtn"
        aria-label={t('msg.closeImage')}
        onClick={onClose}
      >
        <Icon name="close" />
      </button>
      <img
        className={`uf-lightbox__image${zoomed ? ' uf-lightbox__image--zoomed' : ''}`}
        src={url}
        alt={alt}
        style={{
          transformOrigin: origin,
          transform: `translate(${offset.x}%, ${offset.y}%) scale(${zoomed ? 2 : 1})`,
          transition: 'transform 150ms ease',
        }}
        onClick={toggleZoom}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        draggable={false}
      />
    </div>,
    document.body,
  );
}
