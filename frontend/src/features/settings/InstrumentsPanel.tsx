import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { InfoTip } from '../../components/ui/InfoTip';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { APIRequestError, api } from '../../contracts/api';
import type { AssetClass, Instrument, InstrumentInput } from '../../contracts/types';
import { normalizeDecimal, round, sign } from '../stocks/lib/decimal';
import { errorText } from '../stocks/lib/format';
import { useLoader } from '../stocks/lib/hooks';
import { Empty, Modal, Notice, Segmented, Skeleton, TableRegion } from '../stocks/ui';

const classLabels: Record<AssetClass, string> = { FUTURES: '期货', STOCK: '美股', ETF: 'ETF' };
type ClassFilter = AssetClass | 'ALL';

export function InstrumentsPanel() {
  const list = useLoader('instruments', (signal) => api.listInstruments(signal));
  const [filter, setFilter] = useState<ClassFilter>('ALL');
  const [editing, setEditing] = useState<Instrument | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Instrument | null>(null);
  const [flash, setFlash] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  // Optimistic switch state until the reloaded list arrives.
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  useEffect(() => setOverrides({}), [list.data]);

  const rows = useMemo(() => {
    const items = list.data ?? [];
    const order: Record<AssetClass, number> = { FUTURES: 0, ETF: 1, STOCK: 2 };
    return items.filter((i) => filter === 'ALL' || i.asset_class === filter)
      .sort((a, b) => order[a.asset_class] - order[b.asset_class] || a.root_symbol.localeCompare(b.root_symbol) || a.symbol.localeCompare(b.symbol));
  }, [list.data, filter]);

  async function setActive(item: Instrument, active: boolean) {
    setToggling(item.symbol);
    setFlash(null);
    setOverrides((o) => ({ ...o, [item.symbol]: active }));
    try {
      await api.updateInstrument(item.symbol, { ...strip(item), is_active: active });
      setFlash({ tone: 'ok', text: `${item.symbol} 已${active ? '启用' : '停用'}` });
      list.reload();
    } catch (e) {
      setOverrides((o) => { const { [item.symbol]: _dropped, ...rest } = o; return rest; });
      setFlash({ tone: 'error', text: errorText(e) });
    } finally {
      setToggling(null);
    }
  }

  return (
    <article className="pf-card">
      <div className="pf-card-head">
        <div><h2 className="st-heading">品种规格中心（单真源）<InfoTip content="盈亏核算全部查此表；交易入库时快照乘数，修改规格不影响历史账单。" label="品种规格中心（单真源）说明" /></h2></div>
        <div className="pf-actions">
          <Segmented label="按类别筛选" value={filter} onChange={setFilter}
            options={[{ value: 'ALL', label: '全部' }, { value: 'FUTURES', label: '期货' }, { value: 'STOCK', label: '美股' }, { value: 'ETF', label: 'ETF' }]} />
          <button type="button" className="pf-btn pf-btn--primary" onClick={() => setEditing('new')}><Plus size={14} aria-hidden="true" />新增品种</button>
        </div>
      </div>
      {flash && <Notice tone={flash.tone}>{flash.text}</Notice>}
      {list.error && <Notice tone="error" title="品种表加载失败" action={<button type="button" className="pf-btn pf-btn--sm" onClick={list.reload}>重试</button>}>{list.error}</Notice>}
      {!list.data && !list.error && <Skeleton />}
      {list.data && rows.length === 0 && <Empty title="该类别下暂无品种" />}
      {rows.length > 0 && <TableRegion label="品种规格表">
        <table className="pf-table">
          <thead><tr>
            <th scope="col">代码</th><th scope="col">名称</th><th scope="col">类别</th><th scope="col">根代码</th>
            <th scope="col" className="num">合约乘数</th><th scope="col" className="num">Tick Size</th><th scope="col" className="num">默认单边手续费</th>
            <th scope="col">币种</th><th scope="col">启用</th><th scope="col"><span className="pf-muted">操作</span></th>
          </tr></thead>
          <tbody>{rows.map((i) => (
            <tr key={i.symbol} style={i.is_active ? undefined : { opacity: .62 }}>
              <th scope="row">{i.symbol}</th>
              <td>{i.name}</td>
              <td><span className={`pf-badge${i.asset_class === 'FUTURES' ? ' pf-badge--accent' : ''}`}>{classLabels[i.asset_class]}</span></td>
              <td>{i.root_symbol}</td>
              <td className="num">{i.multiplier}</td>
              <td className="num">{i.tick_size}</td>
              <td className="num">${round(i.default_fee_per_unit, 2)}</td>
              <td>{i.currency}</td>
              <td><input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} aria-label={`启用 ${i.symbol}`}
                checked={overrides[i.symbol] ?? i.is_active} disabled={toggling === i.symbol} onChange={(e) => void setActive(i, e.target.checked)} /></td>
              <td><span className="pf-inline">
                <button type="button" className="pf-icon-btn" aria-label={`编辑 ${i.symbol}`} onClick={() => setEditing(i)}><Pencil size={14} aria-hidden="true" /></button>
                <button type="button" className="pf-icon-btn" aria-label={`删除 ${i.symbol}`} onClick={() => setDeleting(i)}><Trash2 size={14} aria-hidden="true" /></button>
              </span></td>
            </tr>
          ))}</tbody>
          <caption>美股与 ETF 乘数固定为 1；录入新股票代码时会自动登记，可在此补全名称与费用。</caption>
        </table>
      </TableRegion>}
      <InstrumentDialog key={editing === null ? 'closed' : editing === 'new' ? 'new' : editing.symbol} target={editing}
        onClose={() => setEditing(null)} onSaved={(saved, created) => { setEditing(null); setFlash({ tone: 'ok', text: `${saved.symbol} 已${created ? '新增' : '保存'}` }); list.reload(); }} />
      <DeleteDialog item={deleting} onClose={() => setDeleting(null)}
        onDeleted={(symbol) => { setDeleting(null); setFlash({ tone: 'ok', text: `${symbol} 已删除` }); list.reload(); }}
        onDeactivated={(symbol) => { setDeleting(null); setFlash({ tone: 'warn', text: `${symbol} 被历史账单引用，已改为停用以保护历史数据` }); list.reload(); }} />
    </article>
  );
}

function strip(i: Instrument): InstrumentInput {
  return { symbol: i.symbol, name: i.name, asset_class: i.asset_class, root_symbol: i.root_symbol, multiplier: i.multiplier, tick_size: i.tick_size, default_fee_per_unit: i.default_fee_per_unit, currency: i.currency, is_active: i.is_active };
}

const blank: InstrumentInput = { symbol: '', name: '', asset_class: 'FUTURES', root_symbol: '', multiplier: '', tick_size: '', default_fee_per_unit: '0', currency: 'USD', is_active: true };

function InstrumentDialog({ target, onClose, onSaved }: { target: Instrument | 'new' | null; onClose: () => void; onSaved: (i: Instrument, created: boolean) => void }) {
  const existing = target !== null && target !== 'new' ? target : null;
  const [form, setForm] = useState<InstrumentInput>(existing ? strip(existing) : blank);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<InstrumentInput>) => setForm((f) => ({ ...f, ...patch }));
  const equity = form.asset_class !== 'FUTURES';

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const multiplier = normalizeDecimal(form.multiplier), tick = normalizeDecimal(form.tick_size), fee = normalizeDecimal(form.default_fee_per_unit || '0');
    if (!multiplier || sign(multiplier) <= 0) { setError('合约乘数必须是正数'); return; }
    if (!tick || sign(tick) <= 0) { setError('Tick Size 必须是正数'); return; }
    if (!fee || sign(fee) < 0) { setError('默认手续费不能为负'); return; }
    const input: InstrumentInput = {
      ...form, symbol: form.symbol.trim().toUpperCase(), root_symbol: (form.root_symbol.trim() || form.symbol.trim()).toUpperCase(),
      name: form.name.trim(), currency: form.currency.trim().toUpperCase(), multiplier, tick_size: tick, default_fee_per_unit: fee,
    };
    setSaving(true);
    try {
      const saved = existing ? await api.updateInstrument(existing.symbol, input) : await api.createInstrument(input);
      onSaved(saved, !existing);
    } catch (e) {
      setError(e instanceof APIRequestError && e.status === 409 ? `代码 ${input.symbol} 已存在，请直接编辑该品种。` : errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={target !== null} title={existing ? `编辑品种 · ${existing.symbol}` : '新增自定义品种'} subtitle="新规格仅作用于之后录入的交易" onClose={onClose}>
      <form className="pf-form" onSubmit={submit}>
        <div className="pf-form-grid">
          <label className="pf-field">代码
            <input required readOnly={existing !== null} value={form.symbol} spellCheck={false} placeholder="CL"
              onChange={(e) => set({ symbol: e.target.value.toUpperCase() })} />
            {existing && <small>代码不可修改</small>}
          </label>
          <label className="pf-field">名称
            <input required maxLength={256} value={form.name} placeholder="WTI 原油" onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="pf-field">类别
            <select value={form.asset_class} onChange={(e) => {
              const asset = e.target.value as AssetClass;
              set(asset === 'FUTURES' ? { asset_class: asset } : { asset_class: asset, multiplier: '1', tick_size: form.tick_size || '0.01' });
            }}>
              {(['FUTURES', 'STOCK', 'ETF'] as const).map((c) => <option key={c} value={c}>{classLabels[c]}（{c}）</option>)}
            </select>
          </label>
          <label className="pf-field">根代码
            <input value={form.root_symbol} spellCheck={false} placeholder={form.symbol || '留空同代码'} onChange={(e) => set({ root_symbol: e.target.value.toUpperCase() })} />
            <small>交割单 MESZ6 会剥离月份匹配到根代码 MES</small>
          </label>
          <label className="pf-field">合约乘数
            <input required inputMode="decimal" value={form.multiplier} placeholder={equity ? '1' : '1000'} onChange={(e) => set({ multiplier: e.target.value })} />
            <small>{equity ? '股票 / ETF 为 1' : '每 1 点价格变动对应的美元'}</small>
          </label>
          <label className="pf-field">Tick Size
            <input required inputMode="decimal" value={form.tick_size} placeholder="0.01" onChange={(e) => set({ tick_size: e.target.value })} />
          </label>
          <label className="pf-field">默认单边手续费（USD / 手或股）
            <input required inputMode="decimal" value={form.default_fee_per_unit} placeholder="2.50" onChange={(e) => set({ default_fee_per_unit: e.target.value })} />
          </label>
          <label className="pf-field">币种
            <input required maxLength={3} value={form.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
          </label>
        </div>
        <label className="pf-check">
          <input type="checkbox" className="st-switch" {...({ switch: '' } as Record<string, string>)} checked={form.is_active} onChange={(e) => set({ is_active: e.target.checked })} />
          启用（停用后不出现在录入选择中，历史账单保留）
        </label>
        {error && <Notice tone="error" title="无法保存">{error}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={onClose}>取消</button>
          <button type="submit" className="pf-btn pf-btn--primary" disabled={saving}>{saving ? '保存中…' : '保存品种'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteDialog({ item, onClose, onDeleted, onDeactivated }: {
  item: Instrument | null; onClose: () => void; onDeleted: (symbol: string) => void; onDeactivated: (symbol: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  function close() { setConflict(false); setError(null); onClose(); }

  async function remove() {
    if (!item) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteInstrument(item.symbol);
      setConflict(false);
      onDeleted(item.symbol);
    } catch (e) {
      if (e instanceof APIRequestError && e.status === 409) setConflict(true);
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function deactivate() {
    if (!item) return;
    setBusy(true);
    setError(null);
    try {
      await api.updateInstrument(item.symbol, { ...strip(item), is_active: false });
      setConflict(false);
      onDeactivated(item.symbol);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={item !== null} title={conflict ? `${item?.symbol ?? ''} 已被历史账单引用` : `删除品种 ${item?.symbol ?? ''}？`} onClose={close}>
      {item && <>
        {conflict
          ? <Notice tone="warn" title="不能删除">已有交易、股票流水或行情引用该品种，删除会破坏历史账单。建议改为「停用」：历史数据完整保留，新录入时不再出现。</Notice>
          : <p className="pf-muted">仅未被任何交易或流水引用的品种可以删除。</p>}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="pf-dialog-foot">
          <button type="button" className="pf-btn pf-btn--ghost" onClick={close}>取消</button>
          {conflict
            ? <button type="button" className="pf-btn pf-btn--primary" disabled={busy || !item.is_active} onClick={() => void deactivate()}>{item.is_active ? (busy ? '处理中…' : '改为停用') : '已是停用状态'}</button>
            : <button type="button" className="pf-btn pf-btn--danger" disabled={busy} onClick={() => void remove()}>{busy ? '删除中…' : '确认删除'}</button>}
        </div>
      </>}
    </Modal>
  );
}
