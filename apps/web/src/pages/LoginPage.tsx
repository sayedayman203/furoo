import { useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { Icon } from '../components/Icon';
import { Button, Field, TextInput } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';

const DEMO_ACCOUNTS = [
  { tenant: 'nile-threads', email: 'owner@nile-threads.example', label: 'Nile Threads · Owner' },
  { tenant: 'nile-threads', email: 'karim.fathy@nile-threads.example', label: 'Nile Threads · Area supervisor' },
  { tenant: 'nile-threads', email: 'omar.hassan@nile-threads.example', label: 'Nile Threads · Cashier' },
  { tenant: 'bayt-alazyaa', email: 'owner@bayt-alazyaa.example', label: 'Bayt Al Azyaa · Owner' },
];

export function LoginPage() {
  const { login } = useAuth();
  const { t, locale, setLocale } = useI18n();
  const [tenant, setTenant] = useState('nile-threads');
  const [email, setEmail] = useState('owner@nile-threads.example');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(false);
    try {
      await login({ tenant, email, password });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-art" aria-hidden="true">
        <div className="login-art-inner">
          <span className="brand-mark brand-mark-lg">{locale === 'ar' ? 'ف' : 'F'}</span>
          <h2>{t('appName')}</h2>
          <p>{t('appTagline')}</p>
          <ul className="login-points">
            <li>{t('nav.locations')}</li>
            <li>{t('nav.roles')}</li>
            <li>{t('nav.products')}</li>
          </ul>
        </div>
      </div>

      <div className="login-panel">
        <button type="button" className="btn btn-ghost btn-sm login-lang" onClick={() => setLocale(locale === 'ar' ? 'en' : 'ar')}>
          <Icon name="globe" size={16} /> {t('lang.switch')}
        </button>
        <form className="login-form" onSubmit={(e) => void submit(e)}>
          <h1>{t('login.title')}</h1>
          <p className="muted">{t('login.subtitle')}</p>
          <Field label={t('login.tenant')}>
            {(id) => <TextInput id={id} value={tenant} onChange={(e) => setTenant(e.target.value)} autoComplete="organization" required dir="ltr" />}
          </Field>
          <Field label={t('login.email')}>
            {(id) => (
              <TextInput id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required dir="ltr" />
            )}
          </Field>
          <Field label={t('login.password')}>
            {(id) => (
              <TextInput
                id={id}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
                dir="ltr"
              />
            )}
          </Field>
          {error && (
            <div className="alert" role="alert">
              {t('login.failed')}
            </div>
          )}
          <Button type="submit" variant="primary" className="btn-block" disabled={busy}>
            {t('login.submit')}
          </Button>

          <div className="demo-accounts">
            <small className="muted">{t('login.demo')}</small>
            <div className="chips">
              {DEMO_ACCOUNTS.map((a) => (
                <button
                  key={a.email}
                  type="button"
                  className="chip"
                  onClick={() => {
                    setTenant(a.tenant);
                    setEmail(a.email);
                    setPassword('Demo@12345');
                  }}
                >
                  {a.label}
                </button>
              ))}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
