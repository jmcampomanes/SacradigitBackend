/**
 * Sandbox smoke test for the Recycle Bin, viewCertificate, loginCode stamp and goal ids.
 * Read the steps first: it creates a few clearly named test rows (prefix "SMOKE")
 * and removes the ones it can. Never point it at production.
 *
 *   ADMIN_USERNAME=... ADMIN_PASSWORD=...  (admin account in the SANDBOX pool)
 *   PARISHIONER_USERNAME=... PARISHIONER_PASSWORD=...  (optional; enables the donation checks)
 *   AMPLIFY_OUTPUTS=amplify_outputs.sandbox.json npx tsx amplify/scripts/smoke-test-sandbox.ts
 *
 * Not covered (do by hand): the watermark text on Lambda (open the signed url from
 * viewCertificate for a released system-generated certificate), the daily purge
 * (invoke purge-archive in the Lambda console after setting an item's purgeAfter in the past),
 * and the staff-skips-the-code refusal in notifyParishioner.
 */
import { readFileSync } from 'node:fs';
import { Amplify } from 'aws-amplify';
import { signIn, signOut } from 'aws-amplify/auth';
import { generateClient } from 'aws-amplify/data';
import type { Schema } from '../data/resource';

const file = process.env.AMPLIFY_OUTPUTS || 'amplify_outputs.sandbox.json';
if (!/sandbox/.test(file)) throw new Error(`Refusing to run against ${file}: use a sandbox outputs file.`);
Amplify.configure(JSON.parse(readFileSync(file, 'utf8')));
const client = generateClient<Schema>();

let failures = 0;
const check = (name: string, pass: boolean, detail = '') => {
  if (!pass) failures++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};

async function as(username?: string, password?: string) {
  await signOut().catch(() => {});
  if (!username || !password) throw new Error('Missing credentials');
  await signIn({ username, password });
}

async function admin() {
  await as(process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD);

  // Recycle Bin: create, read back, restore-style delete.
  const now = new Date();
  const item = await client.models.ArchivedItem.create({
    sourceModel: 'Announcement', sourceId: 'smoke-1', label: 'SMOKE test',
    snapshot: JSON.stringify({ title: 'SMOKE' }), deletedBy: 'smoke test',
    deletedAt: now.toISOString(), purgeAfter: new Date(now.getTime() + 30 * 864e5).toISOString(),
  });
  check('ArchivedItem create (admin)', !item.errors?.length, JSON.stringify(item.errors ?? ''));
  const read = item.data ? await client.models.ArchivedItem.get({ id: item.data.id }) : null;
  check('ArchivedItem read (admin)', !!read?.data);
  if (item.data) await client.models.ArchivedItem.delete({ id: item.data.id });

  // loginCode: status reports the new field without error.
  const status = await client.mutations.loginCode({ action: 'status' });
  check('loginCode status', !status.errors?.length, String(status.data).slice(0, 80));

  // Goal ids: totals stay an array.
  const totals = await client.queries.donationTotals();
  const rows = typeof totals.data === 'string' ? JSON.parse(totals.data) : totals.data;
  check('donationTotals is an array', Array.isArray(rows));
}

async function parishioner() {
  if (!process.env.PARISHIONER_USERNAME) { console.log('SKIP  parishioner checks (no credentials)'); return; }
  await as(process.env.PARISHIONER_USERNAME, process.env.PARISHIONER_PASSWORD);

  const denied = await client.models.ArchivedItem.list();
  check('parishioner cannot read the Recycle Bin', !!denied.errors?.length || !denied.data?.length);

  const goals = await client.models.DonationGoal.list();
  const goal = goals.data?.find((g) => g.active !== false);
  if (!goal) { console.log('SKIP  no active DonationGoal in the sandbox'); return; }

  const gift = await client.mutations.submitDonation({ amount: 1, method: 'smoke', purpose: 'ignored by the server', goalId: goal.id });
  const out = typeof gift.data === 'string' ? JSON.parse(gift.data) : gift.data;
  check('submitDonation with goalId uses the goal name', out?.success && out.data.purpose === goal.name && out.data.goalId === goal.id, JSON.stringify(out).slice(0, 120));

  const missing = await client.mutations.submitDonation({ amount: 1, goalId: 'no-such-goal' });
  const m = typeof missing.data === 'string' ? JSON.parse(missing.data) : missing.data;
  check('submitDonation refuses an unknown goal', m?.success === false);

  const view = await client.queries.viewCertificate({ requestId: 'not-mine' });
  const v = typeof view.data === 'string' ? JSON.parse(view.data) : view.data;
  check('viewCertificate refuses a request that is not theirs', v?.success === false, v?.error ?? '');
}

(async () => {
  await admin();
  await parishioner();
  await signOut().catch(() => {});
  console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
