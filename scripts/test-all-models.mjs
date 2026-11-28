#!/usr/bin/env node
// Test all models in the cascade for accessibility

import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __scriptDir = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = join(__scriptDir, '..');

// Load cascade.json
let ANTHROPIC_MODELS = [];
let OPENROUTER_MODELS = [];
let TOKENHARBOR_MODELS = [
  'deepseek-v4.1-flash:free',
  'deepseek-v4-flash:free',
  'mimo-v2.5:free'
];

try {
  const cascadePath = join(PROJECT_DIR, 'cascade.json');
  if (existsSync(cascadePath)) {
    const c = JSON.parse(readFileSync(cascadePath, 'utf8'));
    ANTHROPIC_MODELS = c.anthropic || [];
    OPENROUTER_MODELS = c.openrouter || [];
    console.log(`Loaded cascade.json (generated ${c.generated})`);
  }
} catch (e) {
  console.warn('Could not load cascade.json:', e.message);
}

const PORT = process.env.PORT || 8081;
const BASE_URL = `http://localhost:${PORT}`;

// Reasoning models (nvidia/nemotron-*, etc.) emit a long `reasoning` / `thinking` block
// before any answer text. A tiny cap gets consumed entirely by reasoning, yielding
// content: null with finish_reason "length" - the model is healthy, it just never
// reached the answer. Give it enough room to actually emit text, and read the reasoning
// field as a fallback so a success is never reported as `undefined`.
const MAX_TOKENS = Number(process.env.TEST_MAX_TOKENS) || 512;

// Extract a printable snippet from either response format.
// Returns { snippet, reasoningOnly } - reasoningOnly is true when the model returned
// reasoning but no answer text (still reachable, but the answer was truncated away).
function extractSnippet(parsed, format) {
  if (format === 'anthropic') {
    const blocks = Array.isArray(parsed.content) ? parsed.content : [];
    const text = blocks.find((b) => b?.type === 'text' && b.text)?.text;
    if (text) return { snippet: text.slice(0, 50), reasoningOnly: false };
    const thinking = blocks.find((b) => b?.type === 'thinking' && b.thinking)?.thinking;
    if (thinking) return { snippet: thinking.slice(0, 50), reasoningOnly: true };
    return { snippet: null, reasoningOnly: false };
  }

  const msg = parsed.choices?.[0]?.message;
  if (msg?.content) return { snippet: msg.content.slice(0, 50), reasoningOnly: false };
  if (msg?.reasoning) return { snippet: msg.reasoning.slice(0, 50), reasoningOnly: true };
  return { snippet: null, reasoningOnly: false };
}

async function testModel(endpoint, model, format = 'anthropic') {
  const payload = {
    model,
    messages: [{ role: 'user', content: 'Say "OK" in one word.' }],
    max_tokens: MAX_TOKENS,
    stream: false
  };

  return new Promise((resolve) => {
    const data = JSON.stringify(payload);
    const url = new URL(endpoint, BASE_URL);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        ...(format === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {})
      }
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        const result = { model, status: res.statusCode, ok: res.statusCode === 200 };
        try {
          const parsed = JSON.parse(body);
          if (parsed.error) {
            result.error = describeError(parsed.error);
            result.ok = false;
          } else if (!result.ok) {
            result.error = `HTTP ${res.statusCode}`;
          } else {
            const { snippet, reasoningOnly } = extractSnippet(parsed, format);
            result.reasoningOnly = reasoningOnly;
            if (snippet) {
              result.response = snippet;
            } else {
              const reason = parsed.choices?.[0]?.finish_reason || parsed.stop_reason || 'empty response';
              result.error = `no text in response (${reason})`;
              result.ok = false;
            }
          }
        } catch {
          result.error = 'Invalid JSON response';
          result.ok = false;
        }
        resolve(result);
      });
    });

    req.on('error', (e) => {
      resolve({ model, status: 0, ok: false, error: e.message });
    });

    req.write(data);
    req.end();
  });
}

// Turn an upstream error payload into a one-line summary. The proxy wraps provider
// errors (e.g. OpenRouter's shared-pool 429) in a nested structure where the useful
// text lives under metadata.raw, so a naive JSON.stringify produces an unreadable blob.
function describeError(err) {
  if (typeof err === 'string') return err;
  // Never let the literal "undefined"/"null" leak into output - that is the exact
  // symptom this whole reporting fix exists to remove.
  if (err === undefined || err === null) return 'unknown error';
  if (typeof err !== 'object') return String(err);
  const msg = err.message;
  const type = err.type || err.error_type;
  const raw = err.metadata?.raw;
  const code = err.metadata?.provider_error_code;
  const parts = [];
  if (msg) parts.push(msg);
  if (code) parts.push(`[${code}]`);
  if (!msg && type) parts.push(type);
  if (raw && raw !== msg) parts.push(`- ${raw.split('\n')[0].slice(0, 160)}`);
  if (parts.length) return parts.join(' ');
  let fallback;
  try {
    fallback = JSON.stringify(err);
  } catch {
    fallback = null;
  }
  return fallback ? fallback.slice(0, 200) : 'unknown error';
}

// Single formatting helper so all four sections report identically.
function formatDetail(result) {
  if (!result.ok) return `→ ${result.error || `HTTP ${result.status}`}`;
  return result.reasoningOnly ? `→ ${result.response} (reasoning only)` : `→ ${result.response}`;
}

async function runTests() {
  console.log(`\n=== Testing Models via Proxy at ${BASE_URL} ===`);
  console.log(`(max_tokens: ${MAX_TOKENS} - override with TEST_MAX_TOKENS)\n`);

  const results = [];

  // Test Anthropic cascade
  console.log('--- Anthropic /v1/messages Cascade ---');
  for (const model of ANTHROPIC_MODELS) {
    const result = await testModel('/v1/messages', model, 'anthropic');
    results.push({ section: 'anthropic', ...result });
    console.log(`  ${result.ok ? '✅' : '❌'} ${model} ${formatDetail(result)}`);
    // Small delay to avoid rate limiting
    await new Promise(r => setTimeout(r, 500));
  }

  // Test TokenHarbor models (Anthropic format via translation)
  console.log('\n--- TokenHarbor /v1/messages (via translation) ---');
  for (const model of TOKENHARBOR_MODELS) {
    const result = await testModel('/v1/messages', model, 'anthropic');
    results.push({ section: 'tokenharbor-anthropic', ...result });
    console.log(`  ${result.ok ? '✅' : '❌'} ${model} ${formatDetail(result)}`);
    await new Promise(r => setTimeout(r, 500));
  }

  // Test OpenRouter cascade (OpenAI format)
  console.log('\n--- OpenRouter /v1/chat/completions Cascade ---');
  for (const model of OPENROUTER_MODELS) {
    const result = await testModel('/v1/chat/completions', model, 'openai');
    results.push({ section: 'openrouter-openai', ...result });
    console.log(`  ${result.ok ? '✅' : '❌'} ${model} ${formatDetail(result)}`);
    await new Promise(r => setTimeout(r, 500));
  }

  // Test TokenHarbor models (OpenAI format direct)
  console.log('\n--- TokenHarbor /v1/chat/completions (direct) ---');
  for (const model of TOKENHARBOR_MODELS) {
    const result = await testModel('/v1/chat/completions', model, 'openai');
    results.push({ section: 'tokenharbor-openai', ...result });
    console.log(`  ${result.ok ? '✅' : '❌'} ${model} ${formatDetail(result)}`);
    await new Promise(r => setTimeout(r, 500));
  }

  const failed = results.filter(r => !r.ok);
  const reasoningOnly = results.filter(r => r.ok && r.reasoningOnly);

  console.log('\n=== Test Complete ===');
  console.log(`  ${results.length - failed.length}/${results.length} reachable`);
  if (reasoningOnly.length) {
    console.log(`  ${reasoningOnly.length} reasoning-only (reachable, no answer text emitted):`);
    for (const r of reasoningOnly) console.log(`    - ${r.model} [${r.section}]`);
  }
  if (failed.length) {
    console.log(`  ${failed.length} failed:`);
    for (const r of failed) console.log(`    - ${r.model} [${r.section}]: ${r.error}`);
    process.exitCode = 1;
  }
}

runTests().catch(console.error);