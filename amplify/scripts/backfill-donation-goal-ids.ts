/**
 * One-off: set Donation.goalId on existing donations whose purpose equals
 * EXACTLY ONE DonationGoal's name. Donations that match no goal, or a name shared
 * by two goals, are left alone and listed in the report. Donations that already
 * have a goalId are skipped.
 *
 *   Dry run (default, writes nothing):
 *     ADMIN_USERNAME=... ADMIN_PASSWORD=... npx tsx amplify/scripts/backfill-donation-goal-ids.ts
 *   Apply, only after reading the dry-run report:
 *     ... npx tsx amplify/scripts/backfill-donation-goal-ids.ts --write
 *
 * Signs in as an admin against amplify_outputs.json (set AMPLIFY_OUTPUTS to use
 * amplify_outputs.sandbox.json instead). Run it only after Donation.goalId is
 * deployed. Do not run it before reading it: it is NOT run as part of the deploy.
 */
import { readFileSync } from 'node:fs';
import { Amplify } from 'aws-amplify';
import { signIn } from 'aws-amplify/auth';
import { generateClient } from 'aws-amplify/data';
import type { Schema } from '../data/resource';

const write = process.argv.includes('--write');
const outputs = JSON.parse(readFileSync(process.env.AMPLIFY_OUTPUTS || 'amplify_outputs.json', 'utf8'));
Amplify.configure(outputs);

async function listAll<T>(page: (nextToken?: string | null) => Promise<{ data: T[]; errors?: unknown[]; nextToken?: string | null }>) {
  const items: T[] = [];
  let nextToken: string | null | undefined;
  do {
    const res = await page(nextToken);
    if (res.errors?.length) throw new Error(JSON.stringify(res.errors));
    items.push(...res.data);
    nextToken = res.nextToken;
  } while (nextToken);
  return items;
}

async function main() {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD.');
  await signIn({ username, password });

  const client = generateClient<Schema>();
  const goals = await listAll((nextToken) => client.models.DonationGoal.list({ limit: 1000, nextToken }));
  const donations = await listAll((nextToken) => client.models.Donation.list({ limit: 1000, nextToken }));

  const byName = new Map<string, string[]>();
  for (const g of goals) {
    const name = g.name.trim();
    byName.set(name, [...(byName.get(name) ?? []), g.id]);
  }

  let toSet = 0, already = 0, noGoal = 0, ambiguous = 0, failed = 0;
  for (const d of donations) {
    if (d.goalId) { already++; continue; }
    const purpose = d.purpose?.trim();
    if (!purpose) continue;
    const ids = byName.get(purpose) ?? [];
    if (ids.length === 0) { noGoal++; continue; }
    if (ids.length > 1) { ambiguous++; console.log(`AMBIGUOUS  ${d.id}  "${purpose}" matches ${ids.length} goals`); continue; }
    toSet++;
    console.log(`${write ? 'SET' : 'WOULD SET'}  ${d.id}  "${purpose}" -> ${ids[0]}`);
    if (write) {
      const res = await client.models.Donation.update({ id: d.id, goalId: ids[0] });
      if (res.errors?.length) { failed++; console.error(`FAILED ${d.id}`, JSON.stringify(res.errors)); }
    }
  }
  console.log(`\n${write ? 'Applied' : 'Dry run'}: ${toSet} to set, ${already} already had a goalId, ${noGoal} match no goal, ${ambiguous} ambiguous, ${failed} failed.`);
}

main().catch((err) => { console.error(err); process.exit(1); });
