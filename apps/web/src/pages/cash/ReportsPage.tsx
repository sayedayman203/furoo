import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  REPORT_KEYS,
  type ExportFormat,
  type ExportJobDto,
  type ReportCell,
  type ReportColumn,
  type ReportKey,
  type ReportResult,
} from '@mbr/shared';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Button, Card, Empty, ErrorNote, Field, Loading, PageHeader, Select, TextInput } from '../../components/ui';
import { useI18n } from '../../i18n/I18nProvider';
import type { MessageKey } from '../../i18n/messages';
import { useScopedLocations } from '../inventory/common';

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

function Cell({ v, col, currency }: { v: ReportCell | undefined; col: ReportColumn; currency: unknown }) {
  const { money, number } = useI18n();
  if (v === null || v === undefined || v === '') return <>—</>;
  if (col.type === 'money') {
    const s = money(v, typeof currency === 'string' && currency ? currency : 'EGP')
      .replace(/[A-Z]{3}\s?/, '')
      .trim();
    return (
      <bdi dir="ltr" className={Number(v) < 0 ? 'text-danger' : ''}>
        {s}
      </bdi>
    );
  }
  if (col.type === 'number') return <bdi dir="ltr">{number(v)}</bdi>;
  return <>{String(v)}</>;
}

export function ReportsPage() {
  const { t, locale, name, dateTime, number } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const branches = useScopedLocations(['reports.view']);
  const [key, setKey] = useState<ReportKey>('sales_by_branch');
  const [from, setFrom] = useState(isoDay(new Date(Date.now() - 6 * 86_400_000)));
  const [to, setTo] = useState(isoDay(new Date()));
  const [locationId, setLocationId] = useState('');
  const [params, setParams] = useState({ key, from, to, locationId });
  const qs = `from=${params.from}&to=${params.to}&locale=${locale}${params.locationId ? `&locationId=${params.locationId}` : ''}`;
  const report = useQuery({ queryKey: ['report', params, locale], queryFn: () => api.get<ReportResult>(`/reports/run/${params.key}?${qs}`) });
  const jobs = useQuery({
    queryKey: ['exports'],
    queryFn: () => api.get<ExportJobDto[]>('/exports'),
    refetchInterval: (q) => ((q.state.data ?? []).some((j) => j.status === 'queued' || j.status === 'running') ? 1500 : false),
  });
  const exportIt = useMutation({
    mutationFn: (format: ExportFormat) =>
      api.post<ExportJobDto>('/exports', { report: key, format, locale, params: { from, to, ...(locationId ? { locationId } : {}) } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['exports'] }),
  });
  const download = useMutation({ mutationFn: (j: ExportJobDto) => api.download(`/exports/${j.id}/download`, j.fileName ?? `export.${j.format}`) });
  const r = report.data;

  return (
    <>
      <PageHeader title={t('rep.title')} subtitle={t('rep.subtitle')} />
      <Card className="report-form">
        <div className="form-grid form-grid-5">
          <Field label={t('rep.report')}>
            {(id) => (
              <Select id={id} value={key} onChange={(e) => setKey(e.target.value as ReportKey)}>
                {REPORT_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {t(`rep.key.${k}` as MessageKey)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('rep.from')}>
            {(id) => <TextInput id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}
          </Field>
          <Field label={t('rep.to')}>{(id) => <TextInput id={id} type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />}</Field>
          <Field label={t('dash.branch')}>
            {(id) => (
              <Select id={id} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                <option value="">{t('rep.allBranches')}</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {name(b)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="report-actions">
            <Button variant="primary" onClick={() => setParams({ key, from, to, locationId })}>
              {t('rep.run')}
            </Button>
            {can('reports.export') && (
              <>
                <Button disabled={exportIt.isPending} onClick={() => exportIt.mutate('xlsx')}>
                  {t('rep.excel')}
                </Button>
                <Button disabled={exportIt.isPending} onClick={() => exportIt.mutate('pdf')}>
                  {t('rep.pdf')}
                </Button>
              </>
            )}
          </div>
        </div>
        <ErrorNote error={exportIt.error} />
      </Card>

      <div className="report-layout">
        <Card padded={false} className="table-scroll report-table">
          <ErrorNote error={report.error} />
          {report.isLoading || !r ? (
            <Loading />
          ) : (
            <>
              <h3 className="card-title card-title-padded">
                {locale === 'ar' ? r.titleAr : r.titleEn}
                <span className="muted small"> · {t('rep.rows', { n: number(r.rows.length) })}</span>
              </h3>
              {!r.rows.length ? (
                <Empty />
              ) : (
                <table className="table table-compact">
                  <thead>
                    <tr>
                      {r.columns.map((c) => (
                        <th key={c.key} className={c.type === 'money' || c.type === 'number' ? 'num' : ''}>
                          {locale === 'ar' ? c.ar : c.en}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {r.rows.slice(0, 300).map((row, i) => (
                      <tr key={i}>
                        {r.columns.map((c) => (
                          <td key={c.key} className={c.type === 'money' || c.type === 'number' ? 'num' : c.type === 'datetime' ? 'nowrap small' : ''}>
                            <Cell v={row[c.key]} col={c} currency={row.currency} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  {r.totals.length > 0 && (
                    <tfoot>
                      {r.totals.map((tot) => (
                        <tr key={tot.currency} className="total-row">
                          {r.columns.map((c, i) => (
                            <td key={c.key} className={c.type === 'money' || c.type === 'number' ? 'num' : ''}>
                              {i === 0 ? (
                                t('rep.total', { currency: tot.currency })
                              ) : c.key in tot.values ? (
                                <Cell v={tot.values[c.key]} col={c} currency={tot.currency} />
                              ) : (
                                ''
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tfoot>
                  )}
                </table>
              )}
              {r.truncated && <p className="muted small card-title-padded">{t('rep.truncated')}</p>}
            </>
          )}
        </Card>

        <Card className="exports">
          <h3 className="card-title">{t('rep.exports')}</h3>
          {!jobs.data?.length ? (
            <p className="muted small">{t('rep.noExports')}</p>
          ) : (
            <ul className="export-list">
              {jobs.data.map((j) => (
                <li key={j.id}>
                  <div>
                    <span className={`file-tag file-${j.format}`}>{j.format === 'xlsx' ? 'XLSX' : 'PDF'}</span>
                    <strong>{t(`rep.key.${j.report}` as MessageKey)}</strong>
                    <div className="muted small">
                      <bdi dir="ltr">
                        {j.params.from} → {j.params.to}
                      </bdi>{' '}
                      · {dateTime(j.createdAt)}
                      {j.rowCount !== null && ` · ${t('rep.rows', { n: number(j.rowCount) })}`}
                    </div>
                    {j.error && <div className="text-danger small">{j.error}</div>}
                  </div>
                  {j.status === 'done' ? (
                    <Button className="btn-sm" variant="primary" onClick={() => download.mutate(j)}>
                      {t('rep.download')}
                    </Button>
                  ) : (
                    <Badge tone={j.status === 'failed' ? 'warning' : 'muted'}>{t(`rep.status.${j.status}` as MessageKey)}</Badge>
                  )}
                </li>
              ))}
            </ul>
          )}
          <ErrorNote error={download.error} />
        </Card>
      </div>
    </>
  );
}
