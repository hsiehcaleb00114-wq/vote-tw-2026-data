// 與中選會選舉專區的正式候選人名單（含號次）比對。
//   node tools/cec_candidates.mjs [cand.json] [--csv 輸出.csv]
//
// 名單：https://info.cec.gov.tw/vote2026/static/json/cand/00000.json
//   每筆 {no, name, type}，type 如「臺北市 市長」「新竹縣竹北市 市長」「臺北市 市議員第1選舉區」
//   「新北市烏來區 區民代表第1選舉區」「臺北市松山區莊敬里 里長」。
// 沒給檔案時直接下載。輸出比對結果；--csv 會寫出可交給 apply_numbers.mjs 的號次（只含姓名對得上的人）。

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CEC_CAND_URL = 'https://info.cec.gov.tw/vote2026/static/json/cand/00000.json';

const COUNTIES = [
  '臺北市', '新北市', '桃園市', '臺中市', '臺南市', '高雄市', '基隆市', '新竹市', '新竹縣', '苗栗縣', '彰化縣',
  '南投縣', '雲林縣', '嘉義市', '嘉義縣', '屏東縣', '宜蘭縣', '花蓮縣', '臺東縣', '澎湖縣', '金門縣', '連江縣',
];

/** 中選會的 type 字串 → [office, county, district] */
export function parseType(type) {
  const [place, title] = decodeRare(type).split(' ');
  const county = COUNTIES.find((c) => place.startsWith(c));
  if (!county || !title) return null;
  const rest = place.slice(county.length); // 鄉鎮市區（＋村里）
  const n = title.match(/第(\d+)選舉區$/)?.[1];
  if (/議員第\d+選舉區$/.test(title)) return ['council', county, `第${n}選舉區`];
  // 只有一個選舉區的鄉鎮，中選會寫「第0選舉區」，我們的資料寫「金城鎮選舉區」
  if (/代表第\d+選舉區$/.test(title)) return ['township_rep', county, n === '0' ? `${rest}選舉區` : `${rest}第${n}選舉區`];
  if (/^[里村]長$/.test(title)) return ['village', county, rest];
  if (!rest && /^[縣市]長$/.test(title)) return ['mayor', county, ''];
  if (rest && /^[鄉鎮市區]長$/.test(title)) return ['township', county, rest];
  return null;
}

/** 中選會以 @2F982@ 表示罕用字（Unicode 碼位），還原成字 */
export const decodeRare = (s) => s.replace(/@([0-9A-F]{4,5})@/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));

// 公報與名冊常見的異體字，比對姓名時統一
const VARIANTS = { 眞: '真', 峯: '峰', 勲: '勳', 啓: '啟', 温: '溫', 敎: '教', 淸: '清', 靑: '青', 黄: '黃', 徳: '德', 恵: '惠', 强: '強', 臺: '台', 羣: '群' };
export const normName = (s) =>
  [...decodeRare(s).normalize('NFKC').replace(/[\s‧．·・•.]/g, '')].map((ch) => VARIANTS[ch] ?? ch).join('');

async function load(file) {
  if (file) return JSON.parse(readFileSync(file, 'utf8'));
  const res = await fetch(CEC_CAND_URL, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`${CEC_CAND_URL} → HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const args = process.argv.slice(2);
  const csvAt = args.indexOf('--csv');
  const csvOut = csvAt === -1 ? null : args[csvAt + 1];
  const file = args.find((a, i) => !a.startsWith('--') && i !== csvAt + 1);
  const cec = await load(file);
  const data = JSON.parse(readFileSync(join(ROOT, 'election.json'), 'utf8'));

  const key = (o, c, d) => `${o}~${c}~${d ?? ''}`;
  const ours = new Map(data.races.map((r) => [key(r.office, r.county, r.district), r]));
  const stopped = new Set((data.stoppedRaces ?? []).map((s) => key(s.office, s.county, s.district)));
  const cecRaces = new Map();
  const unparsed = [];
  for (const c of cec) {
    const p = parseType(c.type);
    if (!p) {
      unparsed.push(c.type);
      continue;
    }
    const k = key(...p);
    if (!cecRaces.has(k)) cecRaces.set(k, []);
    cecRaces.get(k).push(c);
  }

  const rows = [];
  const seenRaces = new Set();
  const report = { looseName: [], raceOnlyCec: [], raceOnlyOurs: [], nameOnlyCec: [], nameOnlyOurs: [], numberDiff: [] };
  let same = 0;
  // 村里名含罕用字時，中選會用私用區字碼（如 󻕯）或相容字，我們用一般字；長度相同、只差罕用字的視為同一個村里
  const rare = (ch) => ch.codePointAt(0) > 0xffff || /[-豈-﫿⼀-⿟]/.test(ch);
  const looseMatch = (k) => {
    const [o, c, d] = k.split('~');
    const a = [...d];
    const hits = [...ours.keys()].filter((ok) => {
      const [oo, oc, od] = ok.split('~');
      const b = [...od];
      return oo === o && oc === c && a.length === b.length && a.every((ch, i) => ch === b[i] || rare(ch) || rare(b[i]));
    });
    return hits.length === 1 ? ours.get(hits[0]) : undefined;
  };
  for (const [k, list] of cecRaces) {
    const race = ours.get(k) ?? looseMatch(k);
    if (race) seenRaces.add(key(race.office, race.county, race.district));
    if (!race) {
      report.raceOnlyCec.push(`${k}：${list.map((c) => c.no + c.name).join('、')}`);
      continue;
    }
    const byName = new Map(race.candidates.map((c) => [normName(c.name), c]));
    const seen = new Set();
    for (const c of list) {
      let mine = byName.get(normName(c.name));
      if (!mine) {
        // 姓名含罕用字：選區內兩邊各只剩一人對不上，且有共同的字，視為同一人
        const left = list.filter((x) => !byName.has(normName(x.name)));
        const mineLeft = race.candidates.filter((x) => !list.some((y) => normName(y.name) === normName(x.name)));
        const common = (x, y) => [...normName(x)].some((ch) => normName(y).includes(ch));
        if (left.length === 1 && mineLeft.length === 1 && common(c.name, mineLeft[0].name)) mine = mineLeft[0];
      }
      if (!mine) {
        report.nameOnlyCec.push(`${k} ${c.no} ${decodeRare(c.name)}`);
        continue;
      }
      if (normName(mine.name) !== normName(c.name)) report.looseName.push(`${k} ${c.no} 中選會「${decodeRare(c.name)}」＝我們「${mine.name}」`);
      seen.add(mine.name);
      if (mine.number === c.no) same++;
      else if (mine.number != null) report.numberDiff.push(`${k} ${mine.name}：我們 ${mine.number}、中選會 ${c.no}`);
      rows.push([race.office, race.county, race.office === 'mayor' ? '' : race.district, mine.name, c.no]);
    }
    for (const c of race.candidates) if (!seen.has(c.name)) report.nameOnlyOurs.push(`${k} ${c.number ?? '-'} ${c.name}`);
  }
  for (const [k, r] of ours) {
    if (!seenRaces.has(k)) report.raceOnlyOurs.push(`${k}${stopped.has(k) ? '（停止選舉）' : ''}：${r.candidates.map((c) => c.name).join('、')}`);
  }

  console.log(`中選會 ${cec.length} 人、${cecRaces.size} 個選區；我們 ${data.races.reduce((n, r) => n + r.candidates.length, 0)} 人、${ours.size} 個選區`);
  console.log(`號次相同 ${same}、可補或要改的號次 ${rows.length - same}、無法解析的 type ${unparsed.length}`);
  for (const [name, list] of Object.entries(report)) {
    console.log(`\n## ${name}（${list.length}）`);
    for (const line of list) console.log('  ' + line);
  }
  if (unparsed.length) console.log('\n## 無法解析的 type\n  ' + [...new Set(unparsed)].slice(0, 20).join('\n  '));
  if (csvOut) {
    const csv = ['office,county,district,name,number', ...rows.map((r) => r.join(','))].join('\n') + '\n';
    writeFileSync(csvOut, csv);
    console.log(`\n→ ${csvOut}（${rows.length} 人）`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
