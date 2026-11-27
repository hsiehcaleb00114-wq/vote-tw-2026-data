// 中選會開票資料來源。
//
// 中選會計票網站 11/28 16:00 才上線，網址與資料格式要等上線後確認，這裡先留好介面：
// fetchRound(data) 回傳
//   {
//     rows: [{ office, county, district, name, votes, elected, reported, total }],  // 同 apply_results.mjs 的 CSV 欄位
//     progress: { reported, total },        // 全國已回報／總投開票所數
//     referendums: [{ no: 22, agree, disagree, invalid, electorate, reported, total }],
//     source: '中選會開票資料',
//   }
//
// 已知可用的資料（中選會選舉專區，info.cec.gov.tw/vote2026/static/json）：
//   cand/00000.json                     全部候選人 {no, name, type}，type 如「臺北市 市長」
//   cand/{類別}/{縣市代碼}.json          C1 縣市長、T 議員、D1/D2 鄉鎮市長、R/R3 代表，候選人有 victor（當選）欄位
//   cand/V1/{縣市代碼}/{縣市代碼}{鄉鎮代碼}.json  村里長
//   dist/prvCityDept.json               縣市代碼、議員選區
// 開票網站上線後，在這裡把它的格式轉成上面的 rows；姓名與選區的對應可用 cec_candidates.mjs 的 parseType、normName。

import { normName, parseType } from '../cec_candidates.mjs';

export const COUNT_BASE = process.env.CEC_COUNT_BASE ?? '';

export async function fetchRound(data) {
  if (!COUNT_BASE) throw new Error('尚未設定中選會開票網址（CEC_COUNT_BASE），請在網站上線後補上 source-cec.mjs');
  void data;
  void normName;
  void parseType;
  throw new Error('source-cec.mjs 還沒實作：等 11/28 16:00 中選會開票網站上線後依實際格式補上');
}
