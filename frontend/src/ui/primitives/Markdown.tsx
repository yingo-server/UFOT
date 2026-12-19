/**
 * Markdown 渲染（消息正文 / 代码块）：
 * react-markdown + remark-gfm + rehype-highlight + rehype-sanitize（XSS 消毒先于高亮）。
 * 代码块：头部栏（语言标签 + 复制按钮）+ 主题化体块（token 见 tokens.css --code-*）。
 * 复制在消息任意时刻可用（不等任何"生成完成"——UFOT 消息整条到达）。
 */

import { memo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import rehypeSanitize from 'rehype-sanitize';
import { copyText } from '@/features/chat/clipboard';
import { t } from '@/core/i18n/messages';

function CodeBlock({ children }: { children?: ReactNode }) {
  const bodyRef = useRef<HTMLPreElement | null>(null);
  const [copied, setCopied] = useState(false);

  // react-markdown 渲染 <pre> 的子元素是 <code className="language-x hljs">；
  // 从子元素 props 取语言标签（拿不到就显示 code）。
  const first = Array.isArray(children) ? children[0] : children;
  const cls =
    (first as { props?: { className?: string } } | null | undefined)?.props?.className ?? '';
  const lang = /language-([\w+#.-]+)/.exec(cls)?.[1] ?? '';

  const copy = async () => {
    const raw = bodyRef.current?.innerText ?? '';
    const ok = await copyText(raw.replace(/\n$/, ''));
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="uf-code">
      <div className="uf-code__head">
        <span className="uf-code__lang">{lang || 'code'}</span>
        <button
          type="button"
          className="uf-code__copy"
          aria-label={t('msg.copyCode')}
          title={t('msg.copyCode')}
          onClick={() => void copy()}
        >
          {copied ? t('msg.copied') : t('msg.copyCode')}
        </button>
      </div>
      <pre className="uf-code__body" ref={bodyRef}>
        {children}
      </pre>
    </div>
  );
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="uf-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize, [rehypeHighlight, { detect: false, ignoreMissing: true }]]}
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ node: _node, ...props }) => (
            <a {...props} target="_blank" rel="noopener noreferrer nofollow" />
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
