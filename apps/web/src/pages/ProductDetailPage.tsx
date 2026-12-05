import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProductDto, VariantDto } from '@mbr/shared';
import { api } from '../api/client';
import { useColours, usePriceLists, useSizes, type Attribute } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import { Icon } from '../components/Icon';
import { Badge, Button, Card, ErrorNote, Loading, Modal, PageHeader } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';

type Edits = Record<string, string>; // `${priceListId}:${variantId}` -> price

export function ProductDetailPage() {
  const { id = '' } = useParams();
  const { t, name, number } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const product = useQuery({ queryKey: ['product', id], queryFn: () => api.get<ProductDto>(`/products/${id}`) });
  const priceLists = usePriceLists();
  const sizes = useSizes();
  const [edits, setEdits] = useState<Edits>({});
  const [adding, setAdding] = useState(false);
  const canPrice = can('prices.manage');

  const sizeOrder = useMemo(() => new Map((sizes.data ?? []).map((s) => [s.id, s.sortOrder ?? 0])), [sizes.data]);
  const groups = useMemo(() => {
    const byColour = new Map<string, VariantDto[]>();
    for (const v of product.data?.variants ?? []) byColour.set(v.colour.id, [...(byColour.get(v.colour.id) ?? []), v]);
    for (const list of byColour.values()) list.sort((a, b) => (sizeOrder.get(a.size.id) ?? 0) - (sizeOrder.get(b.size.id) ?? 0));
    return [...byColour.values()];
  }, [product.data, sizeOrder]);

  const savePrices = useMutation({
    mutationFn: async () => {
      const byList = new Map<string, { variantId: string; price: string | null }[]>();
      for (const [key, value] of Object.entries(edits)) {
        const [listId, variantId] = key.split(':') as [string, string];
        byList.set(listId, [...(byList.get(listId) ?? []), { variantId, price: value.trim() === '' ? null : value.trim() }]);
      }
      for (const [listId, items] of byList) await api.put(`/price-lists/${listId}/prices`, { items });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['product', id] });
      setEdits({});
    },
  });

  if (product.isLoading || !product.data) return <Loading />;
  const p = product.data;
  const lists = priceLists.data ?? [];
  const pending = Object.keys(edits).length;
  const valueOf = (listId: string, v: VariantDto, currency: string) => edits[`${listId}:${v.id}`] ?? v.prices[currency] ?? '';

  return (
    <>
      <Link to="/products" className="back-link">
        <Icon name="chevron" size={16} /> {t('products.back')}
      </Link>
      <PageHeader
        title={name(p)}
        subtitle={`${p.code} · ${p.category ? name(p.category) : ''}`}
        actions={
          can('catalog.manage') && (
            <Button onClick={() => setAdding(true)}>
              <Icon name="plus" size={16} /> {t('products.addVariants')}
            </Button>
          )
        }
      />
      <div className="facts">
        <Card className="fact">
          <span className="muted small">{t('products.variants')}</span>
          <strong>{number(p.variants?.length ?? 0)}</strong>
        </Card>
        <Card className="fact">
          <span className="muted small">{t('products.maxDiscount')}</span>
          <strong>{number(p.maxDiscountPct)}%</strong>
        </Card>
        <Card className="fact">
          <span className="muted small">{t('products.returnable')}</span>
          <strong>{p.isReturnable ? '✓' : '—'}</strong>
        </Card>
        <Card className="fact">
          <span className="muted small">{t('products.exchangeable')}</span>
          <strong>{p.isExchangeable ? '✓' : '—'}</strong>
        </Card>
      </div>

      <Card padded={false}>
        <div className="card-head">
          <h3 className="card-title">
            {t('products.matrix')} &amp; {t('products.prices')}
          </h3>
          {pending > 0 && <Badge tone="warning">{t('products.unsaved', { n: pending })}</Badge>}
        </div>
        <div className="table-scroll">
          <table className="table matrix">
            <thead>
              <tr>
                <th>{t('products.colours')}</th>
                <th>{t('products.sizes')}</th>
                <th>{t('products.sku')}</th>
                <th>{t('products.barcode')}</th>
                {lists.map((l) => (
                  <th key={l.id} className="num">
                    {t('products.priceIn', { c: l.currency })}
                    {canPrice && (
                      <button
                        type="button"
                        className="link small block"
                        onClick={() => {
                          const value = window.prompt(`${t('products.setAll')} · ${l.currency}`);
                          if (value === null) return;
                          setEdits((e) => ({ ...e, ...Object.fromEntries((p.variants ?? []).map((v) => [`${l.id}:${v.id}`, value])) }));
                        }}
                      >
                        {t('products.setAll')}
                      </button>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((variants) =>
                variants.map((v, i) => (
                  <tr key={v.id} className={i === 0 ? 'group-start' : ''}>
                    {i === 0 && (
                      <td rowSpan={variants.length} className="colour-cell">
                        <span className="swatch" style={{ background: v.colour.hex ?? '#ccc' }} />
                        {name(v.colour)}
                      </td>
                    )}
                    <td>
                      <Badge tone="muted">{v.size.code}</Badge>
                    </td>
                    <td>
                      <code className="code small">{v.sku}</code>
                    </td>
                    <td>
                      <code className="code small barcode">{v.barcode}</code>
                    </td>
                    {lists.map((l) => {
                      const key = `${l.id}:${v.id}`;
                      return (
                        <td key={l.id} className="num">
                          {canPrice ? (
                            <input
                              className={`input input-price ${key in edits ? 'input-dirty' : ''}`}
                              inputMode="decimal"
                              dir="ltr"
                              value={valueOf(l.id, v, l.currency)}
                              placeholder={t('products.noPrice')}
                              onChange={(e) => setEdits((ed) => ({ ...ed, [key]: e.target.value }))}
                            />
                          ) : v.prices[l.currency] ? (
                            number(v.prices[l.currency]!)
                          ) : (
                            '—'
                          )}
                        </td>
                      );
                    })}
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
        {canPrice && (
          <footer className="card-foot">
            <ErrorNote error={savePrices.error} />
            <Button onClick={() => setEdits({})} disabled={!pending}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" disabled={!pending || savePrices.isPending} onClick={() => savePrices.mutate()}>
              {t('products.savePrices')}
            </Button>
          </footer>
        )}
      </Card>
      {adding && <VariantsModal product={p} onClose={() => setAdding(false)} />}
    </>
  );
}

function VariantsModal({ product, onClose }: { product: ProductDto; onClose: () => void }) {
  const { t, name } = useI18n();
  const qc = useQueryClient();
  const sizes = useSizes();
  const colours = useColours();
  const [sizeIds, setSizeIds] = useState<string[]>(() => [...new Set(product.variants?.map((v) => v.size.id))]);
  const [colourIds, setColourIds] = useState<string[]>(() => [...new Set(product.variants?.map((v) => v.colour.id))]);
  const generate = useMutation({
    mutationFn: () => api.post(`/products/${product.id}/variants`, { sizeIds, colourIds }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['product', product.id] });
      await qc.invalidateQueries({ queryKey: ['products'] });
      onClose();
    },
  });
  const toggle = (list: string[], set: (l: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const chips = (items: Attribute[] | undefined, selected: string[], set: (l: string[]) => void, colour = false) => (
    <div className="chips">
      {items?.map((a) => (
        <button key={a.id} type="button" className={`chip ${selected.includes(a.id) ? 'chip-on' : ''}`} onClick={() => toggle(selected, set, a.id)}>
          {colour && <span className="swatch swatch-sm" style={{ background: a.hex ?? '#ccc' }} />}
          {colour ? name({ nameEn: a.nameEn ?? a.code, nameAr: a.nameAr ?? a.code }) : a.code}
        </button>
      ))}
    </div>
  );
  return (
    <Modal
      title={t('products.addVariants')}
      onClose={onClose}
      wide
      footer={
        <>
          <span className="muted grow">
            {sizeIds.length} × {colourIds.length} = {sizeIds.length * colourIds.length}
          </span>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!sizeIds.length || !colourIds.length || generate.isPending} onClick={() => generate.mutate()}>
            {t('products.generate')}
          </Button>
        </>
      }
    >
      <h3 className="subhead">{t('products.sizes')}</h3>
      {chips(sizes.data, sizeIds, setSizeIds)}
      <h3 className="subhead">{t('products.colours')}</h3>
      {chips(colours.data, colourIds, setColourIds, true)}
      <ErrorNote error={generate.error} />
    </Modal>
  );
}
