import { defineBackend } from '@aws-amplify/backend';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { storage } from './storage/resource';
import { sendBookingEmail } from './functions/send-booking-email/resource';
import { blessingReminder } from './functions/blessing-reminder/resource';
import { notifyParishioner } from './functions/notify-parishioner/resource';
import { createServiceRequestFn } from './functions/create-service-request/resource';
import { submitDonationFn } from './functions/submit-donation/resource';
import { submitMassIntentionsFn } from './functions/submit-mass-intentions/resource';
import { volunteerForSlotFn } from './functions/volunteer-for-slot/resource';
import { takeOverSlotFn } from './functions/take-over-slot/resource';
import { verifyRecordFn } from './functions/verify-record/resource';
import { submitCertificateRequestFn } from './functions/submit-certificate-request/resource';
import { loginCodeFn } from './functions/login-code/resource';
import { purgeArchive } from './functions/purge-archive/resource';
import { viewCertificateFn } from './functions/view-certificate/resource';
import { Policy, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Code, LayerVersion, Runtime, Architecture } from 'aws-cdk-lib/aws-lambda';
import { Duration, Stack } from 'aws-cdk-lib';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Roles are the Cognito groups admin / staff / itech / media, created by
 * auth/resource.ts. To bootstrap the first IT account: sign up on the site,
 * then add that user to the "itech" group (Cognito console -> User pools ->
 * (your pool) -> Groups -> itech -> Add user). From then on ITech manages
 * everyone in Sacra ITech -> Roles & Access.
 */
const backend = defineBackend({
  auth,
  data,
  storage,
  sendBookingEmail,
  blessingReminder,
  notifyParishioner,
  createServiceRequestFn,
  submitDonationFn,
  submitMassIntentionsFn,
  volunteerForSlotFn,
  takeOverSlotFn,
  verifyRecordFn,
  submitCertificateRequestFn,
  loginCodeFn,
  purgeArchive,
  viewCertificateFn,
});

// Leave the user pool's attribute schema out of the template, matching the
// last successful deploy. Cognito can't change attributes on an existing pool,
// and any Schema difference makes the update fail ("Required custom attributes
// are not supported" / "Invalid AttributeDataType input"). The live pool keeps
// its email attribute as-is.
backend.auth.resources.cfnResources.cfnUserPool.addPropertyDeletionOverride('Schema');

// Allow sendBookingEmail to send through SES using any verified identity
// (email address or domain) in this account/region. (blessingReminder sends
// through Gmail now, like notify-parishioner.)
for (const fn of [backend.sendBookingEmail]) {
  const stack = Stack.of(fn.resources.lambda);
  fn.resources.lambda.addToRolePolicy(new PolicyStatement({
    actions: ['ses:SendEmail'],
    resources: [`arn:aws:ses:${stack.region}:${stack.account}:identity/*`],
  }));
}

// These read the data API and also look up the caller in Cognito, because the
// access token AppSync verifies has no name or email. They live in the data
// stack, which already depends on auth; a grant in auth/resource.ts would make
// the two stacks depend on each other.
for (const fn of [
  backend.notifyParishioner, backend.createServiceRequestFn, backend.submitDonationFn,
  backend.submitMassIntentionsFn, backend.volunteerForSlotFn, backend.takeOverSlotFn, backend.verifyRecordFn,
  backend.submitCertificateRequestFn, backend.loginCodeFn, backend.viewCertificateFn,
]) {
  fn.addEnvironment('USER_POOL_ID', backend.auth.resources.userPool.userPoolId);
  fn.resources.lambda.addToRolePolicy(new PolicyStatement({
    actions: ['cognito-idp:AdminGetUser'],
    resources: [backend.auth.resources.userPool.userPoolArn],
  }));
}

/* ---- Recycle Bin and watermarked certificates: S3 access ----
   Granted here, on the functions' own roles (data stack), not through
   storage/resource.ts: a grant from there makes the data and storage stacks
   depend on each other. Storage only depends on auth, so data -> storage is safe. */
const { bucket: filesBucket, cfnResources: storageCfn } = backend.storage.resources;

// purgeArchive: delete only in the folders a CloudFile.url can point at (the handler checks the same list).
backend.purgeArchive.addEnvironment('BUCKET_NAME', filesBucket.bucketName);
backend.purgeArchive.resources.lambda.addToRolePolicy(new PolicyStatement({
  actions: ['s3:DeleteObject'],
  resources: [`${filesBucket.bucketArn}/cloudFiles/*`, `${filesBucket.bucketArn}/announcements/*`],
}));

// viewCertificate: read certificates (and its own stamped copies, to sign a link), write only certificateViews/.
backend.viewCertificateFn.addEnvironment('BUCKET_NAME', filesBucket.bucketName);
backend.viewCertificateFn.resources.lambda.addToRolePolicy(new PolicyStatement({
  actions: ['s3:GetObject'],
  resources: [`${filesBucket.bucketArn}/certificateUploads/*`, `${filesBucket.bucketArn}/certificateViews/*`],
}));
backend.viewCertificateFn.resources.lambda.addToRolePolicy(new PolicyStatement({
  actions: ['s3:PutObject'],
  resources: [`${filesBucket.bucketArn}/certificateViews/*`],
}));

// Stamped copies are throwaway: S3 removes them after a day.
storageCfn.cfnBucket.lifecycleConfiguration = {
  rules: [{
    id: 'expire-certificate-views',
    status: 'Enabled',
    prefix: 'certificateViews/',
    expirationInDays: 1,
  }],
};

// sharp (native) and a font come from a layer built by scripts/build-sharp-layer.mjs.
// Without it the function still deploys; it answers "not available yet".
const sharpLayerDir = fileURLToPath(new URL('./layers/sharp', import.meta.url));
if (!existsSync(sharpLayerDir)) {
  // A clean checkout (the Amplify build) has no layer yet: build it here so no
  // build-settings change is needed. Needs npm and network access, like the build itself.
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('./scripts/build-sharp-layer.mjs', import.meta.url))], { stdio: 'inherit' });
  } catch (err) {
    console.warn('Could not build the sharp layer:', err);
  }
}
const viewCfn = backend.viewCertificateFn.resources.cfnResources.cfnFunction;
if (existsSync(sharpLayerDir)) {
  const layer = new LayerVersion(Stack.of(backend.viewCertificateFn.resources.lambda), 'SharpLayer', {
    code: Code.fromAsset(sharpLayerDir),
    compatibleRuntimes: [Runtime.NODEJS_20_X, Runtime.NODEJS_22_X],
    compatibleArchitectures: [Architecture.X86_64],
    description: 'sharp (linux x64) and DejaVu Sans for the certificate watermark',
  });
  viewCfn.addPropertyOverride('Layers', [layer.layerVersionArn]);
  backend.viewCertificateFn.addEnvironment('FONTCONFIG_PATH', '/opt/fonts');
} else {
  console.warn('amplify/layers/sharp is missing: run "node amplify/scripts/build-sharp-layer.mjs". viewCertificate will not work until it is built.');
  viewCfn.addPropertyDeletionOverride('Layers'); // drop the placeholder ARN
}

// A verified Parish Server signs in through the "server" group's IAM role, which
// allow.entity('identity') doesn't cover, and they still send documents as a
// parishioner. A groups rule would open every folder, so this is limited to their
// own. It lives in the storage stack, which already depends on auth.
const { bucket } = backend.storage.resources;
new Policy(Stack.of(bucket), 'ServerRequirementUploads', {
  statements: [new PolicyStatement({
    actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
    resources: [`${bucket.bucketArn}/requirementUploads/${'$'}{cognito-identity.amazonaws.com:sub}/*`],
  })],
}).attachToRole(backend.auth.resources.groups['server'].role);
