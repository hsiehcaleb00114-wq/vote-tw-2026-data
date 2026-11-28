// 中選會計票網站（https://vote.cec.gov.tw/2026-local/）來源。
//
// 網站每個選區一頁 HTML：{前綴}/{縣市5碼}{選區2碼}{鄉鎮3碼}{村里3碼}{投開票所4碼}.html
//   得票數：TC 縣市長、T1 議員、TD 鄉鎮市長、T4 代表、TV 村里長
//   開票前（stage prior）只有候選人簡歷：CC、CT、CD、CR、CV，代碼相同，可用來先驗證對應
// 頁面內容：「投開票所數 已送/應送: 351/351」，表格每列「註記 號次 姓名 性別 得票數 得票率 政黨」，
//   註記 ◎ 當選、● 婦女保障當選。
// 縣市、鄉鎮、村里代碼來自網站的 assets/def/tree-compiled.2026-local.min.json。
//
// 環境變數：
//   CEC_STAGE=prior   用候選人簡歷頁測試對應（沒有票數），預設 count
//   CEC_SLICE=1400      每輪輪流抓幾頁鄉鎮、代表、村里長
//   CEC_CONCURRENCY=6

import { normName } from '../cec_candidates.mjs';

const BASE = 'https://vote.cec.gov.tw/2026-local/zh-TW';
const TREE = 'https://vote.cec.gov.tw/2026-local/assets/def/tree-compiled.2026-local.min.json';
const STAGE = process.env.CEC_STAGE ?? 'count';
const CONCURRENCY = Number(process.env.CEC_CONCURRENCY ?? 6);
const SLICE = Number(process.env.CEC_SLICE ?? 1400);
const PREFIX = STAGE === 'prior'
  ? { mayor: 'CC', council: 'CT', township: 'CD', township_rep: 'CR', village: 'CV' }
  : { mayor: 'TC', council: 'T1', township: 'TD', township_rep: 'T4', village: 'TV' };

const get = async (url, tries = 3) => {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, redirect: 'manual', signal: AbortSignal.timeout(20000) });
      if (res.status === 404) return null;
      // 頁面不存在（含尚未開始開票）時網站轉址回首頁
      if (res.status >= 300 && res.status < 400) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      if (i >= tries) throw new Error(`${url}：${e.message}`);
      await new Promise((r) => setTimeout(r, 500 * i));
    }
  }
};

/** 由網站的選區樹建出 縣市 → {code, towns: 名稱 → {code, villages: 名稱 → code}} */
async function loadCodes() {
  const tree = JSON.parse(await get(TREE));
  const counties = {};
  for (const node of Object.values(tree)) {
    if (Array.isArray(node) || !node.serial?.c || !(node.tags ?? []).includes('C')) continue;
    const towns = {};
    for (const tk of node.next ?? []) {
      const t = tree[tk];
      if (!Array.isArray(t) || ![0, 1].includes(t[0])) continue;
      const villages = {};
      for (const vk of Array.isArray(t[4]) ? t[4] : []) {
        const v = tree[vk];
        if (Array.isArray(v) && v[0] === 2) villages[v[2]] = v[1];
      }
      towns[t[2]] = { code: t[1], villages };
    }
    counties[node.zh] = { code: node.serial.c, towns };
  }
  return counties;
}

const pad = (n, w) => String(n).padStart(w, '0');

/** 選區 → 頁面網址；對不到代碼時回傳 null */
export function pageOf(race, codes) {
  const county = codes[race.county];
  if (!county) return null;
  const c = county.code;
  const p = PREFIX[race.office];
  const d = race.district ?? '';
  const townOf = () => {
    const name = Object.keys(county.towns).sort((a, b) => b.length - a.length).find((t) => d.startsWith(t));
    return name ? [name, county.towns[name]] : [null, null];
  };
  switch (race.office) {
    case 'mayor':
      return `${p}/${c}000000000000.html`;
    case 'council': {
      const y = d.match(/第(\d+)選舉區/)?.[1];
      // 原住民議員：平地 T2、山地 T3
      const q = STAGE === 'prior' ? p : race.indigenous === 'plain' ? 'T2' : race.indigenous === 'mountain' ? 'T3' : p;
      return y ? `${q}/${c}${pad(y, 2)}0000000000.html` : null;
    }
    case 'township': {
      const [, t] = townOf();
      return t ? `${p}/${c}00${t.code}0000000.html` : null;
    }
    case 'township_rep': {
      const [, t] = townOf();
      if (!t) return null;
      const y = d.match(/第(\d+)選舉區$/)?.[1] ?? '0';
      return `${p}/${c}${pad(y, 2)}${t.code}0000000.html`;
    }
    case 'village': {
      const [name, t] = townOf();
      const v = t?.villages[d.slice(name.length)];
      return v ? `${p}/${c}00${t.code}${v}0000.html` : null;
    }
  }
  return null;
}

const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

/** 解析一頁：開票進度與每位候選人的票數 */
export function parsePage(html) {
  const plain = text(html);
  // 2026：「已送投票所數/總投票所數: 0/1790」；2022：「投開票所數 已送/應送: 351/351」
  const prog =
    plain.match(/已送投票所數\s*\/\s*總投票所數\s*[:：]\s*([\d,]+)\s*\/\s*([\d,]+)/) ??
    plain.match(/已送\s*\/\s*應送\s*[:：]\s*([\d,]+)\s*\/\s*([\d,]+)/);
  const num = (s) => Number(String(s).replace(/,/g, ''));
  const rows = [];
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/g) ?? []) {
    const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => text(m[1]).trim());
    // 得票數頁：[註記]、號次、姓名、性別、得票數、得票率、政黨（2026 開票中沒有註記欄）；簡歷頁：號次、姓名、性別、政黨
    const at = /^\d+$/.test(cells[0] ?? '') ? 0 : /^\d+$/.test(cells[1] ?? '') ? 1 : -1;
    if (at >= 0 && cells.length >= at + 5 && /^[\d,]+$/.test(cells[at + 3])) {
      // 當選標記可能在註記欄、姓名欄或圖片說明
      const mark = (at === 1 ? cells[0] : '') + (/[◎●]/.test(tr) ? '◎' : '') + (/alt="[^"]*當選/.test(tr) ? '◎' : '');
      rows.push({ mark, no: Number(cells[at]), name: cells[at + 1].replace(/[◎●]/g, '').trim(), votes: num(cells[at + 3]) });
    } else if (cells.length >= 3 && /^\d+$/.test(cells[0]) && STAGE === 'prior') {
      rows.push({ mark: '', no: Number(cells[0]), name: cells[1], votes: 0 });
    }
  }
  return { reported: prog ? num(prog[1]) : null, total: prog ? num(prog[2]) : null, rows };
}

async function pool(items, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]).catch((e) => ({ error: e.message }));
      }
    }),
  );
  return out;
}

/** 公投結果頁（全國）：已送／總投票所數、同意、不同意、有效、無效、投票權人總數 */
export const REF_URL = 'https://vote.cec.gov.tw/2026-ref/zh-TW/F1/00000000000000000.html';
export function parseReferendum(html) {
  const t = text(html);
  const n = (s) => Number(s.replace(/,/g, ''));
  const prog = t.match(/已送投票所數\s*\/\s*總投票所數\s*[:：]\s*([\d,]+)\s*\/\s*([\d,]+)/);
  const votes = t.match(/同意票數\s*不同意票數\s*([\d,]+)\s+([\d,]+)/);
  const valid = t.match(/有效票數\s*無效票數\s*投票數\s*([\d,]+)\s+([\d,]+)\s+([\d,]+)/);
  const electorate = t.match(/投票權人總數\s*有效同意票數[^\d]*([\d,]+)/);
  if (!prog || !votes || !electorate) return null;
  return {
    agree: n(votes[1]), disagree: n(votes[2]), electorate: n(electorate[1]),
    ...(valid ? { invalid: n(valid[2]) } : {}),
    reported: n(prog[1]), total: n(prog[2]),
  };
}

let codes;
let cursor = 0; // 鄉鎮、代表、村里長輪流抓的位置

/**
 * 每輪：縣市長、議員全部抓（243 頁）；鄉鎮市長、代表、村里長（約 8,700 頁）每輪輪流抓一段（CEC_SLICE，預設 1400），
 * 約 6 輪（30 分鐘）抓完一遍。沒抓到的選區沿用 election.json 裡上一次的票數。
 */
export async function fetchRound(data) {
  codes ??= await loadCodes();
  const stopped = new Set((data.stoppedRaces ?? []).map((s) => `${s.office}~${s.county}~${s.district ?? ''}`));
  const live = data.races.filter((r) => !stopped.has(`${r.office}~${r.county}~${r.district ?? ''}`));
  const top = live.filter((r) => r.office === 'mayor' || r.office === 'council');
  const rest = live.filter((r) => r.office !== 'mayor' && r.office !== 'council');
  const slice = SLICE;
  const picked = [];
  for (let i = 0; i < Math.min(slice, rest.length); i++) picked.push(rest[(cursor + i) % rest.length]);
  cursor = (cursor + picked.length) % Math.max(rest.length, 1);
  const races = [...top, ...picked];

  const pages = races.map((r) => ({ race: r, url: pageOf(r, codes) }));
  const fetched = await pool(pages, async ({ url }) => {
    if (!url) return { missing: true };
    return parsePage((await get(`${BASE}/${url}`)) ?? '');
  });

  const rows = [];
  const report = { noUrl: [], notFound: [], errors: [], nameMiss: [], skipped: 0 };
  let reported = 0;
  let total = 0;
  pages.forEach(({ race, url }, i) => {
    const page = fetched[i];
    const label = `${race.county}${race.district ?? ''}（${race.office}）`;
    if (!url) return report.noUrl.push(label);
    if (page.skipped) return report.skipped++;
    if (page.error) return report.errors.push(`${label}：${page.error}`);
    if (!page.rows?.length) return report.notFound.push(`${label} ${url}`);
    if (race.office === 'mayor' && page.total) {
      reported += page.reported;
      total += page.total;
    }
    const byName = new Map(page.rows.map((x) => [normName(x.name), x]));
    const byNo = new Map(page.rows.map((x) => [x.no, x]));
    for (const c of race.candidates) {
      // 姓名比對；罕用字對不上時用號次
      const x = byName.get(normName(c.name)) ?? (c.number != null ? byNo.get(c.number) : undefined);
      if (!x) {
        report.nameMiss.push(`${label} ${c.name}`);
        continue;
      }
      rows.push({
        office: race.office, county: race.county, district: race.district, name: c.name,
        votes: x.votes, elected: /[◎●]/.test(x.mark), reported: page.reported ?? '', total: page.total ?? '',
      });
    }
  });
  // 縣市長頁面都抓到時才回報全國進度，避免進度忽高忽低
  const mayorPages = pages.filter((p, i) => p.race.office === 'mayor' && fetched[i].total).length;
  let referendum = null;
  try {
    const html = await get(REF_URL);
    referendum = html ? parseReferendum(html) : null;
  } catch (e) {
    report.errors.push(`公投：${e.message}`);
  }
  return {
    rows,
    referendums: referendum ? [{ no: 22, ...referendum }] : [],
    progress: total && mayorPages === top.filter((r) => r.office === 'mayor').length ? { reported, total } : undefined,
    report,
    source: '中選會計票資訊網站',
  };
}
