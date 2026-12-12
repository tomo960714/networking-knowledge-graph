# Deployment (invite-only alpha)

**Status: prepared, not deployed.** This guide describes how the
application is meant to run for a small invite-only alpha, and the checks
that must pass first. No hosting project exists yet; none of the hosted
checks below has been run. Nothing here is a claim that the application is
production-ready.

Real project references, URLs, account names and credentials are never
written into this repository.

## 1. Environments

Three Supabase projects, never mixed:

| Environment | Database | Application | Configuration |
| --- | --- | --- | --- |
| Personal | Personal project | `npm run dev` (localhost) | `.env.local` |
| Testing | Dedicated test project | `npm run dev:qa`, browser and hosted verification | `.env.e2e.local` |
| Alpha | Separate alpha project (Frankfurt) | Vercel (Hobby), default `*.vercel.app` domain | Vercel **Production** variables only |

- Data is never copied between projects; the alpha project gets the
  schema from the migrations in `supabase/migrations/`, applied manually
  with their pre-check and verification scripts.
- The hosted verification scripts target the test project (or `.env.local`)
  and are not pointed at the alpha project.
- The application needs exactly two variables:
  `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
  Only a publishable key (`sb_publishable_…`) is accepted; secret and
  legacy keys are refused at startup. No secret key, service-role key or
  database password is given to the hosting platform.
- Preview deployments are not built ("Only build production") and have no
  variables, so an accidental preview fails with "Supabase is not
  configured" instead of reaching a database. Preview access protection
  stays enabled.

## 2. Hosting configuration (in the repository)

- `package.json` `engines.node`: **`24.x`** (the platform otherwise picks
  its newest default major; all verification ran on Node 24).
- `vercel.json`: function region **`fra1`** (Frankfurt), next to the
  database. The Hobby plan allows one region. If the platform refuses
  `fra1` on Hobby, that is a deployment configuration issue to resolve
  before going live — not a reason to fall back to the default US region
  silently.
- Build: the default `npm run build` on the platform (cloud build). The
  first cloud build is the production-build verification of the current
  code; a local production build is not part of this process.
- Production branch: `main`. Every push to `main` deploys, so push only
  after `npm run check` passes, and apply backward-compatible migrations to
  the alpha database **before** pushing code that needs them.
- Rollback: the platform's instant rollback returns to the previous
  deployment (and pauses automatic promotion until a deployment is promoted
  again). The database is never rolled back automatically; fix forward
  with a new migration.

## 3. Supabase Auth settings (alpha and test projects)

Set manually in each project (Authentication settings):

- Email provider **enabled**; email/password sign-in allowed.
- New user sign-ups **disabled**; anonymous sign-ins disabled. Accounts
  are created by the project owner (auto-confirmed).
- Minimum password length **12**; password requirements **lower-case,
  upper-case letters and digits** (the same policy the application checks).
- **Require current password when updating: enabled.** The Auth server
  itself then refuses a password change without the correct current
  password — also for requests that bypass the application.
- **Secure password change (email reauthentication): disabled.** No email
  delivery is configured; with it enabled, changes by sessions older than
  24 hours would require an emailed code.
- Access-token lifetime: the default (1 hour).
- Site URL and redirect URLs: the deployed address (no email links are
  used, but they should be correct).
- API: exposed schema `public`; Max rows 1000.

## 4. Password change

Signed-in users change their password on **Account** (`/account`, next to
Sign out in the navigation). There is no password recovery by email; a
forgotten password is reset by the project owner after verifying the
user's identity out of band.

- The Server Action `changePassword` (`src/app/actions/account.ts`) changes
  only the signed-in user's own password: the account comes from the
  verified session; no email address or user id is read from the form.
- The new password is checked on the server (at least 12 characters,
  upper-case and lower-case letters and digits, at most 72 UTF-8 bytes,
  different from the current one, equal to its confirmation). Passwords
  are never trimmed or normalized.
- The current password is verified by Supabase Auth (`updateUser` with
  `current_password`), not by the application. If the hosted setting does
  not enforce it, onboarding is blocked (see section 7). The setting was
  found **disabled** on the test project, so it must be checked on every
  project.
- Outcomes:
  - **Not changed** (validation, wrong current password, rate limit, weak
    password, expired session): a fixed message; nothing else happens.
  - **Changed, other sessions signed out**: confirmation.
  - **Changed, signing out the other sessions not confirmed**: the message
    still says the password was changed, and asks the user to sign out on
    other devices.
  - **Uncertain** (no usable answer from Auth or a lost connection): the
    password may or may not have changed. The user is told not to resubmit
    but to test the new password, then the old one, in a private window.
    Nothing is retried automatically.
- After a confirmed change the other sessions are signed out
  (`signOut({ scope: "others" })`); the current session stays.
  **Already-issued access tokens are not revoked**: another device may
  keep working for up to the access-token lifetime (1 hour), but can no
  longer refresh its session or sign in with the old password.
- Password values are never logged, returned, stored in application state,
  URLs or browser storage, or registered as unsaved drafts. The form's
  fields are cleared after each submission.
- Raw Auth error messages are never shown.

## 5. Security headers

Set for every path in `next.config.ts` from `src/lib/security/headers.ts`:

| Header | Value |
| --- | --- |
| `Content-Security-Policy` | `frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'` |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` |

**Local check (December 2026):** all five headers were present with the
approved values in an HTTP 200 response from the QA development server.
The deployed response (including HSTS) is still to be checked.

**Limitations:** the Content-Security-Policy is deliberately limited. It
prevents framing (clickjacking), `<base>` injection, plugins and form
submission to other origins, but it does **not** restrict scripts, styles
or connections, so it is **not comprehensive protection against
cross-site scripting**. A script-restricting policy needs per-request
nonces and browser testing (deferred). `Strict-Transport-Security` is not
set by the application; the platform's deployed headers are inspected
first.

### Deployed-response check

On the deployed address (signed out), e.g. `curl -sSI https://<app>/login`:

1. All five headers above are present with exactly these values.
2. Record whether `strict-transport-security` is present and its value
   (decides whether the application must add HSTS).
3. The same headers are present on a protected path's redirect
   (`/dashboard` → `/login?next=…`) and on a static asset
   (`/_next/static/…`, taken from the page source).
4. `http://` redirects to `https://`.
5. In the browser: sign-in, navigation, the network graph, a Server
   Action (edit an entry), external LinkedIn links and printing still work;
   the console shows no CSP violation.

## 6. Manual password-change QA (owner, test project)

**Result (December 2026): passed, 15/15 checks** on the test project with
the manual QA account, including other-session revocation and narrow-screen
usability.

With `npm run dev:qa` and the dedicated manual QA account, after the Auth
settings of section 3 are set on the test project. Use a separate browser
profile; record pass or fail only, never the passwords.

1. **Correct current password accepted:** Account → change → "Your password
   was changed…"; the fields are empty afterwards.
2. **Incorrect current password refused:** "Your current password is
   incorrect…"; focus on Current password; password unchanged.
3. **Confirmation mismatch refused** before any request (field message).
4. **Rules:** an 11-character or digit-free new password is refused with a
   field message.
5. **Old password fails** on a fresh sign-in (private window).
6. **New password succeeds** on a fresh sign-in.
7. **Current session** keeps working after the change (navigate, edit).
8. **Other session:** a second, already signed-in browser cannot refresh
   its session after the change — it is asked to sign in again at the
   latest after about an hour (or immediately on reload once its access
   token has expired). It cannot sign in with the old password.
9. **Repeat:** change the password again (back to a new value) — works.
10. **Narrow screen (≈375 px):** Account appears next to Sign out in the
    top bar without breaking the navigation; the form is usable; labels
    and messages are readable; focus is visible when tabbing.

## 7. Direct Auth API check (owner, test project, before onboarding)

This establishes that **Supabase itself** refuses a password update without
the correct current password. The application's form cannot prove that: it
is only one client of the Auth API. The script is run once by the owner
against the **test project** with the dedicated **manual QA account**
(`manual-qa@example.invalid`), using only the publishable key. It never
uses a secret key. **A blocker result means: do not onboard testers.**

What the script does:

- **Target:** it validates the target with the same checks as
  `npm run dev:qa` (`validateQaEnv` in `scripts/dev-qa-env.ts`):
  - the URL comes from `.env.e2e.local` and must be exactly
    `https://<ref>.supabase.co`;
  - the personal project in `.env.local` is excluded;
  - the key must be an `sb_publishable_…` key;
  - `CONFIRM_TEST_PROJECT` must match the test project's reference.

  It prints no URL, reference or key, and sends nothing until every check
  passes.
- **Passwords:** read without echo, never trimmed. The candidate is
  entered twice and must:
  - differ from the current password;
  - meet the policy: at least 12 characters; upper-case, lower-case and
    digits; at most 72 bytes.
- **No secrets in process arguments:**
  - Passwords and tokens never appear in any program's arguments.
  - Request bodies are built by `jq` from file descriptors (`--rawfile`).
  - `curl` reads its headers (`-H @file`) and bodies (`--data-binary @file`)
    from file descriptors fed by Bash's built-in `printf`, which starts no
    separate program.
  - No temporary files are written; responses stay in shell variables.
  - Only HTTP status codes and Auth error codes are printed, never a
    response body.
- **Fail-closed sequence** (5 steps):
  1. Sign in with the current password. Anything but `200` with a token
     ends the run with nothing else sent.
  2. Update **without** a current password.
  3. Update with a **wrong** current password.
  4. Sign in with the candidate password; it must be refused.
  5. Sign in with the current password; it must still work.

  Steps 2 and 3 count as passed only if the refusal carries a
  current-password error code. Every other answer stops the run before any
  further request. That includes:
  - a rate limit;
  - a session, transport or server error;
  - a malformed request;
  - a password-policy refusal;
  - a reauthentication requirement;
  - an unknown code.

  A success (`2xx`) in step 2 or 3 also stops immediately: it means the
  password **was changed** to the candidate.
- **Clean-up**, on normal completion, on an error and on Ctrl-C:
  - Each session the script created is signed out with `scope=local`, so
    your browser sessions are kept.
  - The password, token and response variables are cleared.
  - Terminal echo is restored.

Requirements: Bash, `curl` (7.55 or later), `jq` (1.6 or later) and the
project's Node 24. No new dependencies.

**Preparation:** pick a candidate password that meets the policy and **save
it in your password manager first**. If enforcement is missing, the QA
account's password becomes that value.

**Run:** save the script outside the repository, e.g. as
`~/auth-current-password-check.sh`. Then, from the repository root:

```bash
CONFIRM_TEST_PROJECT=<test-project-ref> bash ~/auth-current-password-check.sh
```

```bash
#!/usr/bin/env bash
# One-time check: Supabase Auth must refuse password updates without the
# correct current password. Test project + manual QA account only.
# Exit codes: 0 = PASS, 1 = stopped / inconclusive, 2 = BLOCKER (enforcement missing).
set -uo pipefail                      # no `set -e`: every failure is handled explicitly
umask 077

QA_EMAIL="manual-qa@example.invalid"
WRONG_CURRENT="Wrong-Synthetic-Value-0"   # synthetic, deliberately incorrect
CURRENT_PW_CODES=" current_password_required current_password_mismatch current_password_invalid "

SB_URL="" SB_KEY="" QA_PW="" QA_NEW="" QA_NEW2="" TOKEN="" STATUS="" BODY="" CODE=""
SESSIONS=()                           # access tokens of sessions this script created

# ---- helpers (Bash built-ins only, so secrets never become process arguments) ----
headers() {                           # $1 = access token or empty
  printf 'apikey: %s\nContent-Type: application/json\n' "$SB_KEY"
  if [ -n "$1" ]; then printf 'Authorization: Bearer %s\n' "$1"; fi
}

api() {                               # $1 method, $2 path, $3 JSON body or "", $4 token or ""
  local out rc args=(-sS --max-time 20 -X "$1" -w '\n%{http_code}' -H @/dev/fd/3)
  if [ -n "$3" ]; then args+=(--data-binary @/dev/fd/4); fi
  out=$(curl "${args[@]}" "$SB_URL$2" 3< <(headers "$4") 4< <(printf '%s' "$3") 2>/dev/null); rc=$?
  if [ "$rc" -ne 0 ]; then STATUS="000"; BODY=""; CODE=""; return; fi
  STATUS=${out##*$'\n'}; BODY=${out%$'\n'*}; out=""
  CODE=$(printf '%s' "$BODY" | jq -r 'if type == "object" then (.error_code // .error // "") else "" end' 2>/dev/null)
}

signin() {                            # $1 password → STATUS, CODE, TOKEN (records the session)
  local body
  body=$(jq -cn --arg e "$QA_EMAIL" --rawfile p /dev/fd/5 '{email: $e, password: $p}' 5< <(printf '%s' "$1"))
  api POST "/auth/v1/token?grant_type=password" "$body" ""
  body=""; TOKEN=""
  if [ "$STATUS" = "200" ]; then
    TOKEN=$(printf '%s' "$BODY" | jq -r '.access_token // empty' 2>/dev/null)
    if [ -n "$TOKEN" ]; then SESSIONS+=("$TOKEN"); fi
  fi
  BODY=""
}

update() {                            # $1 JSON body (built from fds) → STATUS, CODE
  api PUT "/auth/v1/user" "$1" "${SESSIONS[0]}"
  BODY=""
}

cleanup() {
  local t
  stty echo 2>/dev/null
  if [ -n "$SB_URL" ]; then
    for t in "${SESSIONS[@]}"; do
      api POST "/auth/v1/logout?scope=local" "" "$t"
      echo "  verification session signed out: HTTP $STATUS (expected 204)"
    done
  fi
  SESSIONS=(); unset QA_PW QA_NEW QA_NEW2 TOKEN BODY SB_KEY SB_URL t
}
trap cleanup EXIT
trap 'echo; echo "STOP: interrupted."; exit 1' INT TERM HUP

stop()    { echo "STOP: $*"; exit 1; }
blocker() { echo "BLOCKER: $*"; echo "Do not onboard testers. Record the result; keep the candidate password."; exit 2; }

explain() {                           # unrelated refusals → inconclusive, with the reason
  case "$STATUS" in
    000) echo "no answer (network failure or timeout)"; return ;;
    429) echo "rate limited (wait 5 minutes, then rerun)"; return ;;
    5??) echo "Auth server error ($STATUS)"; return ;;
  esac
  case "$CODE" in
    over_request_rate_limit) echo "rate limited (wait 5 minutes, then rerun)" ;;
    bad_jwt|no_authorization|session_not_found|session_expired|user_not_found)
      echo "the verification session was refused ($STATUS $CODE), not the password" ;;
    reauthentication_needed|reauth_nonce_missing|reauthentication_not_valid)
      echo "'Secure password change' appears to be ON ($CODE): turn it off and rerun" ;;
    weak_password|same_password) echo "refused by the password policy ($CODE), not by the current-password check" ;;
    validation_failed|bad_json) echo "malformed request ($STATUS $CODE)" ;;
    *) echo "unrecognised refusal: HTTP $STATUS, code '${CODE:-none}' (report these two values)" ;;
  esac
}

check_refused() {                     # $1 label, $2 = "wrong" if invalid_credentials also counts
  if [[ "$STATUS" == 2?? ]]; then
    blocker "$1 was ACCEPTED (HTTP $STATUS). Current-password enforcement is NOT active; the QA account's password is now the candidate."
  fi
  if [ -n "$CODE" ] && { [[ "$CURRENT_PW_CODES" == *" $CODE "* ]] || { [ "$2" = "wrong" ] && [ "$CODE" = "invalid_credentials" ]; }; }; then
    echo "  PASS: refused (HTTP $STATUS $CODE)"
  else
    stop "$1: inconclusive: $(explain). No further requests were sent."
  fi
}

policy_ok() {                         # $1 candidate (checked byte-wise, like the server)
  local LC_ALL=C.UTF-8 chars bytes
  chars=${#1}
  bytes=$(LC_ALL=C; printf '%s' "${#1}")
  [ "$chars" -ge 12 ] && [ "$bytes" -le 72 ] || return 1
  LC_ALL=C
  [[ "$1" == *[a-z]* && "$1" == *[A-Z]* && "$1" == *[0-9]* ]]
}

# ---- 0. target (same checks as `npm run dev:qa`; prints no values) ----
[ -f scripts/dev-qa-env.ts ] && [ -f e2e/support/env.ts ] || stop "run this from the repository root."
TARGET=$(node --input-type=module -e '
  import { existsSync, readFileSync } from "node:fs";
  import { parseEnv } from "node:util";
  const { unquotedHashKeys } = await import("./e2e/support/env.ts");
  const qa = await import("./scripts/dev-qa-env.ts");
  const read = (f) => { if (!existsSync(f)) return null; const t = readFileSync(f, "utf8"); return { values: parseEnv(t), hashKeys: unquotedHashKeys(t) }; };
  try {
    const test = read(".env.e2e.local");
    const env = qa.validateQaEnv(test?.values ?? null, test?.hashKeys ?? [], read(".env.local")?.values ?? null, process.env.CONFIRM_TEST_PROJECT);
    process.stdout.write(`${env.url}\n${env.publishableKey}`);
  } catch (e) { console.error(e instanceof Error ? e.message : "configuration error"); process.exit(1); }
') || stop "target validation failed (message above). Nothing was sent."
SB_URL=${TARGET%%$'\n'*}; SB_KEY=${TARGET#*$'\n'}; TARGET=""
[[ "$SB_URL" =~ ^https://[a-z0-9]{16,40}\.supabase\.co$ ]] || stop "unexpected project URL format."
[[ "$SB_KEY" =~ ^sb_publishable_[A-Za-z0-9_-]+$ ]] || stop "the key is not a modern publishable key."
echo "Target: test project confirmed (CONFIRM_TEST_PROJECT matches .env.e2e.local; personal project excluded)."
echo "Account: $QA_EMAIL"

# ---- passwords (no echo, never trimmed) ----
IFS= read -rsp "Current password: " QA_PW; echo
IFS= read -rsp "Candidate new password (already saved in your password manager): " QA_NEW; echo
IFS= read -rsp "Candidate again: " QA_NEW2; echo
[ -n "$QA_PW" ] || stop "no current password entered."
[ "$QA_NEW" = "$QA_NEW2" ] || stop "the two candidate entries differ."
QA_NEW2=""
[ "$QA_NEW" != "$QA_PW" ] || stop "the candidate equals the current password."
[ "$QA_PW" != "$WRONG_CURRENT" ] || stop "the current password equals the synthetic wrong value; change it first."
policy_ok "$QA_NEW" || stop "the candidate does not meet the policy (12+ characters; upper-case, lower-case and digits; at most 72 bytes)."
echo "Candidate checks: OK (confirmed, differs from current, meets the policy)."

# ---- 1. sign in with the current password (fail closed) ----
echo "[1/5] Sign in with the current password"
signin "$QA_PW"
if [ "$STATUS" != "200" ] || [ -z "$TOKEN" ]; then
  case "$CODE" in invalid_credentials|invalid_grant) stop "sign-in refused: wrong current password or account (HTTP $STATUS). Nothing else was sent." ;; esac
  stop "sign-in failed: $(explain). Nothing else was sent."
fi
echo "  OK (HTTP 200)"

# ---- 2. update WITHOUT current password ----
echo "[2/5] Password update WITHOUT the current password"
update "$(jq -cn --rawfile n /dev/fd/5 '{password: $n}' 5< <(printf '%s' "$QA_NEW"))"
check_refused "Update without current password" ""

# ---- 3. update with a WRONG current password ----
echo "[3/5] Password update with a WRONG current password"
update "$(jq -cn --rawfile n /dev/fd/5 --arg c "$WRONG_CURRENT" '{password: $n, current_password: $c}' 5< <(printf '%s' "$QA_NEW"))"
check_refused "Update with wrong current password" "wrong"

# ---- 4. the candidate must NOT work ----
echo "[4/5] Sign in with the candidate (must be refused)"
signin "$QA_NEW"
if [ "$STATUS" = "200" ]; then blocker "the candidate password works: the password was changed despite the refusals."; fi
case "$CODE" in
  invalid_credentials|invalid_grant) echo "  PASS: refused (HTTP $STATUS $CODE)" ;;
  *) stop "candidate sign-in inconclusive: $(explain)." ;;
esac

# ---- 5. the current password must still work ----
echo "[5/5] Sign in with the current password (must still work)"
signin "$QA_PW"
if [ "$STATUS" = "200" ] && [ -n "$TOKEN" ]; then
  echo "  PASS: still works (HTTP 200)"
else
  stop "current-password sign-in did not succeed: $(explain). Check the account in the app before anything else."
fi

QA_PW=""; QA_NEW=""
echo "RESULT: PASS: Supabase Auth refused both password updates; the password is unchanged."
exit 0
```

**Expected output (pass):**

```text
Target: test project confirmed (CONFIRM_TEST_PROJECT matches .env.e2e.local; personal project excluded).
Account: manual-qa@example.invalid
Current password:
Candidate new password (already saved in your password manager):
Candidate again:
Candidate checks: OK (confirmed, differs from current, meets the policy).
[1/5] Sign in with the current password
  OK (HTTP 200)
[2/5] Password update WITHOUT the current password
  PASS: refused (HTTP 400 current_password_required)
[3/5] Password update with a WRONG current password
  PASS: refused (HTTP 400 current_password_mismatch)
[4/5] Sign in with the candidate (must be refused)
  PASS: refused (HTTP 400 invalid_credentials)
[5/5] Sign in with the current password (must still work)
  PASS: still works (HTTP 200)
RESULT: PASS: Supabase Auth refused both password updates; the password is unchanged.
  verification session signed out: HTTP 204 (expected 204)
  verification session signed out: HTTP 204 (expected 204)
```

The exact status and error codes in steps 2 and 3 come from the Auth
server. The script accepts only `current_password_required`,
`current_password_mismatch` or `current_password_invalid`; step 3 also
accepts `invalid_credentials`. Record the codes shown.

**Other outcomes:**

- **`STOP: …` (exit 1): inconclusive.** Nothing after the failing step was
  sent. The message names the cause:
  - wrong configuration or target;
  - sign-in refused;
  - rate limit;
  - network or server error;
  - "Secure password change" still on;
  - a policy refusal;
  - an unrecognised code (report its status and code).

  Fix the cause and rerun. If step 5 fails, sign in through the app with
  the current password, then with the candidate, before anything else.
- **`BLOCKER: …` (exit 2): enforcement is missing.** The QA account's
  password is now the candidate. Do not onboard testers, keep the
  candidate in the password manager, and report the result.
- **Sign-out lines:** at the end of a run, one line is printed per session
  the script created (one after a stop at step 1–3, two after a full run).
  `204` is expected. Your browser sessions are not affected.

**Result on the test project (December 2026): PASS.**
- The first run found "Require current password when updating"
  **disabled**: the unauthorized update was accepted (HTTP 200). This was
  a hosted configuration gap, not an application defect.
- After the setting was enabled, the rerun passed:
  - sign-in `200`;
  - missing current password `400 current_password_required`;
  - wrong current password `400 current_password_invalid`;
  - candidate sign-in `400 invalid_credentials`;
  - original password `200`;
  - both verification sessions signed out (`204`);
  - password unchanged.
- **The alpha project needs the same setting**, and this check must be
  repeated there, with a disposable account and adapted targeting, before
  onboarding (section 11.8).

## 8. Backups and restore (prepared, not yet rehearsed)

The Free plan has no provider backups. Paused Free projects can currently
be restored from the dashboard for a limited period (one year, according
to Supabase's documentation at the time of writing); that is not a backup
and does not replace independent exports.

- **What:** a manual export of roles, schema and data with the Supabase CLI
  (`supabase db dump`), **including the `auth` schema** (`auth.users` and
  `auth.identities`) — without them, restored rows would have no owner and
  nobody could sign in.
- **When:** weekly while testers are active, before every migration and
  before ending the alpha. Keep the **four** most recent exports, encrypted,
  outside the repository; only the owner has access.
- **Restore rehearsal:** required before the exports are called backups.
  Never into the personal database and never over a populated alpha
  database. The exact procedure (export, encryption, scratch target and
  checks) is reviewed and run during deployment acceptance; until it
  passes, recoverability is **not** promised.
- **Testers** are told that alpha data may be lost.
- **Leaving testers** are offered an export and deletion of their data;
  testers who continue keep their data. Deleted accounts remain in older
  exports until those rotate out; a restore must not reintroduce an
  account deleted on request.

## 9. Account deletion

Deleting a user in the Supabase dashboard removes their data by cascade.
**Not yet verified:** an account that owns a custom relationship type still
used by its own relationships may be refused (`ON DELETE RESTRICT` on
`relationships.type_id`). Custom types cannot be created in the
application, so this is unlikely; it is checked with a disposable account
during deployment acceptance, before relying on account deletion.

## 10. Remaining before inviting testers

1. ~~Manual password QA (section 6)~~ — passed 15/15. ~~Direct Auth API
   check (section 7) on the test project~~ — passed.
2. Alpha project set up per section 11 (Frankfurt; migrations, pre-checks
   and verification scripts; Auth settings of section 3, including
   **Require current password**).
3. Hosting set up; first cloud build succeeds on Node 24 in `fra1`.
4. Deployed acceptance: headers (section 5), authentication, password
   change including the direct Auth API check **on the alpha project**, two-account isolation
   (including direct API requests), core smoke test, account deletion
   (section 9), removal of all disposable data.
5. Backup export and restore rehearsal (section 8).
6. Tester notice and onboarding (privacy wording not yet finalized).

## 11. Alpha Supabase setup checklist (owner-operated)

Every step is done by the project owner in the Supabase dashboard. Record
pass or fail per step without values (no URLs, references, keys or
passwords). If any step does not match, stop and investigate; do not retry
with changes. No migration is modified.

### 11.1 Pause the testing project safely

Free organizations allow two active projects: personal + alpha.

1. Preconditions:
   - manual password QA and the direct Auth API check have passed on the
     test project (both done);
   - no `npm run dev:qa` server or verification script is running.
2. Open the project whose reference equals the value you use for
   `CONFIRM_TEST_PROJECT`, and confirm its name is the **test** project,
   not personal.
3. Project Settings → General → **Pause project** → confirm.
4. Expect status **Paused**; the personal project stays active.
   - Data, Auth settings and the manual QA account are kept.
   - Restoring is possible from the dashboard within the documented window.
   - `.env.e2e.local` stays unchanged. Commands that use it fail while the
     project is paused.

### 11.2 Create the alpha project

1. New project in the **Free** organization:
   - name, e.g. `networking-alpha`, distinct from personal and test;
   - region **Central EU (Frankfurt)**, which cannot be changed later;
   - a strong, unique database password stored in the password manager.
2. Data API **enabled**.
   - If offered, "automatically expose new tables" may stay at its
     default. The migrations revoke and grant privileges explicitly, and
     `01_verify_schema.sql` checks the result.
3. Wait until the project is healthy.
4. From now on, check that the dashboard header shows the **alpha** project
   before every SQL Editor run.

### 11.3 Apply the migrations (SQL Editor, in this exact order)

Paste each file's full contents from the committed repository.

The SQL Editor shows only the **last** result when several statements run
together. Run each numbered query of the pre-checks **separately**: select
it and run the selection.

| Step | File | Expected result |
| --- | --- | --- |
| 1 | `supabase/verification/00_precheck.sql` | Query 1: `postgres_15_or_newer` = `true`. Query 2 (name collisions): **no rows**. Query 3: `has_anon_role`, `has_authenticated_role`, `has_auth_uid` all `true`. |
| 2 | `supabase/migrations/20261128120000_initial_schema.sql` | "Success. No rows returned". It is one transaction: on any error nothing is applied. |
| 3 | `supabase/verification/01_verify_schema.sql` | **19 rows, all PASS** |
| 4 | `supabase/verification/02_verify_integrity.sql` | An intentional **ERROR** whose message starts with `VERIFICATION FINISHED: 38 passed, 0 failed`. All temporary rows, including two temporary auth users, are rolled back. |
| 5 | `supabase/verification/10_precheck_follow_ups.sql` | Query 1: `true`. Query 2: **no rows**. Query 3: every column `true`. Query 4 (row counts): all `0` except `relationship_types` = **7** (the built-in types). |
| 6 | `supabase/migrations/20261130120000_follow_ups.sql` | "Success. No rows returned" (one transaction). |
| 7 | `supabase/verification/11_verify_follow_ups_schema.sql` | **21 rows, all PASS**. Checks 18–20 list the roles holding EXECUTE in the details column. |
| 8 | `supabase/verification/01_verify_schema.sql` (again) | Still **19 rows, all PASS** |
| 9 | `supabase/verification/12_verify_follow_ups_integrity.sql` | An intentional **ERROR** starting with `VERIFICATION FINISHED: 38 passed, 0 failed`; all rolled back. |
| 10 | Query 4 of `10_precheck_follow_ups.sql` (again) | The same counts as in step 5. Authentication → Users: **no users**. |

There is no seed data. Nothing is copied from the personal or test project.

### 11.4 Authentication configuration

Under Authentication (Sign In / Providers → Email, and the related
password and security settings):

- **Email provider: enabled.**
- **Allow new users to sign up: OFF.** There is no public registration;
  accounts are created by the owner.
- **Anonymous sign-ins: OFF.**
- **Confirm email:** leave at the default. Accounts are created with
  *Auto Confirm User*.
- **Minimum password length: 12.**
- **Password requirements: lowercase, uppercase letters and digits.**
- **Require current password when updating: ON** (mandatory).
- **Secure password change (email reauthentication): OFF.**
- Access-token (JWT) lifetime: the default, **3600 s**.
- Leaked-password protection: not available on Free; leave it.
- Email templates and SMTP: no change (no email flows are used).
- URL configuration (Site URL, redirect URLs): set to the deployed
  `https://<app>.vercel.app` address in the hosting step. They are unused
  until then.

Save each section and reload the page to confirm that every value stuck.

### 11.5 API configuration

- Data API: exposed schemas include **`public`**.
- **Max rows: 1000** (the application pages beyond it).
- Do not create, copy or reveal the secret key except for the reset check
  in 11.7.

### 11.6 Obtain the alpha URL and publishable key

- **Project URL:** `https://<ref>.supabase.co`, from Project Settings →
  Data API or the Connect dialog.
- **Publishable key:** Project Settings → API Keys → the key starting with
  `sb_publishable_`. Never the secret key, and never a legacy anon or
  service_role key.
- Store both in the password manager entry for the alpha project.
  - They go **only** into the hosting platform's Production variables
    (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`) in
    the hosting step.
  - Do not write them into `.env.local`, `.env.e2e.local` or any file in
    the repository.

### 11.7 Check the owner-assisted password reset

Use a disposable account, before any tester exists:

1. Authentication → Users → **Add user**:
   - `alpha-reset-check@example.invalid`;
   - a random password meeting the policy;
   - *Auto Confirm User*.
2. Open the user. Determine whether the dashboard offers **setting a new
   password** directly, and record yes or no.
   - **Yes:** set a new random temporary password and record whether the
     dashboard confirms it.
   - **No:** the fallback is a one-off Admin API call from the owner's
     terminal (`PUT /auth/v1/admin/users/<id>` with a body containing the
     password).
     - The project's secret key is copied for this call only.
     - Pass it, and the password, on standard input (not as command
       arguments), as in section 7.
     - The key is never stored.
     - Expected: HTTP `200`.
3. Sign-in with the temporary password is confirmed in deployment
   acceptance, on the deployed sign-in page. After signing in, change the
   password on Account. Keep the disposable account until then, and delete
   it during acceptance clean-up.
4. Never delete and re-create a user to reset a password: that destroys the
   user's data. Never edit `auth.users` in SQL.

### 11.8 Current-password enforcement on the alpha project

- The setting in 11.4 is mandatory. On the test project it was initially
  **off** and an unauthorized update succeeded, until it was enabled.
- Repeat the direct Auth API check (section 7) against the alpha project,
  with a disposable account, **before onboarding**. The section-7 script
  only targets the test project; an alpha variant with equivalent target
  checks is prepared before deployment acceptance.
- Expected: missing current password → `400 current_password_required`;
  wrong current password → `400 current_password_invalid`; candidate
  refused; original works.

### 11.9 Completion criteria (before the hosting step)

- [ ] Test project paused; personal active; alpha active.
- [ ] Alpha project on Free, in Frankfurt, distinctly named; database
      password stored.
- [ ] Steps 1–10 of 11.3 matched exactly (19 PASS; 38 passed / 0 failed;
      21 PASS; 19 PASS; 38 passed / 0 failed; counts unchanged; no users).
- [ ] Auth settings of 11.4 saved and re-read, including sign-ups OFF,
      password policy and **Require current password ON**.
- [ ] API settings of 11.5.
- [ ] URL and publishable key stored only in the password manager.
- [ ] Reset method decided (dashboard or Admin API), with its result
      recorded; disposable account kept for acceptance.
- [ ] No tester accounts exist yet.
