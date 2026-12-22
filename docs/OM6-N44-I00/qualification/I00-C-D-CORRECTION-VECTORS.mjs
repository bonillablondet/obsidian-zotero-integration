import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const canonical = (value) => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    if (typeof value === 'string') {
      for (let i = 0; i < value.length; i++) {
        const c = value.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
          const next = value.charCodeAt(++i);
          if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('unpaired surrogate');
        } else if (c >= 0xdc00 && c <= 0xdfff) throw new Error('unpaired surrogate');
      }
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) throw new Error('invalid integer');
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort(); // ECMAScript UTF-16 code-unit order
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  throw new Error('unsupported value');
};

const hash = (domain, value) => createHash('sha256')
  .update(Buffer.from(domain, 'utf8'))
  .update(Buffer.from(canonical(value), 'utf8'))
  .digest('hex');
const digest = (domain) => `org.obsidian-zotero-integration.reconciliation.${domain}.v1\n`;
const matDomain = digest('material');
const reviewDomain = digest('review');
const authDomain = digest('authorization');
const admissionDomain = digest('review-admission');
const intentDomain = digest('review-intent');
const material = { schema: 'material.v1', source: 'bytes-1', dependencies: [] };
const materialDigest = hash(matDomain, material);
const renderedDigest = hash(digest('rendered'), { materialDigest, outputBytesBase64url: Buffer.from('candidate').toString('base64url') });
const finalizedDigest = hash(digest('finalized'), { materialDigest, renderedDigest, finalizedBytesBase64url: Buffer.from('final').toString('base64url') });
const effectDigest = hash(digest('effects'), [{ ordinal: 0, path: 'A.md', digest: 'a'.repeat(64) }]);
const presentationDigest = hash(digest('presentation'), { finalizedDigest, effectDigest, exactRenderedReviewBytesBase64url: Buffer.from('review').toString('base64url'), orderedEffectRows: ['create A.md'] });
const scopeState = { policyDigest: 'p1', discoveryDigest: 'd1', budgetDigest: 'b1', complete: true, roots: [{ rootId: 'r1', state: 'present', physical: 'dev:ino:1', entryCount: 1, bytesRead: 10, sourceDigest: 'a'.repeat(64), target: { path: 'A.md', exists: false, preimageDigest: null }, collision: 'none', ownershipDigest: 'c'.repeat(64) }] };
const scopeProjection = (value) => ({ policyDigest: value.policyDigest, discoveryDigest: value.discoveryDigest, budgetDigest: value.budgetDigest, complete: value.complete, roots: value.roots });
const reviewedScopeStateDigest = hash(digest('reviewed-scope-state'), scopeProjection(scopeState));
const reviewPreimage = { schema: 'review.v1', materialDigest, renderedDigest, finalizedDigest, effectDigest, presentationDigest, reviewedScopeStateDigest };
const reviewDigest = hash(reviewDomain, reviewPreimage);
const authorizationDigest = hash(authDomain, { schema: 'authorization.v1', reviewDigest, operationId: 'op-1', decision: 'approve', principalId: 'operator-1', nonce: 'n-1' });
const r2AdmissionDigest = 'b'.repeat(64);
const planDigest = 'c'.repeat(64);
const freshAdmissionBindingDigest = hash(admissionDomain, { schema: 'review-admission.v1', reviewDigest, authorizationDigest, r2AdmissionDigest, admittedScopeStateDigest: reviewedScopeStateDigest, planDigest });
const refreshedPlanDigest = 'f'.repeat(64);
const r2IntentDigest = 'd'.repeat(64);
const durableIntentBindingDigest = hash(intentDomain, { schema: 'review-intent.v1', reviewDigest, authorizationDigest, freshAdmissionBindingDigest, r2IntentDigest });
const refreshedObservation = { ...scopeState, observedAt: 'later', elapsedMs: 42 };
const refreshedScopeStateDigest = hash(digest('reviewed-scope-state'), scopeProjection(refreshedObservation));
const refreshedAdmissionBindingDigest = hash(admissionDomain, { schema: 'review-admission.v1', reviewDigest, authorizationDigest, r2AdmissionDigest: 'e'.repeat(64), admittedScopeStateDigest: refreshedScopeStateDigest, planDigest: refreshedPlanDigest });
const changedStateDigest = hash(digest('reviewed-scope-state'), scopeProjection({ ...scopeState, roots: [{ ...scopeState.roots[0], physical: 'dev:ino:2' }] }));
const changedPresentation = hash(digest('presentation'), { finalizedDigest, effectDigest, exactRenderedReviewBytesBase64url: Buffer.from('review').toString('base64url'), orderedEffectRows: ['create B.md'] });

const expectReject = (label, value) => {
  try { canonical(value); return { label, rejected: false }; }
  catch (error) { return { label, rejected: true, reason: error.message }; }
};
const expectRejectBytes = (label, bytes) => {
  try {
    const value = JSON.parse(bytes);
    if (canonical(value) !== bytes) return { label, rejected: true, reason: 'noncanonical bytes' };
    return { label, rejected: false };
  } catch (error) { return { label, rejected: true, reason: error.message }; }
};
const payloadLength = (n) => n === 0 ? 0 : Math.ceil((8 * n) / 6);
const within = (n, cap) => n <= cap;
const m = 1024 * 1024;
const bindingGraph = {
  material: ['rendered', 'finalized', 'review'],
  rendered: ['finalized', 'review'],
  finalized: ['effects', 'presentation'],
  effects: ['presentation', 'review'],
  presentation: ['review'],
  scopeState: ['review'],
  review: ['authorization', 'freshAdmission', 'durableIntentBinding'],
  authorization: ['freshAdmission', 'durableIntentBinding'],
  r2Admission: ['freshAdmission'],
  plan: ['freshAdmission'],
  freshAdmission: ['r2Intent', 'durableIntentBinding'],
  r2Intent: ['durableIntentBinding'],
  durableIntentBinding: [],
};
const topologicalOrder = [];
const visiting = new Set();
const visited = new Set();
const visit = (node) => {
  if (visiting.has(node)) throw new Error(`binding cycle at ${node}`);
  if (visited.has(node)) return;
  visiting.add(node);
  for (const child of bindingGraph[node] ?? []) visit(child);
  visiting.delete(node);
  visited.add(node);
  topologicalOrder.unshift(node);
};
for (const node of Object.keys(bindingGraph)) visit(node);
assert.equal(new Set(topologicalOrder).size, Object.keys(bindingGraph).length);
assert.equal(canonical({ '\ue000': 1, '\u{10000}': 2 }), '{"𐀀":2,"":1}');
assert.equal(materialDigest, '4606d03b7df59814131c827abfd53a95a099a38ecc9a243e09918235f715c643');
assert.equal(reviewedScopeStateDigest, refreshedScopeStateDigest);
assert.notEqual(reviewedScopeStateDigest, changedStateDigest);
assert.notEqual(presentationDigest, changedPresentation);
assert.notEqual(planDigest, refreshedPlanDigest);
assert.notEqual(freshAdmissionBindingDigest, refreshedAdmissionBindingDigest);
assert.equal(payloadLength(1), 2);
assert.equal(payloadLength(16 * m), 22369622);
assert.equal(payloadLength(20 * m), 27962027);
assert.equal(within(16 * m, 16 * m), true);
assert.equal(within(16 * m + 1, 16 * m), false);
assert.equal(within(20 * m, 20 * m), true);
assert.equal(within(20 * m + 1, 20 * m), false);
assert.equal(within(64 * m + 1, 64 * m), false);
assert.equal(within(192 * m + 1, 192 * m), false);
for (const vector of [
  expectReject('negative zero', -0),
  expectReject('unsafe integer', Number.MAX_SAFE_INTEGER + 1),
  expectReject('fraction', 1.5),
  expectReject('BigInt UInt64', 1n),
  expectRejectBytes('exponent integer spelling', '1e3'),
  expectRejectBytes('negative-zero spelling', '-0'),
  expectRejectBytes('fractional spelling', '1.0'),
  expectRejectBytes('leading-zero spelling', '01'),
  expectRejectBytes('whitespace spelling', '{ "a":1}'),
]) assert.equal(vector.rejected, true, `${vector.label} must refuse`);

const result = {
  schema: 'i00-c-d-correction-vectors.v1',
  canonicalization: {
    unicodeUtf16OrderInput: { '\ue000': 1, '\u{10000}': 2 },
    unicodeUtf16OrderCanonical: '{"𐀀":2,"":1}',
    materialDomain: matDomain,
    materialCanonical: canonical(material),
    materialDigest,
    invalidNumbers: [
      expectReject('negative zero', -0),
      expectReject('unsafe integer', Number.MAX_SAFE_INTEGER + 1),
      expectReject('fraction', 1.5),
      expectReject('BigInt UInt64', 1n),
      expectRejectBytes('exponent integer spelling', '1e3'),
      expectRejectBytes('negative-zero spelling', '-0'),
      expectRejectBytes('fractional spelling', '1.0'),
      expectRejectBytes('leading-zero spelling', '01'),
      expectRejectBytes('whitespace spelling', '{ "a":1}'),
    ],
    maxSafeUIntAccepted: canonical(Number.MAX_SAFE_INTEGER),
  },
  forwardBindings: {
    dependencyOrder: topologicalOrder,
    reviewDigest,
    authorizationDigest,
    freshAdmissionBindingDigest,
    durableIntentBindingDigest,
    timestampOnlyRefresh: { reviewedScopeStateDigest, refreshedScopeStateDigest, reviewUnchanged: reviewedScopeStateDigest === refreshedScopeStateDigest, authorizationUnchanged: true, planDigest, refreshedPlanDigest, freshAdmissionBindingDigest, refreshedAdmissionBindingDigest, admissionBindingChangesForFreshRecord: freshAdmissionBindingDigest !== refreshedAdmissionBindingDigest },
    physicalChange: { reviewedScopeStateDigest, changedStateDigest, requiresNewReview: reviewedScopeStateDigest !== changedStateDigest },
    presentationChange: { presentationDigest, changedPresentation, requiresNewReview: presentationDigest !== changedPresentation },
    noCircularFields: ['review.v1 preimage excludes authorization/admission/intent', 'authorization.v1 depends only on review', 'review-admission.v1 depends on review+authorization+R2 admission', 'review-intent.v1 is terminal and is not embedded in prior records'],
  },
  d9: {
    payloadLengths: [0, 1, 2, 3, 4, 16 * m, 20 * m].map((bytes) => ({ bytes, unpaddedBase64urlBytes: payloadLength(bytes) })),
    caps: { singleAssetBytes: 16 * m, effectiveAggregateBytes: 20 * m, intentBytes: 32 * m, historyBytes: 64 * m, effects: 128, maxRecords: 645, retainedRecoveryBytes: 256 * m, recoveryPassBytes: 256 * m, peakReservationBytesIncludingMargin: 192 * m },
    effectivePayloadRule: 'min(configuredRawCap,20MiB,floor((intentCap-exactNonPayloadEncodedBytes)*3/4)); then serialize full canonical intent and refuse if over cap',
    boundaryCases: [
      { label: 'one-byte payload base64url', bytes: 1, encoded: payloadLength(1), acceptedByEncodedBound: true },
      { label: '20 MiB aggregate raw payload', bytes: 20 * m, encoded: payloadLength(20 * m), acceptedOnlyIfOtherIntentBytesFit: true },
      { label: '20 MiB effective payload plus one byte', bytes: 20 * m + 1, accepted: false },
      { label: '16 MiB individual asset', bytes: 16 * m, accepted: true },
      { label: '16 MiB individual asset plus one byte', bytes: 16 * m + 1, accepted: false },
      { label: 'record at exact cap', bytes: 40 * m, accepted: true },
      { label: 'record cap plus one byte', bytes: 40 * m + 1, accepted: false },
      { label: 'history at exact cap', bytes: 64 * m, accepted: true },
      { label: 'history cap plus one byte', bytes: 64 * m + 1, accepted: false },
      { label: 'recovery retained cap', bytes: 256 * m, newMutation: false, recoveryPassCanInventoryCompleteSet: true },
      { label: 'retained recovery cap plus one byte', bytes: 256 * m + 1, newMutation: false, evidencePreserved: true },
      { label: 'peak cap includes margin', bytes: 192 * m, accepted: true },
      { label: 'peak cap plus one byte', bytes: 192 * m + 1, accepted: false },
      { label: 'provider cannot reserve capacity atomically', accepted: false, reason: 'refuse before durable intent' },
    ],
  },
};
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
