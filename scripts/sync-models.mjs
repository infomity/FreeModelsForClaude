#!/usr/bin/env node
// Syncs the router's free-model cascade with OpenRouter's live model list.
// Usage: node scripts/sync-models.mjs [--dry] [--restart] [--max=8] [--min-context=128000] [--no-test]
//
// Writes cascade.json (read by router.mjs at startup; router falls back to its
// hardcoded lists if the file is missing or invalid). Never writes an empty list.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../lib/env.mjs';

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), '..');
const OUT = join(ROOT, 'cascade.json');
loadEnv(join(ROOT, '.env'));

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d) => {
  const a = args.find((x) => x.startsWith(`--${n}=`));
  return a ? Number(a.split('=')[1]) : d;
};

const DRY = flag('dry');
const RESTART = flag('restart');
const NO_TEST = flag('no-test');
const MAX = opt('max', 8);
const MIN_CONTEXT = opt('min-context', 128000);
const EXPIRY_BUFFER_MS = 3 * 24 * 3600 * 1000;
const PINNED = (process.env.SYNC_PINNED || 'nvidia/nemotron-3-ultra-550b-a55b:free')
  .split(',').map((s) => s.trim()).filter(Boolean);
// Models never admitted to the cascade (e.g. flaky upstreams). Override/extend via SYNC_EXCLUDE in .env.
const EXCLUDED = new Set([
  'google/gemma-4-26b-a4b-it:free', // excluded 2026-11-28: persistent upstream 429 (shared_pool)
  ...(process.env.SYNC_EXCLUDE || '').split(',').map((s) => s.trim()).filter(Boolean),
]);
const SAFETY_NET = 'openrouter/free';
const KEY = process.env.OPENROUTER_API_KEY || '';

const log = (...a) => console.log(`[sync]`, ...a);

const isFree = (m) =>
  m.id.endsWith(':free') ||
  (Number(m.pricing?.prompt) === 0 && Number(m.pricing?.completion) === 0);

function eligible(m) {
  if (m.id === SAFETY_NET || EXCLUDED.has(m.id) || !isFree(m)) return false;
  const arch = m.architecture || {};
  if (!(arch.output_modalities || []).includes('text')) return false;
  if (!(arch.input_modalities || []).includes('text')) return false;
  if (!(m.supported_parameters || []).includes('tools')) return false;
  if ((m.context_length || 0) < MIN_CONTEXT) return false;
  // Skip tiny models (e.g. "-1.7b:") - too weak for agentic coding. Uses the first "<n>b" token in the id.
  const sz = m.id.match(/(?:^|[-/])(\d+(?:\.\d+)?)b(?=[-:]|$)/i);
  if (sz && Number(sz[1]) < 7) return false;
  if (m.expiration_date) {
    const t = Date.parse(m.expiration_date);
    if (Number.isFinite(t) && t - Date.now() < EXPIRY_BUFFER_MS) return false;
  }
  return true;
}

// Returns 'ok' | 'limited' (exists but rate-limited) | 'fail'
async function liveTest(id) {
  if (NO_TEST) return 'ok';
  if (!KEY) return 'ok'; // cannot test without a key; rely on listing
  try {
    const res = await fetch('https://openrouter.ai/api/v1/messages', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${KEY}`,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
        'X-Title': 'Free Proxy Model Sync',
      },
      body: JSON.stringify({ model: id, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with: ok' }] }),
      signal: AbortSignal.timeout(30000),
    });
    if (res.status === 429) return 'limited';
    if (!res.ok) return 'fail';
    const data = await res.json().catch(() => null);
    return data && data.type === 'message' && Array.isArray(data.content) ? 'ok' : 'fail';
  } catch {
    return 'fail';
  }
}

async function main() {
  const res = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`models API returned ${res.status}`);
  const { data } = await res.json();
  if (!Array.isArray(data) || !data.length) throw new Error('models API returned no data');

  const byId = new Map(data.map((m) => [m.id, m]));
  const pool = data.filter(eligible);
  log(`${data.length} models listed, ${pool.length} eligible (free, text, tools, ctx>=${MIN_CONTEXT}).`);

  // Order: pinned (if still eligible) first, then by context desc, then newest.
  const pinned = PINNED.map((id) => byId.get(id)).filter((m) => m && eligible(m));
  const rest = pool
    .filter((m) => !pinned.includes(m))
    .sort((a, b) => (b.context_length || 0) - (a.context_length || 0) || (b.created || 0) - (a.created || 0));
  const ordered = [...pinned, ...rest];

  const okList = [];
  const limitedList = [];
  for (const m of ordered) {
    if (okList.length >= MAX) break;
    const r = await liveTest(m.id);
    log(`${r.padEnd(8)} ${m.id} (ctx ${m.context_length})`);
    if (r === 'ok') okList.push(m);
    else if (r === 'limited') limitedList.push(m);
  }
  // Responding models first; rate-limited ones (exist, but 429 right now) fill remaining slots.
  const picked = [...okList, ...limitedList].slice(0, MAX);

  if (!picked.length) {
    console.error('[sync] ERROR: no model passed filters/tests. Keeping existing cascade.json untouched.');
    process.exit(1);
  }

  const ids = [...picked.map((m) => m.id), SAFETY_NET];
  const out = {
    generated: new Date().toISOString(),
    anthropic: ids,
    openrouter: ids,
    catalog: picked.map((m) => ({
      id: m.id,
      name: `OpenRouter: ${m.name || m.id} (${Math.round((m.context_length || 0) / 1000)}k Context)`,
    })),
  };

  let previous = null;
  try { previous = JSON.parse(readFileSync(OUT, 'utf8')); } catch { /* none */ }
  const changed = JSON.stringify(previous?.anthropic) !== JSON.stringify(out.anthropic);

  log(`Cascade (${ids.length}): ${ids.join(' -> ')}`);
  log(changed ? 'List CHANGED.' : 'List unchanged.');
  if (DRY) return log('--dry: not writing cascade.json.');

  const tmp = `${OUT}.tmp`;
  writeFileSync(tmp, JSON.stringify(out, null, 2));
  renameSync(tmp, OUT);
  log(`Wrote ${OUT}`);

  if (changed && RESTART) {
    log('Restarting proxy...');
    spawnSync(process.execPath, [join(ROOT, 'scripts', 'proxy.mjs'), 'restart'], { stdio: 'inherit' });
  }
}

main().catch((e) => {
  console.error(`[sync] FAILED: ${e.message}. Existing cascade.json (if any) left untouched.`);
  process.exit(1);
});
