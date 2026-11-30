import { defineFunction } from '@aws-amplify/backend';

/**
 * Recycle Bin: once a day, removes ArchivedItem rows past their purgeAfter time
 * (and the S3 file of a CloudFile, unless a ParishRecord still points at it).
 */
export const purgeArchive = defineFunction({
  name: 'purge-archive',
  entry: './handler.ts',
  schedule: 'every day', // 'every 24h' makes an invalid cron(0 */24 ...)
  timeoutSeconds: 300,
  // Reads and writes through the data API. BUCKET_NAME and the S3 delete grant
  // are added in backend.ts (a grant from storage/resource.ts would make the
  // data and storage stacks depend on each other).
  resourceGroupName: 'data',
});
