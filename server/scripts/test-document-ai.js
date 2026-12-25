import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(SERVER_ROOT, '..');
const ENV_PATH = path.join(SERVER_ROOT, '.env');
const SAMPLE_PDF_PATH = path.join(REPO_ROOT, 'samples', 'sample-academic-notice.pdf');

dotenv.config({ path: ENV_PATH });

const BASE_URL = 'https://api.sarvam.ai/doc-ai/v1/job';
const REQUEST_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 3_000;
const MAX_POLL_DURATION_MS = 120_000;
const TERMINAL_STATUSES = new Set([
  'completed',
  'partially_completed',
  'failed',
  'rejected',
]);

const EXPECTED_DETAILS = [
  { label: 'subject', pattern: /\bDBMS\b/i },
  { label: 'branch', pattern: /B\.?\s*Tech\s*AI/i },
  { label: 'semester', pattern: /3\s*-\s*2/ },
  { label: 'exam date', pattern: /January\s+10,\s*2027/i },
];

function sanitize(text, secret) {
  let out = String(text ?? '');
  if (secret) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

function escapePdfText(str) {
  return str.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Generates a standards-compliant one-page PDF 1.4 using built-in Helvetica.
 * No external dependencies required.
 */
function buildSampleAcademicNoticePdf() {
  const lines = [
    { text: 'OFFICE OF THE CONTROLLER OF EXAMINATIONS', size: 14, y: 740 },
    { text: 'Notice No: COE/EXAM/2026-27/104   |   Date: December 25, 2026', size: 10, y: 716 },
    { text: 'EXAMINATION SCHEDULE NOTICE (FICTIONAL SAMPLE)', size: 13, y: 680 },
    { text: 'Subject: DBMS (Database Management Systems)', size: 12, y: 642 },
    { text: 'Branch: B.Tech AI', size: 12, y: 620 },
    { text: 'Semester: 3-2', size: 12, y: 598 },
    { text: 'Previous Exam Date: January 5, 2027', size: 12, y: 576 },
    { text: 'Revised Exam Date: January 10, 2027', size: 12, y: 554 },
    { text: 'Time: 10:00 AM to 1:00 PM', size: 12, y: 532 },
    { text: 'Venue: Examination Hall B-204', size: 12, y: 510 },
    {
      text: 'The DBMS examination for B.Tech AI semester 3-2 is rescheduled from',
      size: 11,
      y: 468,
    },
    {
      text: 'January 5, 2027 to January 10, 2027. Students must carry their hall ticket.',
      size: 11,
      y: 450,
    },
  ];

  const streamBody = lines
    .map(
      ({ text, size, y }) =>
        `BT /F1 ${size} Tf 1 0 0 1 56 ${y} Tm (${escapePdfText(text)}) Tj ET`
    )
    .join('\n');

  const streamLength = Buffer.byteLength(streamBody, 'utf8');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${streamLength} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

function getApiKey() {
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key || key === 'your_sarvam_api_key_here') {
    console.error(
      '[FAIL] SARVAM_API_KEY is missing or still set to a placeholder in server/.env.'
    );
    console.error(
      '       Copy server/.env.example to server/.env and set a valid SARVAM_API_KEY.'
    );
    process.exit(1);
  }
  return key;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTiming(url, options, apiKey) {
  const startedAt = performance.now();
  try {
    const response = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const elapsedMs = Math.round(performance.now() - startedAt);
    const rawText = await response.text();
    let json = null;
    try {
      json = rawText ? JSON.parse(rawText) : null;
    } catch {
      json = null;
    }
    return { response, elapsedMs, rawText, json };
  } catch (err) {
    const elapsedMs = Math.round(performance.now() - startedAt);
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new Error(`Request timed out after ${elapsedMs} ms (${url})`);
    }
    throw new Error(
      `Network error after ${elapsedMs} ms: ${sanitize(err?.message, apiKey)}`
    );
  }
}

function collectTextBlocks(resultsJson) {
  const blocks = [];
  const pages = [];
  const docWarnings = [];

  const docList = Array.isArray(resultsJson?.documents)
    ? resultsJson.documents
    : Array.isArray(resultsJson?.pages)
      ? [{ pages: resultsJson.pages }]
      : [];

  for (const doc of docList) {
    if (Array.isArray(doc?.warnings) && doc.warnings.length > 0) {
      docWarnings.push(...doc.warnings);
    }
    if (!Array.isArray(doc?.pages)) continue;
    for (const page of doc.pages) {
      const pageNumber = page?.page_num ?? page?.page_number ?? pages.length + 1;
      const pageBlocks = Array.isArray(page?.blocks)
        ? page.blocks
        : Array.isArray(page?.text_blocks)
          ? page.text_blocks
          : [];
      pages.push({
        pageNumber,
        status: page?.status ?? 'unknown',
        width: page?.image_width ?? null,
        height: page?.image_height ?? null,
        blockCount: pageBlocks.length,
      });
      for (const block of pageBlocks) {
        blocks.push({ pageNumber, ...block });
      }
    }
  }

  return { pages, blocks, docWarnings };
}

function getArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return null;
}

async function run() {
  console.log('=== Test 1: Sarvam Document AI (/doc-ai/v1/job/parse) ===');
  const totalStart = performance.now();

  fs.mkdirSync(path.dirname(SAMPLE_PDF_PATH), { recursive: true });
  const pdfBuffer = buildSampleAcademicNoticePdf();
  fs.writeFileSync(SAMPLE_PDF_PATH, pdfBuffer);
  console.log(`Sample PDF ready: ${SAMPLE_PDF_PATH} (${pdfBuffer.length} bytes)`);

  const apiKey = getApiKey();
  const headers = { 'api-subscription-key': apiKey };

  let jobId = getArgValue('--job-id');
  let finalStatus = 'unknown';
  let lastStatusJson = null;

  if (jobId) {
    console.log(`Reusing existing job_id=${jobId} (skipping new parse submission)`);
    const statusRes = await fetchWithTiming(
      `${BASE_URL}/${encodeURIComponent(jobId)}/status`,
      { method: 'GET', headers },
      apiKey
    );
    console.log(
      `Status check -> HTTP ${statusRes.response.status} (${statusRes.elapsedMs} ms)`
    );
    if (!statusRes.response.ok) {
      console.error(`[FAIL] Could not fetch status for job ${jobId}.`);
      console.error(sanitize(statusRes.rawText.slice(0, 600), apiKey));
      process.exit(1);
    }
    lastStatusJson = statusRes.json;
    finalStatus = String(statusRes.json?.status ?? '').toLowerCase();
  } else {
    // 1. Submit parse job
    const form = new FormData();
    form.append(
      'file',
      new Blob([pdfBuffer], { type: 'application/pdf' }),
      'sample-academic-notice.pdf'
    );
    form.append('language', 'en-IN');
    form.append('output_format', 'json');

    const submit = await fetchWithTiming(
      `${BASE_URL}/parse`,
      { method: 'POST', headers, body: form },
      apiKey
    );
    console.log(
      `Submit -> HTTP ${submit.response.status} (${submit.elapsedMs} ms)`
    );

    if (!submit.response.ok) {
      const hint =
        submit.response.status === 429
          ? 'Rate limit hit. Wait and retry later.'
          : submit.response.status === 401 || submit.response.status === 403
            ? 'Verify SARVAM_API_KEY and Document AI access.'
            : 'Check request parameters and endpoint status.';
      console.error(`[FAIL] Parse job submission failed: ${hint}`);
      console.error(sanitize(submit.rawText.slice(0, 600), apiKey));
      process.exit(1);
    }

    jobId = submit.json?.job_id;
    if (!jobId) {
      console.error('[FAIL] Response did not include job_id.');
      console.error(sanitize(submit.rawText.slice(0, 600), apiKey));
      process.exit(1);
    }
    console.log(
      `Job created: job_id=${jobId}, status=${submit.json?.status ?? 'unknown'}`
    );

    // 2. Poll job status until terminal state
    const pollDeadline = Date.now() + MAX_POLL_DURATION_MS;
    finalStatus = String(submit.json?.status ?? '').toLowerCase();
    let pollCount = 0;
    lastStatusJson = submit.json;

    while (!TERMINAL_STATUSES.has(finalStatus)) {
      if (Date.now() >= pollDeadline) {
        console.error(
          `[FAIL] Polling timed out after ${MAX_POLL_DURATION_MS / 1000}s (last status: ${finalStatus || 'unknown'}).`
        );
        process.exit(1);
      }

      await sleep(POLL_INTERVAL_MS);
      pollCount += 1;

      const statusRes = await fetchWithTiming(
        `${BASE_URL}/${encodeURIComponent(jobId)}/status`,
        { method: 'GET', headers },
        apiKey
      );

      if (statusRes.response.status === 429) {
        const retryAfterSec = Number(statusRes.response.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfterSec)
          ? Math.min(Math.max(retryAfterSec * 1000, POLL_INTERVAL_MS), 15_000)
          : 6_000;
        console.warn(
          `Poll #${pollCount} -> HTTP 429 (${statusRes.elapsedMs} ms). Backing off ${waitMs} ms.`
        );
        await sleep(waitMs);
        continue;
      }

      if (!statusRes.response.ok) {
        console.error(
          `[FAIL] Status poll #${pollCount} failed -> HTTP ${statusRes.response.status} (${statusRes.elapsedMs} ms)`
        );
        console.error(sanitize(statusRes.rawText.slice(0, 600), apiKey));
        process.exit(1);
      }

      lastStatusJson = statusRes.json;
      finalStatus = String(statusRes.json?.status ?? '').toLowerCase();
      console.log(
        `Poll #${pollCount} -> HTTP ${statusRes.response.status} (${statusRes.elapsedMs} ms), status=${finalStatus}`
      );
    }
  }

  if (finalStatus === 'failed' || finalStatus === 'rejected') {
    console.error(`[FAIL] Document AI job ended with status="${finalStatus}".`);
    console.error(sanitize(JSON.stringify(lastStatusJson, null, 2).slice(0, 800), apiKey));
    process.exit(1);
  }

  const isPartial = finalStatus === 'partially_completed';
  if (isPartial) {
    console.warn(
      '[WARN] Job ended with status="partially_completed" — some pages failed. Inspecting available results.'
    );
  }

  // 3. Retrieve results
  const resultsRes = await fetchWithTiming(
    `${BASE_URL}/${encodeURIComponent(jobId)}/results?format=json`,
    { method: 'GET', headers },
    apiKey
  );
  console.log(
    `Results -> HTTP ${resultsRes.response.status} (${resultsRes.elapsedMs} ms)`
  );

  if (!resultsRes.response.ok) {
    console.error(
      `[FAIL] Failed to retrieve job results (HTTP ${resultsRes.response.status}).`
    );
    console.error(sanitize(resultsRes.rawText.slice(0, 600), apiKey));
    process.exit(1);
  }

  const { pages, blocks, docWarnings } = collectTextBlocks(resultsRes.json);
  const combinedText = blocks
    .map((b) => (typeof b.text === 'string' ? b.text : ''))
    .join('\n')
    .trim();

  const sanitizedPreview = sanitize(
    combinedText.replace(/\s+/g, ' ').slice(0, 600),
    apiKey
  );

  console.log('\n--- Document Info ---');
  console.log(`Status: ${finalStatus}`);
  console.log(`Pages reported: ${pages.length} (${JSON.stringify(pages)})`);
  console.log(`Text blocks: ${blocks.length}`);
  if (docWarnings.length > 0) {
    console.log(`Warnings: ${JSON.stringify(docWarnings)}`);
  }
  if (resultsRes.json?.usage) {
    console.log(`Usage: ${JSON.stringify(resultsRes.json.usage)}`);
  }

  console.log('\n--- Sanitized Extraction Preview ---');
  console.log(sanitizedPreview || '(no text blocks extracted)');

  console.log('\n--- Evidence Metadata (up to 3 blocks) ---');
  for (const block of blocks.slice(0, 3)) {
    const meta = {
      page_num: block.pageNumber,
      block_id: block.block_id ?? null,
      layout_tag: block.layout_tag ?? null,
      reading_order: block.reading_order ?? null,
      coordinates: block.coordinates ?? null,
      bbox_norm: block.bbox_norm ?? block.bounding_box ?? null,
      text_preview: sanitize(String(block.text ?? '').slice(0, 80), apiKey),
    };
    console.log(JSON.stringify(meta));
  }

  console.log('\n--- Verification ---');
  let allMatched = true;
  for (const check of EXPECTED_DETAILS) {
    const matched = check.pattern.test(combinedText);
    console.log(`  [${matched ? 'PASS' : 'FAIL'}] contains ${check.label}`);
    if (!matched) allMatched = false;
  }

  const totalMs = Math.round(performance.now() - totalStart);
  console.log(`\nTotal elapsed: ${totalMs} ms`);

  if (isPartial) {
    console.error('[FAIL] Test marked failed because job only partially completed.');
    process.exit(1);
  }
  if (!allMatched) {
    console.error('[FAIL] Extracted text is missing one or more expected academic details.');
    process.exit(1);
  }

  console.log('[PASS] Document AI smoke test succeeded.');
}

run().catch((err) => {
  console.error(`[FAIL] ${err.message}`);
  process.exit(1);
});
