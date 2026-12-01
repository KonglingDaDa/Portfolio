import { useId } from 'react';
import { ENTRY_ORDER_OPTIONS, OPEN_TYPE_OPTIONS, REF_ALIGNED_OPTIONS, SIGNAL_BAR_OPTIONS } from './labels';
import type { Option } from './labels';
import './trade.css';

export interface ReviewMeta { signal_bar_quality: string; entry_order_type: string; open_type: string; ref_aligned: number }

function Select({ label, value, options, onChange }: { label: string; value: string; options: readonly Option[]; onChange: (value: string) => void }) {
  const id = useId();
  const known = options.some((option) => option.value === value);
  return <label className="tx-field" htmlFor={id}>
    <span>{label}</span>
    <select id={id} className="tx-select" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">未填写</option>
      {value && !known && <option value={value}>{value}</option>}
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>;
}

/** 信号 K 质量 / 入场方式 / 开盘判断 / 与外部参考一致 — the four v3 review attributes. */
export function ReviewMetaFields({ value, onChange }: { value: ReviewMeta; onChange: (next: ReviewMeta) => void }) {
  const id = useId();
  return <div className="tx-meta-fields">
    <Select label="信号 K 质量" value={value.signal_bar_quality} options={SIGNAL_BAR_OPTIONS} onChange={(signal_bar_quality) => onChange({ ...value, signal_bar_quality })} />
    <Select label="入场方式" value={value.entry_order_type} options={ENTRY_ORDER_OPTIONS} onChange={(entry_order_type) => onChange({ ...value, entry_order_type })} />
    <Select label="开盘判断" value={value.open_type} options={OPEN_TYPE_OPTIONS} onChange={(open_type) => onChange({ ...value, open_type })} />
    <label className="tx-field" htmlFor={id}>
      <span>外部参考</span>
      <select id={id} className="tx-select" value={String(value.ref_aligned)} onChange={(event) => onChange({ ...value, ref_aligned: Number(event.target.value) })}>
        {REF_ALIGNED_OPTIONS.map((option) => <option key={option.value} value={String(option.value)}>{option.label}</option>)}
      </select>
    </label>
  </div>;
}
