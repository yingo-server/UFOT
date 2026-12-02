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
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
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
      return (
        <div className="uf-page" role="alert">
          <div className="uf-empty" style={{ minHeight: '40vh' }}>
            <h2 style={{ margin: 0 }}>{t('error.boundaryTitle')}</h2>
            <p className="uf-faint" style={{ margin: 'var(--sp-2) 0' }}>{t('error.boundaryHint')}</p>
            <button type="button" className="uf-jump" onClick={this.retry}>
              {t('error.boundaryRetry')}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
