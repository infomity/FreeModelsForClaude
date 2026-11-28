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

// Hardcoded fallbacks from router.mjs (for comparison)
const HARDCODED_ANTHROPIC = [
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'nvidia/nemotron-3.5-lightning:free',
  'dots-studio/dots-3-note-preview:free',
  'poolside/laguna-xs-2.1:free',
  'qwen/qwen3.8-27b:free',
  'nvidia/nemotron-3-super-120b-a12b:free',
  'inclusionai/ling-3.0-flash-sante:free',
  'openrouter/free'
];

const HARDCODED_OPENROUTER = [
  'baidu/ernie-5.5-flash-preview:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'nvidia/nemotron-3.5-lightning:free',
  'dots-studio/dots-3-note-preview:free',
  'poolside/laguna-xs-2.1:free',
  'qwen/qwen3.8-27b:free',
  'nvidia/nemotron-3-super-120b-a12b:free',
  'inclusionai/ling-3.0-flash-sante:free',
  'google/gemma-4-31b-it:free',
  'google/gemma-4-26b-a4b-it:free',
  'openrouter/free'
];

const PORT = process.env.PORT || 8081;
const BASE_URL = `http://localhost:${PORT}`;

async function testModel(endpoint, model, format = 'anthropic') {
  const payload = format === 'anthropic'
    ? {
        model,
        messages: [{ role: 'user', content: 'Say "OK" in one word.' }],
        max_tokens: 10,
        stream: false
      }
    : {
        model,
        messages: [{ role: 'user', content: 'Say "OK" in one word.' }],
        max_tokens: 10,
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
        let result = { model, status: res.statusCode, ok: res.statusCode === 200 };
        try {
          const parsed = JSON.parse(body);
          if (parsed.error) {
            result.error = parsed.error.message || JSON.stringify(parsed.error);
            result.ok = false;
          } else if (format === 'anthropic' && parsed.type === 'message') {
            result.response = parsed.content?.[0]?.text?.slice(0, 50) || 'OK';
          } else if (format === 'openai' && parsed.choices?.[0]?.message?.content) {
            result.response = parsed.choices[0].message.content.slice(0, 50);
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

async function runTests() {
  console.log(`\n=== Testing Models via Proxy at ${BASE_URL} ===\n`);

  // Test Anthropic cascade
  console.log('--- Anthropic /v1/messages Cascade ---');
  for (const model of ANTHROPIC_MODELS) {
    const result = await testModel('/v1/messages', model, 'anthropic');
    const status = result.ok ? '✅' : '❌';
    const detail = result.ok ? `→ ${result.response}` : `→ ${result.error || `HTTP ${result.status}`}`;
    console.log(`  ${status} ${model} ${detail}`);
    // Small delay to avoid rate limiting
    await new Promise(r => setTimeout(r, 500));
  }

  // Test TokenHarbor models (Anthropic format via translation)
  console.log('\n--- TokenHarbor /v1/messages (via translation) ---');
  for (const model of TOKENHARBOR_MODELS) {
    const result = await testModel('/v1/messages', model, 'anthropic');
    const status = result.ok ? '✅' : '❌';
    const detail = result.ok ? `→ ${result.response}` : `→ ${result.error || `HTTP ${result.status}`}`;
    console.log(`  ${status} ${model} ${detail}`);
    await new Promise(r => setTimeout(r, 500));
  }

  // Test OpenRouter cascade (OpenAI format)
  console.log('\n--- OpenRouter /v1/chat/completions Cascade ---');
  for (const model of OPENROUTER_MODELS) {
    const result = await testModel('/v1/chat/completions', model, 'openai');
    const status = result.ok ? '✅' : '❌';
    const detail = result.ok ? `→ ${result.response}` : `→ ${result.error || `HTTP ${result.status}`}`;
    console.log(`  ${status} ${model} ${detail}`);
    await new Promise(r => setTimeout(r, 500));
  }

  // Test TokenHarbor models (OpenAI format direct)
  console.log('\n--- TokenHarbor /v1/chat/completions (direct) ---');
  for (const model of TOKENHARBOR_MODELS) {
    const result = await testModel('/v1/chat/completions', model, 'openai');
    const status = result.ok ? '✅' : '❌';
    const detail = result.ok ? `→ ${result.response}` : `→ ${result.error || `HTTP ${result.status}`}`;
    console.log(`  ${status} ${model} ${detail}`);
    await new Promise(r => setTimeout(r, 500));
  }

  console.log('\n=== Test Complete ===');
}

runTests().catch(console.error);