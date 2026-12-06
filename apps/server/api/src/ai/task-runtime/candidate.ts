import { z } from 'zod';
import { taskSourceRef, type TaskSourceRef } from './contracts.js';

const label = z.string().max(80).regex(/^[a-z][a-z0-9_]*$/);
const candidateEnvelope = z.strictObject({
  candidate: z.strictObject({
    candidate_action: label,
    risk: z.strictObject({ level: label, signals: z.array(label).max(32) }),
    missing_evidence: z.array(label).max(32),
    proposed_assertions: z.tuple([]),
    response_policy: z.strictObject({ mode: label, streaming_allowed: z.boolean() }),
  }),
  sourceRefs: z.array(taskSourceRef).max(64)
    .refine(refs => new Set(refs.map(ref => ref.id)).size === refs.length),
});

type CandidateVocabulary = {
  actions: readonly string[];
  riskLevels: readonly string[];
  signals: readonly string[];
  evidence: readonly string[];
  responseModes: readonly string[];
};

export function validateTaskCandidate(
  raw: unknown,
  vocabulary: CandidateVocabulary,
  authorizedRefs: readonly TaskSourceRef[],
  requiredRefs: readonly TaskSourceRef[],
) {
  const parsed = candidateEnvelope.safeParse(raw);
  const invalid = { status: 'INVALID' } as const;
  if (!parsed.success) return invalid;

  const { candidate, sourceRefs } = parsed.data;
  if (!vocabulary.actions.includes(candidate.candidate_action) ||
      !vocabulary.riskLevels.includes(candidate.risk.level) ||
      !vocabulary.responseModes.includes(candidate.response_policy.mode) ||
      candidate.risk.signals.some(signal => !vocabulary.signals.includes(signal)) ||
      candidate.missing_evidence.some(evidence => !vocabulary.evidence.includes(evidence))) {
    return invalid;
  }

  const allowedVersions = new Map(authorizedRefs.map(ref => [ref.id, ref.version]));
  const actualVersions = new Map(sourceRefs.map(ref => [ref.id, ref.version]));
  if (allowedVersions.size !== authorizedRefs.length ||
      sourceRefs.some(ref => allowedVersions.get(ref.id) !== ref.version) ||
      requiredRefs.some(ref => actualVersions.get(ref.id) !== ref.version)) return invalid;
  return { status: 'VALID' as const, candidate, sourceRefs };
}
