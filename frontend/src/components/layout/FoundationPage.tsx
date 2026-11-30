import { Layers3 } from 'lucide-react';
import type { ReactNode } from 'react';

interface Props { label: string; title: string; description: string; children?: ReactNode }

export function FoundationPage({ label, title, description, children }: Props) {
  return (
    <section aria-labelledby="page-title">
      <header className="page-heading">
        <p className="eyebrow">{label}</p>
        <h1 id="page-title">{title}</h1>
        <p>{description}</p>
      </header>
      {children ?? <div className="panel empty-panel">
        <span className="empty-icon"><Layers3 size={22} aria-hidden="true" /></span>
        <h2>页面入口已就绪</h2>
        <p>当前为工程骨架，业务功能将在后续工作包接入。</p>
      </div>}
    </section>
  );
}
