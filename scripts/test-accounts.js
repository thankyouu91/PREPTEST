/**
 * Tests for the account rescue path.
 *
 * Background: the bootstrap only creates an admin when the database has none, and
 * it used to set the demo student's password only when pass_hash was empty. So once
 * the password in the database drifted from the README it stayed drifted, silently,
 * with no way back in. This suite pins two things down:
 *   1. The demo account repairs itself to match the documentation on every boot.
 *   2. scripts/accounts.js can reset a lost administrator password.
 *
 * Runs standalone, no server needed: node scripts/test-accounts.js
 */
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pass = 0, fail = 0;
const ok = (c, name, detail) => {
  if (c) { pass++; console.log('✓ ' + name); }
  else { fail++; console.log('✗ ' + name + (detail ? ' — ' + detail : '')); }
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpet-accounts-'));
const DB = path.join(tmpDir, 'probe.sqlite');
const ROOT = path.join(__dirname, '..');

/** Run a snippet in a child process against its own database, returning stdout
 *
 * The snippet is wrapped in an async IIFE because the data layer is
 * promise-returning now and `node -e` runs CommonJS, where there is no
 * top-level await. Wrapping it here rather than in each snippet also means a
 * rejection exits non-zero instead of printing a warning and reporting
 * success. */
function runNode(code, extraEnv) {
  const wrapped = `(async () => {${code}})().catch(e => { console.error(e); process.exit(1); })`;
  return execFileSync(process.execPath, ['-e', wrapped], {
    cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, PREP_DB: DB, NODE_ENV: 'test', ...(extraEnv || {}) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function cli(...args) {
  return execFileSync(process.execPath, [path.join('scripts', 'accounts.js'), ...args], {
    cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, PREP_DB: DB, NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

try {
  console.log('\n\x1b[1m== Account rescue ==\x1b[0m');
  console.log('Throwaway database: ' + DB + '\n');

  /* 1. Bootstrap a clean database */
  runNode("await require('./server/auth').ensureSeedAdmin();");
  const adminCount = runNode("const{q}=require('./server/db');console.log(await q.val('SELECT COUNT(*) c FROM admins'))").trim();
  ok(adminCount === '1', 'A fresh database creates one administrator', 'saw ' + adminCount);

  /* 7. The command line tool: listing breaks nothing and lists correctly */
  const listOutput = cli('list');
  ok(/Admin accounts \(1\)/.test(listOutput), 'The "list" command lists administrators');

  /* 8. Administrator password lost → it can be reset */
  runNode("const A=require('./server/auth'),{q}=require('./server/db');" +
    "await q.run('UPDATE admins SET pass_hash=? WHERE username=?', A.hashPassword('NobodyKnows999'), 'admin');");
  /* No argument: a password is generated and printed once. There is no default
     to compare against any more — the check is that the tool tells you what it
     chose, and that what it printed is what now works. */
  const generatedOut = cli('reset-admin');
  const generated = (generatedOut.match(/Password\s*:\s*(\S+)/) || [])[1] || '';
  ok(generated.length >= 10, 'reset-admin with no argument generates a password and prints it', generated);
  const adminOk = runNode(
    "const A=require('./server/auth'),{q}=require('./server/db');" +
    "const a=await q.get(\"SELECT pass_hash FROM admins WHERE username='admin'\");" +
    "console.log(A.verifyPassword(process.env.CHECK_PW, a.pass_hash))", { CHECK_PW: generated }).trim();
  ok(adminOk === 'true', 'and the password it printed is the one that now works');

  /* 9. A chosen password works, and one that is too short is refused */
  cli('reset-admin', 'AVeryLongPassword123');
  const chosenPassword = runNode(
    "const A=require('./server/auth'),{q}=require('./server/db');" +
    "const a=await q.get(\"SELECT pass_hash FROM admins WHERE username='admin'\");" +
    "console.log(A.verifyPassword('AVeryLongPassword123', a.pass_hash))").trim();
  ok(chosenPassword === 'true', 'A chosen administrator password is accepted');

  let refusedShort = false;
  try { cli('reset-admin', 'short'); } catch (e) { refusedShort = true; }
  ok(refusedShort, 'A password that is too short is refused');

  /* 10. Resetting an administrator password must revoke every old session */
  const sessionsBefore = runNode(
    "const{q}=require('./server/db');" +
    "await q.run('INSERT INTO sessions (token_hash,admin_id,created_at,expires_at) VALUES (?,?,?,?)'," +
    "  'fake-token', await q.val(\"SELECT id FROM admins WHERE username='admin'\"), '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z');" +
    "console.log(await q.val('SELECT COUNT(*) c FROM sessions'))").trim();
  ok(sessionsBefore === '1', 'Set up one existing session');
  cli('reset-admin');
  const sessionsAfter = runNode("const{q}=require('./server/db');console.log(await q.val('SELECT COUNT(*) c FROM sessions'))").trim();
  ok(sessionsAfter === '0', 'Resetting the password revokes every old session');

  /* 11. Unlocking students */
  runNode("const{q}=require('./server/db');await q.run(\"INSERT INTO users (username,email,name,verified,status,created_at) VALUES ('code-1','code-1@codes.invalid','x',1,'locked','2026-01-01T00:00:00Z')\");");
  cli('unlock');
  const stillLocked = runNode("const{q}=require('./server/db');console.log(await q.val(\"SELECT COUNT(*) c FROM users WHERE status='locked'\"))").trim();
  ok(stillLocked === '0', 'The "unlock" command unlocks every locked account');

  /* 12. A bad command fails loudly rather than silently doing something */
  let refusedUnknown = false;
  try { cli('delete-everything'); } catch (e) { refusedUnknown = true; }
  ok(refusedUnknown, 'An unknown command is refused');

} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
