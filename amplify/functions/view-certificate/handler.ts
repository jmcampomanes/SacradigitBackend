import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import type { Schema } from '../../data/resource';
import { env } from '$amplify/env/viewCertificate';
import { accountOf, callerOf, longDate, manilaDate, ok, ownsRow, refuse, text } from '../shared/parish';
import { watermarkPng } from './watermark';

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();
const s3 = new S3Client();

/** Only these are stamped; anything else under certificateUploads/ is a scan staff uploaded by hand. */
const SYSTEM_GENERATED = /^certificateUploads\/(baptismal|confirmation|first_communion|marriage|death)_\d+\.png$/;
const LINK_SECONDS = 300;

const sign = (key: string) => getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.BUCKET_NAME, Key: key }), { expiresIn: LINK_SECONDS });

/**
 * The caller's own released certificate. System-generated PNGs come back as a
 * watermarked copy at certificateViews/<requestId>_<sub>.png (removed after a
 * day); a hand-uploaded scan is returned as it is. `url` is a short-lived signed
 * link made here, so a parishioner needs no read access to either folder.
 */
export const handler: Schema['viewCertificate']['functionHandler'] = async (event) => {
  const caller = callerOf(event.identity);
  if (!caller) return refuse('Please sign in again.');
  const requestId = text(event.arguments.requestId, 100);
  if (!/^[\w-]{1,100}$/.test(requestId)) return refuse('That certificate could not be found.');

  try {
    const request = (await client.models.CertificateRequest.get({ id: requestId })).data;
    // One answer for "missing" and "not yours", so ids can't be probed.
    if (!request || !ownsRow(request, caller)) return refuse('That certificate could not be found.');
    if (request.status !== 'released' || !request.linkedRecordId) return refuse('This certificate is not ready to view yet.');

    const record = (await client.models.ParishRecord.get({ id: request.linkedRecordId })).data;
    const fileURL = String(record?.fileURL ?? '').replace(/^\/+/, '');
    if (!fileURL) return refuse('This certificate has no file yet. Please ask the parish office.');

    if (!SYSTEM_GENERATED.test(fileURL)) {
      const signable = fileURL.startsWith('certificateUploads/') && !fileURL.includes('..');
      return ok({ path: fileURL, url: signable ? await sign(fileURL) : null, systemGenerated: false });
    }

    const original = await s3.send(new GetObjectCommand({ Bucket: process.env.BUCKET_NAME, Key: fileURL }));
    const bytes = Buffer.from(await original.Body!.transformToByteArray());

    const account = await accountOf(caller);
    const stamped = await watermarkPng(bytes, {
      viewer: account.name || 'a signed-in parishioner',
      date: longDate(manilaDate()),
      reference: request.id.slice(0, 8).toUpperCase(),
    });

    const path = `certificateViews/${request.id}_${caller.sub}.png`;
    await s3.send(new PutObjectCommand({
      Bucket: process.env.BUCKET_NAME, Key: path, Body: stamped, ContentType: 'image/png', CacheControl: 'private, max-age=0',
    }));
    return ok({ path, url: await sign(path), systemGenerated: true });
  } catch (err) {
    console.error('viewCertificate failed', err);
    return refuse('The certificate could not be opened right now. Please try again.');
  }
};
