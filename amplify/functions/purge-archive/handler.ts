import type { EventBridgeHandler } from 'aws-lambda';
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import type { Schema } from '../../data/resource';
import { env } from '$amplify/env/purge-archive';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();
const s3 = new S3Client();

/**
 * The only S3 folders a CloudFile.url can point at (see storage/resource.ts and
 * the matching delete grant in backend.ts). Anything else is left alone.
 */
const DELETABLE_PREFIXES = ['cloudFiles/', 'announcements/'];

const PAGE = 100;

/** Every ParishRecord.fileURL, read once and only when a file needs checking. */
let recordFiles: Set<string> | null = null;
async function parishRecordFiles(): Promise<Set<string>> {
  if (recordFiles) return recordFiles;
  const found = new Set<string>();
  let nextToken: string | null | undefined;
  do {
    const res = await client.models.ParishRecord.list({ selectionSet: ['fileURL'], limit: 1000, nextToken });
    if (res.errors?.length) throw new Error(JSON.stringify(res.errors));
    for (const r of res.data) if (r.fileURL) found.add(normalise(r.fileURL));
    nextToken = res.nextToken;
  } while (nextToken);
  return (recordFiles = found);
}

const normalise = (path: string) => path.replace(/^\/+/, '');

/** Removes the S3 object unless a certificate scan shares it. Returns what happened. */
async function removeFile(filePath: string): Promise<'deleted' | 'kept'> {
  const key = normalise(filePath);
  if (!key || key.includes('..') || !DELETABLE_PREFIXES.some((p) => key.startsWith(p))) return 'kept';
  if ((await parishRecordFiles()).has(key)) return 'kept';
  await s3.send(new DeleteObjectCommand({ Bucket: process.env.BUCKET_NAME, Key: key }));
  return 'deleted';
}

/** Every day: removes Recycle Bin items older than 30 days. One AccessLog row per run. */
export const handler: EventBridgeHandler<'Scheduled Event', null, void> = async () => {
  const now = new Date().toISOString();
  let removed = 0;
  let failed = 0;
  let filesDeleted = 0;
  let nextToken: string | null | undefined;

  do {
    const res = await client.models.ArchivedItem.list({
      filter: { purgeAfter: { lt: now } },
      limit: PAGE,
      nextToken,
    });
    if (res.errors?.length) { console.error('purge-archive: list failed', JSON.stringify(res.errors)); failed++; break; }
    nextToken = res.nextToken;

    for (const item of res.data) {
      try {
        if (item.filePath && (await removeFile(item.filePath)) === 'deleted') filesDeleted++;
        const del = await client.models.ArchivedItem.delete({ id: item.id });
        if (del.errors?.length) throw new Error(JSON.stringify(del.errors));
        removed++;
      } catch (err) {
        failed++;
        console.error(`purge-archive: could not remove ${item.id}`, err);
      }
    }
  } while (nextToken);

  try {
    const res = await client.models.AccessLog.create({
      userName: 'System',
      actorRole: 'system',
      action: `Recycle Bin: removed ${removed} item${removed === 1 ? '' : 's'} older than 30 days`
        + (failed ? ` (${failed} could not be removed and will be retried)` : ''),
      targetType: 'ArchivedItem',
      after: JSON.stringify({ removed, failed, filesDeleted }),
    });
    if (res.errors?.length) console.error('purge-archive: log failed', JSON.stringify(res.errors));
  } catch (err) {
    console.error('purge-archive: log failed', err);
  }
  console.log(`purge-archive: removed=${removed} failed=${failed} filesDeleted=${filesDeleted}`);
};
