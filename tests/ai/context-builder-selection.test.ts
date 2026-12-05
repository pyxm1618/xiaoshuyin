import { describe, expect, it } from 'vitest';
import type {
  SelectionItem,
  SelectionSource,
} from '../../apps/server/api/src/ai/context-builder/selection.js';

const moduleLoaders = import.meta.glob<typeof import('../../apps/server/api/src/ai/context-builder/selection.js')>(
  '../../apps/server/api/src/ai/context-builder/selection.ts',
);

async function selectionMechanism() {
  const [load] = Object.values(moduleLoaders);
  expect(load, 'Missing the internal Group A selection mechanism').toBeTypeOf('function');
  const { describeSelection } = await load!();
  return describeSelection;
}

function item(selectionId: string, overrides: Partial<SelectionItem> = {}): SelectionItem {
  return {
    selectionId,
    sourceId: selectionId,
    version: 'v1',
    ownerOrder: 0,
    relevance: 0,
    retention: 'RETAINED',
    ...overrides,
  };
}

function present(source: SelectionSource['source'], ...items: SelectionItem[]): SelectionSource {
  return { source, necessity: 'OPTIONAL', state: 'PRESENT', items };
}

describe('T2902/T2903 context selection mechanics', () => {
  it('preserves source priority, exact versions and independent UNKNOWN and conflict members', async () => {
    const select = await selectionMechanism();
    const result = select([
      present('RECENT_CONVERSATION', item('old-claim')),
      present('FAMILY_MEMORY', item('old-summary')),
      present('STRUCTURED_EVIDENCE', item('statement'), item('observation', { ownerOrder: 1 }), item('hypothesis', { ownerOrder: 2 })),
      present('POLICY_CONSENT_SAFETY', item('safety')),
      present('DOMAIN_FACT', item('conflict-b', { ownerOrder: 1, version: 'v3' }), item('unknown', { ownerOrder: 0, version: 'v2' }), item('conflict-a', { ownerOrder: 1, version: 'v3' })),
    ]);
    expect(result.kind).toBe('SELECTION_DESCRIBED');
    if (result.kind !== 'SELECTION_DESCRIBED') return;
    expect(result.selected.map(({ selectionId, version }) => [selectionId, version])).toEqual([
      ['unknown', 'v2'], ['conflict-a', 'v3'], ['conflict-b', 'v3'], ['safety', 'v1'],
      ['statement', 'v1'], ['observation', 'v1'], ['hypothesis', 'v1'],
      ['old-summary', 'v1'], ['old-claim', 'v1'],
    ]);
    expect(result.removalCandidates).toEqual([]);
  });

  it.each(['DENIED', 'UNAVAILABLE', 'STALE'] as const)(
    'preserves a required source status of %s without leaking any identifiers',
    async (state) => {
      const select = await selectionMechanism();
      expect(select([
        present('RECENT_CONVERSATION', item('PRIVATE-OTHER-SOURCE')),
        { source: 'FAMILY_MEMORY', necessity: 'REQUIRED', state },
      ])).toEqual({ kind: 'SELECTION_BLOCKED', reason: state });
    },
  );

  it('distinguishes an authorized empty read from non-applicability and policy-allowed omissions', async () => {
    const select = await selectionMechanism();
    expect(select([
      { source: 'RECENT_CONVERSATION', necessity: 'OPTIONAL', state: 'UNAVAILABLE' },
      { source: 'FAMILY_MEMORY', necessity: 'OPTIONAL', state: 'DENIED' },
      { source: 'PROFESSIONAL_RAG', necessity: 'NOT_APPLICABLE', state: 'NOT_APPLICABLE' },
      { source: 'STRUCTURED_EVIDENCE', necessity: 'REQUIRED', state: 'AUTHORIZED_EMPTY', emptySufficient: true },
    ])).toEqual({
      kind: 'SELECTION_DESCRIBED',
      sourceStates: [
        { source: 'STRUCTURED_EVIDENCE', state: 'AUTHORIZED_EMPTY' },
        { source: 'FAMILY_MEMORY', state: 'DENIED' },
        { source: 'RECENT_CONVERSATION', state: 'UNAVAILABLE' },
        { source: 'PROFESSIONAL_RAG', state: 'NOT_APPLICABLE' },
      ],
      selected: [],
      references: [],
      removalCandidates: [],
    });
    expect(select([
      { source: 'FAMILY_MEMORY', necessity: 'REQUIRED', state: 'AUTHORIZED_EMPTY', emptySufficient: false },
    ])).toEqual({ kind: 'SELECTION_BLOCKED', reason: 'INSUFFICIENT_REQUIRED_SOURCE' });
    expect(select([
      { source: 'FAMILY_MEMORY', necessity: 'OPTIONAL', state: 'STALE' },
    ])).toEqual({ kind: 'SELECTION_BLOCKED', reason: 'STALE' });
  });

  it('rejects malformed or contradictory input without projecting partial or denied references', async () => {
    const select = await selectionMechanism();
    const malformed: unknown[] = [
      null, [], [, present('DOMAIN_FACT', item('actual'))],
      [{ source: 'FAMILY_MEMORY', state: 'UNAVAILABLE' }],
      [{ source: 'FAMILY_MEMORY', necessity: 'REQUIRED', state: 'AUTHORIZED_EMPTY' }],
      [{ source: 'FAMILY_MEMORY', necessity: 'REQUIRED', state: 'NOT_APPLICABLE' }],
      [{ source: 'FAMILY_MEMORY', necessity: 'NOT_APPLICABLE', state: 'PRESENT', items: [item('PRIVATE')] }],
      [{ source: 'FAMILY_MEMORY', necessity: 'OPTIONAL', state: 'DENIED', items: [item('PRIVATE')] }],
      [present('FAMILY_MEMORY')],
      [present('FAMILY_MEMORY', item('bad', { version: ' ' }))],
      [present('FAMILY_MEMORY', item('bad', { relevance: Infinity }))],
      [present('FAMILY_MEMORY', item('bad', { ownerOrder: -1 }))],
      [{ ...present('FAMILY_MEMORY'), items: [{ ...item('bad'), retention: undefined }] }],
      [present('FAMILY_MEMORY', item('same')), present('PROFESSIONAL_RAG', item('same'))],
      [present('FAMILY_MEMORY', item('one')), present('FAMILY_MEMORY', item('two'))],
    ];
    for (const sources of malformed) {
      expect(select(sources as SelectionSource[])).toEqual({ kind: 'SELECTION_BLOCKED', reason: 'INVALID_DESCRIPTOR' });
    }
    expect(select([present('FAMILY_MEMORY', item('only'))], 'AUTO' as never))
      .toEqual({ kind: 'SELECTION_BLOCKED', reason: 'INVALID_DESCRIPTOR' });
  });

  it('blocks conflicting versions even if one would be removable', async () => {
    const select = await selectionMechanism();
    expect(select([present('RECENT_CONVERSATION',
      item('first', { sourceId: 'SECRET', version: '1' }),
      item('second', { sourceId: 'SECRET', version: '2', retention: 'LOW_RELEVANCE' }),
    )])).toEqual({ kind: 'SELECTION_BLOCKED', reason: 'CONFLICTING_SOURCE_VERSION' });
  });

  it('orders exact recent duplicates before low-relevance recent, Memory and RAG, with stable ties', async () => {
    const select = await selectionMechanism();
    const sources = [
      present('FAMILY_MEMORY', item('memory-low', { retention: 'LOW_RELEVANCE' })),
      present('PROFESSIONAL_RAG', item('rag-low', { retention: 'LOW_RELEVANCE' })),
      present('STRUCTURED_EVIDENCE', item('evidence-low', { retention: 'LOW_RELEVANCE' })),
      present('RECENT_CONVERSATION',
        item('owner-copy', { sourceId: 'same-release', duplicateOf: 'owner-original', relevance: 9 }),
        item('owner-original', { sourceId: 'same-release' }),
        item('z-tie', { ownerOrder: 1, relevance: 2, retention: 'LOW_RELEVANCE' }),
        item('a-tie', { ownerOrder: 1, relevance: 2, retention: 'LOW_RELEVANCE' }),
        item('later-tie', { ownerOrder: 2, relevance: 2, retention: 'LOW_RELEVANCE' }),
        item('lower', { relevance: 0, retention: 'LOW_RELEVANCE' }),
        item('distinct-conflict', { sourceId: 'separate-reference' }),
      ),
    ];
    const result = select(sources);
    expect(result).toMatchObject({
      kind: 'SELECTION_DESCRIBED',
      removalCandidates: ['owner-copy', 'lower', 'a-tie', 'z-tie', 'later-tie', 'memory-low', 'rag-low'],
    });
    expect(select(sources, 'FAMILY_MEMORY')).toMatchObject({ removalCandidates: ['memory-low'] });
    expect(select(sources, 'PROFESSIONAL_RAG')).toMatchObject({ removalCandidates: ['rag-low'] });
  });

  it('rejects dangling, chained, or distinct-reference duplicate declarations', async () => {
    const select = await selectionMechanism();
    for (const entries of [
      [item('first', { duplicateOf: 'missing' })],
      [item('first', { duplicateOf: 'first' })],
      [item('first'), item('second', { duplicateOf: 'first' })],
      [item('first', { sourceId: 'same' }), item('second', { sourceId: 'same', duplicateOf: 'first' }),
        item('third', { sourceId: 'same', duplicateOf: 'second' })],
    ]) {
      expect(select([present('RECENT_CONVERSATION', ...entries)]))
        .toEqual({ kind: 'SELECTION_BLOCKED', reason: 'INVALID_DESCRIPTOR' });
    }
  });

  it('keeps an explicitly protected required minimum and never infers one from rank', async () => {
    const select = await selectionMechanism();
    const required: SelectionSource = {
      source: 'PROFESSIONAL_RAG', necessity: 'REQUIRED', state: 'PRESENT', emptySufficient: false,
      items: [item('required-minimum', { retention: 'PROTECTED' }), item('trim', { retention: 'LOW_RELEVANCE' })],
    };
    expect(select([required])).toMatchObject({ removalCandidates: ['trim'] });
    expect(select([{ ...required, items: [item('high-rank', { relevance: 100 })] }]))
      .toEqual({ kind: 'SELECTION_BLOCKED', reason: 'INSUFFICIENT_REQUIRED_SOURCE' });
    expect(select([{ ...required, items: [required.items![0]!] }]))
      .toMatchObject({ removalCandidates: [] });
    expect(select([present('RECENT_CONVERSATION',
      item('original', { sourceId: 'same' }),
      item('required-copy', { sourceId: 'same', retention: 'PROTECTED', duplicateOf: 'original' }),
    )])).toMatchObject({ removalCandidates: [] });
  });

  it('projects only selected references at each removal without mutating input or returning payloads', async () => {
    const select = await selectionMechanism();
    const kept = Object.freeze({ ...item('kept', { version: 'v4', sourceId: 'record' }), text: 'PRIVATE' });
    const duplicate = Object.freeze(item('copy', { sourceId: 'record', version: 'v4', duplicateOf: 'kept' }));
    const low = Object.freeze(item('low', { retention: 'LOW_RELEVANCE' }));
    const memory = Object.freeze(item('memory-low', { retention: 'LOW_RELEVANCE' }));
    const original = Object.freeze([
      Object.freeze(present('RECENT_CONVERSATION', kept, duplicate, low)),
      Object.freeze(present('FAMILY_MEMORY', memory)),
    ]);
    const steps = [
      { result: select(original), removed: ['copy', 'low', 'memory-low'], refs: ['FAMILY_MEMORY:memory-low:v1', 'RECENT_CONVERSATION:record:v4', 'RECENT_CONVERSATION:low:v1'] },
      { result: select(original, 'TOTAL', ['copy']), removed: ['low', 'memory-low'], refs: ['FAMILY_MEMORY:memory-low:v1', 'RECENT_CONVERSATION:record:v4', 'RECENT_CONVERSATION:low:v1'] },
      { result: select(original, 'TOTAL', ['copy', 'low']), removed: ['memory-low'], refs: ['FAMILY_MEMORY:memory-low:v1', 'RECENT_CONVERSATION:record:v4'] },
      { result: select(original, 'TOTAL', ['copy', 'low', 'memory-low']), removed: [], refs: ['RECENT_CONVERSATION:record:v4'] },
    ];
    for (const step of steps) {
      expect(step.result.kind).toBe('SELECTION_DESCRIBED');
      if (step.result.kind !== 'SELECTION_DESCRIBED') continue;
      expect(step.result.removalCandidates).toEqual(step.removed);
      expect(step.result.references.map(({ source, sourceId, version }) => `${source}:${sourceId}:${version}`)).toEqual(step.refs);
      expect(JSON.stringify(step.result)).not.toContain('PRIVATE');
    }
    expect(steps[3]!.result).toMatchObject({
      sourceStates: [{ source: 'FAMILY_MEMORY', state: 'PRESENT' }, { source: 'RECENT_CONVERSATION', state: 'PRESENT' }],
    });
    expect(select(original, 'TOTAL', ['low']))
      .toEqual({ kind: 'SELECTION_BLOCKED', reason: 'INVALID_REMOVAL' });
    expect(select(original, 'TOTAL', ['kept']))
      .toEqual({ kind: 'SELECTION_BLOCKED', reason: 'INVALID_REMOVAL' });
    expect(select(original)).toEqual(steps[0]!.result);
    expect(original[0]!.items?.map(({ selectionId }) => selectionId)).toEqual(['kept', 'copy', 'low']);
  });
});
