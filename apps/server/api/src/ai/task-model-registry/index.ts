import type { ModelRoute } from './contracts.js';
import { refuseRoute, validateRouteRequest } from './resolve.js';
import type { RouteRefusal, TaskModelFallbackRequest, TaskModelRouteRequest } from './resolve.js';

export type { ContextBudget, EstimatedCostLimit, ModelRoute, OperationalBudget, TaskRole } from './contracts.js';
export type { RouteRefusal, RouteRefusalReason, TaskModelFallbackRequest, TaskModelRouteRequest } from './resolve.js';

export type TaskModelRouteResult = Readonly<{ status: 'ELIGIBLE'; route: ModelRoute }> | RouteRefusal;

const productionPrimaryRoutes: readonly ModelRoute[] = Object.freeze([]);

function refuseWithoutProductionEvidence(request: TaskModelRouteRequest): RouteRefusal {
  const matchingRoutes = productionPrimaryRoutes.filter(route => route.taskRole === request.taskRole);
  if (matchingRoutes.length > 1) return refuseRoute('ROUTE_CONFLICT');
  const primary = matchingRoutes[0];
  if (!primary) return refuseRoute('ROUTE_MISSING');
  if (primary.routeVersion !== request.expectedRouteVersion) return refuseRoute('VERSION_MISMATCH');

  // Both queries require authentic primary route evidence before they can proceed.
  return refuseRoute('EVIDENCE_UNAVAILABLE');
}

export function resolveTaskModelRoute(request: TaskModelRouteRequest): TaskModelRouteResult {
  const validated = validateRouteRequest(request);
  return validated.status === 'REFUSED' ? validated : refuseWithoutProductionEvidence(validated.request);
}

export function resolveTaskModelFallback(request: TaskModelFallbackRequest): TaskModelRouteResult {
  const validated = validateRouteRequest(request, true);
  return validated.status === 'REFUSED' ? validated : refuseWithoutProductionEvidence(validated.request);
}
