import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api, isNetworkError } from '../lib/api';
import { useI18n } from '../i18n';
import { useTill } from '../till';

const DEMO = [
  { email: 'omar.hassan@nile-threads.example', label: 'Omar · Cashier · CAI-CS' },
  { email: 'sara.ibrahim@nile-threads.example', label: 'Sara · Branch manager · CAI-CS' },
  { email: 'fahad.alotaibi@nile-threads.example', label: 'Fahad · Branch manager · RUH-NKH' },
];

export function LoginScreen() {
  const { login } = useTill();
  const { t } = useI18n();
  const [tenant, setTenant] = useState('nile-threads');
  const [email, setEmail] = useState(DEMO[0]!.email);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login({ tenant, email, password });
    } catch (err) {
      setError(isNetworkError(err) ? t('login.offline') : err instanceof ApiError && err.status >= 500 ? err.message : t('login.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-screen">
      <form className="card narrow" onSubmit={(e) => void submit(e)}>
        <Brand />
        <h1>{t('login.title')}</h1>
        <p className="muted">{t('login.subtitle')}</p>
        <label className="field">
          <span>{t('login.tenant')}</span>
          <input value={tenant} onChange={(e) => setTenant(e.target.value)} required dir="ltr" autoComplete="organization" />
        </label>
        <label className="field">
          <span>{t('login.email')}</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required dir="ltr" autoComplete="username" />
        </label>
        <label className="field">
          <span>{t('login.password')}</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required dir="ltr" autoComplete="current-password" />
        </label>
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary btn-lg btn-block" disabled={busy}>
          {t('login.submit')}
        </button>
        <div className="demo">
          <small className="muted">{t('login.demo')}</small>
          <div className="chips">
            {DEMO.map((d) => (
              <button
                key={d.email}
                type="button"
                className="chip"
                onClick={() => {
                  setTenant('nile-threads');
                  setEmail(d.email);
                  setPassword('Demo@12345');
                }}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>
        <LangToggle />
      </form>
    </div>
  );
}

interface Branch {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  currency: string;
}

export function SetupScreen() {
  const { registerDevice, signOut } = useTill();
  const { t, name } = useI18n();
  const [branches, setBranches] = useState<Branch[] | null>(null);
  const [branchId, setBranchId] = useState('');
  const [tillName, setTillName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<Branch[]>('/pos/branches')
      .then((b) => {
        setBranches(b);
        setBranchId(b[0]?.id ?? '');
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await registerDevice(branchId, tillName.trim() || t('setup.namePlaceholder'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <div className="center-screen">
      <form className="card narrow" onSubmit={(e) => void submit(e)}>
        <Brand />
        <h1>{t('setup.title')}</h1>
        <p className="muted">{t('setup.subtitle')}</p>
        {branches && !branches.length && <p className="error-text">{t('setup.none')}</p>}
        {!!branches?.length && (
          <>
            <label className="field">
              <span>{t('setup.branch')}</span>
              <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} · {name(b)} · {b.currency}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('setup.name')}</span>
              <input value={tillName} onChange={(e) => setTillName(e.target.value)} placeholder={t('setup.namePlaceholder')} maxLength={60} />
            </label>
          </>
        )}
        {error && <p className="error-text">{error}</p>}
        <button className="btn btn-primary btn-lg btn-block" disabled={busy || !branchId}>
          {busy ? t('setup.loading') : t('setup.submit')}
        </button>
        <button type="button" className="btn btn-ghost btn-block" onClick={() => void signOut()}>
          {t('common.signOut')}
        </button>
      </form>
    </div>
  );
}

export function OpenShiftScreen() {
  const { openShift, device, me, lastClose } = useTill();
  const { t, name, money } = useI18n();
  const currency = device?.location.currency ?? '';
  const [float, setFloat] = useState(currency === 'SAR' ? '300.00' : '1000.00');
  const valid = /^\d{1,10}(\.\d{1,3})?$/.test(float.trim());

  return (
    <div className="center-screen">
      <form
        className="card narrow"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void openShift(float.trim());
        }}
      >
        {lastClose && (
          <div className={`variance ${Number(lastClose.variance) < 0 ? 'short' : Number(lastClose.variance) > 0 ? 'over' : 'ok'}`} role="status">
            <span>{t('shift.closed', { variance: money(lastClose.variance ?? '0', currency) })}</span>
          </div>
        )}
        <h1>{t('shift.openTitle')}</h1>
        <p className="muted">
          {device && `${name(device.location)} · ${t('till.code', { code: device.code })}`} · {me?.user.fullName}
        </p>
        <p className="muted">{t('shift.openSubtitle')}</p>
        <label className="field">
          <span>
            {t('shift.float')} ({currency})
          </span>
          <input className="input-xl" inputMode="decimal" value={float} onChange={(e) => setFloat(e.target.value)} dir="ltr" autoFocus />
        </label>
        <button className="btn btn-primary btn-lg btn-block" disabled={!valid}>
          {t('shift.open')}
        </button>
      </form>
    </div>
  );
}

export function Brand() {
  const { t, locale } = useI18n();
  return (
    <div className="brand">
      <span className="brand-mark">{locale === 'ar' ? 'ف' : 'F'}</span>
      <strong>{t('appName')}</strong>
    </div>
  );
}

export function LangToggle() {
  const { t, locale, setLocale } = useI18n();
  return (
    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLocale(locale === 'ar' ? 'en' : 'ar')}>
      {t('lang.switch')}
    </button>
  );
}
