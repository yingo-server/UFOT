/** 图片灯箱：全屏查看，点击遮罩 / 关闭按钮 / Esc 退出，退出后归还焦点。 */

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/core/i18n/messages';
import { Icon } from '@/ui/primitives/Icon';

export function ImageLightbox({ url, alt, onClose }: { url: string; alt: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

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
      <img className="uf-lightbox__image" src={url} alt={alt} />
    </div>,
    document.body,
  );
}
