/**
 * The administrator the suites sign in as. Read from the environment, never
 * written down here: `scripts/verify.sh` keeps an ADMIN_PASSWORD you already
 * have and generates one only when you have none.
 */
function requiredAdmin() {
  const pw = process.env.ADMIN_PASSWORD || '';
  if (pw.length >= 10) return pw;
  console.error(
    '\n✗ ADMIN_PASSWORD is not set (or is under 10 characters).\n'
    + '  This script signs in to the administration area, and there is no longer a\n'
    + '  default password in the repository. Run the whole suite —\n'
    + '      npm run verify\n'
    + '  or set the account up yourself:\n'
    + '      node scripts/accounts.js reset-admin <password>\n'
    + '      ADMIN_PASSWORD=<password> node scripts/<this-script>\n');
  process.exit(1);
}

export const ADMIN_USER = process.env.ADMIN_USERNAME || 'admin';
export const ADMIN_PASSWORD = requiredAdmin();
