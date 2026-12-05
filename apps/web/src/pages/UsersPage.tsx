import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LocationDto, Paginated, RoleDto, UserDto } from '@mbr/shared';
import { api } from '../api/client';
import { useLocations, useRoles } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import { Icon } from '../components/Icon';
import { Avatar, Badge, Button, Card, Empty, ErrorNote, Field, Loading, Modal, PageHeader, Select, StatusDot, TextInput } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';

interface AssignmentDraft {
  roleId: string;
  allLocations: boolean;
  locationIds: string[];
}

export function UsersPage() {
  const { t, dateTime } = useI18n();
  const { can, me } = useAuth();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<UserDto | 'new' | null>(null);
  const users = useQuery({
    queryKey: ['users', search],
    queryFn: () => api.get<Paginated<UserDto>>(`/users?pageSize=100${search ? `&search=${encodeURIComponent(search)}` : ''}`),
    placeholderData: keepPreviousData,
  });
  const locations = useLocations();
  const codeOf = new Map((locations.data?.items ?? []).map((l) => [l.id, l.code]));
  const toggleActive = useMutation({
    mutationFn: (u: UserDto) => api.patch(`/users/${u.id}`, { isActive: !u.isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
  const canManage = can('users.manage');

  return (
    <>
      <PageHeader
        title={t('users.title')}
        subtitle={t('users.subtitle')}
        actions={
          canManage && (
            <Button variant="primary" onClick={() => setEditing('new')}>
              <Icon name="plus" size={16} /> {t('users.new')}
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
      <ErrorNote error={toggleActive.error} />
      <Card padded={false}>
        {users.isLoading ? (
          <Loading />
        ) : !users.data?.items.length ? (
          <Empty />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('users.name')}</th>
                <th>{t('users.roles')}</th>
                <th>{t('users.lastLogin')}</th>
                <th>{t('common.status')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.data.items.map((u) => (
                <tr key={u.id}>
                  <td>
                    <div className="who">
                      <Avatar name={u.fullName} />
                      <div>
                        <div className="cell-title">
                          {u.fullName} {u.isOwner && <Badge tone="warning">{t('users.owner')}</Badge>}
                        </div>
                        <small className="muted" dir="ltr">
                          {u.email}
                        </small>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="assignments">
                      {u.assignments.map((a) => (
                        <span key={a.id} className="assignment">
                          <strong>{a.roleName}</strong>
                          <span className="muted">
                            {a.allLocations ? t('users.allLocations') : a.locationIds.map((id) => codeOf.get(id) ?? '…').join(' · ')}
                          </span>
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="nowrap muted">{u.lastLoginAt ? dateTime(u.lastLoginAt) : t('users.never')}</td>
                  <td>
                    <StatusDot active={u.isActive} />
                  </td>
                  <td className="cell-actions">
                    {canManage && !u.isOwner && (
                      <>
                        <Button variant="ghost" className="btn-sm" onClick={() => setEditing(u)}>
                          {t('users.editAccess')}
                        </Button>
                        {u.id !== me?.user.id && (
                          <Button variant="ghost" className="btn-sm" onClick={() => toggleActive.mutate(u)}>
                            {u.isActive ? t('users.deactivate') : t('users.activate')}
                          </Button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {editing && <UserModal user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function UserModal({ user, onClose }: { user: UserDto | null; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const roles = useRoles();
  const locations = useLocations();
  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [password, setPassword] = useState('');
  const [locale, setLocale] = useState<'ar' | 'en'>(user?.locale ?? 'ar');
  const [assignments, setAssignments] = useState<AssignmentDraft[]>(
    user?.assignments.map(({ roleId, allLocations, locationIds }) => ({ roleId, allLocations, locationIds })) ?? [],
  );

  const assignable = (roles.data ?? []).filter((r) => !r.isSystem);
  const valid = assignments.every((a) => a.roleId && (a.allLocations || a.locationIds.length > 0));

  const save = useMutation({
    mutationFn: async () => {
      if (!user) return api.post('/users', { fullName, email, password, locale, assignments });
      await api.patch(`/users/${user.id}`, { fullName, locale });
      return api.put(`/users/${user.id}/assignments`, { assignments });
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['users'] }),
        qc.invalidateQueries({ queryKey: ['roles'] }),
        qc.invalidateQueries({ queryKey: ['subscription'] }),
      ]);
      onClose();
    },
  });

  const update = (i: number, patch: Partial<AssignmentDraft>) => setAssignments((list) => list.map((a, j) => (j === i ? { ...a, ...patch } : a)));

  return (
    <Modal
      wide
      title={user ? user.fullName : t('users.new')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!valid || save.isPending} onClick={() => save.mutate()}>
            {user ? t('common.save') : t('common.create')}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={t('users.name')}>{(id) => <TextInput id={id} value={fullName} onChange={(e) => setFullName(e.target.value)} />}</Field>
        <Field label={t('users.language')}>
          {(id) => (
            <Select id={id} value={locale} onChange={(e) => setLocale(e.target.value as 'ar' | 'en')}>
              <option value="ar">العربية</option>
              <option value="en">English</option>
            </Select>
          )}
        </Field>
        {!user && (
          <>
            <Field label={t('users.email')}>
              {(id) => <TextInput id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" />}
            </Field>
            <Field label={t('users.password')}>
              {(id) => (
                <TextInput
                  id={id}
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  dir="ltr"
                  autoComplete="new-password"
                />
              )}
            </Field>
          </>
        )}
      </div>

      <h3 className="subhead">{t('users.roles')}</h3>
      <div className="assignment-editor">
        {assignments.map((a, i) => (
          <AssignmentRow
            key={i}
            value={a}
            roles={assignable}
            locations={locations.data?.items ?? []}
            onChange={(patch) => update(i, patch)}
            onRemove={() => setAssignments((list) => list.filter((_, j) => j !== i))}
          />
        ))}
        <Button
          className="btn-sm"
          onClick={() => setAssignments((list) => [...list, { roleId: assignable[0]?.id ?? '', allLocations: false, locationIds: [] }])}
        >
          <Icon name="plus" size={15} /> {t('users.addRole')}
        </Button>
      </div>
      <ErrorNote error={save.error} />
    </Modal>
  );
}

function AssignmentRow({
  value,
  roles,
  locations,
  onChange,
  onRemove,
}: {
  value: AssignmentDraft;
  roles: RoleDto[];
  locations: LocationDto[];
  onChange: (p: Partial<AssignmentDraft>) => void;
  onRemove: () => void;
}) {
  const { t, name } = useI18n();
  const toggle = (id: string) =>
    onChange({ locationIds: value.locationIds.includes(id) ? value.locationIds.filter((x) => x !== id) : [...value.locationIds, id] });

  return (
    <div className="assignment-row">
      <div className="assignment-row-head">
        <Select aria-label={t('users.role')} value={value.roleId} onChange={(e) => onChange({ roleId: e.target.value })}>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
        <div className="segmented segmented-sm">
          <button type="button" className={value.allLocations ? 'active' : ''} onClick={() => onChange({ allLocations: true, locationIds: [] })}>
            {t('users.allLocations')}
          </button>
          <button type="button" className={!value.allLocations ? 'active' : ''} onClick={() => onChange({ allLocations: false })}>
            {t('users.specific')}
          </button>
        </div>
        <button type="button" className="icon-btn" onClick={onRemove} aria-label={t('common.delete')}>
          <Icon name="trash" size={16} />
        </button>
      </div>
      {!value.allLocations && (
        <>
          <div className="chips">
            {locations.map((l) => (
              <button
                key={l.id}
                type="button"
                className={`chip ${value.locationIds.includes(l.id) ? 'chip-on' : ''}`}
                onClick={() => toggle(l.id)}
                title={name(l)}
              >
                {l.code}
              </button>
            ))}
          </div>
          {value.locationIds.length === 0 && <small className="muted">{t('users.pickLocations')}</small>}
        </>
      )}
    </div>
  );
}
