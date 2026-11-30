import { defineFunction } from '@aws-amplify/backend';

export const viewCertificateFn = defineFunction({
  name: 'viewCertificate',
  entry: './handler.ts',
  timeoutSeconds: 30,
  memoryMB: 1024,
  // sharp is a native module: it can't be bundled, so it comes from a Lambda
  // layer (see layers/README in scripts/build-sharp-layer.mjs). This entry only
  // marks the module "external" for the bundler; backend.ts replaces it with
  // the real layer built from amplify/layers/sharp. Never deployed as written.
  layers: { sharp: 'arn:aws:lambda:us-east-1:000000000000:layer:placeholder:1' },
  // Reads CertificateRequest and ParishRecord through the data API. Cognito,
  // BUCKET_NAME and the S3 grants are added in backend.ts (a grant from
  // storage/resource.ts would make the data and storage stacks depend on each other).
  resourceGroupName: 'data',
});
