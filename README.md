# Balancio

Balancio is a web and Expo mobile ledger app backed by a Node.js API and PostgreSQL. Both apps use a dark theme. Positive balances are money you have and appear green. Zero and negative balances appear red; negative means money you owe. Amounts are stored as signed integer minor units (paise for INR), so balance calculations do not use floating point.

## Implementation order

1. **Milestone 1 (included):** accounts, multiple renameable ledgers, signed dated transactions with remarks, editing and deletion, calculated balances, cursor pagination, API permissions, and registered-email read-only sharing.
2. **Milestone 2 (included):** transaction attachments in a private Neon Object Storage bucket, with metadata in PostgreSQL, permission-checked upload and short-lived read links, and durable object cleanup after deletion.
3. **Current web/auth milestone:** password recovery via SMTP, revocable database sessions, HTTP-only web cookies, and local browser coverage. A separate invitation-delivery workflow remains for later; registered-email read-only sharing works now.

## Requirements

- Node.js 22 and npm 9+
- PostgreSQL 16 (or Docker Compose)
- Expo Go or an Android/iOS emulator for mobile

## Local setup with Neon development branch

```sh
npm install
docker compose up -d mailpit
npx neon@latest checkout development
cp api/.env.example api/.env
npm run build
npm run migrate -w @balancio/api
npm run dev:api
```

In another terminal, run `npm run dev:web` and open http://localhost:5173. Use **localhost**, not 127.0.0.1, so the default web origin matches the API cookie and CORS settings. The API and web dev server bind to localhost by default. `npx neon@latest checkout development` pulls the development branch's database and storage env vars into the ignored root `.env.local`. The branch is already created; if the CLI asks you to sign in, run `npx neon@latest login` and retry.

Mailpit receives recovery emails at http://localhost:8025. The copied `api/.env` includes `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`, `SMTP_FROM`, `WEB_ORIGIN`, and `WEB_URL`. For production email delivery, configure an external SMTP provider with `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, and, when required, `SMTP_USER` and `SMTP_PASSWORD`. Without SMTP configuration, password reset requests return 503. The API logs delivery failures; monitor that log in production.

For a fully offline database alternative, run `docker compose up -d postgres mailpit`, set `DATABASE_URL` in `api/.env`, and remove or override the root `.env.local` values for that process. Attachment uploads still need persistent object storage credentials.

### Neon PostgreSQL

This repo is linked to the Neon `production` branch through the git-ignored `.neon` context. `neon.ts` declares Postgres and the private `balancio-attachments` bucket. After signing in with `npx neon@latest login`, run `npx neon@latest deploy` in the project root. It pulls `DATABASE_URL` (pooled, for the running API), `DATABASE_URL_UNPOOLED` (direct, for migrations), and the storage variables `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, and `AWS_REGION` into the root `.env.local` when no root `.env` exists. Both env files are git-ignored. If you rename the bucket in `neon.ts`, set `ATTACHMENTS_BUCKET` in `api/.env` to the same name. Then run:

```sh
npm run build -w @balancio/shared
npm run migrate -w @balancio/api
npm run dev:api
```

The API reads the root Neon env file automatically, then falls back to `api/.env` for local Docker PostgreSQL and mail settings. Do not commit either env file. Web and mobile still call the API and do not receive database or storage credentials. The existing `pg` pool is appropriate for this long-running Node API and uses Neon's pooled URL.

Web sign-in uses a 30-day opaque session in an HTTP-only, SameSite cookie. Mobile sends the same 30-day opaque session token as a bearer credential from SecureStore. These are revocable database sessions rather than JWTs; the server stores only each token's hash. Logout revokes a session. Unsafe cookie-authenticated requests require the configured `WEB_ORIGIN`. Password reset links expire in 30 minutes, can be used once, and revoke all sessions for that account.

Attachments require the Neon storage variables above in the API process. Browser and Expo clients upload through the authenticated API; only the API holds S3 credentials. Owners may add or delete files. Owners and read-only viewers may list files and request a signed URL valid for 60 seconds. Supported types are JPEG, PNG, GIF, WebP, PDF, TXT, CSV, DOCX, and XLSX, up to 10 MiB each. The API checks file extension, MIME type, and a basic content signature before upload. For local Docker development without storage variables, the ledger API still runs, but attachment uploads return 503.

Deleting an attachment, transaction, or ledger queues its object key in PostgreSQL. The API attempts object deletion immediately and retries queued keys every minute while it runs. This keeps cleanup recoverable when storage is temporarily unavailable.

### Test on an Android phone

Run the API against the **Neon development branch** as described above. For a physical phone, use a trusted home network or personal hotspot; disconnect the computer from a company or shared Wi-Fi first. Find the computer's address on that network with `hostname -I`, then:

```sh
cp mobile/.env.example mobile/.env
# Edit mobile/.env: EXPO_PUBLIC_API_URL=http://<your-computer-LAN-IP>:4000
API_HOST=0.0.0.0 npm run dev:api   # terminal 1, only on the trusted network
cd mobile && npx expo start --lan  # terminal 2
```

Install the Expo Go version for this project's Expo SDK 53 from [expo.dev/go](https://expo.dev/go), then scan the QR code printed by Expo. Keep the Android phone and API computer on the same trusted network. First open `http://<your-computer-LAN-IP>:4000/health` in the phone browser; it should return an OK response. If Metro cannot be reached, run `npx expo start --tunnel` from `mobile/`. The tunnel connects Expo Go to Metro only: `EXPO_PUBLIC_API_URL` still needs a phone-reachable API address. If you run the API on a remote development computer, use its accessible HTTPS URL instead of a LAN IP. Android emulator can use `http://10.0.2.2:4000`. Ordinary `npm run dev:mobile` binds Metro to localhost for desktop-only use.

Only `EXPO_PUBLIC_API_URL` belongs in `mobile/.env`; never put Neon database or object-storage credentials in a client env file. Mobile sessions are kept in Expo SecureStore and revoked by the API on sign-out.

For local password recovery, start Mailpit with `docker compose up -d mailpit`, use **Forgot password?** in the app, and open http://localhost:8025 on the computer. Copy the full reset link from the message, then choose **I have a reset link** in the app and paste it. The reset email currently links to the web app, so this paste step is needed for Expo Go testing.

Phone checklist:

1. Register, sign out, sign in, close and reopen Expo Go, and confirm the session restores. Reset the password using the Mailpit link; old sessions should stop working.
2. Create two ledgers and rename one. Add positive and negative transactions with different dates and remarks, then edit and delete transactions. Verify balances update: positive green, zero and negative red.
3. Add more than 30 transactions and tap **Load more**. Upload an image and a PDF, open each, then delete one.
4. Register a second account and share a ledger with that email. Sign in as the viewer: transactions and attachments should open, while ledger editing, transaction writes, and attachment changes should be absent. API tests cover direct viewer write attempts returning 403.
5. Stop and restart the API, then refresh in the app. Confirm the waking message appears and data loads once `/health` responds. If startup exhausts its retries, tap **Retry saved session** after the API is back; you should not need to re-enter your password.

The apps call `/health` with exponential retry when the API is waking. Once healthy, normal mutations are sent only once to avoid duplicate transactions. Transaction lists request 30 rows at a time and use an opaque cursor for more.

## Tests

Run `npm test` for shared money and attachment validation tests. To run API integration tests against an isolated PostgreSQL database, create a separate database and set `TEST_DATABASE_URL`, then run `npm run test -w @balancio/api`. The test creates its own users and removes them afterward; it uses a storage stub and reset-mail stub, so no bucket or SMTP credentials are needed. Run `npm run build` to typecheck the shared package, API, and web app. With the local API, web app, Mailpit, and Neon development branch running, `npm run test:web` runs the Chrome walkthrough and removes its temporary users and files. It requires Google Chrome at `/usr/bin/google-chrome`.

## Manual web checklist

1. Register two accounts at http://localhost:5173. Reload after signing in; the session should persist without a token in local storage.
2. Create and rename ledgers. Add transactions with different dates and remarks, edit and delete them, and confirm the balance updates. Positive is green; zero and negative are red.
3. Add more than 30 transactions and use **Load more**. Confirm the newest dates appear first.
4. Attach a PNG and PDF to a transaction, open each file, then delete one. Check that an unsupported type or file over 10 MiB is rejected.
5. Share the ledger with the second registered email. Sign in as that viewer and confirm transactions and attachments open, but ledger edits, transaction writes, and file uploads or deletions are unavailable. The API also returns 403 for attempted writes.
6. Sign out and confirm the session no longer works. Use **Forgot password?**, open the reset email in Mailpit at http://localhost:8025, set a new password, and sign in. The old password and reset link should no longer work.

## API routes

- `GET /health`
- `POST /auth/register`, `POST /auth/login`, `GET /auth/me`, `POST /auth/logout`, `POST /auth/request-reset`, `POST /auth/reset-password`
- `GET /ledgers`, `POST /ledgers`, `GET /ledgers/:ledgerId`, `PATCH /ledgers/:ledgerId`, `DELETE /ledgers/:ledgerId`
- `GET /ledgers/:ledgerId/transactions?limit=30&cursor=...`, `POST /ledgers/:ledgerId/transactions`, `PATCH /ledgers/:ledgerId/transactions/:transactionId`, `DELETE /ledgers/:ledgerId/transactions/:transactionId`
- `GET /ledgers/:ledgerId/transactions/:transactionId/attachments`, `POST` with multipart field `file`, `GET /ledgers/:ledgerId/transactions/:transactionId/attachments/:attachmentId/url`, `DELETE /ledgers/:ledgerId/transactions/:transactionId/attachments/:attachmentId`
- `GET /ledgers/:ledgerId/viewers`, `POST /ledgers/:ledgerId/viewers`, `DELETE /ledgers/:ledgerId/viewers/:userId`

All routes other than health and the public auth routes require either the web session cookie or `Authorization: Bearer <token>`. Ledger owners can read and write; viewers can only read ledger details, transactions, and attachments. Unknown ledgers return 404. `amountMinor` is a signed integer, `occurredOn` is `YYYY-MM-DD`, and `remark` is optional. The web and mobile forms label the sign directly.

## Current limits

Only the development Neon branch has the new session migration during local testing; apply migrations deliberately before a later production rollout. The current local SMTP catcher is for testing; production needs an external mail provider and HTTPS. Rate limiting is per API process and needs a shared store if the API runs on multiple instances. Signed download URLs can still be used until their 60-second expiry after a viewer's access is revoked. Invitation delivery remains future work; registered-email sharing is currently immediate. Mobile use on a physical device still requires a manual pass; production SMTP and deployment remain pending.
