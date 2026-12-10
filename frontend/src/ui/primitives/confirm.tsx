/**
 * Promise 化确认弹窗：替代 window.confirm，统一样式与可访问性。
 * 用法：const confirm = useConfirm(); if (await confirm({ message })) { ... }
 * 说明：Dialog 已内建焦点陷阱与 Esc 关闭，这里只负责状态与结算。
 */

import { create } from 'zustand';
import type { ReactNode } from 'react';
import { Dialog } from './Dialog';
import { Button } from './controls';
import { t } from '@/core/i18n/messages';

export interface ConfirmOptions {
  title?: string;
  message: ReactNode;
  confirmText?: string;
  cancelText?: string;
  /** 危险动作：确认按钮用红色实底，提醒不可逆。 */
  danger?: boolean;
}

interface ConfirmState {
  options: ConfirmOptions | null;
  resolve: ((value: boolean) => void) | null;
  open: (options: ConfirmOptions) => Promise<boolean>;
  settle: (value: boolean) => void;
}

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  options: null,
  resolve: null,
  open(options) {
    // 已有待处理确认时先按取消结算，避免 Promise 悬挂。
    get().resolve?.(false);
    return new Promise<boolean>((resolve) => {
      set({ options, resolve });
    });
  },
  settle(value) {
    const { resolve } = get();
    set({ options: null, resolve: null });
    resolve?.(value);
  },
}));

/** 取确认函数（引用稳定，可直接放进依赖数组）。 */
export function useConfirm(): (options: ConfirmOptions) => Promise<boolean> {
  return useConfirmStore((s) => s.open);
}

/** 全局挂载一次（main.tsx）。 */
export function ConfirmHost() {
  const options = useConfirmStore((s) => s.options);
  const settle = useConfirmStore((s) => s.settle);
  if (!options) return null;
  return (
    <Dialog
      open
      title={options.title ?? t('common.confirmTitle')}
      onClose={() => settle(false)}
      actions={
        <>
          <Button onClick={() => settle(false)}>{options.cancelText ?? t('common.cancel')}</Button>
          <Button
            variant={options.danger ? 'danger' : 'primary'}
            onClick={() => settle(true)}
          >
            {options.confirmText ?? t('common.confirm')}
          </Button>
        </>
      }
    >
      <div className="uf-muted break-anywhere">{options.message}</div>
    </Dialog>
  );
}
