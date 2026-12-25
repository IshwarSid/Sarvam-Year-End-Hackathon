import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, '..');
const ENV_PATH = path.join(SERVER_ROOT, '.env');
const TMP_DIR = path.join(SERVER_ROOT, 'tmp');
const OUTPUT_WAV_PATH = path.join(TMP_DIR, 'tts-briefing.wav');

dotenv.config({ path: ENV_PATH });

const ENDPOINT = 'https://api.sarvam.ai/text-to-speech';
const MODEL = 'bulbul:v4-flash';
const LANGUAGE_CODE = 'te-IN';
// Documented default persona ID for bulbul:v4-flash on docs.sarvam.ai
const SPEAKER = process.env.SARVAM_TTS_SPEAKER?.trim() || 'shubh_enhi_ads';
const REQUEST_TIMEOUT_MS = 45_000;

const TELUGU_BRIEFING =
  'గమనిక: బీటెక్ ఏఐ మూడో సంవత్సరం రెండో సెమిస్టర్ డీబీఎంఎస్ పరీక్ష జనవరి 5, 2027 నుండి జనవరి 10, 2027 కు మార్చబడింది.';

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

function inspectWavBuffer(buf) {
  if (buf.length < 44) {
    return { valid: false, reason: `Buffer too small (${buf.length} bytes)` };
  }
  const riff = buf.subarray(0, 4).toString('ascii');
  const wave = buf.subarray(8, 12).toString('ascii');
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    return {
      valid: false,
      reason: `Invalid WAV magic headers (got "${riff}" / "${wave}")`,
    };
  }

  let offset = 12;
  let audioFormat = null;
  let numChannels = null;
  let sampleRate = null;
  let byteRate = null;
  let bitsPerSample = null;
  let dataSize = null;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16 && chunkStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(chunkStart);
      numChannels = buf.readUInt16LE(chunkStart + 2);
      sampleRate = buf.readUInt32LE(chunkStart + 4);
      byteRate = buf.readUInt32LE(chunkStart + 8);
      bitsPerSample = buf.readUInt16LE(chunkStart + 14);
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
    }

    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  const hasAudioData = dataSize !== null && dataSize > 0;
  const durationSec =
    hasAudioData && byteRate && byteRate > 0
      ? Number((dataSize / byteRate).toFixed(2))
      : null;

  return {
    valid: hasAudioData,
    reason: hasAudioData ? null : 'WAV data chunk is missing or empty',
    audioFormat,
    numChannels,
    sampleRate,
    bitsPerSample,
    dataSize,
    durationSec,
  };
}

async function run() {
  console.log(`=== Test 3: Sarvam TTS (${MODEL}, ${LANGUAGE_CODE}, ${SPEAKER}) ===`);
  const apiKey = getApiKey();

  const payload = {
    text: TELUGU_BRIEFING,
    language_code: LANGUAGE_CODE,
    model: MODEL,
    speaker: SPEAKER,
    output_audio_codec: 'wav',
    speech_sample_rate: 22050,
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
          ? 'Verify SARVAM_API_KEY and TTS access.'
          : response.status === 400
            ? 'Check speaker ID compatibility with bulbul:v4-flash.'
            : 'Check Sarvam API status.';
    console.error(`[FAIL] TTS request failed: ${hint}`);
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

  if (data?.request_id) {
    console.log(`Request ID: ${data.request_id}`);
  }
  if (data?.usage) {
    console.log(`Usage: ${JSON.stringify(data.usage)}`);
  }

  const firstAudio = Array.isArray(data?.audios) ? data.audios[0] : null;
  if (typeof firstAudio !== 'string' || firstAudio.trim().length === 0) {
    console.error('[FAIL] Response did not contain base64 audio in audios[0].');
    process.exit(1);
  }

  const base64Clean = firstAudio.replace(/^data:audio\/[^;]+;base64,/i, '').trim();
  const audioBuffer = Buffer.from(base64Clean, 'base64');

  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(OUTPUT_WAV_PATH, audioBuffer);

  const info = inspectWavBuffer(audioBuffer);
  console.log('\n--- Audio Output Verification ---');
  console.log(`Output file: ${OUTPUT_WAV_PATH}`);
  console.log(`File size: ${audioBuffer.length} bytes`);
  console.log(`WAV info: ${JSON.stringify(info)}`);

  if (!info.valid) {
    console.error(`[FAIL] Invalid WAV output: ${info.reason}`);
    process.exit(1);
  }

  console.log('\n[PASS] TTS smoke test succeeded.');
}

run().catch((err) => {
  console.error(`[FAIL] ${err.message}`);
  process.exit(1);
});
