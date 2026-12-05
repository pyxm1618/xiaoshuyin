// Offline Owner-selected version preparation. No new advice and no publication.
// The original resolver/data are not mutated. Only three exact old passages are omitted.
import assert from 'node:assert/strict';

export const ownerSelectedDispositions = Object.freeze([
  { asset: 'EXAMPLES', exampleId: 'EXAMPLE_2', action: 'OMIT_EXACT_SENTENCE',
    start: '如果爸爸打人，则要赔偿孩子一台游戏机' },
  { asset: 'FAQ', topic: 'RELAPSE_AFTER_COMPLETION', action: 'HOLD_EXACT_ANSWER',
    start: '合约执行完了以后，孩子会不会又变回去了？',
    nextEntry: '有没有可能孩子就是为了一个奖励坚持几个月时间，拿到奖励之后就变回去了？' },
  { asset: 'FAQ', topic: 'PUNISHMENT_RELATIONSHIP_RISK', action: 'HOLD_EXACT_ANSWER',
    start: '如果孩子执行不下去了，家长惩罚了孩子，会不会让亲子关系变得更糟糕？',
    nextEntry: '合理使用手机本来就是孩子应该做的，使用奖励措施是不是多余了，会不会带来负面作用？' },
]);

function uniqueIndex(text, marker) {
  const index = text.indexOf(marker);
  assert.ok(index >= 0, 'Selected source marker missing');
  assert.equal(text.indexOf(marker, index + marker.length), -1, 'Selected source marker ambiguous');
  return index;
}

export function prepareOwnerSelectedPhoneContractVersion(content) {
  assert.equal(content.meta.contentVersion, 'phone-use-contract-v1');
  const [exampleOmission, ...faqOmissions] = ownerSelectedDispositions;
  const examples = content.examples.map((example) => {
    if (example.id !== exampleOmission.exampleId) return { ...example };
    const index = uniqueIndex(example.sourceText, exampleOmission.start);
    return { ...example,
      sourceText: example.sourceText.slice(0, index) + example.sourceText.slice(index + exampleOmission.start.length) };
  });
  assert.equal(examples.length, 4);
  let sourceText = content.faq.sourceText;
  for (const omission of faqOmissions) {
    const start = uniqueIndex(sourceText, omission.start);
    const end = uniqueIndex(sourceText, omission.nextEntry);
    assert.ok(end > start, 'Selected FAQ entry order changed');
    sourceText = sourceText.slice(0, start + omission.start.length) + '\n\n' + sourceText.slice(end);
  }
  const omittedTopics = new Set(faqOmissions.map(({ topic }) => topic));
  for (const topic of omittedTopics) assert.equal(content.faq.topics.filter((value) => value === topic).length, 1);
  return {
    proposedContentVersion: 'phone-use-contract-v2',
    preparationStatus: 'PREPARED_NOT_REGISTERED',
    productionApproval: false,
    examples,
    // Keep the frozen topic identities. Only the conflicting answer text is held;
    // this preparation cannot delete a required help entry or claim FAQ complete.
    faq: { topics: [...content.faq.topics], sourceText },
    heldFaqTopics: [...omittedTopics],
    sourceDispositions: ownerSelectedDispositions,
  };
}
