import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { Paginated } from '@mbr/shared';
import { api } from '../api/client';
import { Avatar, Badge, Button, Card, Empty, Loading, PageHeader } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';

interface AuditEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actor: { id: string; fullName: string } | null;
  createdAt: string;
}

export function AuditPage() {
  const { t, dateTime } = useI18n();
  const [page, setPage] = useState(1);
  const { data, isLoading } = useQuery({
    queryKey: ['audit', page],
    queryFn: () => api.get<Paginated<AuditEntry>>(`/audit-logs?page=${page}&pageSize=25`),
    placeholderData: keepPreviousData,
  });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <>
      <PageHeader title={t('audit.title')} subtitle={t('audit.subtitle')} />
      <Card padded={false}>
        {isLoading ? (
          <Loading />
        ) : !data?.items.length ? (
          <Empty />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('audit.when')}</th>
                <th>{t('audit.who')}</th>
                <th>{t('audit.action')}</th>
                <th>{t('audit.entity')}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap">{dateTime(e.createdAt)}</td>
                  <td>
                    {e.actor ? (
                      <span className="who">
                        <Avatar name={e.actor.fullName} /> {e.actor.fullName}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <Badge tone="accent">{e.action}</Badge>
                  </td>
                  <td className="muted">
                    {e.entityType}
                    {e.entityId && <code className="code small"> {e.entityId.slice(0, 8)}</code>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {pages > 1 && (
        <div className="pager">
          <Button className="btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            ‹
          </Button>
          <span className="muted">
            {page} / {pages}
          </span>
          <Button className="btn-sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            ›
          </Button>
        </div>
      )}
    </>
  );
}
