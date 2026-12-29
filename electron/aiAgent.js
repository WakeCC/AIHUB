// AIHUB built-in AI agent: OpenAI-compatible chat completions with tool calling
// over the same local tool set exposed by the MCP server (list_accounts, send_prompt, ...).
//
// Stateless per request: the renderer sends the visible conversation, this module runs the
// tool loop (model -> tool calls -> tool results -> model ...) and returns the final reply
// together with a trace of every tool invocation so the UI can show what was executed.

function toOpenAiTools(defs) {
  return (Array.isArray(defs) ? defs : [])
    .filter((d) => d && d.name)
    .map((d) => ({
      type: 'function',
      function: {
        name: d.name,
        description: d.description || '',
        parameters: d.inputSchema || { type: 'object', properties: {} },
      },
    }));
}

function truncate(text, limit) {
  const s = String(text ?? '');
  return s.length > limit ? `${s.slice(0, limit)}\n…(已截断，共 ${s.length} 字符)` : s;
}

function buildSystemPrompt({ autoAllowed }) {
  const now = new Date().toLocaleString('zh-CN', { hour12: false });
  return [
    '你是 AIHUB 内置 AI 管家（智能体），可以直接调用 AIHUB 提供的本地工具来查看并操作这里配置的所有 AI 账号（Muse、ChatGPT、DeepSeek、Gemini、Grok 等）。',
    '',
    '工作规则：',
    '1. 任何涉及 accountId 的操作，先调用 list_accounts 或 get_all_status 拿到准确的账号 ID 与名称，不要凭空编造 ID。',
    '2. 用户让你给某个账号发内容时：先确认目标 accountId，再调用 send_prompt；一次给多个账号发用 broadcast_prompt。',
    '3. 如果目标是"所有账号"或范围不清、或者要发送的内容为空，先向用户确认，不要擅自大批量广播。',
    '4. 工具返回 ok:false 或 error 时，如实说明失败原因并给出下一步建议，不要假装成功。',
    '5. 回答用简洁中文，说明你调用了哪些工具以及结果如何。',
    '6. 只调用确实需要的工具，不要为了展示而重复查询。',
    '',
    `当前时间：${now}`,
    autoAllowed
      ? '自动发送权限：已开启。send_prompt / broadcast_prompt / sync_awareness_to_muses 传入 autoSubmit=true 会真正点击发送。'
      : '自动发送权限：未开启。send_prompt / broadcast_prompt / sync_awareness_to_muses 只会把内容填入对应账号输入框，不会提交发送；如果用户要求"直接发出去"，请提醒他到 AI 面板右上角「⚙ 设置」勾选「允许 AI 自动点击发送」。',
  ].join('\n');
}

async function callChatCompletions({ baseUrl, apiKey, model, messages, tools, timeoutMs = 120000 }) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  const url = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  let text;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.25,
        stream: false,
        ...(tools && tools.length ? { tools, tool_choice: 'auto' } : {}),
      }),
      signal: controller.signal,
    });
    text = await res.text();
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('模型接口响应超时（120 秒）');
    throw new Error(`请求模型接口失败：${err.message || err}`);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    return Promise.reject(new Error(`模型接口返回 HTTP ${res.status}：${String(text || '').slice(0, 300)}`));
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`模型接口返回了无法解析的内容：${String(text || '').slice(0, 200)}`);
  }
  if (data && data.error) {
    throw new Error(`模型接口错误：${data.error.message || JSON.stringify(data.error).slice(0, 300)}`);
  }
  const msg = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!msg) throw new Error('模型接口未返回 choices[0].message');
  return msg;
}

async function runAiAgent({ store, toolDefs, callTool, messages }) {
  const cfg = (store && store.data && store.data.ai) || {};
  const baseUrl = String(cfg.baseUrl || '').trim();
  if (!baseUrl) return { ok: false, error: '尚未配置模型接口地址，请点面板右上角 ⚙ 设置' };
  const model = String(cfg.model || '').trim() || 'deepseek-chat';
  const apiKey = String(cfg.apiKey || '').trim();
  const maxSteps = Math.max(1, Math.min(12, Number(cfg.maxSteps) || 8));

  const autoAllowed = Boolean(
    cfg.allowAutoSubmit || (store.data.security && store.data.security.allowAutoSubmitFromMcp)
  );

  const incoming = Array.isArray(messages) ? messages : [];
  const history = incoming
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-24)
    .map((m) => ({ role: m.role, content: m.content }));
  if (!history.length || history[history.length - 1].role !== 'user') {
    return { ok: false, error: '缺少用户消息' };
  }

  const convo = [{ role: 'system', content: buildSystemPrompt({ autoAllowed }) }, ...history];
  const tools = toOpenAiTools(toolDefs);
  const steps = [];
  let reply = '';

  for (let i = 0; i < maxSteps; i++) {
    const msg = await callChatCompletions({ baseUrl, apiKey, model, messages: convo, tools });
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls.filter((t) => t && (t.function || t.name)) : [];

    if (!toolCalls.length) {
      if (typeof msg.content === 'string') reply = msg.content;
      else if (msg.content != null) reply = JSON.stringify(msg.content);
      if (!reply.trim()) reply = '（模型没有返回文字内容）';
      break;
    }

    convo.push({ role: 'assistant', content: msg.content || '', tool_calls: toolCalls });

    for (const tc of toolCalls) {
      const fn = tc.function || {};
      const name = fn.name || tc.name || '';
      let args = {};
      const rawArgs = fn.arguments != null ? fn.arguments : tc.arguments;
      if (typeof rawArgs === 'string' && rawArgs.trim()) {
        try {
          const parsed = JSON.parse(rawArgs);
          args = parsed && typeof parsed === 'object' ? parsed : { _value: parsed };
        } catch {
          args = { _raw: rawArgs };
        }
      } else if (rawArgs && typeof rawArgs === 'object') {
        args = rawArgs;
      }

      const started = Date.now();
      let result;
      let ok = true;
      try {
        result = await callTool(name, args);
      } catch (err) {
        ok = false;
        result = { ok: false, error: err && err.message ? err.message : String(err) };
      }
      if (result && result.ok === false) ok = false;

      steps.push({
        name,
        args,
        ok,
        elapsedMs: Date.now() - started,
        result,
      });

      convo.push({
        role: 'tool',
        tool_call_id: tc.id || `call_${i}_${steps.length}`,
        name,
        content: truncate(typeof result === 'string' ? result : JSON.stringify(result ?? null), 16000),
      });
    }

    if (i === maxSteps - 1) {
      reply = `已执行 ${steps.length} 次工具调用，达到单轮步数上限。可以回复「继续」让我接着处理，或在设置里调高步数上限。`;
    }
  }

  return { ok: true, reply: String(reply || ''), steps, model };
}

module.exports = { runAiAgent };
