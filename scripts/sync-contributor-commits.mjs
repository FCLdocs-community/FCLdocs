import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * 同步仓库提交贡献者数据到 static/data/contributor-commits.json
 *
 * 审计 S1/S2 修复要点：
 * - 成功：写入 generatedAt / lastSuccessAt，stale=false
 * - 失败：若存在旧快照，保留旧数据但明确标记 stale=true，记录 lastAttemptAt、
 *   lastSuccessAt、staleReason；打印 CI 警告（::warning::）；超过最大陈旧时限则退出码 1
 * - 区分"旧数据"和"新数据"，避免把旧数据误当新数据
 * - 对 GitHub 限流（403/429 且 remaining=0）给出明确提示，对网络错误做有限重试
 */

const REPO = 'FCLdocs-community/FCLdocs';
const LIMIT = 8;
const MAX_PAGES = 10;
const MAX_STALE_MS = 1000 * 60 * 60 * 24 * 14; // 14 天，超过视为不可接受
const RETRIES = 2;
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT = path.resolve(SCRIPT_DIR, '..', 'static', 'data', 'contributor-commits.json');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class RateLimitError extends Error {
  constructor(message, resetAt) {
    super(message);
    this.name = 'RateLimitError';
    this.resetAt = resetAt;
  }
}

async function githubOnce(pathname) {
  const res = await fetch(`https://api.github.com${pathname}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'FCLdocs-contributor-sync',
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    const remaining = res.headers.get('x-ratelimit-remaining');
    const reset = res.headers.get('x-ratelimit-reset');
    const details = remaining ? ` (remaining ${remaining}, reset ${reset})` : '';
    if ((res.status === 403 || res.status === 429) && remaining === '0') {
      const resetAt = reset ? new Date(Number(reset) * 1000).toISOString() : 'unknown';
      throw new RateLimitError(`GitHub API 限流 ${res.status}${details}`, resetAt);
    }
    throw new Error(`GitHub API ${res.status}${details}`);
  }

  return res.json();
}

async function github(pathname) {
  let lastError;
  for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
    try {
      return await githubOnce(pathname);
    } catch (error) {
      lastError = error;
      // 限流不重试，直接抛出（重试只会加重限流）
      if (error instanceof RateLimitError) throw error;
      // 网络/5xx 等可重试
      if (attempt < RETRIES) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

async function collectContributors() {
  const contributors = {};

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const commits = await github(`/repos/${REPO}/commits?per_page=100&page=${page}`);
    if (!Array.isArray(commits) || commits.length === 0) break;

    for (const commit of commits) {
      const login = commit.author?.login;
      if (!login) continue;

      const list = contributors[login] || (contributors[login] = []);
      if (list.length >= LIMIT) continue;

      list.push({
        sha: commit.sha,
        message: (commit.commit?.message || '').split('\n')[0],
        date: commit.commit?.author?.date || commit.commit?.committer?.date || '',
      });
    }

    if (commits.length < 100) break;
  }

  return contributors;
}

async function writeSnapshot(payload) {
  await mkdir(path.dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

async function readOldSnapshot() {
  try {
    const raw = await readFile(OUTPUT, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function ciWarn(message) {
  // GitHub Actions 会把这种行渲染成警告注解；本地运行时也直接可见
  console.warn(`::warning::${message}`);
  console.warn(message);
}

function ageMs(fromIso) {
  const t = Date.parse(fromIso || '');
  if (Number.isNaN(t)) return null;
  return Date.now() - t;
}

async function main() {
  const now = new Date().toISOString();
  const contributors = await collectContributors();

  const total = Object.values(contributors).reduce((sum, list) => sum + list.length, 0);
  await writeSnapshot({
    generatedAt: now,
    lastSuccessAt: now,
    stale: false,
    repo: REPO,
    limit: LIMIT,
    contributors,
  });

  console.log(
    `Synced ${total} commits for ${Object.keys(contributors).length} contributors -> ${path.relative(
      process.cwd(),
      OUTPUT
    )}`
  );
}

main().catch(async (error) => {
  const now = new Date().toISOString();
  const reason =
    error instanceof RateLimitError
      ? `${error.message}；额度重置时间 ${error.resetAt}`
      : error.message;

  ciWarn(`贡献者数据同步失败：${reason}`);

  const old = await readOldSnapshot();
  if (!old) {
    console.error('没有可用的旧快照，同步失败且无法回退。');
    process.exitCode = 1;
    return;
  }

  const lastSuccessAt = old.lastSuccessAt || old.generatedAt || null;
  const age = ageMs(lastSuccessAt);
  const staleTooLong = age != null && age > MAX_STALE_MS;

  // 保留旧数据，但明确标记为陈旧，避免被误认为新数据
  const payload = {
    ...old,
    stale: true,
    staleReason: reason,
    lastAttemptAt: now,
    lastSuccessAt,
    // generatedAt 保持旧值（真实的数据生成时间），不覆盖为当前时间
    generatedAt: old.generatedAt,
  };
  await writeSnapshot(payload);

  const ageHours = age != null ? (age / 3600000).toFixed(1) : 'unknown';
  ciWarn(
    `使用旧快照（最后成功 ${lastSuccessAt || 'unknown'}，已陈旧 ${ageHours} 小时）${
      staleTooLong ? '，已超过最大陈旧时限 ' + MAX_STALE_MS / 3600000 + ' 小时' : ''
    }`
  );

  process.exitCode = staleTooLong ? 1 : 0;
});
