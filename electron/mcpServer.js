const http = require('http');
const crypto = require('crypto');

const TOOL_DEFINITIONS = [
  {
    name: 'list_accounts',
    description:
      'List all isolated AI accounts configured in MuseHub (Muse, ChatGPT, DeepSeek, Gemini, Grok, Custom), including platform, proxy setting, master flag, and last detected exit IP.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          description: 'Optional platform filter: muse, chatgpt, deepseek, gemini, grok, custom',
        },
      },
    },
  },
  {
    name: 'get_all_status',
    description:
      'Inspect live operational status of Muse accounts (or all accounts): whether each workspace is offline, loading, generating/busy, idle, or failed, along with its page title, exit IP, and latest reply preview.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          description: 'Optional platform filter (default: muse)',
        },
      },
    },
  },
  {
    name: 'read_latest_reply',
    description:
      'Read the latest visible assistant message / page output text from a specific isolated account workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Target account ID (e.g. acct_muse_2)' },
      },
      required: ['accountId'],
    },
  },
  {
    name: 'switch_account',
    description: 'Focus and activate a specific isolated account workspace inside MuseHub.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Account ID returned by list_accounts' },
      },
      required: ['accountId'],
    },
  },
  {
    name: 'send_prompt',
    description:
      'Inject a prompt into a specific isolated Muse or AI web workspace. Defaults to filling the input box safely; autoSubmit only takes effect if allowed in MuseHub security settings.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Target account ID' },
        text: { type: 'string', description: 'Prompt text to inject' },
        autoSubmit: { type: 'boolean', description: 'Whether to submit after filling (requires user setting)' },
      },
      required: ['accountId', 'text'],
    },
  },
  {
    name: 'broadcast_prompt',
    description:
      'Dispatch the same prompt simultaneously to multiple isolated accounts (e.g., Muse-2 through Muse-6).',
    inputSchema: {
      type: 'object',
      properties: {
        accountIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of target account IDs',
        },
        text: { type: 'string', description: 'Prompt text to dispatch' },
        autoSubmit: { type: 'boolean', description: 'Whether to auto-submit (requires user setting)' },
      },
      required: ['accountIds', 'text'],
    },
  },
  {
    name: 'probe_all_ips',
    description:
      'Probe real exit IPs for all accounts (or a specific platform) through their isolated proxy partitions and detect any IP collisions.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', description: 'Optional platform filter (e.g. muse)' },
      },
    },
  },
  {
    name: 'get_task_ledger',
    description:
      'Read the shared cross-Muse anti-duplicate task ledger showing what every Muse is currently working on and what video topics have already been completed or pushed to drafts.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Optional status filter: 进行中, 已推草稿, 已完成, 已放弃' },
        accountId: { type: 'string', description: 'Optional account ID filter' },
      },
    },
  },
  {
    name: 'upsert_task_ledger',
    description:
      'Register a new video topic/task in the shared cross-Muse ledger (or update an existing task status). Automatically checks for duplicate/similar topics across all other Muses and returns any conflicts.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional existing task ID to update instead of creating' },
        accountId: { type: 'string', description: 'Responsible account ID (e.g. acct_muse_2)' },
        topic: { type: 'string', description: 'Video topic or task title' },
        status: { type: 'string', description: '进行中 | 已推草稿 | 已完成 | 已放弃' },
        note: { type: 'string', description: 'Optional notes (source, duration, etc.)' },
      },
    },
  },
  {
    name: 'get_video_patrol',
    description:
      'Run a deep cross-Muse video production patrol: returns each Muse video phase (generating_video, pushing_draft, pushed_draft, quota_exhausted, idle, no_chat), rendered <video> count, detected video topics in progress and completed, quota alerts, and any cross-Muse topic collisions.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'sync_awareness_to_muses',
    description:
      'Broadcast the current shared task ledger (and live status summary of all Muses) to target Muse accounts so every Muse knows what the other Muses are doing and avoids duplicate video content.',
    inputSchema: {
      type: 'object',
      properties: {
        accountIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional target account IDs (omit to broadcast to all mounted Muse accounts)',
        },
        autoSubmit: { type: 'boolean', description: 'Whether to auto-submit (requires user setting)' },
      },
    },
  },
  {
    name: 'desktop_handoff',
    description:
      'Controlled desktop AI handoff (e.g. Antigravity, DeepSeek Harness, Cursor, ChatGPT desktop, Claude desktop). Copies prompt to clipboard and brings target window to front after explicit user confirmation. Never executes shell commands.',
    inputSchema: {
      type: 'object',
      properties: {
        windowKeyword: { type: 'string', description: 'Target app/window keyword such as Antigravity, DeepSeek Harness, Cursor' },
        text: { type: 'string', description: 'Text to place on clipboard for pasting' },
      },
      required: ['windowKeyword', 'text'],
    },
  },
  {
    name: 'muse_generate_and_return',
    description:
      'Send an image or video generation prompt directly to a logged-in local Muse account via native Noise protocol, wait for Muse to finish generating, fetch the generated media inside the isolated session, and return base64 data URLs + media links back to the caller (e.g. Chrome extension).',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Optional Muse account ID (defaults to master Muse)' },
        prompt: { type: 'string', description: 'Prompt for Muse to generate image or video' },
        kind: { type: 'string', description: 'image or video (default: image)' },
        timeoutSec: { type: 'number', description: 'Max wait seconds (default: 75)' },
      },
      required: ['prompt'],
    },
  },
];

function safeTokenEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

class LocalMcpServer {
  constructor({ store, handlers }) {
    this.store = store;
    this.handlers = handlers;
    this.server = null;
    this.port = store.data.mcp.port || 17890;
  }

  start() {
    if (this.server) return Promise.resolve({ ok: true, port: this.port });
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => this._handleHttp(req, res));
      srv.on('error', (err) => {
        console.error('[mcp] server error:', err.message);
        resolve({ ok: false, error: err.message });
      });
      srv.listen(this.port, '127.0.0.1', () => {
        this.server = srv;
        console.log(`[mcp] listening on http://127.0.0.1:${this.port}/mcp`);
        resolve({ ok: true, port: this.port });
      });
    });
  }

  stop() {
    if (!this.server) return;
    try {
      this.server.close();
    } catch {}
    this.server = null;
  }

  _checkAuth(req) {
    const expected = this.store.data.mcp.token;
    const auth = req.headers['authorization'] || '';
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (!m) return false;
    return safeTokenEqual(m[1].trim(), expected);
  }

  _sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  }

  async _handleHttp(req, res) {
    if (!this._checkAuth(req)) {
      return this._sendJson(res, 401, { error: 'Unauthorized: missing or invalid Bearer token' });
    }

    if (req.method === 'GET' && req.url === '/health') {
      return this._sendJson(res, 200, {
        ok: true,
        service: 'musehub-mcp',
        accounts: this.store.data.accounts.length,
        tools: TOOL_DEFINITIONS.length,
      });
    }

    if (req.method !== 'POST' || !req.url.startsWith('/mcp')) {
      return this._sendJson(res, 404, { error: 'Not Found' });
    }

    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        return this._sendJson(res, 413, { error: 'Payload too large' });
      }
    }

    let rpc;
    try {
      rpc = JSON.parse(raw || '{}');
    } catch {
      return this._sendJson(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
    }

    const { id, method, params } = rpc;
    if (method === 'notifications/initialized') {
      res.writeHead(204);
      return res.end();
    }

    try {
      let result;
      if (method === 'initialize') {
        result = {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'musehub-local-mcp', version: '1.1.0' },
        };
      } else if (method === 'ping') {
        result = {};
      } else if (method === 'tools/list') {
        result = { tools: TOOL_DEFINITIONS };
      } else if (method === 'tools/call') {
        const toolName = params && params.name;
        const args = (params && params.arguments) || {};
        const output = await this._dispatchTool(toolName, args);
        result = {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
        };
      } else {
        return this._sendJson(res, 200, {
          jsonrpc: '2.0',
          id: id ?? null,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }

      return this._sendJson(res, 200, { jsonrpc: '2.0', id: id ?? null, result });
    } catch (err) {
      return this._sendJson(res, 200, {
        jsonrpc: '2.0',
        id: id ?? null,
        error: { code: -32000, message: err.message || String(err) },
      });
    }
  }

  async callTool(name, args = {}) {
    return this._dispatchTool(name, args || {});
  }

  async _dispatchTool(name, args) {
    if (name === 'list_accounts') {
      return this.handlers.listAccounts(args.platform);
    }
    if (name === 'get_all_status') {
      return this.handlers.getAllStatus(args.platform || 'muse');
    }
    if (name === 'read_latest_reply') {
      return this.handlers.readLatestReply(args.accountId);
    }
    if (name === 'switch_account') {
      return this.handlers.switchAccount(args.accountId);
    }
    if (name === 'send_prompt') {
      return this.handlers.sendPrompt(args.accountId, args.text, Boolean(args.autoSubmit));
    }
    if (name === 'broadcast_prompt') {
      return this.handlers.broadcastPrompt(args.accountIds || [], args.text, Boolean(args.autoSubmit));
    }
    if (name === 'probe_all_ips') {
      return this.handlers.probeAllIps(args.platform);
    }
    if (name === 'get_task_ledger') {
      return this.handlers.getTaskLedger(args);
    }
    if (name === 'upsert_task_ledger') {
      return this.handlers.upsertTaskLedger(args);
    }
    if (name === 'get_video_patrol') {
      return this.handlers.getVideoPatrol();
    }
    if (name === 'sync_awareness_to_muses') {
      return this.handlers.syncAwarenessToMuses(args.accountIds || [], Boolean(args.autoSubmit));
    }
    if (name === 'desktop_handoff') {
      return this.handlers.desktopHandoff(args.windowKeyword, args.text, true);
    }
    if (name === 'muse_generate_and_return') {
      return this.handlers.museGenerateAndReturn(args || {});
    }
    throw new Error(`Unknown tool: ${name}`);
  }
}

module.exports = { LocalMcpServer, TOOL_DEFINITIONS };
