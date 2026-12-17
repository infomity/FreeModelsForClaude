// OpenAI Responses API (Codex CLI) <-> OpenAI Chat Completions translation.
// TokenHarbor only serves /v1/chat/completions, so /v1/responses requests for its
// models are converted to chat payloads and the chat SSE stream is re-emitted as
// Responses SSE events. Zero dependencies.
import { randomBytes } from 'node:crypto';

const rid = (prefix) => `${prefix}_${randomBytes(12).toString('hex')}`;

function partsToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((p) => {
      if (!p) return '';
      if (p.type === 'input_image') return '[image omitted]';
      return p.text ?? p.refusal ?? '';
    })
    .filter(Boolean)
    .join('\n');
}

function outputToText(output) {
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) return partsToText(output);
  if (output == null) return '';
  return JSON.stringify(output);
}

// Responses request -> chat/completions request. Returns { body, dropped }.
export function responsesToChatPayload(payload, model) {
  const messages = [];
  if (typeof payload.instructions === 'string' && payload.instructions.trim()) {
    messages.push({ role: 'system', content: payload.instructions });
  }

  const input = typeof payload.input === 'string'
    ? [{ type: 'message', role: 'user', content: payload.input }]
    : (Array.isArray(payload.input) ? payload.input : []);

  for (const it of input) {
    if (!it) continue;
    const type = it.type || (it.role ? 'message' : '');
    if (type === 'message') {
      const role = it.role === 'developer' ? 'system' : (it.role || 'user');
      messages.push({ role, content: partsToText(it.content) });
    } else if (type === 'function_call') {
      const call = {
        id: it.call_id || it.id || rid('call'),
        type: 'function',
        function: {
          name: it.name,
          arguments: typeof it.arguments === 'string' ? it.arguments : JSON.stringify(it.arguments ?? {})
        }
      };
      const last = messages[messages.length - 1];
      if (last && last.role === 'assistant') {
        (last.tool_calls = last.tool_calls || []).push(call);
      } else {
        messages.push({ role: 'assistant', content: null, tool_calls: [call] });
      }
    } else if (type === 'function_call_output') {
      messages.push({ role: 'tool', tool_call_id: it.call_id, content: outputToText(it.output) });
    }
    // reasoning items and other types have no chat/completions equivalent; skipped.
  }

  let dropped = 0;
  const tools = [];
  for (const t of Array.isArray(payload.tools) ? payload.tools : []) {
    if (t && t.type === 'function' && t.name) {
      tools.push({
        type: 'function',
        function: {
          name: t.name,
          description: t.description || '',
          parameters: t.parameters || { type: 'object', properties: {} }
        }
      });
    } else {
      dropped++;
    }
  }

  const body = { model, messages, stream: true, stream_options: { include_usage: true } };
  if (tools.length) {
    body.tools = tools;
    const tc = payload.tool_choice;
    if (tc === 'auto' || tc === 'none' || tc === 'required') body.tool_choice = tc;
    else if (tc && tc.type === 'function' && tc.name) body.tool_choice = { type: 'function', function: { name: tc.name } };
    if (payload.parallel_tool_calls !== undefined) body.parallel_tool_calls = payload.parallel_tool_calls;
  }
  if (payload.max_output_tokens) body.max_tokens = payload.max_output_tokens;
  if (payload.temperature !== undefined) body.temperature = payload.temperature;
  if (payload.top_p !== undefined) body.top_p = payload.top_p;
  return { body, dropped };
}

// chat/completions SSE (upstreamRes) -> Responses SSE (stream=true) or one JSON object (stream=false).
export async function pipeChatToResponses(res, upstreamRes, { model, stream = true } = {}) {
  const respId = rid('resp');
  const createdAt = Math.floor(Date.now() / 1000);
  let seq = 0;
  const send = (type, data) => {
    if (stream) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...data })}\n\n`);
  };
  const base = (status) => ({ id: respId, object: 'response', created_at: createdAt, status, model, output: [] });

  if (stream) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  }
  send('response.created', { response: base('in_progress') });

  const output = [];
  let nextIndex = 0;
  let msg = null;
  const calls = new Map();
  let usage = null;
  let finish = null;
  let failure = null;

  const openMsg = () => {
    if (msg) return;
    msg = { id: rid('msg'), index: nextIndex++, text: '', closed: false };
    send('response.output_item.added', { output_index: msg.index, item: { id: msg.id, type: 'message', status: 'in_progress', role: 'assistant', content: [] } });
    send('response.content_part.added', { item_id: msg.id, output_index: msg.index, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
  };
  const closeMsg = () => {
    if (!msg || msg.closed) return;
    msg.closed = true;
    const part = { type: 'output_text', text: msg.text, annotations: [] };
    send('response.output_text.done', { item_id: msg.id, output_index: msg.index, content_index: 0, text: msg.text });
    send('response.content_part.done', { item_id: msg.id, output_index: msg.index, content_index: 0, part });
    const item = { id: msg.id, type: 'message', status: 'completed', role: 'assistant', content: [part] };
    send('response.output_item.done', { output_index: msg.index, item });
    output[msg.index] = item;
  };
  const openCall = (tc) => {
    const key = tc.index ?? 0;
    let c = calls.get(key);
    if (!c) {
      closeMsg();
      c = { id: rid('fc'), call_id: tc.id || rid('call'), name: tc.function?.name || '', args: '', index: nextIndex++ };
      calls.set(key, c);
      send('response.output_item.added', { output_index: c.index, item: { id: c.id, type: 'function_call', status: 'in_progress', call_id: c.call_id, name: c.name, arguments: '' } });
    }
    return c;
  };
  const closeCall = (c) => {
    send('response.function_call_arguments.done', { item_id: c.id, output_index: c.index, arguments: c.args });
    const item = { id: c.id, type: 'function_call', status: 'completed', call_id: c.call_id, name: c.name, arguments: c.args };
    send('response.output_item.done', { output_index: c.index, item });
    output[c.index] = item;
  };

  try {
    const reader = upstreamRes.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        if (j.error) { failure = j.error.message || JSON.stringify(j.error); continue; }
        if (j.usage) usage = j.usage;
        const ch = j.choices && j.choices[0];
        if (!ch) continue;
        const d = ch.delta || {};
        if (typeof d.content === 'string' && d.content) {
          openMsg();
          msg.text += d.content;
          send('response.output_text.delta', { item_id: msg.id, output_index: msg.index, content_index: 0, delta: d.content });
        }
        for (const tc of d.tool_calls || []) {
          const c = openCall(tc);
          if (tc.function?.name && !c.name) c.name = tc.function.name;
          const a = tc.function?.arguments;
          if (a) {
            c.args += a;
            send('response.function_call_arguments.delta', { item_id: c.id, output_index: c.index, delta: a });
          }
        }
        if (ch.finish_reason) finish = ch.finish_reason;
      }
    }
  } catch (e) {
    failure = e.message;
  }

  if (failure) {
    const error = { code: 'upstream_error', message: String(failure) };
    if (stream) {
      send('response.failed', { response: { ...base('failed'), error } });
      res.end();
    } else {
      res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error }));
    }
    return;
  }

  closeMsg();
  for (const c of calls.values()) closeCall(c);

  const final = {
    ...base(finish === 'length' ? 'incomplete' : 'completed'),
    output: output.filter(Boolean),
    usage: {
      input_tokens: usage?.prompt_tokens || 0,
      input_tokens_details: { cached_tokens: usage?.prompt_tokens_details?.cached_tokens || 0 },
      output_tokens: usage?.completion_tokens || 0,
      output_tokens_details: { reasoning_tokens: usage?.completion_tokens_details?.reasoning_tokens || 0 },
      total_tokens: usage?.total_tokens || ((usage?.prompt_tokens || 0) + (usage?.completion_tokens || 0))
    }
  };
  if (finish === 'length') final.incomplete_details = { reason: 'max_output_tokens' };

  if (stream) {
    send(finish === 'length' ? 'response.incomplete' : 'response.completed', { response: final });
    res.end();
  } else {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(final));
  }
}
