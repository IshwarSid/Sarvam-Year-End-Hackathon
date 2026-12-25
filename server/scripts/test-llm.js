import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENV_PATH = path.resolve(__dirname, '../.env');

dotenv.config({ path: ENV_PATH });

const ENDPOINT = 'https://api.sarvam.ai/v2/chat/completions';
const MODEL = 'sarvam-105b';
const REQUEST_TIMEOUT_MS = 45_000;

const SAMPLE_NOTICE =
  'The DBMS examination for B.Tech AI semester 3-2 is rescheduled from January 5, 2027 to January 10, 2027.';

const NoticeExtractionSchema = z
  .object({
    subject: z.string().min(1),
    branch: z.string().min(1),
    semester: z.string().min(1),
    old_date: z.string().min(1),
    new_date: z.string().min(1),
    change_type: z.enum([
      'rescheduled',
      'cancelled',
      'postponed',
      'updated',
      'new_notice',
      'other',
    ]),
    evidence: z.string().min(1),
  })
  .strict();

const RESPONSE_JSON_SCHEMA = {
  type: 'json_schema',
  json_schema: {
    name: 'academic_notice_change',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: 'Course or exam subject name' },
        branch: { type: 'string', description: 'Academic program/branch' },
        semester: { type: 'string', description: 'Semester identifier, e.g. 3-2' },
        old_date: {
          type: 'string',
          description: 'Previous date in ISO format YYYY-MM-DD',
        },
        new_date: {
          type: 'string',
          description: 'Updated date in ISO format YYYY-MM-DD',
        },
        change_type: {
          type: 'string',
          enum: [
            'rescheduled',
            'cancelled',
            'postponed',
            'updated',
            'new_notice',
            'other',
          ],
        },
        evidence: {
          type: 'string',
          description: 'Exact quote from the notice supporting the extraction',
        },
      },
      required: [
        'subject',
        'branch',
        'semester',
        'old_date',
        'new_date',
        'change_type',
        'evidence',
      ],
      additionalProperties: false,
    },
  },
};

function sanitize(text, secret) {
  let out = String(text ?? '');
  if (secret) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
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

function normalize(str) {
  return String(str ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

async function run() {
  console.log(`=== Test 2: Sarvam LLM (${MODEL}) ===`);
  const apiKey = getApiKey();

  const payload = {
    model: MODEL,
    temperature: 0,
    max_tokens: 1024,
    messages: [
      {
        role: 'system',
        content:
          'You extract structured academic notice changes. Return only the requested JSON schema. Format dates as YYYY-MM-DD and copy evidence verbatim from the input notice.',
      },
      {
        role: 'user',
        content: SAMPLE_NOTICE,
      },
    ],
    response_format: RESPONSE_JSON_SCHEMA,
  };

  const startedAt = performance.now();
  let response;
  try {
    response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': apiKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const elapsedMs = Math.round(performance.now() - startedAt);
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      console.error(`[FAIL] Request timed out after ${elapsedMs} ms.`);
    } else {
      console.error(
        `[FAIL] Network error after ${elapsedMs} ms: ${sanitize(err?.message, apiKey)}`
      );
    }
    process.exit(1);
  }

  const elapsedMs = Math.round(performance.now() - startedAt);
  const rawText = await response.text();
  console.log(`HTTP ${response.status} (${elapsedMs} ms)`);

  if (!response.ok) {
    const hint =
      response.status === 429
        ? 'Rate limit hit. Wait and retry later.'
        : response.status === 401 || response.status === 403
          ? 'Verify SARVAM_API_KEY and model access.'
          : response.status === 400
            ? 'Check response_format/json_schema compatibility with sarvam-105b.'
            : 'Check Sarvam API status.';
    console.error(`[FAIL] LLM request failed: ${hint}`);
    console.error(sanitize(rawText.slice(0, 800), apiKey));
    process.exit(1);
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    console.error('[FAIL] Response body was not valid JSON.');
    console.error(sanitize(rawText.slice(0, 600), apiKey));
    process.exit(1);
  }

  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  const finishReason = choice?.finish_reason ?? 'unknown';

  console.log(`Finish reason: ${finishReason}`);
  if (data?.usage) {
    console.log(`Token usage: ${JSON.stringify(data.usage)}`);
  }

  if (typeof content !== 'string' || content.trim().length === 0) {
    console.error('[FAIL] Model returned empty message content.');
    if (choice?.message?.reasoning_content) {
      console.error(
        '       reasoning_content was present — consider increasing max_tokens.'
      );
    }
    process.exit(1);
  }

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    console.error('[FAIL] Assistant content was not valid JSON.');
    console.error(sanitize(content.slice(0, 600), apiKey));
    process.exit(1);
  }

  const validation = NoticeExtractionSchema.safeParse(parsed);
  if (!validation.success) {
    console.error('[FAIL] Zod validation failed:');
    console.error(JSON.stringify(validation.error.issues, null, 2));
    console.error('Raw parsed JSON:', JSON.stringify(parsed, null, 2));
    process.exit(1);
  }

  const result = validation.data;
  console.log('\n--- Validated JSON Output ---');
  console.log(JSON.stringify(result, null, 2));

  const checks = [
    {
      label: 'subject matches DBMS',
      ok: normalize(result.subject).includes('dbms'),
    },
    {
      label: 'branch matches B.Tech AI',
      ok: /b\.?\s*tech\s*ai/i.test(result.branch),
    },
    {
      label: 'semester matches 3-2',
      ok: result.semester.replace(/\s+/g, '') === '3-2',
    },
    {
      label: 'old_date matches 2027-01-05 (or January 5, 2027)',
      ok:
        result.old_date.includes('2027-01-05') ||
        /january\s+5,\s*2027/i.test(result.old_date),
    },
    {
      label: 'new_date matches 2027-01-10 (or January 10, 2027)',
      ok:
        result.new_date.includes('2027-01-10') ||
        /january\s+10,\s*2027/i.test(result.new_date),
    },
    {
      label: 'change_type is rescheduled',
      ok: normalize(result.change_type) === 'rescheduled',
    },
    {
      label: 'evidence is grounded in original notice',
      ok: normalize(SAMPLE_NOTICE).includes(normalize(result.evidence)),
    },
  ];

  console.log('\n--- Verification ---');
  let allPassed = true;
  for (const check of checks) {
    console.log(`  [${check.ok ? 'PASS' : 'FAIL'}] ${check.label}`);
    if (!check.ok) allPassed = false;
  }

  if (!allPassed) {
    console.error('[FAIL] One or more extracted fields did not match expected values.');
    process.exit(1);
  }

  console.log('\n[PASS] LLM smoke test succeeded.');
}

run().catch((err) => {
  console.error(`[FAIL] ${err.message}`);
  process.exit(1);
});
