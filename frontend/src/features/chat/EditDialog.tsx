/** 编辑消息弹窗：自管输入草稿，打开时以最新原文初始化；保存由调用方处理回滚。 */

import { useEffect, useState } from 'react';
import { Dialog } from '@/ui/primitives/Dialog';
import { Button, TextArea } from '@/ui/primitives/controls';
import { t } from '@/core/i18n/messages';

const MAX_TEXT = 2000;

export interface EditDialogProps {
  open: boolean;
  initialText: string;
  onClose: () => void;
  /** 保存新文本；调用方负责发送、成功更新与失败回滚。 */
  onSave: (text: string) => Promise<void> | void;
}

export function EditDialog({ open, initialText, onClose, onSave }: EditDialogProps) {
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setText(initialText);
  }, [open, initialText]);

  const submit = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      await onSave(body);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('msg.editTitle')}
      actions={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{t('common.save')}</Button>
        </>
      }
    >
      <TextArea
        value={text}
        maxLength={MAX_TEXT}
        rows={3}
        autoFocus
        aria-label={t('msg.contentAria')}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            void submit();
          }
        }}
      />
    </Dialog>
  );
}
