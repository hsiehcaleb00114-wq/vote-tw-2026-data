// 檢查 election.json 格式，推上 GitHub 前執行：node check.mjs
import { readFileSync } from 'node:fs';

const OFFICES = ['mayor', 'council', 'township', 'township_rep', 'village'];
const COUNTIES = [
  '臺北市', '新北市', '桃園市', '臺中市', '臺南市', '高雄市',
  '基隆市', '新竹市', '新竹縣', '苗栗縣', '彰化縣', '南投縣',
  '雲林縣', '嘉義市', '嘉義縣', '屏東縣', '宜蘭縣', '花蓮縣',
  '臺東縣', '澎湖縣', '金門縣', '連江縣',
];
const LIST_FIELDS = ['education', 'experience', 'platform'];

const file = process.argv[2] ?? 'election.json';
const errors = [];
const err = (where, msg) => errors.push(`${where}：${msg}`);

let data;
try {
  data = JSON.parse(readFileSync(file, 'utf8'));
} catch (e) {
  console.error(`✗ 無法解析 ${file}：${e.message}`);
  process.exit(1);
}

if (!Number.isInteger(data.version)) err('根', 'version 必須是整數');
if (!/^\d{4}-\d{2}-\d{2}$/.test(data.updated ?? '')) err('根', 'updated 必須是 YYYY-MM-DD');
if (!Array.isArray(data.races)) err('根', 'races 必須是陣列');
if (data.results !== undefined) {
  const r = data.results;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?\+08:00$/.test(r.updatedAt ?? '')) err('results', 'updatedAt 必須是台灣時間 ISO 格式，如 2026-11-28T18:30:00+08:00');
  if (!r.source) err('results', '缺少 source（開票資料來源）');
  if (/模擬/.test(r.source ?? '')) err('results', 'source 是模擬資料，請勿推上 GitHub');
  if (r.progress && !(Number.isInteger(r.progress.reported) && Number.isInteger(r.progress.total) && r.progress.reported <= r.progress.total))
    err('results', 'progress 的 reported 與 total 必須是整數，且 reported ≤ total');
}

const nonNegInt = (v) => Number.isInteger(v) && v >= 0;
for (const [i, q] of (data.referendums ?? []).entries()) {
  const where = `referendums[${i}] 第${q.no ?? '?'}案`;
  if (!nonNegInt(q.no)) err(where, 'no 必須是整數');
  if (!q.question?.trim()) err(where, '缺少 question（主文）');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.date ?? '')) err(where, 'date 必須是 YYYY-MM-DD');
  if (!/^https:\/\//.test(q.sourceUrl ?? '')) err(where, 'sourceUrl 必須是 https 網址（中選會公告）');
  const r = q.result;
  if (r) {
    for (const f of ['agree', 'disagree', 'electorate']) if (!nonNegInt(r[f])) err(where, `result.${f} 必須是非負整數`);
    for (const f of ['invalid', 'reported', 'total']) if (r[f] !== undefined && !nonNegInt(r[f])) err(where, `result.${f} 必須是非負整數`);
    if (r.passed !== undefined && typeof r.passed !== 'boolean') err(where, 'result.passed 必須是 true 或 false');
    if (r.passed !== undefined && r.passed !== (r.agree > r.disagree && r.agree * 4 >= r.electorate))
      err(where, 'result.passed 與票數不符（同意多於不同意，且同意票達投票權人總額四分之一才通過）');
  }
}
const villageKeys = new Set((data.races ?? []).filter((r) => r.office === 'village').map((r) => r.county + r.district));
for (const [i, v] of (data.vacantVillages ?? []).entries()) {
  const where = `vacantVillages[${i}] ${v.county ?? '?'} ${v.district ?? ''}`;
  if (!COUNTIES.includes(v.county)) err(where, 'county 不在縣市清單');
  if (!/^.+?[區鄉鎮市].+[里村]$/.test(v.district ?? '')) err(where, 'district 要寫成「鄉鎮市區＋村里」，如「永和區永成里」');
  if (villageKeys.has(v.county + v.district)) err(where, '這個村里已有村里長參選人，不能列為無人登記');
}

const allRaceKeys = new Set((data.races ?? []).map((r) => [r.office, r.county, r.district ?? ''].join('~')));
for (const [i, s] of (data.stoppedRaces ?? []).entries()) {
  const where = `stoppedRaces[${i}] ${s.county ?? '?'} ${s.district ?? ''}`;
  if (!allRaceKeys.has([s.office, s.county, s.district ?? ''].join('~'))) err(where, '找不到這個選區');
  if (!s.reason?.trim()) err(where, '缺少 reason');
  if (!/^https:\/\//.test(s.source ?? '')) err(where, 'source 必須是 https 網址');
}

const raceKeys = new Set();
let people = 0;
for (const [i, r] of (data.races ?? []).entries()) {
  const where = `races[${i}] ${r.county ?? '?'} ${r.district ?? ''}`.trim();
  if (!OFFICES.includes(r.office)) err(where, `office「${r.office}」不是 ${OFFICES.join('/')} 之一`);
  if (!COUNTIES.includes(r.county)) err(where, `county「${r.county}」不在縣市清單（注意用「臺」不是「台」）`);
  if (r.office !== 'mayor' && !r.district) err(where, '非縣市長的選舉需要 district（選區名稱）');

  if (r.indigenous !== undefined && !['plain', 'mountain'].includes(r.indigenous)) err(where, 'indigenous 只能是 plain 或 mountain');
  for (const f of ['seats', 'womenSeats']) {
    if (r[f] !== undefined && !(Number.isInteger(r[f]) && r[f] >= 0)) err(where, `${f} 必須是非負整數`);
  }
  if (r.office === 'council' && !r.area) err(where, '議員選區缺少 area（選區範圍），請執行 tools/import_districts.py');

  const key = [r.office, r.county, r.district ?? ''].join('~');
  if (raceKeys.has(key)) err(where, '同一職位、縣市、選區重複出現');
  raceKeys.add(key);

  if (!Array.isArray(r.candidates)) {
    err(where, 'candidates 必須是陣列');
    continue;
  }
  const names = new Set();
  for (const c of r.candidates) {
    people++;
    const who = `${where} / ${c.name ?? '?'}`;
    if (!c.name?.trim()) err(who, '缺少 name');
    if (!c.party?.trim()) err(who, '缺少 party（無黨籍請填「無黨籍」）');
    if (names.has(c.name)) err(who, '同選區姓名重複');
    names.add(c.name);
    if (c.number !== undefined && !Number.isInteger(c.number)) err(who, 'number 必須是整數');
    if (c.photo !== undefined && !/^https:\/\//.test(c.photo)) err(who, 'photo 必須是 https 網址');
    if (c.photo && !c.photoCredit) err(who, '有照片時必須填 photoCredit（照片來源）');
    if (c.sourceUrl !== undefined && !/^https:\/\//.test(c.sourceUrl)) err(who, 'sourceUrl 必須是 https 網址');
    if (c.votes !== undefined && !(Number.isInteger(c.votes) && c.votes >= 0)) err(who, 'votes 必須是非負整數');
    if (c.elected !== undefined && typeof c.elected !== 'boolean') err(who, 'elected 必須是 true 或 false');
    if (c.photoSourceUrl !== undefined && !/^https:\/\//.test(c.photoSourceUrl)) err(who, 'photoSourceUrl 必須是 https 網址');
    for (const f of LIST_FIELDS) {
      if (c[f] !== undefined && !(Array.isArray(c[f]) && c[f].every((s) => typeof s === 'string' && s.trim())))
        err(who, `${f} 必須是非空字串的陣列`);
    }
  }
}

if (errors.length) {
  console.error(`✗ 發現 ${errors.length} 個問題：`);
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log(`✓ ${file} 格式正確：${data.races.length} 個選區、${people} 位參選人，更新日期 ${data.updated}`);
