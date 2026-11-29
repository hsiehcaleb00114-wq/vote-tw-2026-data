// 中選會網站還沒放上當選標記的村里長選區，依得票數標記當選人（村里長每區只選 1 人）。
//
//   node tools/mark_village_winners.mjs [--dry-run]
//
// 只處理：已有當選標記以外、開票完成（progress.reported === total）、有票數的村里長選區。
// 同票（法定抽籤決定）不標。只有 1 位候選人時直接標當選（法定門檻為選舉人總數 20%，此處無選舉人數，無法檢查）。
// 之後再跑 run.mjs --final 時，中選會頁面的標記會覆蓋這裡的推算。

import { readFileSync } from 'node:fs';
import { writeElection } from './write_election.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'election.json');
const dryRun = process.argv.includes('--dry-run');
const data = JSON.parse(readFileSync(DATA, 'utf8'));

const stats = { marked: 0, single: 0, tie: 0, incomplete: 0, noVotes: 0 };
for (const r of data.races) {
  if (r.office !== 'village' || r.candidates.some((c) => c.elected)) continue;
  if (!r.candidates.some((c) => (c.votes ?? 0) > 0)) { stats.noVotes++; continue; }
  if (!r.progress || r.progress.reported !== r.progress.total) { stats.incomplete++; continue; }
  const sorted = [...r.candidates].sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0));
  if (sorted.length > 1 && sorted[0].votes === sorted[1].votes) { stats.tie++; continue; }
  sorted[0].elected = true;
  stats.marked++;
  if (sorted.length === 1) stats.single++;
}

console.log(`依票數標記 ${stats.marked} 區（其中同額 ${stats.single}）；同票不標 ${stats.tie}、開票未完成 ${stats.incomplete}、沒有票數 ${stats.noVotes}`);
if (!dryRun) {
  data.results.updatedAt = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 19) + '+08:00';
  writeElection(DATA, data);
}
