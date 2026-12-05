# Deploying the Furoo demo — Render (app) + Supabase (database)

[العربية في الأسفل](#النشر-بالعربية)

One free **Render** web service runs everything from this repo's `Dockerfile`:
the back office at `/`, the till (POS PWA) at `/pos/`, and the API at `/api/v1`.
The database is a free **Supabase** project. Both run in **Frankfurt**, the
closest region to Egypt and the Gulf.

## 1. Push the code to GitHub

```bash
cd code
git init
git add -A
git commit -m "Furoo phase 1"
git branch -M main
git remote add origin https://github.com/sayedayman203/furoo.git
git push -u origin main
```

Repo: **https://github.com/sayedayman203/furoo** (public, branch `main`).
`.env`, `node_modules`, `dist`, uploads/exports and local DB data are ignored.

## 2. Supabase: get the connection string

The project already exists: **furoo-demo** (ref `kguwmezrkshcstpchjwu`),
Frankfurt `eu-central-1`, free plan.

1. **Project Settings → Database → Reset database password.** Copy the new
   password once. You only need it in step 3.
2. **Connect** (top bar) → **Session pooler**. The string looks like this:

   ```
   postgresql://postgres.kguwmezrkshcstpchjwu:[YOUR-PASSWORD]@aws-1-eu-central-1.pooler.supabase.com:5432/postgres
   ```

   Put the password in place of `[YOUR-PASSWORD]`. If it contains `@ : / ? # %`,
   URL-encode it (for example, `@` becomes `%40`).

3. **Project Settings → API → Data API settings → turn "Enable Data API" off.**
   The app never uses Supabase's REST/GraphQL API. Migrations also revoke all
   rights on our tables from `anon`, `authenticated` and `service_role`.

Use the **Session pooler (port 5432)**, not the "Direct connection" and not the
"Transaction pooler":

- **Direct connection:** IPv6 only, which Render cannot reach.
- **Transaction pooler (6543):** lends the connection out per transaction. That
  breaks the migration lock (`pg_advisory_lock` is held for the whole session)
  and prepared statements. The tenant setting (`set_config(..., true)`) is
  transaction-local, so it would survive, but don't rely on it.

## 3. Render: deploy the Blueprint

1. **New → Blueprint** → paste the public repo URL `https://github.com/sayedayman203/furoo` → branch `main`.
2. Render reads `render.yaml` and asks for one value: **`DATABASE_ADMIN_URL`**.
   Paste the Session pooler string from step 2.
3. **Apply.** The first build takes a few minutes. When the service is live,
   open `https://<service-name>.onrender.com`.

On the first start the container:

1. Runs the migrations. They are idempotent and run on every start.
2. Creates two login roles in Supabase:
   - `furoo_app`: no RLS bypass, used for all tenant traffic.
   - `furoo_platform`: used for provisioning and the seed.

   Render generates their passwords (`APP_DB_PASSWORD`, `PLATFORM_DB_PASSWORD`).
   They log in through the pooler as `furoo_app.kguwmezrkshcstpchjwu` and
   `furoo_platform.kguwmezrkshcstpchjwu`. The app builds those URLs itself.

3. Loads the demo companies, **only if the database has no companies yet**
   (`SEED_DEMO=true`).

## 4. Log in

The password for every demo account is `Demo@12345`.

| Company code   | Email                                | Role                               |
| -------------- | ------------------------------------ | ---------------------------------- |
| `nile-threads` | `owner@nile-threads.example`         | Owner, 10 branches (EGP + SAR)     |
| `nile-threads` | `karim.fathy@nile-threads.example`   | Area supervisor (3 Cairo branches) |
| `nile-threads` | `omar.hassan@nile-threads.example`   | Cashier (use at `/pos/`)           |
| `nile-threads` | `youssef.nabil@nile-threads.example` | Warehouse keeper                   |
| `bayt-alazyaa` | `owner@bayt-alazyaa.example`         | Second company (proves isolation)  |

## Free-tier caveats

- **Render spin-down:** the service sleeps after 15 minutes without traffic.
  The next visit waits for a cold start (about a minute).
- **Supabase pause:** a free project is paused after about 7 days without
  activity. Supabase emails a warning first. While it is paused, the app cannot
  log anyone in. To fix it, open the Supabase dashboard → project →
  **Restore project** (takes a few minutes), then reload the site. If Render
  gave up meanwhile, use **Manual Deploy → Restart service**. Opening the demo
  at least once a week keeps the project active.
- **Database size:** 500 MB on the free plan, far more than the demo needs.
  There are no automatic backups on free.
- **Files are temporary:** Render's free disk is wiped on every deploy and
  restart. That covers exported Excel/PDF reports and uploaded expense
  receipts. Fine for a demo.
- **Memory:** 512 MB. The container caps Node's heap at 320 MB and the DB pool
  at 4 connections. It used about 170 MB in local tests.

## Upgrading later

- **Render:** change `plan: free` to `starter` (or higher) in `render.yaml` →
  no sleep, more RAM. Add a disk for persistent receipts and exports
  (`disk:` in the Blueprint, mounted at `STORAGE_DIR`).
- **Supabase Pro:** no pausing, daily backups, 8 GB.
- **Stricter TLS:** set `DATABASE_SSL=verify` and `DATABASE_SSL_CA` to
  Supabase's CA certificate (Settings → Database → SSL). The default
  `require` encrypts the connection but does not check the certificate.
- **Operator API** (`/api/v1/platform/*`) is switched off publicly
  (`PLATFORM_API_ENABLED=false`). Turn it on only together with the generated
  `PLATFORM_ADMIN_TOKEN`.

## Environment reference

| Variable                                    | Set by             | Purpose                                                         |
| ------------------------------------------- | ------------------ | --------------------------------------------------------------- |
| `DATABASE_ADMIN_URL`                        | you (step 3)       | Supabase session pooler, user `postgres.<ref>`; runs migrations |
| `APP_DB_PASSWORD` / `PLATFORM_DB_PASSWORD`  | Render (generated) | Passwords for `furoo_app` / `furoo_platform`                    |
| `JWT_ACCESS_SECRET`, `PLATFORM_ADMIN_TOKEN` | Render (generated) | Signing secret / operator token                                 |
| `DATABASE_URL`, `PLATFORM_DATABASE_URL`     | optional           | Override the derived role URLs (any other Postgres host)        |
| `SEED_DEMO`                                 | `true`             | Seed only when there are no companies                           |
| `DATABASE_SSL`                              | `require`          | `disable` / `require` / `verify`                                |
| `PORT`                                      | Render             | Render injects it; the app binds `0.0.0.0:$PORT`                |

---

## النشر بالعربية

خدمة ويب **مجانية واحدة على Render** تشغّل كل حاجة من الـ `Dockerfile`:

- لوحة الإدارة على `/`
- الكاشير (POS) على `/pos/`
- الـ API على `/api/v1`

قاعدة البيانات مشروع **Supabase مجاني**. الاتنين في **فرانكفورت**، أقرب منطقة لمصر والخليج.

### ١. ارفع الكود على GitHub

```bash
cd code
git init
git add -A
git commit -m "Furoo phase 1"
git branch -M main
git remote add origin https://github.com/sayedayman203/furoo.git
git push -u origin main
```

### ٢. Supabase: هات رابط الاتصال

المشروع موجود بالفعل: **furoo-demo**، والـ ref بتاعه `kguwmezrkshcstpchjwu`، في فرانكفورت، على الخطة المجانية.

١. من **Project Settings → Database → Reset database password**، انسخ كلمة السر الجديدة.

٢. من زر **Connect** اختار **Session pooler**:

```
postgresql://postgres.kguwmezrkshcstpchjwu:[YOUR-PASSWORD]@aws-1-eu-central-1.pooler.supabase.com:5432/postgres
```

حط كلمة السر مكان `[YOUR-PASSWORD]`. لو فيها رموز زي `@ : / ? # %` لازم تتعمل لها URL-encode (مثلاً `@` تبقى `%40`).

٣. من **Project Settings → API → Data API settings** اقفل **Enable Data API**. التطبيق مش بيستخدمه، والـ migrations كمان بتسحب كل الصلاحيات على جداولنا من `anon` و`authenticated` و`service_role`.

استخدم **Session pooler على بورت 5432** بالذات:

- **الاتصال المباشر (Direct connection):** IPv6 بس، وRender مش بيوصله.
- **Transaction pooler (6543):** بيكسر قفل الـ migrations (`pg_advisory_lock`) والـ prepared statements.

### ٣. Render: انشر الـ Blueprint

١. **New → Blueprint**، والصق رابط الريبو `https://github.com/sayedayman203/furoo` واختار الفرع `main`.

٢. Render هيطلب قيمة واحدة بس: **`DATABASE_ADMIN_URL`**. الصق فيها رابط الـ Session pooler.

٣. **Apply**، واستنى أول build لحد ما الخدمة تبقى Live. بعدها افتح `https://<اسم-الخدمة>.onrender.com`.

أول تشغيل بيعمل الآتي:

١. بيطبّق الـ migrations. ده بيتكرر بأمان مع كل تشغيل.

٢. بيعمل دورين:

- `furoo_app`: من غير تجاوز للـ RLS، وده اللي بيخدم كل طلبات الشركات.
- `furoo_platform`: للتجهيز وبيانات الديمو.

بيدخلوا من الـ pooler باسم `furoo_app.kguwmezrkshcstpchjwu` و`furoo_platform.kguwmezrkshcstpchjwu`، وكلمات السر بيولّدها Render تلقائياً.

٣. بيحمّل شركات الديمو **لو القاعدة فاضية بس**.

### ٤. الدخول

كلمة السر لكل الحسابات `Demo@12345`.

- **المالك:** كود الشركة `nile-threads`، والإيميل `owner@nile-threads.example`.
- **الكاشير:** `omar.hassan@nile-threads.example`، وبيدخل من `/pos/`.
- **شركة تانية (للعزل):** كود الشركة `bayt-alazyaa`، والإيميل `owner@bayt-alazyaa.example`.

### حدود الخطة المجانية

- **Render:** الخدمة بتنام بعد 15 دقيقة من غير زيارات، وأول زيارة بعدها بتستنى حوالي دقيقة.
- **Supabase:** المشروع بيتوقف (pause) بعد حوالي 7 أيام من غير نشاط، وبيوصلك إيميل تحذير قبلها. لما يتوقف:
  ١. افتح لوحة Supabase، وادخل على المشروع، واضغط **Restore project**.
  ٢. استنى كام دقيقة، وبعدين حدّث الموقع.
  ٣. لو لسه مش شغال، من Render اعمل **Manual Deploy → Restart service**.

  فتح الديمو مرة في الأسبوع بيمنع التوقف.

- **المساحة:** 500 ميجا، ومن غير نسخ احتياطي تلقائي.
- **الملفات مؤقتة:** تقارير Excel/PDF وصور إيصالات المصروفات بتتمسح مع كل نشر أو إعادة تشغيل.

### الترقية

- **Render:** خلي `plan` في `render.yaml` تبقى `starter`، وضيف `disk` للملفات.
- **Supabase:** خطة Pro علشان ميحصلش توقف ويبقى فيه نسخ احتياطي.
- **تشفير أقوى:** `DATABASE_SSL=verify` مع شهادة Supabase في `DATABASE_SSL_CA`.
