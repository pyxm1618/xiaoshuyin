// One existing, repository-registered historical task file; no general prefix exemption.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
export const CASE_TASK_PATH = 'specs/002-case-core/tasks.md';
const TASK = CASE_TASK_PATH;
const BLOB = '44f7d97a33a5826dc7e919817a9ab84d7f0b4391';
const BASELINE = '.specify/legacy-task-completion-baseline.json';
function show(root, object) {
  return execFileSync('git', ['show', object], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
}
function reject(message) { throw new Error('Case historical tasks: ' + message); }
function taskIds(content) {
  return [...content.matchAll(/^- \[[ xX]\] (T\d{3,})\b/gm)].map(match => match[1]);
}
export function caseTaskEvidenceSuffix({ root, base, taskPath, content }) {
  if (taskPath !== TASK) return null;
  let registry;
  try { registry = JSON.parse(show(root, base + ':' + BASELINE)); }
  catch { return null; } // No trusted registration means no preserved exemption.
  const entries = registry.files?.filter(entry => entry.path === TASK) ?? [];
  if (registry.schemaVersion !== 1 || entries.length !== 1 || entries[0].blobSha !== BLOB) return null;
  const legacy = show(root, BLOB);
  const digest = createHash('sha1').update(Buffer.from('blob ' + legacy.length + '\0')).update(legacy).digest('hex');
  if (digest !== BLOB || legacy.length !== 101654) reject('trusted historical blob is not the pinned object');
  if (!Buffer.isBuffer(content)) reject('historical task file is missing or not raw bytes');
  const actual = content;
  if (actual.equals(legacy)) return null; // Preserve the original no-append path.
  const trustedBase = show(root, base + ':' + TASK);
  if (!trustedBase.subarray(0, legacy.length).equals(legacy)) reject('trusted base lost the historical prefix');
  if (actual.length <= legacy.length || !actual.subarray(0, legacy.length).equals(legacy)) reject('historical prefix changed or was truncated');
  const suffix = actual.subarray(legacy.length).toString('utf8');
  if (legacy.at(-1) !== 10) reject('pinned history must end at an LF boundary');
  const historicalIds = taskIds(legacy.toString('utf8'));
  if (historicalIds.length !== 100 || new Set(historicalIds).size !== 100 ||
      [...legacy.toString('utf8').matchAll(/^- \[[xX]\] T\d{3,}\b/gm)].length !== 100) reject('pinned history must contain exactly 100 completed tasks');
  const seen = new Set(historicalIds);
  for (const line of suffix.split('\n')) {
    if (!/^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+(?:\*\*)?T\d{3,}\b/.test(line)) continue;
    const match = line.match(/^- \[([ xX])\] (T\d{3,})\b/);
    if (!match) reject('appended task must use the canonical checkbox and ID');
    if (seen.has(match[2])) reject('duplicate historical or appended task ID ' + match[2]);
    seen.add(match[2]);
    if (!/\[REQ:[^\]]+\]/.test(line) || !/\[VERIFY:[^\]]+\]\s*$/.test(line)) reject('appended task requires REQ and VERIFY');
  }
  return suffix; // Only appended checked records remain subject to normal evidence rules.
}
