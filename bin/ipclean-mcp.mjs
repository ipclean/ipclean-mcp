#!/usr/bin/env node
import {
  DEFAULT_MCP_ENDPOINT,
  DEFAULT_TIMEOUT_MS,
  MAX_LINE_BYTES,
  buildRpcError,
  forwardJsonRpcLine,
  serializeRpcResponse,
  validateEndpointUrl,
} from '../src/bridge.mjs';

const VERSION = '1.0.0';
// Allow 1 provisional trailing CR byte before stripping CRLF so MAX_LINE_BYTES is identical for LF and CRLF
const MAX_RAW_LINE_BYTES = MAX_LINE_BYTES + 1;

function printHelp() {
  process.stderr.write(
    [
      `ipclean-mcp v${VERSION} — Stateless JSON-RPC stdio-to-HTTP bridge for https://ipclean.cc/api/mcp`,
      '',
      'Usage:',
      '  node bin/ipclean-mcp.mjs',
      '',
      'Environment Variables:',
      `  IPCLEAN_MCP_URL        Override MCP endpoint (default: ${DEFAULT_MCP_ENDPOINT})`,
      `  IPCLEAN_TIMEOUT_MS     Request timeout in milliseconds, integer 1000-120000 (default: ${DEFAULT_TIMEOUT_MS})`,
      '',
      'Available Remote Tools:',
      '  - check_ip     Audit a single public IPv4/IPv6 or hostname',
      '  - check_ips    Batch compare 1 to 10 public IPs side by side',
      '  - check_proxy  Live in-memory HTTP(S)/SOCKS5 proxy handshake & exit IP audit',
      '  - lookup_asn   Inspect ASN holder, RIR registry & announced BGP prefixes',
      '',
      'Docs: https://ipclean.cc/docs | MCP: https://ipclean.cc/mcp | OpenAPI: https://ipclean.cc/openapi.json',
      '',
    ].join('\n')
  );
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  printHelp();
  process.exit(0);
}
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}

let endpoint;
try {
  endpoint = validateEndpointUrl(process.env.IPCLEAN_MCP_URL || DEFAULT_MCP_ENDPOINT);
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : 'Invalid IPCLEAN_MCP_URL'}\n`);
  process.exit(1);
}

let timeoutMs = DEFAULT_TIMEOUT_MS;
if (process.env.IPCLEAN_TIMEOUT_MS !== undefined && process.env.IPCLEAN_TIMEOUT_MS !== '') {
  const parsedTimeout = Number(process.env.IPCLEAN_TIMEOUT_MS);
  if (!Number.isInteger(parsedTimeout) || parsedTimeout < 1000 || parsedTimeout > 120_000) {
    process.stderr.write(
      `Invalid IPCLEAN_TIMEOUT_MS: expected integer 1000-120000; falling back to ${DEFAULT_TIMEOUT_MS}ms\n`
    );
  } else {
    timeoutMs = parsedTimeout;
  }
}

const shutdownController = new AbortController();
let stdoutClosed = false;

process.stdout.on('error', (err) => {
  stdoutClosed = true;
  if (!err || err.code !== 'EPIPE') {
    process.exitCode = 1;
  }
  shutdownController.abort();
  process.stdin.pause();
  process.stdin.destroy();
});

process.stdout.on('close', () => {
  stdoutClosed = true;
  shutdownController.abort();
  process.stdin.pause();
  process.stdin.destroy();
});

let shutdownArmed = false;
function handleSignal(signal) {
  shutdownController.abort();
  process.stdin.pause();
  process.stdin.destroy();
  if (!shutdownArmed) {
    shutdownArmed = true;
    // Bounded exit deadline if a stalled stdout write keeps the event loop alive;
    // .unref() ensures immediate natural exit when no write is blocked.
    const exitCode = signal === 'SIGTERM' ? 143 : 130;
    const deadline = setTimeout(() => {
      process.exit(exitCode);
    }, 250);
    deadline.unref();
  }
}

process.on('SIGINT', () => handleSignal('SIGINT'));
process.on('SIGTERM', () => handleSignal('SIGTERM'));

function writeJsonLine(obj, fallbackId = null) {
  if (stdoutClosed || process.stdout.destroyed || shutdownController.signal.aborted) {
    return Promise.resolve();
  }
  const payload = `${serializeRpcResponse(obj, fallbackId)}\n`;
  if (process.stdout.write(payload)) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const cleanup = () => {
      process.stdout.off('drain', onDone);
      process.stdout.off('error', onDone);
      process.stdout.off('close', onDone);
      shutdownController.signal.removeEventListener('abort', onDone);
    };
    const onDone = () => {
      cleanup();
      resolve();
    };
    process.stdout.once('drain', onDone);
    process.stdout.once('error', onDone);
    process.stdout.once('close', onDone);
    shutdownController.signal.addEventListener('abort', onDone, { once: true });
  });
}

function stripTrailingCr(buf) {
  return buf.length > 0 && buf[buf.length - 1] === 0x0d ? buf.subarray(0, buf.length - 1) : buf;
}

// Bounded, backpressure-aware framing over stdin:
// - Prevents unbounded memory growth before newline arrives
// - Enforces identical MAX_LINE_BYTES for both LF and CRLF (including split CRLF across chunks)
// - Preserves strict request ordering (initialize -> notifications/initialized -> tools/list)
let buffer = Buffer.alloc(0);
let discardingOversizedLine = false;
let stdinEnded = false;
let draining = false;
const queuedFrames = [];

async function drainQueue() {
  if (draining) return;
  draining = true;
  try {
    while (queuedFrames.length > 0 && !stdoutClosed && !shutdownController.signal.aborted) {
      const frame = queuedFrames.shift();
      let response;
      if (frame.oversized) {
        response = buildRpcError(null, -32600, 'Request payload exceeds maximum supported size');
      } else {
        try {
          response = await forwardJsonRpcLine(frame.line, {
            endpoint,
            timeoutMs,
            signal: shutdownController.signal,
          });
        } catch {
          response = buildRpcError(null, -32603, 'Internal bridge error');
        }
      }
      if (response !== null && !shutdownController.signal.aborted) {
        await writeJsonLine(response, response?.id ?? null);
      }
    }
  } finally {
    draining = false;
    if (!stdinEnded && !stdoutClosed && !shutdownController.signal.aborted && queuedFrames.length === 0) {
      process.stdin.resume();
    }
  }
}

function triggerDrain() {
  drainQueue().catch(() => {
    process.exitCode = 1;
    shutdownController.abort();
    process.stdin.destroy();
  });
}

process.stdin.on('data', (chunk) => {
  const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  let offset = 0;

  while (offset < bytes.length) {
    const nlIndex = bytes.indexOf(0x0a, offset); // '\n'
    if (nlIndex === -1) {
      if (!discardingOversizedLine) {
        const slice = bytes.subarray(offset);
        if (buffer.length + slice.length > MAX_RAW_LINE_BYTES) {
          buffer = Buffer.alloc(0);
          discardingOversizedLine = true;
        } else {
          buffer = Buffer.concat([buffer, slice]);
        }
      }
      break;
    }

    const segment = bytes.subarray(offset, nlIndex);
    offset = nlIndex + 1;

    if (discardingOversizedLine) {
      queuedFrames.push({ oversized: true });
      discardingOversizedLine = false;
      continue;
    }

    if (buffer.length + segment.length > MAX_RAW_LINE_BYTES) {
      buffer = Buffer.alloc(0);
      queuedFrames.push({ oversized: true });
      continue;
    }

    const fullLineBuf = buffer.length > 0 ? Buffer.concat([buffer, segment]) : segment;
    buffer = Buffer.alloc(0);
    const cleanBuf = stripTrailingCr(fullLineBuf);
    if (cleanBuf.length > MAX_LINE_BYTES) {
      queuedFrames.push({ oversized: true });
    } else {
      queuedFrames.push({ oversized: false, line: cleanBuf.toString('utf8') });
    }
  }

  if (queuedFrames.length > 0) {
    process.stdin.pause();
    triggerDrain();
  }
});

process.stdin.on('end', () => {
  stdinEnded = true;
  if (discardingOversizedLine) {
    queuedFrames.push({ oversized: true });
    discardingOversizedLine = false;
  } else if (buffer.length > 0) {
    const cleanBuf = stripTrailingCr(buffer);
    buffer = Buffer.alloc(0);
    if (cleanBuf.length > MAX_LINE_BYTES) {
      queuedFrames.push({ oversized: true });
    } else {
      queuedFrames.push({ oversized: false, line: cleanBuf.toString('utf8') });
    }
  }
  if (queuedFrames.length > 0) {
    triggerDrain();
  }
});
