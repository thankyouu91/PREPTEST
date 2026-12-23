#!/usr/bin/env bash
# The whole suite in one command — for the autonomous session and for people.
# Installs dependencies if missing, starts and stops the server, exits non-zero on red.
set -uo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-3000}"
fail=0
# Time each step. The suite once passed fifteen minutes with nobody able to say
# which part ate them, because the log did not say. Printed, the next slow step tells on itself.
STEP_T0=0
STEP_NAME=''
declare -a STEP_TIMES=()
_close_step() {
  [ -z "$STEP_NAME" ] && return 0
  STEP_TIMES+=("$(( SECONDS - STEP_T0 ))s  $STEP_NAME")
  STEP_NAME=''
}
step() {
  _close_step
  STEP_NAME="$1"; STEP_T0=$SECONDS
  printf '\n\033[1m== %s ==\033[0m\n' "$1"
}
note() { printf '   %s\n' "$1"; }

step "Dependency"
if [ ! -d node_modules ] || [ ! -d node_modules/express ]; then
  note "node_modules missing, installing…"
  npm install --no-audit --no-fund || { echo "npm install FAILED"; exit 1; }
else
  note "node_modules already present"
fi

step "Build CSS"
npm run build || fail=1

# No password is written in the repository. An ADMIN_PASSWORD you have already
# set is KEPT. Running the test suite must not quietly change the
# password you use to sign in. Only when there is none does it make one up, reset
# the account and say so — otherwise the admin steps could not sign in at all.
if [ -z "${ADMIN_PASSWORD:-}" ]; then
  export ADMIN_PASSWORD="Verify-$(node -e "console.log(require('crypto').randomBytes(9).toString('base64url'))")"
  node scripts/accounts.js reset-admin "$ADMIN_PASSWORD" >/dev/null 2>&1 \
    && note "administrator password reset for this run: $ADMIN_PASSWORD" \
    && note "(export ADMIN_PASSWORD before running to keep your own)"
fi

step "The gate's own machinery (retry, worker pool, CSRF warm-up)"
node scripts/test-harness.mjs || fail=1

step "Async discipline (every query awaited, every router wrapped)"
node scripts/test-async.mjs || fail=1

step "PostgreSQL schema (step one of the move off SQLite)"
# Best effort: start a throwaway cluster when this machine has the binaries.
# The check needs a REAL server — a translation that merely looks right is what
# it exists to catch — but a laptop without PostgreSQL must still be able to run
# the suite, so a failure here is a loud skip inside the test, not a red gate.
if [ -z "${PG_URL:-}" ]; then
  eval "$(bash scripts/pg-dev.sh 2>/dev/null)" || true
fi
node scripts/test-pg-schema.mjs || fail=1

step "PostgreSQL driver (same answers as SQLite, placeholders, transactions)"
# Shares the cluster the step above started. Skips just as loudly without one:
# the SQL-rewriting half needs no server and always runs, and the half that
# talks to a real Postgres says plainly that it did not.
node scripts/test-pg-driver.mjs || fail=1

step "PostgreSQL, the application's own queries (dialect faults a driver test cannot see)"
# The driver proves the four verbs; this proves the several hundred statements
# written on top of them parse and answer on the other engine. Every fault it
# has found was a query that had been correct for months.
node scripts/test-pg-app.mjs || fail=1

step "Account rescue"
node scripts/test-accounts.js || fail=1

step "Admin second factor (RFC 6238 vectors, enrolment, sign-in)"
node scripts/test-totp.mjs || fail=1

# Its own scratch database: it writes rows until a spending ceiling is reached,
# and leaving those in data/prep.sqlite would start the NEXT run halfway there.
step "The spending ceiling (counted before the call, two limits, rolling window)"
node scripts/test-ai-budget.mjs || fail=1

step "Start the server"
pkill -f 'node server\.js' 2>/dev/null || true
sleep 0.5
# The suite signs in wrongly on purpose several times a run — proving that a
# refused sign-in says the same thing whether or not the account exists. Five of
# those against one key is a 15-minute lockout, and since 2026-08-12 the lockout
# lives in the DATABASE rather than in process memory, so it now SURVIVES between
# runs and accumulates. Running the gate a few times in a quarter of an hour then
# turns a 401 into a 429 and the suite goes red for a reason that has nothing to
# do with the code. Same family as the three env ceilings raised below; the fix
# is the same shape — start each run from a known throttle state, in this test
# database only. Nothing in the product clears these.
# Everything the test database needs before the server starts. In a FILE, not
# a `node -e "…"`: the shell ate the quotes and the backticks of the version
# that lived here, and `2>/dev/null || true` meant it failed in silence.
# Allowed to fail without stopping the run, but it says so.
node scripts/gate-setup.mjs || note "gate setup did not complete; later steps may fail"
# A throwaway sealing key for this run, so the marking suite can store one at all.
# Never a fixed value: a key written into a repository is not a key.
export TOKEN_ENCRYPTION_KEY="${TOKEN_ENCRYPTION_KEY:-$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")}"
# The sign-in lockout is deliberately NOT raised here: test-totp and test-admin
# drive wrong passwords on throwaway names, and the lockout must keep working.
# 300 writes a minute per session is generous for a person and not for a suite,
# which is ONE session doing hundreds back to back. Raised here only.
WRITE_PER_MIN=5000 node server.js > /tmp/prep-verify-server.log 2>&1 &
SERVER_PID=$!
cleanup() { kill "$SERVER_PID" 2>/dev/null || true; }
trap cleanup EXIT

for i in $(seq 1 30); do
  if curl -fsS -o /dev/null "http://localhost:$PORT/"; then break; fi
  sleep 0.5
done
if ! curl -fsS -o /dev/null "http://localhost:$PORT/"; then
  echo "Server would not start. Log:"; tail -20 /tmp/prep-verify-server.log; exit 1
fi
note "server ready on port $PORT"

step "The container does not stay in Hong Kong, and markers start when papers queue up"
node scripts/test-container-region.mjs || fail=1

step "Lifecycle and health (crash exits non-zero, SIGTERM drains, /healthz)"
node scripts/test-health.mjs || fail=1

step "Serving and tuning (a cached page still mints a fresh nonce; SQLite pragmas)"
node scripts/test-serving.mjs || fail=1

step "Admin API"
node scripts/test-admin.mjs || fail=1

step "Test builder (writing questions where the part is built)"
node scripts/test-builder.mjs || fail=1

step "Service worker (a deploy reaches the browser; the shell still opens offline)"
node scripts/test-sw.mjs || fail=1

step "Candidate entry (a code typed on the home page) and the PWA shell"
node scripts/test-auth.mjs || fail=1

step "Public catalogue (/api/catalog) and the one-page site"
node scripts/test-catalog.mjs || fail=1

step "Tenancy (no unique key or upsert on a learner's table leaves the learner out)"
node scripts/test-tenancy.mjs || fail=1

step "Exam recordings (every mp3 decodes, and runs at a speaking pace)"
node scripts/test-audio.mjs || fail=1


step "Exam codes (issue, single use under a race, TIN, the report)"
node scripts/test-code-entry.mjs || fail=1

step "Coordinator dashboard (readiness, codes and sittings per level, live list)"
node scripts/test-ops.mjs || fail=1

step "Candidate list from Excel (.xlsx read with no dependency)"
node scripts/test-xlsx.mjs || fail=1

step "Exam engine (sittings, timers, replays)"
node scripts/test-exam.mjs || fail=1

# A browser, because the API cannot see this: whether the Part B passage is on
# the screen or gone, every request and response is identical.
step "The exam screen (Part B hides its passage)"
node scripts/test-exam-ui.mjs || fail=1

step "A real sitting by code (no keys elsewhere, plays raced, TIN, report, runner saves and hands in)"
node scripts/test-sitting.mjs || fail=1

# A real Chromium under the real CSP, because a faked
# Audio and the engine step only counts replays: neither could tell that the
# fetched recording was refused by the document's policy and nothing played.
step "The exam screen plays what it fetched (Listen on a part without a letter)"
node scripts/test-exam-play.mjs || fail=1

# Every link on every screen, in the session it is for.
step "Links and navigation (every page, every session)"
node scripts/test-links.mjs || fail=1

step "VPET item bank (blueprint match, per-item quality)"
node scripts/test-items.mjs || fail=1

# After the exam engine, because that suite publishes a fixture paper and
# archives it again on the way out — this one checks every paper still
# published, and a fixture left behind is one of the things it is here to catch.
step "The paper a candidate sits (parts, counts, no part sharing another's items)"
node scripts/test-paper.mjs || fail=1

# Needs a TOKEN_ENCRYPTION_KEY to store a key at all, and the suite stands up its
# own stub model on loopback - no real account, no network, no cost.
step "Marking writing and speaking (the key, the rubric pass, what a candidate sees)"
node scripts/test-ai-marking.mjs || fail=1

# Straight after the marking suite on purpose: both install a stub model as the
# marker, and the one that runs last leaves its own stub configured. Adjacent,
# neither can be surprised by the other's leftovers.
step "The rubric (caps that fire for the right reason, a quotation that must be real)"
node scripts/test-rubric.mjs || fail=1

step "Security (headers, write limit, per-endpoint guards)"
node scripts/test-security.mjs || fail=1

# Reads the live Express stack, so it catches an admin route added without a
# capability — which is not a broken route, it is one that works for everybody.
step "Administrator levels (three roles, a capability on every admin route)"
node scripts/test-roles.mjs || fail=1

step "Interface audit (overflow, contrast, CSP)"
# In Vietnamese on purpose: that is what a visitor gets, and Vietnamese runs
# longer than the English it replaces, so this is the run that catches a label
# overflowing its button. The functional tests pin English (see _browser.mjs).
PREP_TEST_LANG=vi node scripts/audit.mjs || fail=1

_close_step
printf '\n\033[1m== Time per step ==\033[0m\n'
printf '   %s\n' "${STEP_TIMES[@]}"
printf '   %ss  TOTAL\n' "$SECONDS"

printf '\n'
if [ "$fail" -eq 0 ]; then
  printf '\033[1;32m✔ All steps green.\033[0m\n'
else
  printf '\033[1;31m✗ A step failed — see the log above.\033[0m\n'
fi
exit "$fail"
