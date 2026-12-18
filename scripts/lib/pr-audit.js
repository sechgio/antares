const fs = require('fs');
const os = require('os');
const path = require('path');
const { ghAsync, ghApiAsync } = require('./loop-utils');

const FETCH_TIMEOUT_MS = 20000;
const FETCH_ATTEMPTS = 3;
const LIST_PER_PAGE = 100;
const LIST_CONCURRENCY = 6;
const MAX_FILE_PAGES = 30;
const MAX_COMMENT_PAGES = 5;
const MAX_REVIEW_PAGES = 2;
const COMMENT_MARKER = 'antares-review-policy:';

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function settle(promise) {
  return promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
}

async function withRetry(fn, attempts = FETCH_ATTEMPTS, baseDelayMs = 500) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < attempts) await sleep(baseDelayMs * attempt);
    }
  }
  throw lastError;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return out;
}

function ghErrorMessage(err) {
  const detail = err && (err.stderr || err.stdout) ? String(err.stderr || err.stdout) : '';
  return `${String((err && err.message) || err || '')} ${detail}`.trim();
}

function isMissingGh(message) {
  return /ENOENT|command not found|Unknown command|Requires authentication|not logged on to/i.test(message);
}

function normalizeFile(file) {
  return {
    path: file.filename || file.path,
    additions: Number(file.additions) || 0,
    deletions: Number(file.deletions) || 0,
    status: String(file.status || '').toLowerCase(),
  };
}

function normalizeComment(comment) {
  return { id: comment.id, author: comment.user, body: comment.body, createdAt: comment.created_at };
}

function listUrl(base, page) {
  return `${base}?per_page=${LIST_PER_PAGE}&page=${page}`;
}

async function fetchListPage(url) {
  const raw = await withRetry(() => ghApiAsync([url], { timeout: FETCH_TIMEOUT_MS, maxBuffer: 24 * 1024 * 1024 }));
  return JSON.parse(raw || '[]');
}

async function fetchListPages(urls) {
  const pages = await mapLimit(urls, LIST_CONCURRENCY, (url) => settle(fetchListPage(url)));
  const items = [];
  let partial = false;
  for (const page of pages) {
    if (page.error) partial = true;
    else items.push(...page.value);
  }
  return { items, partial };
}

async function fetchPagedList(base, maxPages) {
  const items = [];
  for (let page = 1; page <= maxPages; page++) {
    const result = await settle(fetchListPage(listUrl(base, page)));
    if (result.error) return { items, truncated: true };
    items.push(...result.value);
    if (result.value.length < LIST_PER_PAGE) return { items, truncated: false };
  }
  return { items, truncated: true };
}

async function fetchPrMeta(repo, number) {
  const raw = await withRetry(() => ghApiAsync([`repos/${repo}/pulls/${number}`], { timeout: FETCH_TIMEOUT_MS }));
  const meta = JSON.parse(raw || 'null');
  if (!meta || !meta.number) throw new Error(`No se encontró el PR ${repo}#${number}`);
  return {
    number: meta.number,
    title: meta.title,
    body: meta.body,
    state: String(meta.state || '').toUpperCase(),
    isDraft: Boolean(meta.draft),
    url: meta.html_url,
    headRefOid: (meta.head && meta.head.sha) || '',
    baseRefName: (meta.base && meta.base.ref) || '',
    headRefName: (meta.head && meta.head.ref) || '',
    additions: meta.additions == null ? null : Number(meta.additions) || 0,
    deletions: meta.deletions == null ? null : Number(meta.deletions) || 0,
    changedFiles: Number(meta.changed_files) || 0,
    author: meta.user || null,
    labels: (meta.labels || []).map((l) => l && l.name).filter(Boolean),
  };
}

async function fetchReviews(repo, number) {
  const { items, truncated } = await fetchPagedList(`repos/${repo}/pulls/${number}/reviews`, MAX_REVIEW_PAGES);
  return {
    items: items.map((r) => ({ author: r.user, state: r.state, submittedAt: r.submitted_at, body: r.body })),
    truncated,
  };
}

async function fetchComments(repo, number) {
  const { items, truncated } = await fetchPagedList(`repos/${repo}/issues/${number}/comments`, MAX_COMMENT_PAGES);
  return { items: items.map(normalizeComment), truncated };
}

async function fetchPrData(number, repo) {
  const filesBase = `repos/${repo}/pulls/${number}/files`;
  const [meta, firstFiles, reviews, comments] = await Promise.all([
    settle(fetchPrMeta(repo, number)),
    settle(fetchListPage(listUrl(filesBase, 1))),
    settle(fetchReviews(repo, number)),
    settle(fetchComments(repo, number)),
  ]);
  if (meta.error) throw meta.error;

  const pr = meta.value;
  const wantedPages = Math.min(Math.ceil(pr.changedFiles / LIST_PER_PAGE) || 1, MAX_FILE_PAGES);
  const reviewData = reviews.error ? { items: [], truncated: true } : reviews.value;
  const commentData = comments.error ? { items: [], truncated: true } : comments.value;
  let partial =
    Boolean(firstFiles.error) ||
    Boolean(reviews.error) ||
    Boolean(comments.error) ||
    reviewData.truncated ||
    commentData.truncated ||
    wantedPages * LIST_PER_PAGE < pr.changedFiles;
  let files = firstFiles.error ? [] : firstFiles.value;

  if (wantedPages > 1 || firstFiles.error) {
    const urls = [];
    for (let page = firstFiles.error ? 1 : 2; page <= wantedPages; page++) urls.push(listUrl(filesBase, page));
    const rest = await fetchListPages(urls);
    files = files.concat(rest.items);
    partial = partial || rest.partial;
  }

  return {
    pr: {
      ...pr,
      reviews: reviewData.items,
      comments: commentData.items,
      files: files.map(normalizeFile),
    },
    partial,
    commentsComplete: !commentData.truncated,
  };
}

function parsePrNumber(out) {
  const number = JSON.parse(out).number;
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('Número de PR inválido.');
  return number;
}

function handlePrLookupFailure(error) {
  if (/no pull requests? found/i.test(error.stderr || '')) return null;
  throw error;
}

async function currentBranchPr(repo) {
  try {
    const out = await ghAsync(['pr', 'view', '--json', 'number', ...(repo ? ['--repo', repo] : [])], {
      timeout: FETCH_TIMEOUT_MS,
    });
    return parsePrNumber(out);
  } catch (error) {
    return handlePrLookupFailure(error);
  }
}

async function sendBody(method, endpoint, body) {
  const file = path.join(os.tmpdir(), `antares-pr-audit-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify({ body }));
  try {
    return await ghApiAsync(['-X', method, endpoint, '--input', file], { timeout: FETCH_TIMEOUT_MS });
  } finally {
    fs.rmSync(file, { force: true });
  }
}

function selectPolicyComment(comments) {
  const marked = (comments || [])
    .filter((c) => c && c.id && String(c.body || '').includes(COMMENT_MARKER))
    .sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
  return { update: marked[marked.length - 1] || null, remove: marked.slice(0, -1) };
}

function shouldPublishReport(auditedSha, currentSha) {
  return Boolean(auditedSha && currentSha && auditedSha === currentSha);
}

async function currentHeadSha(repo, number) {
  const raw = await withRetry(() => ghApiAsync([`repos/${repo}/pulls/${number}`], { timeout: FETCH_TIMEOUT_MS }));
  const sha = JSON.parse(raw).head?.sha;
  if (typeof sha !== 'string' || !sha.trim()) throw new Error('No se pudo verificar la revisión actual del PR.');
  return sha;
}

async function upsertPolicyComment(repo, pr, report) {
  const { update, remove } = selectPolicyComment(pr.comments);
  for (const stale of remove) {
    await ghApiAsync(['-X', 'DELETE', `repos/${repo}/issues/comments/${stale.id}`], {
      timeout: FETCH_TIMEOUT_MS,
    });
  }
  if (update) {
    await sendBody('PATCH', `repos/${repo}/issues/comments/${update.id}`, report);
    return 'actualizado';
  }
  await sendBody('POST', `repos/${repo}/issues/${pr.number}/comments`, report);
  return 'creado';
}

module.exports = {
  COMMENT_MARKER,
  currentBranchPr,
  currentHeadSha,
  fetchPrData,
  fetchPagedList,
  upsertPolicyComment,
  selectPolicyComment,
  shouldPublishReport,
  normalizeFile,
  normalizeComment,
  ghErrorMessage,
  isMissingGh,
  mapLimit,
  withRetry,
  settle,
};
