export * from './provenance.js';
export * from './idempotency.js';

// AUD-II-001: explicit production export boundary.
//
// A wildcard `export * from './repository.js'` exposed every low-level Evidence
// repository write primitive, letting a production caller bypass the frozen
// domain writers. Only the pre-existing, approved repository API is re-exported
// here; Evidence write primitives stay package-internal inside repository.ts and
// are reachable only through `evidence.ts`.
export {
  getPersonByAccountId,
  insertPerson,
  getAccountById,
  resolveCurrentFamily,
  getFamilyById,
  getFamilyByIdFull,
  createFamily,
  generateUuidv7,
  insertFamilyMember,
  isFamilyMember,
  countFamilyMembers,
  lockFamilyAssessmentCandidateIds,
  readCurrentAssessmentCandidateNames,
  getPersonById,
  getMembershipFamilyIds,
  lockBindingGateRows,
  bindPersonAccountIfUnbound,
  lockPersonForBinding,
  getProfileValues,
  getProfileValuesWithId,
  getProfileValuesFull,
  getProfileValuesBySource,
  insertProfileValue,
  supersedeProfileValue,
  insertAuditEvent,
  lockIdempotencyKey,
  getIdempotencyKey,
  insertIdempotencyKey,
  getPersonWithProfile,
  getGuardianPersonId,
  sampleDatabaseReleaseClock,
  lockPersonForRead,
  lockFamilyMemberForRead,
  lockAccountForReadNowait,
  lockPersonForReadNowait,
} from './repository.js';
export type {
  Tx,
  PersonRow,
  CurrentFamilyRow,
  CurrentFamilyResolution,
} from './repository.js';

export * from './cases.js';
export * from './case-primary-switch.js';
export * from './problem-formulations.js';
export * from './goal-runtime.js';
export * from './evidence.js';
export * from './identity-binding.js';
export * from './identity-binding-gate.js';
export * from './identity-binding-anti-enumeration.js';

export * from './participants.js';
// Slice 9 Safety control foundation. The typed Drizzle projection is exported
// as `safetySchema` only; Safety command/persistence primitives are added by
// their own reviewed tasks.
export * from './safety/index.js';
// Slice 10 — typed Drizzle projection of the compliance feature-policy truth.
// The policy evaluator itself belongs to `@xiaoshuyin/compliance`.
export * from './compliance/schema.js';
// Slice 12 — typed projection only; topology/routing remains @xiaoshuyin/scenes.
export * from './scene-runtime-schema.js';
export * from './scene-runtime-repository.js';
export * from './family-alliance-repository.js';

// Slice 14 — bounded phone-use Contract/roleplay persistence.
export * from './phone-use-contract-schema.js';
export * from './phone-use-contract-repository.js';

// Slice 16 — InterventionDefinition domain truth and deterministic eligibility only.
export * from './intervention-definition-schema.js';
export * from './intervention-definitions.js';
// Raw InterventionDefinition persistence is intentionally package-internal.
// Reviewed server services may compose it directly, but @xiaoshuyin/domain
// must never expose authority-bearing repository mutation primitives.
export * from './intervention-eligibility.js';

// Slice 17 — Professional Knowledge Foundation domain contracts.
export * from './professional-knowledge.js';

export * from './professional-knowledge-repository.js';

// Slice 35 — Referral domain commands, legal graph and bounded source seams.
// Low-level referral persistence helpers stay package-internal; only the six
// frozen command entrypoints and read/source contracts are exported.
export * from './referral-schema.js';
export * from './referral.js';

// Slice 34 Group A — bounded Family Memory candidate, identity and owner-gated
// persistence. No raw table write primitive is exported.
export {
  FAMILY_MEMORY_A1001_SLEEP_PREFIX,
  FAMILY_MEMORY_A_PURPOSE,
  FAMILY_MEMORY_A_AUDIENCE,
  FAMILY_MEMORY_GENERATED_BY,
  FAMILY_MEMORY_GENERATION_REVISION,
  FamilyMemoryError,
  parseA1001SleepImpactContent,
  buildA1001SleepMemoryCandidate,
  buildFamilyMemoryIdentityKey,
  buildFamilyMemoryAdmissionKey,
  deriveFamilyMemoryId,
  deriveSourceContentDigest,
  findCurrentA1001SleepStatements,
  findCurrentA1001SleepStatementRefs,
  lockCurrentA1001SourceAssertion,
  lockA1001SourceAssertionExact,
  readCurrentA1001SourceContent,
  findA1001CompletionEvents,
  isA1001SourceCurrent,
  readDerivedMemoryRow,
  lockDerivedMemory,
  readDerivedMemoryLinks,
  admitDerivedMemory,
  purgeDerivedMemory,
  buildFamilyMemoryProjection,
  type FamilyMemoryErrorCode,
  type FamilyMemoryIdentity,
  type FamilyMemoryAdmissionBinding,
  type FamilyMemoryScope,
  type ParsedA1001SleepImpact,
  type A1001SleepCandidate,
  type A1001SourceAssertionRow,
  type A1001SourceRef,
  type A1001SourceLockRow,
  type A1001CompletionEventRow,
  type DerivedMemoryRow,
  type DerivedMemorySourceLinkRow,
  type FamilyMemoryProjection,
  type AdmitDerivedMemoryResult,
  type PurgeDerivedMemoryResult,
} from './family-memory.js';

export * from './data-requests.js';
