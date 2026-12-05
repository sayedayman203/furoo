import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CURRENCIES, CURRENCY_CODES, type LocationDto } from '@mbr/shared';
import { api } from '../api/client';
import { useLocations } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import { Icon } from '../components/Icon';
import { Badge, Button, Card, Empty, ErrorNote, Field, Loading, Modal, PageHeader, Select, StatusDot, TextInput } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';

type Draft = {
  id?: string;
  type: 'branch' | 'warehouse';
  code: string;
  nameEn: string;
  nameAr: string;
  city: string;
  currency: string;
  isActive: boolean;
};

const blank: Draft = { type: 'branch', code: '', nameEn: '', nameAr: '', city: '', currency: 'EGP', isActive: true };

export function LocationsPage() {
  const { t, name } = useI18n();
  const { can } = useAuth();
  const { data, isLoading } = useLocations();
  const [filter, setFilter] = useState<'all' | 'branch' | 'warehouse'>('all');
  const [draft, setDraft] = useState<Draft | null>(null);

  const items = (data?.items ?? []).filter((l) => filter === 'all' || l.type === filter);
  const count = (type: string) => (data?.items ?? []).filter((l) => l.type === type).length;

  return (
    <>
      <PageHeader
        title={t('locations.title')}
        subtitle={t('locations.subtitle')}
        actions={
          can('locations.create') && (
            <Button variant="primary" onClick={() => setDraft(blank)}>
              <Icon name="plus" size={16} /> {t('locations.new')}
            </Button>
          )
        }
      />
      <div className="tabs">
        {(['all', 'branch', 'warehouse'] as const).map((f) => (
          <button key={f} type="button" className={`tab ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>
            {f === 'all' ? t('common.all') : f === 'branch' ? t('locations.branches') : t('locations.warehouses')}
            <span className="tab-count">{f === 'all' ? (data?.items.length ?? 0) : count(f)}</span>
          </button>
        ))}
      </div>
      <Card padded={false}>
        {isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <Empty />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('common.code')}</th>
                <th>{t('common.nameAr')}</th>
                <th>{t('locations.type')}</th>
                <th>{t('common.city')}</th>
                <th>{t('locations.currency')}</th>
                <th>{t('common.status')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((l) => (
                <tr key={l.id}>
                  <td>
                    <code className="code">{l.code}</code>
                  </td>
                  <td>
                    <div className="cell-title">{name(l)}</div>
                  </td>
                  <td>
                    <Badge tone={l.type === 'branch' ? 'accent' : 'neutral'}>
                      {l.type === 'branch' ? t('locations.branch') : t('locations.warehouse')}
                    </Badge>
                  </td>
                  <td>{l.city ?? '—'}</td>
                  <td>{l.currency ? <Badge tone="muted">{l.currency}</Badge> : '—'}</td>
                  <td>
                    <StatusDot active={l.isActive} />
                  </td>
                  <td className="cell-actions">
                    {can('locations.update', l.id) && (
                      <Button variant="ghost" className="btn-sm" onClick={() => setDraft(toDraft(l))}>
                        {t('common.edit')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {draft && <LocationModal draft={draft} onClose={() => setDraft(null)} />}
    </>
  );
}

function toDraft(l: LocationDto): Draft {
  return {
    id: l.id,
    type: l.type,
    code: l.code,
    nameEn: l.nameEn,
    nameAr: l.nameAr,
    city: l.city ?? '',
    currency: l.currency ?? 'EGP',
    isActive: l.isActive,
  };
}

function LocationModal({ draft: initial, onClose }: { draft: Draft; onClose: () => void }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const [d, setD] = useState(initial);
  const editing = Boolean(d.id);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((prev) => ({ ...prev, [k]: v }));

  const save = useMutation({
    mutationFn: () => {
      const common = { code: d.code, nameEn: d.nameEn, nameAr: d.nameAr, ...(d.city ? { city: d.city } : {}) };
      if (editing) return api.patch(`/locations/${d.id}`, { ...common, isActive: d.isActive });
      return api.post('/locations', d.type === 'branch' ? { type: 'branch', currency: d.currency, ...common } : { type: 'warehouse', ...common });
    },
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: ['locations'] }), qc.invalidateQueries({ queryKey: ['subscription'] })]);
      onClose();
    },
  });

  return (
    <Modal
      title={editing ? t('locations.edit') : t('locations.new')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={save.isPending} onClick={() => save.mutate()}>
            {editing ? t('common.save') : t('common.create')}
          </Button>
        </>
      }
    >
      {!editing && (
        <div className="segmented">
          {(['branch', 'warehouse'] as const).map((type) => (
            <button key={type} type="button" className={d.type === type ? 'active' : ''} onClick={() => set('type', type)}>
              {type === 'branch' ? t('locations.branch') : t('locations.warehouse')}
            </button>
          ))}
        </div>
      )}
      <div className="form-grid">
        <Field label={t('common.code')}>
          {(id) => <TextInput id={id} value={d.code} onChange={(e) => set('code', e.target.value.toUpperCase())} dir="ltr" />}
        </Field>
        <Field label={t('common.city')}>{(id) => <TextInput id={id} value={d.city} onChange={(e) => set('city', e.target.value)} />}</Field>
        <Field label={t('common.nameAr')}>
          {(id) => <TextInput id={id} value={d.nameAr} onChange={(e) => set('nameAr', e.target.value)} dir="rtl" />}
        </Field>
        <Field label={t('common.nameEn')}>
          {(id) => <TextInput id={id} value={d.nameEn} onChange={(e) => set('nameEn', e.target.value)} dir="ltr" />}
        </Field>
        {d.type === 'branch' && (
          <Field label={t('locations.currency')} hint={t('locations.currencyLocked')}>
            {(id) => (
              <Select id={id} value={d.currency} disabled={editing} onChange={(e) => set('currency', e.target.value)}>
                {CURRENCY_CODES.map((c) => (
                  <option key={c} value={c}>
                    {c} · {locale === 'ar' ? CURRENCIES[c].nameAr : CURRENCIES[c].nameEn}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {editing && (
          <Field label={t('common.status')}>
            {(id) => (
              <Select id={id} value={d.isActive ? '1' : '0'} onChange={(e) => set('isActive', e.target.value === '1')}>
                <option value="1">{t('common.active')}</option>
                <option value="0">{t('common.inactive')}</option>
              </Select>
            )}
          </Field>
        )}
      </div>
      <ErrorNote error={save.error} />
    </Modal>
  );
}
