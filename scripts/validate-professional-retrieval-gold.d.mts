import type {
  assessGoldDependencyImpact,
  assessGoldRevalidationEvent,
  GoldEvaluationProjection,
  GoldEvaluationState,
  GoldAuthorityResolutionResult,
  GoldFormalRead,
  GoldHistoricalRead,
  GoldHistoryObservation,
  GoldReadFailure,
  GoldReadResult,
  GoldReleaseReadRequest,
  GoldRevalidationRequest,
  GoldTechnicalRead,
} from "../packages/contracts/src/professional-retrieval-gold.ts";

export { validateFormalGoldCandidate } from "../packages/contracts/src/professional-retrieval-gold.ts";

export function readGoldRelease(request: GoldReleaseReadRequest): GoldReadResult;

export function inspectGoldReleaseHistory(request: GoldReleaseReadRequest, observation: GoldHistoryObservation):
  GoldReadFailure | GoldHistoricalRead;

export function readSyntheticGoldForTechnicalTest(request: {
  repository: string; commitOid: string; datasetVersion: string;
}): GoldReadFailure | GoldTechnicalRead;

export function checkTechnicalGoldAuthority(readResult: GoldReadResult | GoldTechnicalRead | GoldHistoricalRead, input: {
  request: unknown;
  resolution: unknown;
  references: unknown;
  ownerFacts: unknown;
  approvals: unknown;
}): GoldAuthorityResolutionResult;

export function projectGoldEvaluationInput(readResult: GoldReadResult | GoldTechnicalRead | GoldHistoricalRead):
  GoldReadFailure | GoldEvaluationProjection;

export function revalidateGoldRelease(request: GoldRevalidationRequest, previousExactIdentity: GoldFormalRead):
  GoldReadFailure | {
    status: "BLOCKED";
    formalEligibility: false;
    error: "CURRENT_OBSERVATION_UNAVAILABLE";
    historicalRead: GoldHistoricalRead;
    state: GoldEvaluationState;
    comparisonError: "OBSERVATION_IDENTITY_MISMATCH" | "OBSERVATION_DEPENDENCIES_INCOMPLETE" | undefined;
    technicalReview: ReturnType<typeof assessGoldRevalidationEvent> | undefined;
    impact: ReturnType<typeof assessGoldDependencyImpact> | undefined;
  };
