import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ApprovalRequestDto, LocRef, StockRowDto, VariantRef } from '@mbr/shared';
import { api } from '../../api/client';
import { useLocations } from '../../api/hooks';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Button, Select, TextInput } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { useI18n } from '../../i18n/I18nProvider';
import type { MessageKey } from '../../i18n/messages';

export const STOCK_PERMS = [
  'inventory.view',
  'transfers.request',
  'transfers.approve',
  'transfers.dispatch',
  'purchases.manage',
  'stock_counts.run',
  'stock_counts.approve',
];

/** Locations where the viewer holds any of `perms` (all stock permissions by default). */
export function useScopedLocations(perms: string[] = STOCK_PERMS) {
  const { can } = useAuth();
  const { data } = useLocations();
  return (data?.items ?? []).filter((l) => l.isActive && perms.some((p) => can(p, l.id)));
}

export function LocationSelect({
  value,
  onChange,
  perms,
  allLabel,
  exclude,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  perms?: string[];
  allLabel?: string | null;
  exclude?: string;
  label?: string;
}) {
  const { t, name } = useI18n();
  const locs = useScopedLocations(perms);
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label ?? t('inv.location')} style={{ maxInlineSize: 300 }}>
      {allLabel !== null && <option value="">{allLabel ?? t('inv.allLocations')}</option>}
      {locs
        .filter((l) => l.id !== exclude)
        .map((l) => (
          <option key={l.id} value={l.id}>
            {l.code} · {name(l)}
          </option>
        ))}
    </Select>
  );
}

/** Any active location (transfer destinations need not be in the viewer's scope). */
export function AnyLocationSelect({
  value,
  onChange,
  exclude,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  exclude?: string;
  label: string;
}) {
  const { t, name } = useI18n();
  const { data } = useLocations();
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">{t('inv.pickLocation')}</option>
      {(data?.items ?? [])
        .filter((l) => l.isActive && l.id !== exclude)
        .map((l) => (
          <option key={l.id} value={l.id}>
            {l.code} · {name(l)}
          </option>
        ))}
    </Select>
  );
}

const TONES: Record<string, 'neutral' | 'accent' | 'success' | 'warning' | 'muted'> = {
  draft: 'muted',
  pending_approval: 'warning',
  pending: 'warning',
  counting: 'accent',
  returned: 'warning',
  rejected: 'muted',
  approved: 'accent',
  ordered: 'accent',
  held: 'accent',
  in_transit: 'accent',
  partially_received: 'warning',
  received: 'success',
  arrived: 'success',
  expired: 'muted',
  cancelled: 'muted',
};

export function StatusBadge({ status }: { status: string }) {
  const { t } = useI18n();
  return <Badge tone={TONES[status] ?? 'neutral'}>{t(`inv.status.${status}` as MessageKey)}</Badge>;
}

export function LocCell({ loc }: { loc: LocRef }) {
  const { name } = useI18n();
  return (
    <span className="nowrap">
      <strong>{loc.code}</strong> <span className="muted">{name(loc)}</span>
    </span>
  );
}

export function ItemCell({ v, sub }: { v: VariantRef; sub?: ReactNode }) {
  const { locale } = useI18n();
  return (
    <div className="item-cell">
      {v.colourHex && <span className="swatch swatch-sm" style={{ background: v.colourHex }} />}
      <div>
        <div className="strong">
          {locale === 'ar' ? v.nameAr : v.nameEn} · {v.size} · {locale === 'ar' ? v.colourAr : v.colourEn}
        </div>
        <div className="muted small code">
          {v.sku}
          {sub}
        </div>
      </div>
    </div>
  );
}

/** Signed quantity that keeps its sign on the left in RTL ("−3", "+1"). */
export function Signed({ n, zero = '0' }: { n: number | null; zero?: string }) {
  if (n === null) return <>—</>;
  return <bdi dir="ltr">{n > 0 ? `+${n}` : n < 0 ? `−${-n}` : zero}</bdi>;
}

export function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="pager">
      <Button className="btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        ‹
      </Button>
      <span className="muted">
        {page} / {pages}
      </span>
      <Button className="btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        ›
      </Button>
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  tabs,
}: {
  value: T;
  onChange: (v: T) => void;
  tabs: { id: T; label: string; count?: number }[];
}) {
  return (
    <div className="tabs">
      {tabs.map((tb) => (
        <button key={tb.id} type="button" className={`tab ${value === tb.id ? 'active' : ''}`} onClick={() => onChange(tb.id)}>
          {tb.label}
          {tb.count !== undefined && <span className="tab-count">{tb.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: 'danger' | 'warning' | 'success' }) {
  return (
    <div className="stat card">
      <span className="stat-label">{label}</span>
      <span className={`stat-value ${tone ? `text-${tone}` : ''}`}>{value}</span>
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="search">
      <Icon name="search" size={16} />
      <TextInput value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
    </div>
  );
}

export interface DraftLine {
  variant: VariantRef;
  qty: number;
  unitCost?: string;
  available?: number;
}

/**
 * Line editor for documents. With `locationId` it searches stock at that
 * location (transfers: shows what is available); otherwise the catalogue.
 */
export function LineEditor({
  lines,
  onChange,
  locationId,
  withCost,
}: {
  lines: DraftLine[];
  onChange: (l: DraftLine[]) => void;
  locationId?: string;
  withCost?: boolean;
}) {
  const { t, number } = useI18n();
  const [search, setSearch] = useState('');
  const term = search.trim();
  const found = useQuery({
    queryKey: ['line-search', locationId ?? 'catalog', term],
    enabled: term.length >= 2,
    queryFn: async (): Promise<{ variant: VariantRef; available?: number }[]> => {
      if (locationId) {
        const res = await api.get<{ items: StockRowDto[] }>(`/stock?locationId=${locationId}&pageSize=15&search=${encodeURIComponent(term)}`);
        return res.items.map((r) => ({ variant: r.variant, available: r.available }));
      }
      return (await api.get<VariantRef[]>(`/variants/lookup?search=${encodeURIComponent(term)}`)).map((v) => ({ variant: v }));
    },
  });
  const add = (r: { variant: VariantRef; available?: number }) => {
    if (!lines.some((l) => l.variant.id === r.variant.id))
      onChange([...lines, { variant: r.variant, qty: 1, available: r.available, unitCost: withCost ? '' : undefined }]);
    setSearch('');
  };
  const set = (i: number, patch: Partial<DraftLine>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <div className="line-editor">
      <div className="line-search">
        <SearchBox value={search} onChange={setSearch} placeholder={t('inv.searchItems')} />
        {term.length >= 2 && (found.data?.length ?? 0) > 0 && (
          <div className="line-results card">
            {found.data!.map((r) => (
              <button key={r.variant.id} type="button" className="line-result" onClick={() => add(r)}>
                <ItemCell v={r.variant} />
                {r.available !== undefined && <span className="muted small nowrap">{t('inv.transfers.available', { n: number(r.available) })}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      {lines.length > 0 && (
        <table className="table table-compact">
          <thead>
            <tr>
              <th>{t('inv.item')}</th>
              {locationId && <th className="num">{t('inv.available')}</th>}
              <th className="num">{t('inv.qty')}</th>
              {withCost && <th className="num">{t('inv.pur.unitCost')}</th>}
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.variant.id}>
                <td>
                  <ItemCell v={l.variant} />
                </td>
                {locationId && <td className="num">{l.available ?? '—'}</td>}
                <td className="num">
                  <TextInput
                    type="number"
                    min={1}
                    value={l.qty}
                    onChange={(e) => set(i, { qty: Math.max(0, Number(e.target.value)) })}
                    className="input input-qty"
                  />
                </td>
                {withCost && (
                  <td className="num">
                    <TextInput
                      inputMode="decimal"
                      value={l.unitCost ?? ''}
                      onChange={(e) => set(i, { unitCost: e.target.value })}
                      className="input input-qty"
                    />
                  </td>
                )}
                <td className="cell-actions">
                  <button type="button" className="icon-btn" onClick={() => onChange(lines.filter((_, j) => j !== i))} aria-label={t('inv.remove')}>
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Stage chain plus action history of one or more approval rounds. */
export function ApprovalTimeline({ requests }: { requests: ApprovalRequestDto[] }) {
  const { t, name, dateTime } = useI18n();
  if (!requests.length) return null;
  return (
    <div className="approval-timeline">
      {requests.map((r) => (
        <div key={r.id} className="approval-round">
          {r.stages.length > 0 && (
            <ol className="stage-chain">
              {r.stages.map((s) => (
                <li
                  key={s.stageNo}
                  className={`stage stage-${r.status === 'pending' ? s.state : r.status === 'approved' ? 'done' : s.state === 'current' ? 'stopped' : s.state}`}
                >
                  <span className="stage-no">{s.stageNo}</span>
                  <div>
                    <strong>{name(s)}</strong>
                    <div className="muted small">
                      {s.location && t('inv.approval.at', { location: s.location.code })}
                      {s.role && ` · ${t('inv.approval.role', { role: s.role.name })}`}
                    </div>
                  </div>
                  {r.status === 'pending' && s.state === 'current' && <Badge tone="warning">{t('inv.approval.current')}</Badge>}
                </li>
              ))}
            </ol>
          )}
          <ul className="history">
            {r.actions.map((a, i) => (
              <li key={i}>
                <span className="muted small nowrap">{dateTime(a.createdAt)}</span>
                <span>
                  <strong>{a.actor?.fullName ?? '—'}</strong> {t(`inv.approval.action.${a.action}` as MessageKey)}
                  {a.stageNo ? ` · ${t('inv.approval.stage', { n: a.stageNo })}` : ''}
                  {a.comment && <span className="muted"> — “{a.comment}”</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
