import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MCP_ENDPOINT,
  MAX_LINE_BYTES,
  forwardJsonRpcLine,
  serializeRpcResponse,
  validateEndpointUrl,
} from '../src/bridge.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('validateEndpointUrl enforces https/localhost, rejects credentials, and never echoes raw input', () => {
  assert.equal(validateEndpointUrl(DEFAULT_MCP_ENDPOINT), 'https://ipclean.cc/api/mcp');
  assert.equal(validateEndpointUrl('http://127.0.0.1:3010/api/mcp'), 'http://127.0.0.1:3010/api/mcp');
  assert.equal(validateEndpointUrl('http://localhost:3010/api/mcp'), 'http://localhost:3010/api/mcp');
  assert.equal(validateEndpointUrl('http://[::1]:3010/api/mcp'), 'http://[::1]:3010/api/mcp');

  assert.throws(
    () => validateEndpointUrl('http://example.com/api/mcp'),
    (err) => /must use https/i.test(err.message) && !err.message.includes('example.com')
  );
  assert.throws(
    () => validateEndpointUrl('https://secretUser:secretPass@ipclean.cc/api/mcp'),
    (err) =>
      /embedded credentials are not allowed/i.test(err.message) &&
      !err.message.includes('secretUser') &&
      !err.message.includes('secretPass')
  );
  assert.throws(
    () => validateEndpointUrl('not-a-url-secret-token-123'),
    (err) => /Invalid IPCLEAN_MCP_URL/i.test(err.message) && !err.message.includes('secret-token-123')
  );
});

test('forwardJsonRpcLine enforces JSON-RPC 2.0 validation, strict notifications, correlation, redirects, size & timeouts', async () => {
  const observedOrder = [];

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    observedOrder.push(body.method);

    if (body.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'ipclean-mcp', version: '1.0.0' },
          },
        })
      );
      return;
    }
    if (body.method === 'notifications/initialized') {
      res.writeHead(202);
      res.end();
      return;
    }
    if (body.method === 'notifications/with_id') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { acknowledged: true } }));
      return;
    }
    if (body.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            tools: [
              { name: 'check_ip' },
              { name: 'check_ips' },
              { name: 'check_proxy' },
              { name: 'lookup_asn' },
            ],
          },
        })
      );
      return;
    }
    if (body.method === 'tools/call') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { content: [{ type: 'text', text: '{"ok":true}' }] },
        })
      );
      return;
    }
    if (body.method === 'rate_limited') {
      res.writeHead(429, { 'Content-Type': 'text/plain' });
      res.end('Too Many Requests');
      return;
    }
    if (body.method === 'return_202') {
      res.writeHead(202);
      res.end();
      return;
    }
    if (body.method === 'empty_200') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('');
      return;
    }
    if (body.method === 'wrong_id') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 9999, result: { ok: true } }));
      return;
    }
    if (body.method === 'invalid_envelope') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {}, error: { code: -1, message: 'both' } }));
      return;
    }
    if (body.method === 'fractional_error_code') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32000.5, message: 'float' } }));
      return;
    }
    if (body.method === 'redirect_307') {
      res.writeHead(307, { Location: 'https://example.com/api/mcp' });
      res.end();
      return;
    }
    if (body.method === 'stalled_body') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"jsonrpc":"2.0"');
      // Intentionally stall without ending; client abort cleans up socket
      req.on('close', () => res.destroy());
      return;
    }
    if (body.method === 'huge_body') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { pad: 'x'.repeat(2048) } }));
      return;
    }
    if (body.method === 'large_valid_body') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { pad: 'y'.repeat(128 * 1024) } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { ok: true } }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const endpoint = `http://127.0.0.1:${port}/api/mcp`;

  try {
    // 1. Blank line ignored
    assert.equal(await forwardJsonRpcLine('   ', { endpoint }), null);

    // 2. Oversized line rejected BEFORE trimming
    const bigLine = ' '.repeat(MAX_LINE_BYTES + 10);
    const bigRes = await forwardJsonRpcLine(bigLine, { endpoint });
    assert.equal(bigRes.error.code, -32600);

    // 3. Malformed JSON & invalid JSON-RPC envelopes
    assert.equal((await forwardJsonRpcLine('{invalid', { endpoint })).error.code, -32700);
    assert.equal((await forwardJsonRpcLine('[]', { endpoint })).error.code, -32600);
    assert.equal((await forwardJsonRpcLine('{"foo":"bar"}', { endpoint })).error.code, -32600);
    assert.equal(
      (await forwardJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: {}, method: 'ping' }), { endpoint })).error.code,
      -32600
    );
    assert.equal(
      (await forwardJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: 'bad' }), { endpoint }))
        .error.code,
      -32600
    );
    // Raw JSON unsafe integer ID must be rejected (-32600, id: null) to prevent silent precision loss
    const unsafeIdRes = await forwardJsonRpcLine(
      '{"jsonrpc":"2.0","id":9007199254740993,"method":"ping"}',
      { endpoint }
    );
    assert.equal(unsafeIdRes.id, null);
    assert.equal(unsafeIdRes.error.code, -32600);

    // Unserializable response falls back cleanly to -32603 retaining original request id
    const circular = { jsonrpc: '2.0', id: 77, result: {} };
    circular.result.self = circular;
    const safeSerialized = JSON.parse(serializeRpcResponse(circular, 77));
    assert.equal(safeSerialized.id, 77);
    assert.equal(safeSerialized.error.code, -32603);

    // 4. Full MCP lifecycle: initialize -> notifications/initialized -> tools/list -> tools/call
    const initRes = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
      { endpoint }
    );
    assert.equal(initRes.id, 1);
    assert.equal(initRes.result.serverInfo.name, 'ipclean-mcp');

    const notifRes = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      { endpoint }
    );
    assert.equal(notifRes, null);

    // Request with an id AND notifications/* method MUST receive its response
    const notifWithId = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'notifications/with_id' }),
      { endpoint }
    );
    assert.equal(notifWithId.id, 3);
    assert.equal(notifWithId.result.acknowledged, true);

    const toolsRes = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
      { endpoint }
    );
    assert.equal(toolsRes.result.tools.length, 4);

    const callRes = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'check_ip', arguments: { ip: '1.1.1.1' } } }),
      { endpoint }
    );
    assert.equal(callRes.id, 5);
    assert.equal(callRes.result.content[0].text, '{"ok":true}');

    // 5. Upstream error, 202/empty for real request, wrong id, invalid envelope, redirect, stalled body, huge body
    const rateRes = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'rate_limited' }),
      { endpoint }
    );
    assert.equal(rateRes.id, 9);
    assert.equal(rateRes.error.code, -32000);

    const req202 = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'return_202' }),
      { endpoint }
    );
    assert.equal(req202.id, 10);
    assert.equal(req202.error.code, -32603);

    const reqEmpty = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'empty_200' }),
      { endpoint }
    );
    assert.equal(reqEmpty.id, 11);
    assert.equal(reqEmpty.error.code, -32603);

    const wrongId = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'wrong_id' }),
      { endpoint }
    );
    assert.equal(wrongId.id, 12);
    assert.equal(wrongId.error.code, -32603);

    const badEnv = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'invalid_envelope' }),
      { endpoint }
    );
    assert.equal(badEnv.id, 13);
    assert.equal(badEnv.error.code, -32603);

    const fracCode = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 130, method: 'fractional_error_code' }),
      { endpoint }
    );
    assert.equal(fracCode.id, 130);
    assert.equal(fracCode.error.code, -32603);

    const redirRes = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 14, method: 'redirect_307' }),
      { endpoint }
    );
    assert.equal(redirRes.id, 14);
    assert.equal(redirRes.error.code, -32001);

    const stalledRes = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 15, method: 'stalled_body' }),
      { endpoint, timeoutMs: 120 }
    );
    assert.equal(stalledRes.id, 15);
    assert.equal(stalledRes.error.code, -32001);
    assert.match(stalledRes.error.message, /timed out/i);

    const hugeRes = await forwardJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 16, method: 'huge_body' }),
      { endpoint, maxResponseBytes: 512 }
    );
    assert.equal(hugeRes.id, 16);
    assert.equal(hugeRes.error.code, -32603);
    assert.match(hugeRes.error.message, /exceeds maximum/i);

    // 6. End-to-end stdio subprocess test verifying strict ordering, CRLF, oversized framing & clean EOF drain
    observedOrder.length = 0;
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'ipclean-mcp.mjs')], {
      env: { ...process.env, IPCLEAN_MCP_URL: endpoint },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString('utf8')));
    child.stderr.on('data', (d) => (stderr += d.toString('utf8')));
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) + '\r\n'
    );
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\r\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 101, method: 'tools/list' }) + '\n');
    child.stdin.write('x'.repeat(MAX_LINE_BYTES + 100) + '\n');
    child.stdin.end();

    const exitCode = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(exitCode, 0, `bridge exited non-zero: ${stderr}`);
    assert.equal(stderr, '');
    assert.deepEqual(observedOrder, ['initialize', 'notifications/initialized', 'tools/list']);

    const outLines = stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(outLines.length, 3);
    assert.equal(outLines[0].id, 100);
    assert.equal(outLines[1].id, 101);
    assert.equal(outLines[1].result.tools.length, 4);
    assert.equal(outLines[2].error.code, -32600);

    // 7. Subprocess test: exact MAX_LINE_BYTES with CRLF split across chunks succeeds + fractional IPCLEAN_TIMEOUT_MS warns
    const baseReq = '{"jsonrpc":"2.0","id":200,"method":"ping","params":{"p":"';
    const tailReq = '"}}';
    const padLen = MAX_LINE_BYTES - Buffer.byteLength(baseReq + tailReq, 'utf8');
    const exactLine = `${baseReq}${'a'.repeat(padLen)}${tailReq}`;
    assert.equal(Buffer.byteLength(exactLine, 'utf8'), MAX_LINE_BYTES);

    const child2 = spawn(process.execPath, [path.join(ROOT, 'bin', 'ipclean-mcp.mjs')], {
      env: { ...process.env, IPCLEAN_MCP_URL: endpoint, IPCLEAN_TIMEOUT_MS: '1500.5' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout2 = '';
    let stderr2 = '';
    child2.stdout.on('data', (d) => (stdout2 += d.toString('utf8')));
    child2.stderr.on('data', (d) => (stderr2 += d.toString('utf8')));
    // Split CR and LF across separate chunks
    child2.stdin.write(exactLine + '\r');
    child2.stdin.write('\n');
    child2.stdin.end();
    const exitCode2 = await new Promise((resolve) => child2.on('close', resolve));
    assert.equal(exitCode2, 0);
    assert.match(stderr2, /Invalid IPCLEAN_TIMEOUT_MS/);
    const out2 = JSON.parse(stdout2.trim());
    assert.equal(out2.id, 200);
    assert.equal(out2.result.ok, true);

    // 8. Subprocess test: SIGTERM terminates boundedly even when stdout is paused under backpressure
    const child3 = spawn(process.execPath, [path.join(ROOT, 'bin', 'ipclean-mcp.mjs')], {
      env: { ...process.env, IPCLEAN_MCP_URL: endpoint },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Pause stdout reader so kernel pipe buffer fills and triggers backpressure
    child3.stdout.pause();
    for (let i = 0; i < 6; i += 1) {
      child3.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 300 + i, method: 'large_valid_body' }) + '\n');
    }
    await new Promise((r) => setTimeout(r, 150));
    const tKill = Date.now();
    child3.kill('SIGTERM');
    await new Promise((resolve, reject) => {
      const guard = setTimeout(() => {
        child3.kill('SIGKILL');
        reject(new Error('Bridge hung on SIGTERM under stdout backpressure'));
      }, 3000);
      child3.once('close', () => {
        clearTimeout(guard);
        resolve();
      });
    });
    assert.ok(Date.now() - tKill < 2500, 'Bridge must exit promptly on SIGTERM');
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test('repository metadata & official MCP registry manifest constraints', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const serverJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'server.json'), 'utf8'));
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const readmeZh = fs.readFileSync(path.join(ROOT, 'README.zh-CN.md'), 'utf8');

  assert.equal(pkg.name, 'ipclean-mcp');
  assert.equal(pkg.version, serverJson.version);
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('README.zh-CN.md'));
  assert.equal(serverJson.remotes[0].url, 'https://ipclean.cc/api/mcp');
  assert.ok(
    serverJson.description.length > 0 && serverJson.description.length <= 100,
    `server.json description must be <= 100 chars (got ${serverJson.description.length})`
  );
  assert.match(readme, /https:\/\/ipclean\.cc\/api\/mcp/);
  assert.match(readme, /https:\/\/ipclean\.cc\/docs/);
  assert.match(readme, /https:\/\/ipclean\.cc\/openapi\.json/);
  assert.match(readme, /clamp\(100 \+ sum\(signed_deductions\), 0, 100\)/);
  assert.match(readmeZh, /https:\/\/ipclean\.cc\/api\/mcp/);
  assert.match(readmeZh, /https:\/\/ipclean\.cc\/docs/);
  assert.match(readmeZh, /https:\/\/ipclean\.cc\/openapi\.json/);
  assert.match(readmeZh, /clamp\(100 \+ sum\(signed_deductions\), 0, 100\)/);
  assert.match(readmeZh, /应用层不进行持久化存储/);
  assert.doesNotMatch(readmeZh, /绝不写入数据库或日志/);
  assert.doesNotMatch(readme, /\b(clash|sing-box|mihomo|vpn)\b/i);
  assert.doesNotMatch(readmeZh, /\b(clash|sing-box|mihomo|vpn)\b/i);
});
