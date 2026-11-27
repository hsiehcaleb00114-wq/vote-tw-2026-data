// 演練用來源：每呼叫一次，開票進度增加 20%，產生「假的」票數。
// 只能搭配 --dry-run 使用；source 標示為模擬資料，check.mjs 也會擋下。
// 演練完整流程：在 repo 的複本、遠端指向本機測試 repo 時加 REHEARSAL=1。

let step = 0;
const rand = (seed) => {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) % 10000) / 10000;
};

export async function fetchRound(data) {
  step = Math.min(step + 1, 5);
  const p = step / 5;
  const stopped = new Set((data.stoppedRaces ?? []).map((s) => `${s.office}~${s.county}~${s.district ?? ''}`));
  const rows = [];
  for (const r of data.races) {
    if (stopped.has(`${r.office}~${r.county}~${r.district ?? ''}`)) continue;
    const scale = r.office === 'mayor' ? 400000 : r.office === 'council' ? 30000 : 3000;
    const total = Math.round(20 + rand(r.county + (r.district ?? '')) * 200);
    const ranked = r.candidates.map((c) => ({ c, votes: Math.round(scale * rand(c.name) ** 2 * p) }));
    const winners = new Set([...ranked].sort((a, b) => b.votes - a.votes).slice(0, r.seats ?? 1).map((x) => x.c.name));
    for (const { c, votes } of ranked) {
      rows.push({ office: r.office, county: r.county, district: r.district, name: c.name, votes, elected: p === 1 && winners.has(c.name), reported: Math.round(total * p), total });
    }
  }
  return {
    rows,
    progress: { reported: Math.round(18000 * p), total: 18000 },
    referendums: [{ no: 22, agree: Math.round(4.2e6 * p), disagree: Math.round(3.9e6 * p), invalid: Math.round(2e5 * p), electorate: 19800000, reported: Math.round(18000 * p), total: 18000 }],
    // REHEARSAL=1：在本機測試用的 repo 演練 commit、push 流程（run.mjs 會確認遠端不是 GitHub）
    source: process.env.REHEARSAL === '1' ? '演練（非真實結果）' : '模擬資料（非真實結果）',
  };
}
