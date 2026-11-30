import { defineStorage } from '@aws-amplify/backend';

/** See 'certificateUploads/*' below. Keep true until the viewCertificate frontend is live. */
const PARISHIONERS_READ_CERTIFICATE_UPLOADS = true;

export const storage = defineStorage({
  name: 'sacradigitFiles',
  access: (allow) => ({
    // Images/attachments on public announcements.
    'announcements/*': [
      allow.guest.to(['read']),
      allow.authenticated.to(['read']),
      allow.groups(['admin', 'staff', 'media']).to(['read', 'write', 'delete']),
    ],
    // Parish cloud storage (ITech lists this folder; admin uploads scanned
    // parish records under cloudFiles/parishRecords/).
    'cloudFiles/*': [
      allow.groups(['admin', 'staff', 'itech', 'media']).to(['read', 'write', 'delete']),
    ],
    // Finished certificates. Parishioners still read here only until the new
    // frontend is live: it opens certificates through viewCertificate (a watermarked
    // copy made on the server), after which parishioner read must go. Flip
    // PARISHIONERS_READ_CERTIFICATE_UPLOADS to false THEN, not before: the old
    // frontend's "View Certificate" stops working the moment this is deployed as false.
    'certificateUploads/*': [
      ...(PARISHIONERS_READ_CERTIFICATE_UPLOADS ? [allow.authenticated.to(['read'])] : []),
      allow.groups(['admin']).to(['read', 'write', 'delete']),
      allow.groups(['staff']).to(['read', 'write']), // Secretary: no delete
    ],
    // Watermarked copies made by viewCertificate (written by the function, removed
    // after a day, see backend.ts). A parishioner is handed a signed link by the
    // function and needs no read here: IAM can't match a file name to their user id,
    // so any rule for them would open every parishioner's copy.
    'certificateViews/*': [
      allow.groups(['admin', 'staff']).to(['read']),
    ],
    // Profile photos — each signed-in identity only reaches its own folder.
    // Staff accounts sign in through their Cognito group's IAM role (e.g. the
    // admin group role), which the identity rule above doesn't cover, so the
    // staff groups need their own grant for My Profile photos to upload.
    'avatars/{entity_id}/*': [
      allow.entity('identity').to(['read', 'write', 'delete']),
      allow.groups(['admin', 'staff', 'itech', 'media']).to(['read', 'write', 'delete']),
    ],
    // Documents sent with a service request. Each identity reaches only its own
    // folder; the office reads them all. One path, like avatars/: Amplify refuses
    // a parent path over one that holds {entity_id}. Not certificateUploads/:
    // any signed-in user can read that.
    'requirementUploads/{entity_id}/*': [
      allow.entity('identity').to(['read', 'write', 'delete']),
      allow.groups(['admin', 'staff']).to(['read']),
    ],
  }),
});
