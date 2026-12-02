// §14A.2 ranks evidence classes. RAG follows those classes for deterministic
// iteration only. Its placement does not assess professional authority.
const sourceOrder = [
  'DOMAIN_FACT', 'POLICY_CONSENT_SAFETY', 'STRUCTURED_EVIDENCE',
  'FAMILY_MEMORY', 'RECENT_CONVERSATION', 'PROFESSIONAL_RAG',
] as const;
const trimmingOrder = ['RECENT_CONVERSATION', 'FAMILY_MEMORY', 'PROFESSIONAL_RAG'] as const;
const sourceStates = ['PRESENT', 'AUTHORIZED_EMPTY', 'NOT_APPLICABLE', 'DENIED', 'UNAVAILABLE', 'STALE'] as const;
const necessities = ['REQUIRED', 'OPTIONAL', 'NOT_APPLICABLE'] as const;
const retentions = ['PROTECTED', 'RETAINED', 'LOW_RELEVANCE'] as const;

type SourceClass = typeof sourceOrder[number];
type TrimClass = typeof trimmingOrder[number];
type SourceState = typeof sourceStates[number];

export interface SelectionItem {
  readonly selectionId: string;
  readonly sourceId: string;
  readonly version: string;
  readonly ownerOrder: number;
  readonly relevance: number;
  readonly retention: typeof retentions[number];
  readonly duplicateOf?: string;
}

// These descriptors carry a policy decision for mechanical inspection. This
// module has no means of validating any authority, reading data or issuing it.
export interface SelectionSource {
  readonly source: SourceClass;
  readonly necessity: typeof necessities[number];
  readonly state: SourceState;
  readonly emptySufficient?: boolean;
  readonly items?: readonly SelectionItem[];
}

interface SourceReference {
  readonly source: SourceClass;
  readonly sourceId: string;
  readonly version: string;
}

interface SelectedItem extends SourceReference {
  readonly selectionId: string;
}

type BlockReason =
  | 'INVALID_DESCRIPTOR'
  | 'CONFLICTING_SOURCE_VERSION'
  | 'INSUFFICIENT_REQUIRED_SOURCE'
  | 'INVALID_REMOVAL'
  | 'DENIED'
  | 'UNAVAILABLE'
  | 'STALE';

type SelectionDescription =
  | { readonly kind: 'SELECTION_BLOCKED'; readonly reason: BlockReason }
  | {
    readonly kind: 'SELECTION_DESCRIBED';
    readonly sourceStates: readonly { readonly source: SourceClass; readonly state: SourceState }[];
    readonly selected: readonly SelectedItem[];
    readonly references: readonly SourceReference[];
    readonly removalCandidates: readonly string[];
  };

function blocked(reason: BlockReason): SelectionDescription {
  return { kind: 'SELECTION_BLOCKED', reason };
}

function isIdentity(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function validSource(descriptor: SelectionSource): boolean {
  if (!descriptor || typeof descriptor !== 'object' ||
    !sourceOrder.includes(descriptor.source) || !sourceStates.includes(descriptor.state) ||
    !necessities.includes(descriptor.necessity)) return false;

  const { state, necessity, items, emptySufficient } = descriptor;
  if ((state === 'NOT_APPLICABLE') !== (necessity === 'NOT_APPLICABLE')) return false;
  if (necessity === 'REQUIRED' && (state === 'AUTHORIZED_EMPTY' || state === 'PRESENT')) {
    if (typeof emptySufficient !== 'boolean') return false;
  } else if (emptySufficient !== undefined) {
    return false;
  }
  return state === 'PRESENT' ? Array.isArray(items) && items.length > 0 : items === undefined;
}

function validItem(item: SelectionItem): boolean {
  return !!item && typeof item === 'object' &&
    isIdentity(item.selectionId) && isIdentity(item.sourceId) && isIdentity(item.version) &&
    Number.isSafeInteger(item.ownerOrder) && item.ownerOrder >= 0 &&
    Number.isSafeInteger(item.relevance) && item.relevance >= 0 &&
    retentions.includes(item.retention) &&
    (item.duplicateOf === undefined || isIdentity(item.duplicateOf));
}

function compareOwnerOrder(left: SelectionItem, right: SelectionItem): number {
  if (left.ownerOrder !== right.ownerOrder) return left.ownerOrder - right.ownerOrder;
  if (left.selectionId === right.selectionId) return 0;
  return left.selectionId < right.selectionId ? -1 : 1;
}

function validateSourceItems(items: readonly SelectionItem[], seenSelections: Set<string>): BlockReason | undefined {
  const bySelection = new Map<string, SelectionItem>();
  const versions = new Map<string, string>();
  for (const item of items) {
    if (!validItem(item) || seenSelections.has(item.selectionId)) return 'INVALID_DESCRIPTOR';
    seenSelections.add(item.selectionId);
    bySelection.set(item.selectionId, item);

    const previous = versions.get(item.sourceId);
    if (previous !== undefined && previous !== item.version) return 'CONFLICTING_SOURCE_VERSION';
    versions.set(item.sourceId, item.version);
  }
  for (const item of items) {
    if (item.duplicateOf === undefined) continue;
    const target = bySelection.get(item.duplicateOf);
    if (!target || target.duplicateOf !== undefined ||
      target.sourceId !== item.sourceId || target.version !== item.version) return 'INVALID_DESCRIPTOR';
  }
  return undefined;
}

function sourceBlock({ necessity, state, emptySufficient, items }: SelectionSource): BlockReason | undefined {
  if (state === 'STALE') return state;
  if (necessity !== 'REQUIRED') return undefined;
  if (state === 'DENIED' || state === 'UNAVAILABLE') return state;
  if (!emptySufficient && !items?.some((item) => item.retention === 'PROTECTED')) {
    return 'INSUFFICIENT_REQUIRED_SOURCE';
  }
  return undefined;
}

function orderedRemovals(source: TrimClass, items: readonly SelectionItem[]): string[] {
  const isRecentDuplicate = (item: SelectionItem) =>
    source === 'RECENT_CONVERSATION' && item.duplicateOf !== undefined;
  return items
    .filter((item) => item.retention !== 'PROTECTED' &&
      (isRecentDuplicate(item) || item.retention === 'LOW_RELEVANCE'))
    .sort((left, right) =>
      Number(isRecentDuplicate(right)) - Number(isRecentDuplicate(left)) ||
      left.relevance - right.relevance || compareOwnerOrder(left, right))
    .map((item) => item.selectionId);
}

function remainingRemovals(
  removalLists: ReadonlyMap<TrimClass, readonly string[]>,
  removedSelectionIds: readonly string[],
  scope: TrimClass | 'TOTAL',
): string[] | undefined {
  if (!Array.isArray(removedSelectionIds)) return undefined;
  const removed = new Set(removedSelectionIds);
  if (removed.size !== removedSelectionIds.length) return undefined;

  const remaining: string[] = [];
  for (const [source, removals] of removalLists) {
    // A component cap can force a class-specific removal ahead of the total
    // order. Within each class, only a prefix of its removal sequence is valid.
    let earlierCandidateRemains = false;
    for (const selectionId of removals) {
      if (removed.delete(selectionId)) {
        if (earlierCandidateRemains) return undefined;
      } else {
        earlierCandidateRemains = true;
        if (scope === 'TOTAL' || scope === source) remaining.push(selectionId);
      }
    }
  }
  return removed.size === 0 ? remaining : undefined;
}

/**
 * Describe a finite selection over an unchanged descriptor snapshot. Removed
 * items do not change the original read status. A removal is a candidate only,
 * with no claim about route limits, actual accounting or executable context.
 */
export function describeSelection(
  sources: readonly SelectionSource[],
  scope: TrimClass | 'TOTAL' = 'TOTAL',
  removedSelectionIds: readonly string[] = [],
): SelectionDescription {
  if (!Array.isArray(sources) || sources.length === 0 ||
    (scope !== 'TOTAL' && !trimmingOrder.includes(scope))) return blocked('INVALID_DESCRIPTOR');

  const bySource = new Map<SourceClass, SelectionSource>();
  const seenSelections = new Set<string>();
  for (const descriptor of sources) {
    if (!validSource(descriptor) || bySource.has(descriptor.source)) return blocked('INVALID_DESCRIPTOR');
    const invalid = validateSourceItems(descriptor.items ?? [], seenSelections);
    if (invalid) return blocked(invalid);
    bySource.set(descriptor.source, descriptor);
  }

  const ordered = sourceOrder.flatMap((source) => bySource.get(source) ?? []);
  for (const descriptor of ordered) {
    const reason = sourceBlock(descriptor);
    if (reason) return blocked(reason);
  }
  const removals = new Map(trimmingOrder.map((source) => [source, orderedRemovals(source, bySource.get(source)?.items ?? [])]));
  const removalCandidates = remainingRemovals(removals, removedSelectionIds, scope);
  if (!removalCandidates) return blocked('INVALID_REMOVAL');

  const removed = new Set(removedSelectionIds);
  const selected: SelectedItem[] = [];
  const references: SourceReference[] = [];
  for (const { source, items = [] } of ordered) {
    const projectedIds = new Set<string>();
    for (const { selectionId, sourceId, version } of [...items].sort(compareOwnerOrder)) {
      if (removed.has(selectionId)) continue;
      selected.push({ selectionId, source, sourceId, version });
      if (projectedIds.has(sourceId)) continue;
      references.push({ source, sourceId, version });
      projectedIds.add(sourceId);
    }
  }

  return {
    kind: 'SELECTION_DESCRIBED',
    sourceStates: ordered.map(({ source, state }) => ({ source, state })),
    selected,
    references,
    removalCandidates,
  };
}
