// 開票夜自動更新：每隔一段時間抓票數 → 寫進 election.json → 檢查 → commit、push。
//
//   node tools/live/run.mjs --source cec            正式：中選會開票資料（tools/live/source-cec.mjs）
//   node tools/live/run.mjs --source csv:票數.csv    手動整理的 CSV（格式見 apply_results.mjs）
//   node tools/live/run.mjs --source sim --dry-run   演練：模擬資料，不 commit、不 push
//
// 選項：
//   --interval 秒數   每輪間隔（預設 300）
//   --once            只跑一輪
//   --dry-run         不 commit、不 push（election.json 會被改，結束後用 git checkout election.json 還原）
//   --final           寫入最終結果（results.final = true）
//
// 保護：
//   - 對不到參選人、check.mjs 不通過、開票進度比上一輪少（抓到舊資料）時，還原 election.json、這輪不推
//   - 票數沒有變化時不推
//   - push 失敗時先 pull --rebase 再試一次；還是失敗就等下一輪
//   - 任何錯誤都只記錄，不中斷，下一輪照常執行（Ctrl+C 結束）

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = join(ROOT, 'election.json');
const OUT = join(ROOT, 'tools', 'sim', 'live');
mkdirSync(OUT, { recursive: true });

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const sourceName = opt('source');
const interval = Number(opt('interval', 300)) * 1000;
const once = args.includes('--once');
const dryRun = args.includes('--dry-run');
const final = args.includes('--final');
if (!sourceName) {
  console.error('用法：node tools/live/run.mjs --source cec|sim|csv:檔案 [--interval 120] [--once] [--dry-run] [--final]');
  process.exit(1);
}

const time = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(11, 19);
const log = (...a) => console.log(`[${time()}]`, ...a);
const run = (cmd, cmdArgs) => execFileSync(cmd, cmdArgs, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const node = (script, scriptArgs = []) => run(process.execPath, [join(ROOT, script), ...scriptArgs]);
const restore = () => run('git', ['checkout', '--', 'election.json']);

/** 來源模組：export async function fetchRound(data) → { rows, progress, referendums?, source? } */
async function loadSource() {
  if (sourceName.startsWith('csv:')) {
    const file = sourceName.slice(4);
    return { fetchRound: async () => ({ csvFile: file }) };
  }
  return import(pathToFileURL(join(ROOT, 'tools', 'live', `source-${sourceName}.mjs`)).href);
}

const csvCell = (v) => String(v ?? '').replace(/,/g, '');
function writeCsv(rows) {
  const file = join(OUT, 'round.csv');
  const lines = ['office,county,district,name,votes,elected,reported,total'];
  for (const r of rows) {
    lines.push([r.office, r.county, r.office === 'mayor' ? '' : r.district, r.name, r.votes, r.elected ? 'Y' : '', r.reported, r.total].map(csvCell).join(','));
  }
  writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

let lastReported = -1;
let lastSignature = '';

async function round(source) {
  const before = readFileSync(DATA, 'utf8');
  const data = JSON.parse(before);
  const got = await source.fetchRound(data);
  if (got.report) {
    const r = got.report;
    log(`抓到 ${got.rows?.length ?? 0} 人的票數；頁面不存在 ${r.notFound?.length ?? 0}、錯誤 ${r.errors?.length ?? 0}、姓名對不到 ${r.nameMiss?.length ?? 0}`);
    for (const line of [...(r.errors ?? []), ...(r.nameMiss ?? [])].slice(0, 5)) log('  ' + line);
  }
  // 還沒開始開票（頁面都還沒有票數）時不寫入，避免 App 顯示全部 0 票
  const hasVotes = (got.rows ?? []).some((r) => r.votes > 0) || (got.referendums ?? []).some((q) => q.agree + q.disagree > 0);
  if (!got.csvFile && !hasVotes) {
    log('… 還沒有票數，等下一輪');
    return;
  }
  // 最終結果：開票早已完成，中選會公告後頁面的「已送投票所數」會歸零，沿用 election.json 裡較大的進度
  if (final) {
    const prev = new Map(data.races.map((r) => [`${r.office}~${r.county}~${r.office === 'mayor' ? '' : r.district ?? ''}`, r.progress]));
    for (const row of got.rows ?? []) {
      const p = prev.get(`${row.office}~${row.county}~${row.office === 'mayor' ? '' : row.district ?? ''}`);
      if (p && (row.reported === '' || row.reported < p.reported)) Object.assign(row, { reported: p.reported, total: p.total });
    }
    const pp = data.results?.progress;
    if (pp && (!got.progress || got.progress.reported < pp.reported)) got.progress = { ...pp };
  }
  const csvFile = got.csvFile ?? writeCsv(got.rows ?? []);
  const reported = got.progress?.reported ?? -1;
  if (reported < lastReported) {
    log(`✗ 開票進度倒退（${reported} < ${lastReported}），可能是快取的舊資料，這輪略過`);
    return;
  }

  const resultArgs = [csvFile, '--source', got.source ?? '中選會開票資料'];
  if (got.progress) resultArgs.push('--reported', String(got.progress.reported), '--total', String(got.progress.total));
  if (final) resultArgs.push('--final');
  try {
    node('tools/apply_results.mjs', resultArgs);
    for (const q of got.referendums ?? []) {
      const qa = ['--no', q.no, '--agree', q.agree, '--disagree', q.disagree, '--electorate', q.electorate];
      for (const k of ['invalid', 'reported', 'total']) if (q[k] != null) qa.push(`--${k}`, q[k]);
      if (final) qa.push('--final');
      node('tools/apply_referendum.mjs', qa.map(String));
    }
    node('check.mjs');
  } catch (e) {
    restore();
    log('✗ 寫入或檢查失敗，已還原 election.json：\n' + String(e.stderr || e.stdout || e.message).trim().split('\n').slice(0, 12).join('\n'));
    return;
  }

  // 票數沒變就不推（updatedAt 每輪都會變，比對時排除）
  const after = JSON.parse(readFileSync(DATA, 'utf8'));
  const signature = JSON.stringify([after.races, after.referendums, after.results?.progress, after.results?.final]);
  if (signature === lastSignature) {
    restore();
    log(`＝ 票數沒有變化（${reported}/${got.progress?.total ?? '?'}），這輪不推`);
    return;
  }
  const progressText = got.progress ? `${got.progress.reported}/${got.progress.total} 投開票所` : '';
  if (dryRun) {
    lastReported = reported;
    lastSignature = signature;
    log(`✓（演練）已寫入 ${progressText}，不 commit、不 push`);
    return;
  }
  try {
    run('git', ['add', 'election.json']);
    run('git', ['commit', '-q', '-m', `開票更新 ${time().slice(0, 5)} ${progressText}${final ? '（最終）' : ''}`]);
    try {
      run('git', ['push', '-q']);
    } catch {
      run('git', ['pull', '--rebase', '-q']);
      run('git', ['push', '-q']);
    }
    lastReported = reported;
    lastSignature = signature;
    log(`✓ 已推送 ${progressText}`);
  } catch (e) {
    log('✗ commit 或 push 失敗，下一輪再試：' + String(e.stderr || e.message).trim().split('\n')[0]);
  }
}

if (process.env.REHEARSAL === '1' && /github.com/.test(run('git', ['remote', 'get-url', 'origin']))) {
  console.error('REHEARSAL=1 只能在遠端不是 GitHub 的測試 repo 使用');
  process.exit(1);
}
const source = await loadSource();
log(`開始：來源 ${sourceName}、每 ${interval / 1000} 秒${dryRun ? '、演練模式' : ''}${final ? '、最終結果' : ''}`);
for (;;) {
  try {
    await round(source);
  } catch (e) {
    try {
      restore();
    } catch {}
    log('✗ 這輪發生錯誤：' + (e.message ?? e));
  }
  if (once) break;
  await new Promise((r) => setTimeout(r, interval));
}
