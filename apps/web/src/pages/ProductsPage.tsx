import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Paginated, ProductDto } from '@mbr/shared';
import { api } from '../api/client';
import { useCategories } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import { Icon } from '../components/Icon';
import { Badge, Button, Card, Empty, ErrorNote, Field, Loading, Modal, PageHeader, Select, StatusDot, TextInput } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';

export function ProductsPage() {
  const { t, name, number } = useI18n();
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ['products', search],
    queryFn: () => api.get<Paginated<ProductDto>>(`/products?pageSize=100${search ? `&search=${encodeURIComponent(search)}` : ''}`),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader
        title={t('products.title')}
        subtitle={t('products.subtitle')}
        actions={
          can('catalog.manage') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} /> {t('products.new')}
            </Button>
          )
        }
      />
      <div className="toolbar">
        <div className="search">
          <Icon name="search" size={16} />
          <input className="input" placeholder={t('common.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      <Card padded={false}>
        {isLoading ? (
          <Loading />
        ) : !data?.items.length ? (
          <Empty />
        ) : (
          <table className="table table-hover">
            <thead>
              <tr>
                <th>{t('products.style')}</th>
                <th>{t('common.nameAr')}</th>
                <th>{t('products.category')}</th>
                <th>{t('products.variants')}</th>
                <th>{t('products.maxDiscount')}</th>
                <th>{t('common.status')}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link to={`/products/${p.id}`} className="code code-link">
                      {p.code}
                    </Link>
                  </td>
                  <td>
                    <Link to={`/products/${p.id}`} className="cell-title">
                      {name(p)}
                    </Link>
                  </td>
                  <td>{p.category ? name(p.category) : '—'}</td>
                  <td>
                    <Badge tone="muted">{number(p.variantCount)}</Badge>
                  </td>
                  <td>{number(p.maxDiscountPct)}%</td>
                  <td>
                    <StatusDot active={p.isActive} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {creating && <NewProductModal onClose={() => setCreating(false)} />}
    </>
  );
}

function NewProductModal({ onClose }: { onClose: () => void }) {
  const { t, name } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const categories = useCategories();
  const [form, setForm] = useState({ code: '', nameEn: '', nameAr: '', categoryId: '', maxDiscountPct: '10' });
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const create = useMutation({
    mutationFn: () =>
      api.post<ProductDto>('/products', {
        code: form.code,
        nameEn: form.nameEn,
        nameAr: form.nameAr,
        categoryId: form.categoryId || null,
        maxDiscountPct: Number(form.maxDiscountPct || 0),
      }),
    onSuccess: async (p) => {
      await qc.invalidateQueries({ queryKey: ['products'] });
      navigate(`/products/${p.id}`);
    },
  });
  return (
    <Modal
      title={t('products.new')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={create.isPending} onClick={() => create.mutate()}>
            {t('common.create')}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={t('products.style')}>
          {(id) => <TextInput id={id} value={form.code} onChange={(e) => set('code', e.target.value.toUpperCase())} dir="ltr" />}
        </Field>
        <Field label={t('products.category')}>
          {(id) => (
            <Select id={id} value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
              <option value="">{t('products.none')}</option>
              {categories.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {name({ nameEn: c.nameEn ?? '', nameAr: c.nameAr ?? '' })}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('common.nameAr')}>
          {(id) => <TextInput id={id} value={form.nameAr} onChange={(e) => set('nameAr', e.target.value)} dir="rtl" />}
        </Field>
        <Field label={t('common.nameEn')}>
          {(id) => <TextInput id={id} value={form.nameEn} onChange={(e) => set('nameEn', e.target.value)} dir="ltr" />}
        </Field>
        <Field label={`${t('products.maxDiscount')} %`}>
          {(id) => (
            <TextInput id={id} type="number" min={0} max={100} value={form.maxDiscountPct} onChange={(e) => set('maxDiscountPct', e.target.value)} />
          )}
        </Field>
      </div>
      <ErrorNote error={create.error} />
    </Modal>
  );
}
