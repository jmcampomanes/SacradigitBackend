import { type ClientSchema, a, defineData } from '@aws-amplify/backend';
import { sendBookingEmail } from '../functions/send-booking-email/resource';
import { blessingReminder } from '../functions/blessing-reminder/resource';
import { takenSlots } from '../functions/taken-slots/resource';
import { checkInFunction } from '../functions/check-in/resource';
import { faithfulGivers } from '../functions/faithful-givers/resource';
import { donationTotals } from '../functions/donation-totals/resource';
import { communityIntentions } from '../functions/community-intentions/resource';
import { userAdmin } from '../functions/user-admin/resource';
import { setServerRoleFn } from '../functions/set-server-role/resource';
import { parishAssistantChat } from '../functions/parish-assistant-chat/resource';
import { notifyParishioner } from '../functions/notify-parishioner/resource';
import { createServiceRequestFn } from '../functions/create-service-request/resource';
import { changeMyRequestFn } from '../functions/change-my-request/resource';
import { submitServicePaymentFn } from '../functions/submit-service-payment/resource';
import { submitDonationFn } from '../functions/submit-donation/resource';
import { submitMassIntentionsFn } from '../functions/submit-mass-intentions/resource';
import { submitServerApplicationFn } from '../functions/submit-server-application/resource';
import { volunteerForSlotFn } from '../functions/volunteer-for-slot/resource';
import { takeOverSlotFn } from '../functions/take-over-slot/resource';
import { verifyRecordFn } from '../functions/verify-record/resource';
import { submitCertificateRequestFn } from '../functions/submit-certificate-request/resource';
import { loginCodeFn } from '../functions/login-code/resource';
import { voidUnpaid } from '../functions/void-unpaid/resource';
import { purgeArchive } from '../functions/purge-archive/resource';
import { viewCertificateFn } from '../functions/view-certificate/resource';

/**
 * Role-based access. Roles are Cognito groups (see auth/resource.ts):
 *   admin – Head Admin: Admin portal + Media portal, full access
 *   staff – Secretary: Admin portal, day-to-day work. Can't delete parish
 *           records, certificate requests or announcements; can't edit or
 *           delete donations; read-only on Mass/special/service schedules.
 *           (Approving requests and publishing announcements are Head Admin
 *           only in the portal UI too.)
 *   itech – Sacra ITech portal               media – Media portal
 *   signed in, no group – parishioner: only records they own (allow.owner())
 *   public API key – guests: read-only public schedules and announcements
 *
 * Every model is readable by itech: the ITech backup page exports every table.
 * Records created before sign-in existed have no owner, so only the groups
 * can see them.
 */

const schema = a.schema({

  ParishRecord: a.model({
    type: a.string(),            // baptism | confirmation | first-communion | marriage | death (a hyphen isn't allowed in a GraphQL enum)
    fullName: a.string().required(),
    dateOfEvent: a.date(),
    officiant: a.string(),
    status: a.enum(['digitized', 'processing', 'queued']),
    fileURL: a.string(),
    addedByName: a.string(),
    birthdate: a.date(),         // used by verifyRecord
    // Filled into the admin's Generate Certificate form through CertificateRequest.linkedRecordId.
    // Staff and admin only; verifyRecord never returns them.
    fatherName: a.json(),        // { firstName, middleName, lastName, extension }
    motherName: a.json(),        // maiden name, same shape
    sponsors: a.json(),          // [{ name: { firstName, middleName, lastName, extension }, role }]
    birthplace: a.string(),
    placeOfEvent: a.string(),    // place of baptism, marriage or death
    bookNo: a.string(),
    pageNo: a.string(),
    lineNo: a.string(),
  }).authorization(allow => [
    allow.groups(['admin']),
    allow.groups(['staff']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['itech']).to(['read']),
  ]),

  /**
   * mock_data: pre-existing parishioners who have no account yet, each with a
   * ready-made family tree, so an encoder typing a name gets the person's
   * details and their parents, spouse(s), children and siblings filled in.
   *
   * Kept in its own table on purpose: nothing here is a Cognito user, and no
   * account, role or parishioner-owned row is ever written to it. Staff only:
   * a parishioner can't read it (it holds other people's details), and it is
   * never used to sign anyone in.
   *
   * Names are stored as typed (for display) plus lower-case, accent-free keys
   * for lookup. DynamoDB can only match a partition key exactly, so the search
   * is "exact surname + first name that starts with what was typed":
   *   lastKey   surname the person uses now      (a married woman's married name)
   *   maidenKey surname she was born with        (what marriage and baptism registers use)
   * The family tree is copied into `family` (JSON) so one read fills a whole form.
   */
  MockParishioner: a.model({
    firstName: a.string().required(),
    middleName: a.string(),
    lastName: a.string().required(),
    extension: a.string(),
    maidenLastName: a.string(),   // birth surname when it differs from lastName
    firstKey: a.string().required(),
    lastKey: a.string().required(),
    maidenKey: a.string().required(),
    sex: a.string(),              // 'M' | 'F'
    birthDate: a.date(),
    birthPlace: a.string(),
    deathDate: a.date(),
    civilStatus: a.string(),
    address: a.string(),
    mobile: a.string(),
    email: a.string(),
    // { father, mother, spouses: [{ id, name, kind, weddingDate, weddingPlace, endReason, children: [...] }],
    //   children: [...], siblings: [...] }   each person as { id, name: {firstName, middleName, lastName, extension}, birthDate, deathDate }
    family: a.json(),
    // Where the person was baptised / confirmed, when known: { baptism: {date, church}, confirmation: {...}, ... }
    sacraments: a.json(),
    source: a.string(),           // where the row came from, e.g. 'mock-community seed 20261030'
    isMock: a.boolean(),
  })
  .secondaryIndexes((index) => [
    index('lastKey').sortKeys(['firstKey']).queryField('mockParishionersByLastName'),
    index('maidenKey').sortKeys(['firstKey']).queryField('mockParishionersByMaidenName'),
  ])
  .authorization(allow => [
    allow.groups(['admin']),
    allow.groups(['staff']).to(['create', 'read', 'update']), // Secretary: no delete
    allow.groups(['itech']).to(['read']),
  ]),

  CertificateRequest: a.model({
    requesterName: a.string().required(),
    certificateType: a.string().required(),
    purpose: a.string(),
    notes: a.string(),
    details: a.json(),           // dynamic fields per cert type (baptized name, dates, etc.)
    status: a.enum(['pending', 'approved', 'released', 'rejected']),
    rejectionReason: a.string(),
    linkedRecordId: a.id(),
    email: a.string(),           // parishioner's email for the "ready for pickup" notice
    owner: a.string(),           // set by submitCertificateRequest; declared so a function can write it (owners can't create rows)
  }).authorization(allow => [
    // Parishioners can't create or edit rows (a row could claim to be verified):
    // requests are saved by submitCertificateRequest. They can still read and cancel their own.
    allow.owner().to(['read', 'delete']),
    allow.groups(['admin']),
    allow.groups(['staff']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['itech']).to(['read']),
  ]),

  Mass: a.model({
    date: a.date().required(),
    time: a.string().required(),
    type: a.enum(['daily', 'anticipated', 'special', 'binyag']),
    title: a.string(),
    officiant: a.string(),
    location: a.string(),
    isSpecial: a.boolean().default(false),
    note: a.string(),
  }).authorization(allow => [
    allow.publicApiKey().to(['read']),
    allow.authenticated().to(['read']),
    allow.groups(['admin']),
    allow.groups(['staff']).to(['read']), // Secretary: schedules are Head Admin only
    allow.groups(['itech']).to(['read']),
  ]),

  // One row per day of the week — the recurring pattern shown in
  // "Regular Weekly Mass Schedule" on both the admin Masses page and
  // the parishioner Mass Schedule page. A day with no row yet just
  // falls back to a hardcoded default in the frontend (see
  // weekly-mass-schedule.js) until an admin edits and saves it here.
  WeeklyMassSchedule: a.model({
    dayOfWeek: a.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']),
    times: a.json(),             // array of "h:mm AM/PM" strings, e.g. ["6:00 AM", "7:00 AM"]
    massType: a.enum(['daily', 'anticipated', 'special', 'binyag']),
    label: a.string(),           // optional override title (e.g. "Sunday Mass"); falls back to massType's label
  }).authorization(allow => [
    allow.publicApiKey().to(['read']),
    allow.authenticated().to(['read']),
    allow.groups(['admin']),
    allow.groups(['staff']).to(['read']), // Secretary: schedules are Head Admin only
    allow.groups(['itech']).to(['read']),
  ]),

  MassIntention: a.model({
    donor: a.string().required(),
    type: a.string(),
    names: a.json(),          // array of names the intention is for
    startTime: a.string(),
    endTime: a.string(),
    massDate: a.date(),        // assigned mass date, null until scheduled
    massTime: a.string(),
    offering: a.float(),
    status: a.enum(['pending', 'scheduled', 'completed', 'cancelled', 'rejected']),
    cancelReason: a.string(),
    email: a.string(),           // parishioner's email for cancelled / offered notices (optional)
    // Explicit, like MassCheckIn.owner: the Lambdas set it, and an implicit owner
    // field leaves the create input once the owner rule loses 'create'.
    owner: a.string(),
  }).authorization(allow => [
    allow.owner(),
    allow.groups(['admin', 'staff']),
    allow.groups(['itech']).to(['read']),
  ]),

  FacilityBooking: a.model({
    requesterName: a.string(),
    facilityName: a.string().required(),
    date: a.date().required(),
    startTime: a.string(),
    endTime: a.string(),
    purpose: a.string(),
    attendees: a.integer(),
    notes: a.string(),
    status: a.enum(['pending', 'approved', 'declined']),
    email: a.string(),           // parishioner's email for booking notifications (optional)
  }).authorization(allow => [
    allow.owner(),
    allow.groups(['admin', 'staff']),
    allow.groups(['itech']).to(['read']),
  ]),

  Donation: a.model({
    donor: a.string(),
    amount: a.float().required(),
    method: a.string(),
    purpose: a.string(),
    date: a.date(),
    anonymous: a.boolean().default(false),
    status: a.string(),          // 'submitted' | 'verified' | 'rejected'; empty = older, counts as verified
    referenceNumber: a.string(),
    goalId: a.string(),          // DonationGoal.id, set by submitDonation; older rows match goals by purpose name
    owner: a.string(),           // explicit: see MassIntention.owner
  }).authorization(allow => [
    allow.owner(),
    allow.groups(['admin']),
    allow.groups(['staff']).to(['create', 'read', 'update']), // Secretary records gifts and verifies payments
    allow.groups(['itech']).to(['read']),
  ]),

  // Parish contact details shown by the Parish Assistant ("How do I contact
  // the parish?"). The app keeps ONE record; ITech and the Head Admin edit it
  // (ITech → Parish Info, Admin → Parish Info). Not deletable from the app.
  ParishInfo: a.model({
    officeHoursEn: a.string(),
    officeHoursFil: a.string(),
    phone: a.string(),
    email: a.string(),
    facebook: a.string(),
    location: a.string(),
    updatedByName: a.string(),
  }).authorization(allow => [
    allow.publicApiKey().to(['read']),
    allow.authenticated().to(['read']),
    allow.groups(['admin', 'itech']).to(['create', 'read', 'update']),
  ]),

  // Fundraising goals shown on the Donations pages (admin + parishioner).
  // "Raised" is computed in the browser from Donation rows whose purpose
  // matches the goal name.
  DonationGoal: a.model({
    name: a.string().required(),
    targetAmount: a.float().required(),
    deadline: a.date(),
    description: a.string(),
    active: a.boolean().default(true),
    closedReason: a.string(),
  }).authorization(allow => [
    allow.authenticated().to(['read']),
    allow.groups(['admin']),
    allow.groups(['staff', 'itech']).to(['read']), // Secretary: view only
  ]),

  Announcement: a.model({
    title: a.string().required(),
    body: a.string().required(),
    audience: a.string(),
    published: a.boolean().default(true),
    media: a.json(),
  }).authorization(allow => [
    allow.publicApiKey().to(['read']),
    allow.authenticated().to(['read']),
    allow.groups(['admin', 'media']),
    allow.groups(['staff']).to(['create', 'read', 'update']), // Secretary drafts; no delete
    allow.groups(['itech']).to(['read']),
  ]),

  Blessing: a.model({
    requesterName: a.string().required(),
    type: a.string().required(),
    location: a.string(),
    contact: a.string(),
    notes: a.string(),
    details: a.json(),           // dynamic fields per service type (child's name, address, etc.)
    // pending | temporary-approval | payment-submitted | scheduled | completed |
    // declined | cancelled | void. A plain string: GraphQL enum values can't hold hyphens.
    status: a.string(),
    preferredDate: a.date(),
    date: a.date(),
    time: a.string(),
    declineReason: a.string(),
    email: a.string(),           // parishioner's email for booking notifications (optional)
    owner: a.string(),           // explicit: see MassIntention.owner
  }).authorization(allow => [
    allow.owner(),
    allow.groups(['admin', 'staff']),
    allow.groups(['itech']).to(['read']),
  ]),

  CloudFile: a.model({
    name: a.string().required(),
    url: a.string().required(),
    folder: a.string(),
    bytes: a.integer(),
  }).authorization(allow => [
    allow.groups(['itech', 'admin', 'media', 'staff']),
  ]),

  SpecialSchedule: a.model({
    name: a.string().required(),
    type: a.string(),
    status: a.string(),
    startDate: a.date(),
    endDate: a.date(),
    note: a.string(),
  }).authorization(allow => [
    allow.publicApiKey().to(['read']),
    allow.authenticated().to(['read']),
    allow.groups(['admin']),
    allow.groups(['staff']).to(['read']), // Secretary: schedules are Head Admin only
    allow.groups(['itech']).to(['read']),
  ]),

  // Tamper-evident audit trail: no one can update or delete entries.
  AccessLog: a.model({
    userName: a.string(),
    fileName: a.string(),
    action: a.string(),
    actorRole: a.string(),
    actorKey: a.string(),        // the staff member's sub
    targetType: a.string(),
    targetId: a.string(),
    before: a.string(),          // JSON
    after: a.string(),           // JSON
  }).authorization(allow => [
    allow.authenticated().to(['create']),
    allow.groups(['itech', 'admin']).to(['read']),
  ]),

  // Extra sign-in protection: one row per user, keyed by Cognito sub. Only the
  // loginCode function (IAM, schema-level rule below) can read or write it, so
  // the code hash never reaches the browser.
  TwoFactor: a.model({
    sub: a.string().required(),
    enabled: a.boolean(),
    codeHash: a.string(),
    codeExpires: a.string(),
    codeSentAt: a.string(),
    attempts: a.integer(),
    verifiedUntil: a.string(),   // ISO time, set by loginCode verify (now + 12 h); staff-facing functions refuse after it when enabled
  }).identifier(['sub'])
    // No browser access at all: the empty group matches nobody. The loginCode
    // function reaches it through the schema-level allow.resource rule.
    .authorization(allow => [allow.groups(['no-browser-access'])]),

  // ---------- Recycle Bin (30-day archive) ----------

  // Before the browser deletes a record it saves a full copy here. Staff can
  // restore it for 30 days; purgeArchive then removes it for good (and the S3
  // file of a CloudFile, unless a ParishRecord still points at it).
  // Never archived: PaymentRecord, AccessLog, ParishSettings, Donation,
  // TwoFactor, ConsentRecord. Parishioners get no access: cancelling their own
  // request is not archived.
  ArchivedItem: a.model({
    sourceModel: a.string().required(),  // 'ParishRecord', 'Announcement', 'CloudFile', ...
    sourceId: a.string().required(),     // the id the record had; reused when restored
    label: a.string().required(),        // 'Announcement — Easter Schedule'
    snapshot: a.json().required(),       // the whole row as JSON text (stay under DynamoDB's 400 KB item limit)
    filePath: a.string(),                // CloudFile only: the S3 object to remove when purged
    deletedBy: a.string(),               // 'Maria Cruz · Head Admin'
    deletedAt: a.datetime().required(),
    purgeAfter: a.datetime().required(), // deletedAt + 30 days
  }).authorization((allow) => [
    allow.groups(['admin', 'staff', 'itech']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['media']).to(['create', 'delete']),  // Media can delete things but cannot browse the bin
  ]),

  Role: a.model({
    role: a.string().required(),
    permissions: a.json(),
    users: a.string(),
  }).authorization(allow => [
    allow.groups(['itech']),
    allow.groups(['admin']).to(['read']),
  ]),

  // ---------- Media team ----------

  ContentCalendarEntry: a.model({
    date: a.date().required(),
    title: a.string().required(),
    platform: a.string(),        // "Facebook" | "Instagram" | ...
    status: a.string(),          // "draft" | "scheduled" | "published"
    notes: a.string(),
  }).authorization(allow => [
    allow.groups(['media', 'admin']),
    allow.groups(['itech']).to(['read']),
  ]),

  PostTemplate: a.model({
    title: a.string().required(),
    category: a.string(),        // "Mass Schedule" | "Feast Day Greeting" | "Novena Reminder" | ...
    body: a.string().required(),
  }).authorization(allow => [
    allow.groups(['media', 'admin']),
    allow.groups(['itech']).to(['read']),
  ]),

  EventCoverageRequest: a.model({
    eventName: a.string().required(),
    date: a.date().required(),
    location: a.string(),
    contact: a.string(),         // ministry or person requesting
    requestedBy: a.string(),     // who submitted it (ministry name for now)
    notes: a.string(),
    status: a.string(),          // "pending" | "approved" | "rejected"
    rejectionReason: a.string(),
  }).authorization(allow => [
    allow.groups(['media', 'admin']),
    allow.groups(['staff']).to(['create', 'read']),
    allow.groups(['itech']).to(['read']),
  ]),

  // The frontend keeps exactly ONE record of this model.
  // No delete rule on purpose: livestream records can't be deleted from the app.
  LivestreamStatus: a.model({
    isLive: a.boolean(),
    platform: a.string(),
    url: a.string(),
  }).authorization(allow => [
    allow.publicApiKey().to(['read']),
    allow.authenticated().to(['read']),
    allow.groups(['media', 'admin']).to(['create', 'read', 'update']),
    allow.groups(['itech']).to(['read']),
  ]),

  // One record per "Go Live", for history. Not deletable from the app.
  LivestreamSession: a.model({
    platform: a.string(),
    url: a.string(),
    startedAt: a.datetime(),
  }).authorization(allow => [
    allow.groups(['media', 'admin']).to(['create', 'read', 'update']),
    allow.groups(['itech']).to(['read']),
  ]),

  // ---------- Editable service schedules ----------

  // One record per service type.
  ServiceSlot: a.model({
    serviceType: a.string().required(),  // must match Blessing.type exactly, e.g. "Baptism", "Wedding"
    days: a.integer().array(),           // 0=Sunday ... 6=Saturday
    times: a.string().array(),           // 12-hour strings like "09:00 AM", "02:00 PM"
    capacity: a.integer(),               // bookings allowed per slot
    leadDays: a.integer(),               // earliest bookable day from today
    windowDays: a.integer(),             // how far ahead booking is open
    location: a.string(),                // e.g. "Main Church"
    locationField: a.string(),           // optional: use this requester-typed detail as location, e.g. "Complete Address"
    active: a.boolean(),
  }).authorization(allow => [
    allow.publicApiKey().to(['read']),
    allow.authenticated().to(['read']),
    // ITech edits schedules (Sacra ITech → Service Schedules); delete = "Reset to default".
    allow.groups(['admin', 'itech']),
    allow.groups(['staff']).to(['read']), // Secretary: schedules are Head Admin / ITech only
  ]),

  // ---------- Booking notifications ----------

  sendBookingEmail: a.mutation()
    .arguments({
      to: a.string().required(),
      subject: a.string().required(),
      body: a.string().required(),
    })
    .returns(a.boolean())
    .handler(a.handler.function(sendBookingEmail))
    .authorization(allow => [allow.authenticated()]),

  // ---------- Parishioner email notifications ----------

  // Replaces server/email-notifier's local-only Express proxy: the same
  // job (Gmail via an App Password, not SES — SES production access was
  // denied for this account, so it can only reach addresses manually
  // verified in SES), but reachable from anywhere, not just localhost.
  // signup-code/password-reset fire before the caller is signed in, so this
  // allows guests at the schema level; the staff/self rules per kind are
  // enforced in the function itself (see functions/notify-parishioner).
  // detailsLines travels as a JSON string, same convention as
  // chatWithAssistant's history/context above.
  notifyParishioner: a.mutation()
    .arguments({
      kind: a.string().required(),
      to: a.string().required(),
      name: a.string(),
      serviceType: a.string(),
      certificateType: a.string(),
      status: a.string(),
      date: a.string(),
      time: a.string(),
      declineReason: a.string(),
      location: a.string(),
      contact: a.string(),
      detailsLines: a.string(),
    })
    .returns(a.json())
    .handler(a.handler.function(notifyParishioner))
    .authorization(allow => [allow.publicApiKey(), allow.authenticated()]),

  // Email a 6-digit code to the caller's own address and check it
  // (functions/login-code). action: status | send | verify;
  // purpose: signin | enable | disable.
  loginCode: a.mutation()
    .arguments({
      action: a.string().required(),
      purpose: a.string(),
      code: a.string(),
    })
    .returns(a.json())
    .handler(a.handler.function(loginCodeFn))
    .authorization(allow => [allow.authenticated()]),

  // ---------- Parish Assistant chat ----------

  // Replaces server/ai-chat's local-only Express proxy: the same job (hide
  // the OpenRouter key, require a signed-in parishioner), but reachable from
  // anywhere, not just localhost. history/context travel as JSON strings
  // (the handler JSON.parses them) rather than a.json() arguments — no
  // precedent for AWSJSON as a custom mutation ARGUMENT elsewhere in this
  // schema, only as a return type, so this sticks to the proven shape.
  chatWithAssistant: a.mutation()
    .arguments({
      message: a.string().required(),
      history: a.string(),   // JSON-stringified [{role, content}, ...]
      context: a.string(),   // JSON-stringified live parish facts
      lang: a.string(),      // 'en' | 'fil'
    })
    .returns(a.string())
    .handler(a.handler.function(parishAssistantChat))
    .authorization(allow => [allow.authenticated()]),

  // ---------- Double-booking check ----------

  // One booked slot, with no personal details.
  TakenSlot: a.customType({
    name: a.string(),      // Blessing.type or FacilityBooking.facilityName
    date: a.date(),
    time: a.string(),      // Blessing.time or FacilityBooking.startTime
    endTime: a.string(),   // FacilityBooking.endTime (null for blessings)
    status: a.string(),
  }),

  // Every non-declined booking between from and to (inclusive, max 400 days),
  // across all parishioners. kind: "blessing" | "facility".
  takenSlots: a.query()
    .arguments({
      kind: a.string().required(),
      from: a.date().required(),
      to: a.date().required(),
    })
    .returns(a.ref('TakenSlot').array())
    .handler(a.handler.function(takenSlots))
    .authorization(allow => [allow.publicApiKey(), allow.authenticated()]),

  // ---------- Mass attendance check-in ----------

  // One per Mass that has check-in open (created by the parish office).
  MassCheckInSession: a.model({
    massId: a.id(),                      // optional link to Mass
    massDate: a.date().required(),
    massTime: a.string().required(),     // same format as Mass.time, e.g. "06:00 AM"
    title: a.string(),                   // e.g. "Sunday Mass", "Simbang Gabi – Day 3"
    codeHash: a.string().required(),     // SHA-256 hex of `${id}:${CODE}`; the plain code is never stored
    opensAt: a.datetime().required(),
    closesAt: a.datetime().required(),
    status: a.enum(['open', 'closed']),
  }).authorization(allow => [
    allow.authenticated().to(['read']),
    allow.groups(['admin', 'staff']),
    allow.groups(['itech']).to(['read']),
  ]),

  // One per parishioner per session. Read-only through the API; only the
  // checkIn function (IAM, see schema authorization below) creates these,
  // with the caller as owner.
  MassCheckIn: a.model({
    sessionId: a.id().required(),
    parishionerName: a.string().required(),  // display name
    parishionerKey: a.string().required(),   // lowercased, trimmed, single-spaced name
    massDate: a.date().required(),
    massTime: a.string().required(),
    title: a.string(),
    checkedInAt: a.datetime().required(),
    // Explicit field (not an implicit allow.owner() field) — implicit owner
    // fields are only writable through Create/UpdateInput when the owner rule
    // itself includes 'create'/'update', which this one deliberately doesn't
    // (only the checkIn function may write, via its IAM grant below). Without
    // an explicit field, "owner" doesn't exist on CreateMassCheckInInput at
    // all, which is what was breaking every check-in. identityClaim is 'sub',
    // not the default 'cognito:username', for the same reason as ChatMessage
    // (see that model): that claim isn't on every token this app presents.
    owner: a.string(),
  })
  .secondaryIndexes(index => [
    index('parishionerKey'),   // one person's history
    index('sessionId'),        // a session's live count
  ])
  .authorization(allow => [
    allow.ownerDefinedIn('owner').identityClaim('sub').to(['read']),
    allow.groups(['admin', 'staff']).to(['read']),
    allow.groups(['itech']).to(['read']),
  ]),

  // Per-parishioner settings and My Profile details. Email isn't stored here —
  // it's a Cognito attribute edited through the real account, not this record.
  ParishionerPreference: a.model({
    parishionerKey: a.string().required(),
    displayName: a.string(),
    showOnHonorRoll: a.boolean().default(true),  // "Faithful Givers" list opt-out
    phone: a.string(),
    address: a.string(),
    about: a.string(),
    avatarKey: a.string(),   // bare S3 path under avatars/{identityId}/..., resolved via getUrl()
    // Sensitive personal information under RA 10173.
    birthdate: a.date(),
    sex: a.string(),
    isPwd: a.boolean(),
    pwdType: a.string(),
    accommodations: a.string(),
  })
  .secondaryIndexes(index => [index('parishionerKey')])
  .authorization(allow => [
    allow.owner(),
    allow.groups(['admin', 'staff']).to(['read']),
    allow.groups(['itech']).to(['read']),
  ]),

  // Validates the session code and records one MassCheckIn per parishioner.
  // Returns { ok, reason? , already?, checkIn? } — see functions/check-in/handler.ts.
  checkIn: a.mutation()
    .arguments({
      sessionId: a.id().required(),
      code: a.string().required(),
      parishionerName: a.string().required(),
    })
    .returns(a.json())
    .handler(a.handler.function(checkInFunction))
    .authorization(allow => [allow.authenticated()]),

  // ---------- Parish office chat ----------

  // One conversation per parishioner, threadId = their Cognito sub. On a
  // reply, the frontend sets owner to the parishioner's own owner value
  // (copied from one of their earlier messages) so they can read it; admin
  // and staff aren't limited by owner since they also have group access.
  ChatMessage: a.model({
    threadId: a.string().required(),      // the parishioner's Cognito sub (user id)
    fromOffice: a.boolean(),              // true = sent by Head Admin or Secretary
    senderName: a.string(),
    parishionerName: a.string(),
    body: a.string().required(),
    readByOffice: a.boolean(),
    readByParishioner: a.boolean(),
    // Explicit field (not an implicit allow.owner() field) so office replies
    // can set it to the parishioner's identity, letting them read the reply.
    // Holds the parishioner's Cognito sub (same value as threadId) — identityClaim
    // is 'sub', not the default 'cognito:username', because that claim isn't on
    // every token this app presents to AppSync (group-based rules below still
    // work regardless, since 'cognito:groups' is on both token types).
    owner: a.string(),
    // Explicit field, not the model's auto-managed timestamp: the GSI sort
    // key must be a field declared here, so the frontend sets this itself
    // (e.g. new Date().toISOString()) when creating a message.
    createdAt: a.datetime().required(),
  })
  .secondaryIndexes((index) => [index('threadId').sortKeys(['createdAt'])])
  .authorization((allow) => [
    allow.ownerDefinedIn('owner').identityClaim('sub').to(['create', 'read', 'update']),
    allow.groups(['admin', 'staff']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['itech']).to(['read']),
  ]),

  // ---------- Prayer Wall + Ministry Sign-ups ----------

  // Prayer requests moderated by the parish office before they're shown publicly.
  PrayerRequest: a.model({
    body: a.string().required(),
    authorName: a.string(),        // empty when posted anonymously
    anonymous: a.boolean(),
    authorKey: a.string(),         // the poster's Cognito sub, so they can follow their own requests
    status: a.enum(['pending', 'approved', 'rejected', 'removed']),
    moderationNote: a.string(),
  }).authorization((allow) => [
    allow.authenticated().to(['create', 'read']),
    allow.groups(['admin', 'staff']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['itech']).to(['read']),
  ]),

  // One row per "I prayed for this".
  PrayerReaction: a.model({
    requestId: a.id().required(),
    reactorKey: a.string().required(),   // reacting user's Cognito sub
  }).authorization((allow) => [
    allow.authenticated().to(['create', 'read']),
    allow.groups(['admin', 'staff']).to(['read', 'delete']),
  ]),

  // Lector / choir / altar server / usher sign-ups per Mass.
  MinistrySignup: a.model({
    ministry: a.string().required(),     // 'lector' | 'choir' | 'altar-server' | 'usher'
    massDate: a.date().required(),
    massTime: a.string(),
    massTitle: a.string(),
    volunteerId: a.string().required(),  // volunteer's Cognito sub
    volunteerName: a.string(),
    swapRequested: a.boolean(),
  }).authorization((allow) => [
    allow.ownerDefinedIn('volunteerId').identityClaim('sub').to(['create', 'read', 'update', 'delete']),
    allow.authenticated().to(['read', 'update']),   // so a parishioner can take over a slot marked for swap
    allow.groups(['admin', 'staff']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['itech']).to(['read']),
  ]),

  // ---------- Faith Journey badges ----------

  // Custom badges made by the Head Admin. 'auto' badges are earned by a rule
  // the frontend evaluates against existing records; 'manual' ones are given
  // by hand (see BadgeAward). group/tier/mode are plain strings on purpose:
  // the frontend validates their values.
  CustomBadge: a.model({
    name: a.string().required(),
    description: a.string(),
    group: a.string(),        // 'mass' | 'giving' | 'community' | 'honors'
    tier: a.string(),         // 'bronze' | 'silver' | 'gold'
    icon: a.string(),         // icon key, e.g. 'crown', 'book', 'bell'
    mode: a.string(),         // 'auto' | 'manual'
    rule: a.json(),           // { kind, target, from?, to?, match?, ministry?, ministryLabel? }
    active: a.boolean(),      // false = hidden from parishioners
    createdByName: a.string(),
  }).authorization((allow) => [
    allow.authenticated().to(['read']),
    allow.groups(['admin']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['staff', 'itech']).to(['read']),
  ]),

  // One row per manual badge given to a parishioner.
  BadgeAward: a.model({
    badgeId: a.id().required(),            // CustomBadge.id
    parishionerKey: a.string().required(), // lowercased, trimmed, single-spaced full name
    parishionerName: a.string(),
    note: a.string(),
    awardedOn: a.date(),
    awardedByName: a.string(),
  }).authorization((allow) => [
    allow.authenticated().to(['read']),
    allow.groups(['admin', 'staff']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['itech']).to(['read']),
  ]),

  // ---------- Columbary ----------

  // One wall/section of niches laid out as a rows × columns grid.
  ColumbarySection: a.model({
    name: a.string().required(),
    code: a.string().required(),   // short prefix in niche codes, e.g. "A" in "A-3-07"
    rows: a.integer().required(),
    columns: a.integer().required(),
    rowPrices: a.json(),
    blocked: a.json(),
    taken: a.json(),
    sortOrder: a.integer(),
    note: a.string(),
  }).authorization((allow) => [
    allow.publicApiKey().to(['read']),
    allow.authenticated().to(['read']),
    allow.groups(['admin']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['staff']).to(['read', 'update']),
    allow.groups(['itech']).to(['read']),
  ]),

  // One niche reserved for a family. status/paymentPlan are plain strings on
  // purpose: the frontend validates their values. Owners can request and view
  // their own reservation; only the parish office changes or removes it.
  NicheReservation: a.model({
    sectionId: a.id().required(),  // ColumbarySection.id
    row: a.integer().required(),
    col: a.integer().required(),
    nicheCode: a.string().required(),
    ownerName: a.string().required(),
    ownerKey: a.string(),
    contact: a.string(),
    email: a.string(),
    price: a.float(),
    paymentPlan: a.string(),
    status: a.string(),
    notes: a.string(),
    declineReason: a.string(),
    occupants: a.json(),
    firstUseDate: a.date(),
    requestedOnline: a.boolean(),
  }).authorization((allow) => [
    allow.owner().to(['create', 'read']),
    allow.groups(['admin', 'staff']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['itech']).to(['read']),
  ]),

  // Payments toward a NicheReservation. Parish office only — parishioners
  // can't read these.
  NichePayment: a.model({
    reservationId: a.id().required(),  // NicheReservation.id
    kind: a.string(),
    amount: a.float().required(),
    paidOn: a.date(),
    orNumber: a.string(),              // official receipt number
    method: a.string(),
    note: a.string(),
    recordedByName: a.string(),
  }).authorization((allow) => [
    allow.groups(['admin', 'staff']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['itech']).to(['read']),
  ]),

  // ---------- Parish Servers ----------

  // A parishioner who serves the parish applies to be verified. The Head Admin
  // approves (and calls setServerRole to add the "server" group) or declines.
  // status is a plain string on purpose: the frontend validates its values.
  ServerApplication: a.model({
    applicantKey: a.string().required(),   // the applicant's Cognito sub
    applicantName: a.string().required(),
    email: a.string(),
    contact: a.string(),                   // 11-digit mobile, e.g. 09171234567
    ministry: a.string().required(),       // 'Lectors', 'Parish office staff', …
    role: a.string().required(),           // their role in it
    servingSince: a.string(),              // year they started, e.g. '2019'
    confirmWith: a.string(),               // coordinator / priest; older rows only, the form no longer asks
    message: a.string(),
    status: a.string(),                    // 'pending' | 'approved' | 'declined' | 'revoked'
    reviewedBy: a.string(),
    reviewedAt: a.datetime(),
    reason: a.string(),                    // why declined / removed
    validUntil: a.date(),                  // approved until (one year)
    conditions: a.json(),                  // [{ q, a: 'yes' | 'no' }]
    isFirstTime: a.boolean(),
    owner: a.string(),                     // explicit: see MassIntention.owner
  }).authorization((allow) => [
    allow.owner().to(['create', 'read', 'delete']),   // apply, see own, withdraw
    allow.groups(['admin']).to(['read', 'update', 'delete']),
    allow.groups(['staff', 'itech']).to(['read']),
  ]),

  // ---------- Parish rules and payments ----------

  // The app keeps ONE record: fees, time limits, distance bands, refund terms.
  ParishSettings: a.model({
    settings: a.json().required(),
    updatedByName: a.string(),
  }).authorization((allow) => [
    allow.publicApiKey().to(['read']),   // the homepage shows the fees
    allow.authenticated().to(['read']),
    allow.groups(['admin']).to(['create', 'read', 'update', 'delete']),
  ]),

  PaymentRecord: a.model({
    requestType: a.string().required(),  // 'Service' | 'Mass Intention' | 'Donation'
    requestId: a.string().required(),
    payerName: a.string().required(),
    amount: a.float().required(),
    method: a.string(),
    referenceNumber: a.string(),         // empty for bank and cash gifts
    status: a.string().required(),       // 'submitted' | 'verified' | 'rejected'
    verifiedBy: a.string(),
    verifiedAt: a.datetime(),
    note: a.string(),                    // for Mass intentions: the record ids, comma separated
    owner: a.string(),                   // explicit: see MassIntention.owner
  }).authorization((allow) => [
    allow.owner().to(['create', 'read']),
    allow.groups(['admin']).to(['create', 'read', 'update', 'delete']),
    allow.groups(['staff']).to(['create', 'read', 'update']),
    allow.groups(['itech']).to(['read']),
  ]),

  ConsentRecord: a.model({
    subjectKey: a.string().required(),   // the account's sub
    purpose: a.string().required(),      // 'sign-up' | 'parish-server' | 'profile' | 'service-request'
    version: a.string().required(),
    acceptedAt: a.datetime().required(),
  }).authorization((allow) => [
    allow.owner().to(['create', 'read']),
    allow.groups(['admin']).to(['read']),
  ]),

  MinistryCancellation: a.model({
    ministry: a.string().required(),
    massDate: a.date().required(),
    massTime: a.string().required(),
    volunteerId: a.string().required(),
    volunteerName: a.string(),
    reason: a.string().required(),
    emergency: a.boolean(),
  }).authorization((allow) => [
    allow.owner().to(['create', 'read']),
    allow.groups(['admin', 'staff']).to(['read', 'delete']),
    allow.groups(['itech']).to(['read']),
  ]),

  // ---------- Parishioner writes the server checks ----------

  // Each replies { success, data } or { success: false, error }. The handlers
  // decide status, names and amounts themselves.
  createServiceRequest: a.mutation()
    .arguments({ input: a.json().required() })
    .returns(a.json())
    .handler(a.handler.function(createServiceRequestFn))
    .authorization(allow => [allow.authenticated()]),

  // action: 'cancel' | 'reschedule' | 'set-reminder'
  changeMyRequest: a.mutation()
    .arguments({
      id: a.id().required(),
      action: a.string().required(),
      date: a.string(),
      time: a.string(),
      reason: a.string(),
      reminder: a.string(),
    })
    .returns(a.json())
    .handler(a.handler.function(changeMyRequestFn))
    .authorization(allow => [allow.authenticated()]),

  submitServicePayment: a.mutation()
    .arguments({
      requestId: a.id().required(),
      method: a.string(),
      referenceNumber: a.string(),
    })
    .returns(a.json())
    .handler(a.handler.function(submitServicePaymentFn))
    .authorization(allow => [allow.authenticated()]),

  submitDonation: a.mutation()
    .arguments({
      amount: a.float().required(),
      method: a.string(),
      purpose: a.string(),
      date: a.string(),
      anonymous: a.boolean(),
      referenceNumber: a.string(),
      goalId: a.string(),   // DonationGoal.id; the frontend sends it only when Donation.goalId is in amplify_outputs.json
    })
    .returns(a.json())
    .handler(a.handler.function(submitDonationFn))
    .authorization(allow => [allow.authenticated()]),

  submitMassIntentions: a.mutation()
    .arguments({
      records: a.json().required(),
      amount: a.float().required(),
      method: a.string(),
      referenceNumber: a.string(),
    })
    .returns(a.json())
    .handler(a.handler.function(submitMassIntentionsFn))
    .authorization(allow => [allow.authenticated()]),

  submitServerApplication: a.mutation()
    .arguments({ input: a.json().required() })
    .returns(a.json())
    .handler(a.handler.function(submitServerApplicationFn))
    .authorization(allow => [allow.authenticated()]),

  // volunteerId, volunteerName and swapRequested are accepted but ignored:
  // the volunteer is always the caller.
  volunteerForSlot: a.mutation()
    .arguments({
      ministry: a.string().required(),
      massDate: a.string().required(),
      massTime: a.string().required(),
      massTitle: a.string(),
      volunteerId: a.string(),
      volunteerName: a.string(),
      swapRequested: a.boolean(),
    })
    .returns(a.json())
    .handler(a.handler.function(volunteerForSlotFn))
    .authorization(allow => [allow.authenticated()]),

  takeOverSlot: a.mutation()
    .arguments({ id: a.id().required() })
    .returns(a.json())
    .handler(a.handler.function(takeOverSlotFn))
    .authorization(allow => [allow.authenticated()]),

  // { match: false } or { match: true, recordId, fullName, dateOfEvent, officiant }.
  verifyRecord: a.query()
    .arguments({
      certificateType: a.string().required(),
      fullName: a.string(),
      birthdate: a.string(),
      groomName: a.string(),
      brideName: a.string(),
      eventDate: a.string(),
    })
    .returns(a.json())
    .handler(a.handler.function(verifyRecordFn))
    .authorization(allow => [allow.authenticated()]),

  // input: { certificateType, purpose, notes, details, verification?: { fullName, birthdate, groomName, brideName, eventDate } }
  // Replies { success, data: <the saved CertificateRequest> } or { success: false, error }.
  submitCertificateRequest: a.mutation()
    .arguments({ input: a.json().required() })
    .returns(a.json())
    .handler(a.handler.function(submitCertificateRequestFn))
    .authorization(allow => [allow.authenticated()]),

  // The caller's released certificate, with the SYSTEM GENERATED watermark drawn
  // on the server. { success, data: { path, url, systemGenerated } } or
  // { success: false, error }. See functions/view-certificate.
  viewCertificate: a.query()
    .arguments({ requestId: a.string().required() })
    .returns(a.json())
    .handler(a.handler.function(viewCertificateFn))
    .authorization(allow => [allow.authenticated()]),

  // ---------- Parish-wide summaries (no contact details) ----------

  // Honor roll: [{ name, key, streak }] — donors with 3+ consecutive months of
  // giving, ending this month or last. Never includes amounts.
  faithfulGivers: a.query()
    .returns(a.json())
    .handler(a.handler.function(faithfulGivers))
    .authorization(allow => [allow.authenticated()]),

  // [{ purpose, total, goalId? }] — sum of Donation.amount, grouped by goalId when
  // a donation has one (purpose is then the goal's current name), else by purpose.
  // Always an array. No names.
  donationTotals: a.query()
    .returns(a.json())
    .handler(a.handler.function(donationTotals))
    .authorization(allow => [allow.authenticated()]),

  // [{ massDate, massTime, type, names, startTime, endTime, status }] for Mass
  // intentions between from and to (inclusive), excluding cancelled/rejected.
  // No donor, no offering.
  communityIntentions: a.query()
    .arguments({
      from: a.date().required(),
      to: a.date().required(),
    })
    .returns(a.json())
    .handler(a.handler.function(communityIntentions))
    .authorization(allow => [allow.authenticated()]),

  // ---------- User administration (Sacra ITech → Roles & Access) ----------
  // All handled by functions/user-admin. role: admin | staff | itech | media | parishioner

  // [{ username, sub, email, firstName, lastName, groups, status, enabled, createdAt }]
  listUsers: a.query()
    .returns(a.json())
    .handler(a.handler.function(userAdmin))
    .authorization(allow => [allow.groups(['itech'])]),

  // { ok, message }
  setUserRole: a.mutation()
    .arguments({
      username: a.string().required(),
      role: a.string().required(),
    })
    .returns(a.json())
    .handler(a.handler.function(userAdmin))
    .authorization(allow => [allow.groups(['itech'])]),

  // { ok, username, message } — Cognito emails a temporary password.
  createStaffUser: a.mutation()
    .arguments({
      email: a.string().required(),
      firstName: a.string().required(),
      lastName: a.string().required(),
      role: a.string().required(),
    })
    .returns(a.json())
    .handler(a.handler.function(userAdmin))
    .authorization(allow => [allow.groups(['itech'])]),

  // { ok, message }
  setUserEnabled: a.mutation()
    .arguments({
      username: a.string().required(),
      enabled: a.boolean().required(),
    })
    .returns(a.json())
    .handler(a.handler.function(userAdmin))
    .authorization(allow => [allow.groups(['itech'])]),

  // { success } or { success: false, error }. Adds or removes ONLY the
  // "server" group (verified Parish Server); handled by functions/set-server-role.
  // (Not `on`: AppSync's parser rejects it as a name — it's a GraphQL keyword.)
  setServerRole: a.mutation()
    .arguments({
      sub: a.string().required(),
      enabled: a.boolean().required(),
    })
    .returns(a.json())
    .handler(a.handler.function(setServerRoleFn))
    .authorization(allow => [allow.groups(['admin'])]),

})
// Server-side functions that read data with IAM (not reachable from the browser).
.authorization(allow => [
  allow.resource(blessingReminder).to(['query']),
  allow.resource(takenSlots).to(['query']),
  allow.resource(checkInFunction).to(['query', 'mutate']),
  allow.resource(faithfulGivers).to(['query']),
  allow.resource(donationTotals).to(['query']),
  allow.resource(communityIntentions).to(['query']),
  allow.resource(notifyParishioner).to(['query', 'mutate']),
  allow.resource(createServiceRequestFn).to(['query', 'mutate']),
  allow.resource(changeMyRequestFn).to(['query', 'mutate']),
  allow.resource(submitServicePaymentFn).to(['query', 'mutate']),
  allow.resource(submitDonationFn).to(['query', 'mutate']),
  allow.resource(submitMassIntentionsFn).to(['query', 'mutate']),
  allow.resource(submitServerApplicationFn).to(['query', 'mutate']),
  allow.resource(volunteerForSlotFn).to(['query', 'mutate']),
  allow.resource(takeOverSlotFn).to(['query', 'mutate']),
  allow.resource(verifyRecordFn).to(['query', 'mutate']),
  allow.resource(submitCertificateRequestFn).to(['query', 'mutate']),
  allow.resource(voidUnpaid).to(['query', 'mutate']),
  allow.resource(loginCodeFn).to(['query', 'mutate']),
  allow.resource(purgeArchive).to(['query', 'mutate']),
  allow.resource(viewCertificateFn).to(['query']),
]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    // Signed-in users by default; the API key stays for public (guest) pages.
    defaultAuthorizationMode: 'userPool',
    apiKeyAuthorizationMode: { expiresInDays: 365 },
  },
});