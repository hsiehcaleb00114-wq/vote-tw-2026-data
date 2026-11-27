// 依中選會選舉專區的正式候選人名單（含號次）更新 election.json。
//   node tools/apply_cec.mjs [cand.json] [--dry-run]
//
// 名單：https://info.cec.gov.tw/vote2026/static/json/cand/00000.json（沒給檔案時直接下載）
// 1. 姓名對得上的人補上號次（號次不同時以中選會為準並列出）
// 2. 我們的姓名缺字或有「○」、中選會有完整姓名時，改用中選會的寫法
// 3. 中選會名單有、我們沒有的人（登記名冊錯置村里等），整個選區改依中選會名單，
//    政黨從各縣市候選人檔（cand/{類別}/{縣市代碼}.json）查
// 已在 tools/removed.json 的人（死亡、資格不合）與停止選舉的選區不會被加回來。
// 中選會名單沒有的選區（如新竹市的里長）維持原樣。
// 執行後請跑 node check.mjs，通過再 commit、push。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CEC_CAND_URL, decodeRare, normName, parseType } from './cec_candidates.mjs';
import { writeElection } from './write_election.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = join(ROOT, 'election.json');
const BASE = 'https://info.cec.gov.tw/vote2026/static/json';
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const file = args.find((a) => !a.startsWith('--'));

const get = async (url) => {
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
};

const cec = file ? JSON.parse(readFileSync(file, 'utf8')) : await get(CEC_CAND_URL);
const data = JSON.parse(readFileSync(DATA, 'utf8'));
const key = (o, c, d) => `${o}~${c}~${d ?? ''}`;
const removed = new Set(
  JSON.parse(readFileSync(join(ROOT, 'tools', 'removed.json'), 'utf8')).removed.map((x) =>
    key(x.office, x.county, x.district) + '~' + normName(x.name),
  ),
);
const stopped = new Set((data.stoppedRaces ?? []).map((s) => key(s.office, s.county, s.district)));
const ours = new Map(data.races.map((r) => [key(r.office, r.county, r.district), r]));

// 罕用字村里：中選會用私用區字碼，我們用一般字
const rare = (ch) => ch.codePointAt(0) > 0xffff || /[-豈-﫿⼀-⿟]/.test(ch);
const hasPrivate = (s) => [...s].some((ch) => /[-]/.test(ch) || (ch.codePointAt(0) >= 0xf0000));
const looseRace = (o, c, d) => {
  const a = [...d];
  const hits = data.races.filter((r) => {
    const b = [...(r.district ?? '')];
    return r.office === o && r.county === c && a.length === b.length && a.every((ch, i) => ch === b[i] || rare(ch) || rare(b[i]));
  });
  return hits.length === 1 ? hits[0] : undefined;
};

const cecRaces = new Map();
for (const c of cec) {
  const p = parseType(c.type);
  if (!p) continue;
  const race = ours.get(key(...p)) ?? looseRace(...p);
  if (!race) continue;
  const k = key(race.office, race.county, race.district);
  if (!cecRaces.has(k)) cecRaces.set(k, { race, list: [] });
  // 中選會名單是抽籤時的版本，仍有之後死亡或不予公告的人
  if (!removed.has(k + '~' + normName(c.name))) cecRaces.get(k).list.push({ no: c.no, name: decodeRare(c.name).normalize('NFKC') });
}

// 我們的姓名是中選會姓名少了幾個字（罕用字在名冊裡顯示不出來）
const missingChars = (mine, full) => {
  const a = [...normName(mine).replace(/○/g, '')];
  const b = [...normName(full)];
  if (a.length >= b.length) return false;
  let i = 0;
  for (const ch of b) if (ch === a[i]) i++;
  return i === a.length && a.length > 0;
};

const partyCache = new Map();
let codes;
async function partyOf(race, name) {
  codes ??= Object.fromEntries((await get(`${BASE}/dist/prvCityDept.json`)).prvs.map((p) => [p.prvName, p.prvCityCode]));
  const prv = codes[race.county];
  const types = Object.values((await get(`${BASE}/type/${prv}.json`)).types).flat();
  const want = normName(name);
  for (const t of new Set(types)) {
    const urls = t.startsWith('V')
      ? (await get(`${BASE}/dist/${prv}_deptLi.json`)).depts.map((d) => `${BASE}/cand/${t}/${prv}/${prv}${d.deptCode}.json`)
      : [`${BASE}/cand/${t}/${prv}.json`];
    for (const url of urls) {
      if (!partyCache.has(url)) partyCache.set(url, await get(url).catch(() => ({})));
      const found = JSON.stringify(partyCache.get(url)).match(new RegExp(`"name":"${want}"[^}]*?"party":"([^"]*)"|"party":"([^"]*)"[^}]*?"name":"${want}"`));
      if (found) return found[1] ?? found[2];
    }
  }
  return null;
}

const log = { numbers: 0, renamed: [], changedNumber: [], replaced: [] };
for (const [k, { race, list }] of cecRaces) {
  if (stopped.has(k) || !list.length) continue;
  const byNorm = new Map(race.candidates.map((c) => [normName(c.name), c]));
  const pairs = [];
  const cecLeft = [];
  for (const x of list) {
    const mine = byNorm.get(normName(x.name));
    if (mine) pairs.push([x, mine]);
    else cecLeft.push(x);
  }
  let oursLeft = race.candidates.filter((c) => !pairs.some(([, m]) => m === c));
  // 罕用字：對不上的人裡，姓氏相同且有其他共同字（或我們的姓名是缺字版），而且只有一個候選，視為同一人
  const similar = (m, x) => {
    const a = [...normName(m.name).replace(/○/g, '')];
    const b = [...normName(x.name)];
    const head = a[0] === b[0] || rare(b[0]) || /○/.test(m.name[0]);
    // 中選會姓名少字（罕用字顯示不出來），保留我們的寫法
    // 我們的姓名有「○」（名冊顯示不出的字）：姓氏相同、字數相同
    const blank = m.name.includes('○') && [...normName(m.name)].length === b.length && a[0] === b[0];
    return blank || missingChars(m.name, x.name) || missingChars(x.name, m.name) || (head && a.slice(1).some((ch) => b.slice(1).includes(ch)));
  };
  for (const x of [...cecLeft]) {
    const hits = oursLeft.filter((m) => similar(m, x));
    if (hits.length !== 1 || cecLeft.filter((y) => similar(hits[0], y)).length !== 1) continue;
    pairs.push([x, hits[0]]);
    cecLeft.splice(cecLeft.indexOf(x), 1);
    oursLeft = oursLeft.filter((m) => m !== hits[0]);
  }

  if (cecLeft.length === 0 && oursLeft.length === 0) {
    for (const [x, m] of pairs) {
      if (m.number !== x.no) {
        if (m.number != null) log.changedNumber.push(`${k} ${m.name}：${m.number} → ${x.no}`);
        m.number = x.no;
        log.numbers++;
      }
      const fixable = !hasPrivate(x.name) && !/[A-Za-z]/.test(x.name);
      if (fixable && normName(m.name) !== normName(x.name) && (m.name.includes('○') || missingChars(m.name, x.name))) {
        log.renamed.push(`${k}：${m.name} → ${x.name}`);
        m.name = x.name;
        delete m.unverified;
      }
    }
    race.candidates.sort((a, b) => (a.number ?? 99) - (b.number ?? 99));
    continue;
  }

  // 名單不同：整個選區改依中選會
  const next = [];
  for (const x of list) {
    const pair = pairs.find(([p]) => p === x);
    if (pair) {
      const m = pair[1];
      const fix = !hasPrivate(x.name) && !/[A-Za-z]/.test(x.name) && (m.name.includes('○') || missingChars(m.name, x.name));
      next.push({ ...m, ...(fix ? { name: x.name } : {}), number: x.no });
    }
    else {
      const party = await partyOf(race, x.name);
      if (!party) throw new Error(`查不到政黨：${k} ${x.name}`);
      next.push({ name: x.name, party: party === '無' ? '無黨籍' : party, number: x.no });
    }
  }
  log.replaced.push(`${k}：${race.candidates.map((c) => c.name).join('、')} → ${next.map((c) => c.number + c.name).join('、')}`);
  race.candidates = next.sort((a, b) => a.number - b.number);
}

console.log(`補上號次 ${log.numbers} 人`);
for (const [name, list] of Object.entries(log)) {
  if (!Array.isArray(list)) continue;
  console.log(`\n## ${name}（${list.length}）`);
  for (const line of list) console.log('  ' + line);
}
if (!dryRun) {
  data.updated = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  data.source = data.source?.includes('中選會選舉專區') ? data.source : `${data.source}；號次依中選會選舉專區候選人名單`;
  writeElection(DATA, data);
  console.log(`\n已寫入，updated = ${data.updated}`);
}
