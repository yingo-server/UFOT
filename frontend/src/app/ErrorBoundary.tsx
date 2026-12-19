/**
 * 全局错误边界：任何渲染期异常不再白屏整棵组件树。
 * getDerivedStateFromError 捕获渲染错误，componentDidCatch 记录到 console（技术信息不进 UI）。
 */

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '@/core/i18n/messages';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  /** 懒加载 chunk 在发版后失效（旧标签页引用已删除的 chunk） */
  chunkError: boolean;
}

/** 发版后旧 SPA 标签页切到未加载路由时，动态 import 会失败——这不是业务 bug，刷新即可。 */
function isChunkLoadError(error: Error): boolean {
  return /dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i.test(
    error.message,
  );
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, chunkError: false };

  static getDerivedStateFromError(error: Error): State {
    return { error, chunkError: isChunkLoadError(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 技术细节只进 console / debug 通道，不展示给用户。
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  private retry = () => {
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      const chunk = this.state.chunkError;
      return (
        <div className="uf-page" role="alert">
          <div className="uf-empty" style={{ minHeight: '40vh' }}>
            <h2 style={{ margin: 0 }}>{t(chunk ? 'error.chunkTitle' : 'error.boundaryTitle')}</h2>
            <p className="uf-faint" style={{ margin: 'var(--sp-2) 0' }}>
              {t(chunk ? 'error.chunkHint' : 'error.boundaryHint')}
            </p>
            <button
              type="button"
              className="uf-jump"
              onClick={() => {
                if (chunk) window.location.reload();
                else this.retry();
              }}
            >
              {t(chunk ? 'error.reload' : 'error.boundaryRetry')}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
