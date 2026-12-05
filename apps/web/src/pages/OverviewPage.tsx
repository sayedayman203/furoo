import { useQuery } from '@tanstack/react-query';
import type { Paginated, ProductDto } from '@mbr/shared';
import { api } from '../api/client';
import { useLocations, useSubscription } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import { Badge, Card, PageHeader } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';
import type { MessageKey } from '../i18n/messages';

function Meter({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const { t, number } = useI18n();
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  return (
    <Card className="stat">
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{number(used)}</strong>
      <span className="muted small">{limit === null ? t('common.unlimited') : `${t('common.of')} ${number(limit)}`}</span>
      <div className={`meter ${limit !== null && pct >= 100 ? 'meter-full' : ''} ${limit === null ? 'meter-unlimited' : ''}`}>
        <span style={{ inlineSize: `${pct}%` }} />
      </div>
    </Card>
  );
}

export function OverviewPage() {
  const { me, can } = useAuth();
  const { t, name, number } = useI18n();
  const sub = useSubscription();
  const locations = useLocations();
  const products = useQuery({
    queryKey: ['products', 'count'],
    queryFn: () => api.get<Paginated<ProductDto>>('/products?pageSize=1'),
    enabled: can('catalog.view'),
  });
  if (!me) return null;

  const locationName = new Map((locations.data?.items ?? []).map((l) => [l.id, `${l.code}`]));
  const firstName = me.user.fullName.split(' ')[0] ?? me.user.fullName;

  return (
    <>
      <PageHeader title={t('overview.title', { name: firstName })} subtitle={t('overview.subtitle')} />

      {sub.data && (
        <div className="stats">
          <Meter label={t('overview.branches')} {...sub.data.usage.branches} />
          <Meter label={t('overview.warehouses')} {...sub.data.usage.warehouses} />
          <Meter label={t('overview.users')} {...sub.data.usage.users} />
          <Card className="stat">
            <span className="stat-label">{t('overview.products')}</span>
            <strong className="stat-value">{products.data ? number(products.data.total) : '—'}</strong>
            <span className="muted small">{t('nav.products')}</span>
          </Card>
        </div>
      )}

      <div className="grid-2">
        {sub.data && (
          <Card>
            <h3 className="card-title">{t('overview.plan')}</h3>
            <div className="plan-name">{name(sub.data.plan)}</div>
            <h4 className="subhead">{t('overview.features')}</h4>
            <div className="chips">
              {sub.data.plan.features.length === 0 && <span className="muted">{t('overview.noFeatures')}</span>}
              {sub.data.plan.features.map((f) => (
                <Badge key={f} tone="accent">
                  {t(`feature.${f}` as MessageKey)}
                </Badge>
              ))}
            </div>
          </Card>
        )}
        <Card>
          <h3 className="card-title">{t('overview.access')}</h3>
          <ul className="access-list">
            {me.grants.slice(0, 8).map((g) => (
              <li key={g.permission}>
                <code>{g.permission}</code>
                <span className="muted small">
                  {g.locations === 'all'
                    ? t('overview.allLocations')
                    : g.locations.length <= 3
                      ? g.locations.map((id) => locationName.get(id) ?? '…').join(' · ')
                      : t('overview.nLocations', { n: g.locations.length })}
                </span>
              </li>
            ))}
          </ul>
          {me.grants.length > 8 && (
            <small className="muted" dir="ltr">
              +{me.grants.length - 8}
            </small>
          )}
        </Card>
      </div>

      <Card className="roadmap">
        <h3 className="card-title">{t('overview.roadmap')}</h3>
        <p className="muted">{t('overview.roadmapText')}</p>
      </Card>
    </>
  );
}
