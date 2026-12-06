# Neurality operations

## Daily PostgreSQL backup

Run a daily encrypted logical backup from a trusted machine with PostgreSQL 16 `pg_dump` installed. Keep `DATABASE_URL` in the secret manager or process environment; do not put it in the command history or backup filename. Store backups outside the application host, encrypt them at rest, retain a tested rotation (for example, 14 daily and 8 weekly copies), and alert on a failed or unexpectedly small backup.

Configure a protected `pg_service.conf` entry and a permission-restricted `pgpass` file, then run:

```powershell
$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
pg_dump --dbname=neurality_backup --format=custom --no-owner --no-privileges --file="neurality-$stamp.dump"
```

Restore into an isolated database periodically and verify media references and account login before relying on the backup. Object storage needs its own versioning/backup policy.

## Health, errors, and load checks

- Configure `SENTRY_DSN` to enable Sentry; optionally set `SENTRY_TRACES_SAMPLE_RATE` (default `0`). Default PII capture is disabled.
- `/health` and `/api/health` run a database probe and return `503` when it fails.
- Run the Locust script from `backend/` with `locust -f tests/locustfile.py --headless -u 50 -r 10 -t 30s --host=https://YOUR_API_HOST`. Set `LOAD_TEST_IDENTIFIER` and `LOAD_TEST_PASSWORD` as process environment variables for the test account. Run against staging first.

## Public web deployment

- Set frontend `BACKEND_API_URL` to the backend origin (without `/api`) and `VITE_API_URL` to its `/api` URL.
- Set backend `PUBLIC_SITE_URL` to the canonical public site origin. Update `frontend/public/robots.txt` sitemap host to match it.
- Configure Turnstile `VITE_TURNSTILE_SITE_KEY` in the frontend and `TURNSTILE_SECRET_KEY` in the backend. In production, signup/login/OTP verification rejects requests without a valid token.
- Enable Google sign-in for the web app in Firebase Authentication, set the frontend `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, and `VITE_FIREBASE_APP_ID`, and provide Firebase Admin credentials to the backend through `GOOGLE_APPLICATION_CREDENTIALS` (or `FIREBASE_SERVICE_ACCOUNT_PATH`).
- Set `VITE_SUPPORT_EMAIL` and optionally `VITE_SUPPORT_PHONE` to monitored contact details.
- Apply `backend/migrations_manual/add_performance_indexes.sql` with a PostgreSQL client in autocommit mode after reviewing the duplicate-check query results. Concurrent indexes cannot run inside a transaction.
- Media migration: take a verified database and media-directory backup, review the dry-run from `backend/` with `python scripts/migrate_media_to_uuid.py`, then run `python scripts/migrate_media_to_uuid.py --apply` during a maintenance window. The apply option renames or re-encodes files and updates database references.

## India legal launch checklist

The visible policy pages are drafts. Before accepting users, add the operator’s legal name and address, a monitored grievance contact and response process, actual retention and processor details, and legal review of the service’s consent and complaint workflows.
