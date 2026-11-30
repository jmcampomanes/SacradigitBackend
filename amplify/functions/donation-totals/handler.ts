import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import type { Schema } from '../../data/resource';
import { env } from '$amplify/env/donationTotals';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

type Row = { purpose: string | null; total: number; goalId?: string };

/**
 * Parish-wide giving: an ARRAY of { purpose, total, goalId? }, largest first.
 * A donation with a goalId is grouped by that id, and its row carries the
 * goal's CURRENT name as purpose plus the goalId, so renaming a goal keeps its
 * total. Any other donation is grouped by purpose (null when it has none).
 * No names. Only verified gifts count; older rows have no status and count as verified.
 */
export const handler: Schema['donationTotals']['functionHandler'] = async () => {
  const goalNames = new Map<string, string>();
  let goalToken: string | null | undefined;
  do {
    const res = await client.models.DonationGoal.list({ selectionSet: ['id', 'name'], limit: 1000, nextToken: goalToken });
    if (res.errors?.length) throw new Error(JSON.stringify(res.errors));
    for (const g of res.data) goalNames.set(g.id, g.name);
    goalToken = res.nextToken;
  } while (goalToken);

  // key: `g:<goalId>` or `p:<purpose>` (a goalId and a purpose can never collide)
  const rows = new Map<string, Row & { fallback: string | null }>();
  let nextToken: string | null | undefined;

  do {
    const res = await client.models.Donation.list({
      selectionSet: ['purpose', 'amount', 'status', 'goalId'],
      limit: 1000,
      nextToken,
    });
    if (res.errors?.length) throw new Error(JSON.stringify(res.errors));
    for (const d of res.data) {
      if (d.status && d.status !== 'verified') continue;
      const purpose = d.purpose?.trim() || null;
      const goalId = d.goalId?.trim() || '';
      const key = goalId ? `g:${goalId}` : `p:${purpose ?? ''}`;
      const row = rows.get(key) ?? { purpose: null, total: 0, ...(goalId ? { goalId } : {}), fallback: purpose };
      row.total += d.amount ?? 0;
      rows.set(key, row);
    }
    nextToken = res.nextToken;
  } while (nextToken);

  return [...rows.values()]
    .map(({ fallback, ...row }): Row => ({
      ...row,
      // A goal that was deleted keeps the name its donations were saved with.
      purpose: row.goalId ? (goalNames.get(row.goalId) ?? fallback) : fallback,
      total: Math.round(row.total * 100) / 100,
    }))
    .sort((a, b) => b.total - a.total);
};
