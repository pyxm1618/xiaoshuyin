import type {
  assessGoldDependencyImpact,
  assessGoldRevalidationEvent,
  GoldEvaluationProjection,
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

export function projectGoldEvaluationInput(readResult: GoldReadResult | GoldTechnicalRead | GoldHistoricalRead):
  GoldReadFailure | GoldEvaluationProjection;

export function revalidateGoldRelease(request: GoldRevalidationRequest, previousExactIdentity: GoldFormalRead):
  GoldReadFailure | {
    status: "BLOCKED";
    formalEligibility: false;
    error: "CURRENT_OBSERVATION_UNAVAILABLE";
    historicalRead: GoldHistoricalRead;
    comparisonError: "OBSERVATION_IDENTITY_MISMATCH" | undefined;
    technicalReview: ReturnType<typeof assessGoldRevalidationEvent> | undefined;
    impact: ReturnType<typeof assessGoldDependencyImpact> | undefined;
  };
