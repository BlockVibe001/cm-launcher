'use strict';

/**
 * 自测用 mock MCP server（仅实现 initialize / tools/list / tools/call）。
 * 用法：node mock-mcp-server.js
 */

const readline = require('readline');

const rl = readline.createInterface({ input: process.stdin });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

rl.on('line', (line) => {
  const text = String(line).trim();
  if (!text) return;

  let msg;
  try { msg = JSON.parse(text); } catch { return; }

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0', id: msg.id,
      result: {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock', version: '0.1.0' }
      }
    });
    return;
  }

  if (msg.method === 'tools/list') {
    send({
      jsonrpc: '2.0', id: msg.id,
      result: {
        tools: [
          {
            name: 'echo',
            description: '原样返回输入的文本',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text']
            }
          }
        ]
      }
    });
    return;
  }

  if (msg.method === 'tools/call') {
    const args = msg.params && msg.params.arguments ? msg.params.arguments : {};
    send({
      jsonrpc: '2.0', id: msg.id,
      result: { content: [{ type: 'text', text: `echo:${args.text || ''}` }] }
    });
    return;
  }

  if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unknown method ${msg.method}` } });
  }
});

// notifications/initialized 无 id，不回复
