export const DEFAULT_MCP_ENDPOINT = 'https://ipclean.cc/api/mcp';
export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_LINE_BYTES = 16_384;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB

export function validateEndpointUrl(raw = DEFAULT_MCP_ENDPOINT) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Invalid IPCLEAN_MCP_URL: expected a valid URL');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Invalid IPCLEAN_MCP_URL: embedded credentials are not allowed');
  }
  const isLocalhost =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalhost)) {
    throw new Error(
      'Invalid IPCLEAN_MCP_URL: endpoint must use https:// (or http://localhost for local development)'
    );
  }
  return parsed.toString();
}

export function buildRpcError(id, code, message) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message },
  };
}

function isValidRpcId(id) {
  return (
    id === null ||
    typeof id === 'string' ||
    Number.isSafeInteger(id)
  );
}

export function serializeRpcResponse(obj, fallbackId = null) {
  try {
    return JSON.stringify(obj);
  } catch {
    const safeId = isValidRpcId(fallbackId) ? fallbackId : null;
    return JSON.stringify(
      buildRpcError(safeId, -32603, 'Failed to serialize upstream MCP response')
    );
  }
}

async function readBoundedResponseText(response, maxBytes) {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : Buffer.from(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          const err = new Error('Response body exceeds maximum supported size');
          err.code = 'RESPONSE_TOO_LARGE';
          throw err;
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total).toString('utf8');
  }

  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    const err = new Error('Response body exceeds maximum supported size');
    err.code = 'RESPONSE_TOO_LARGE';
    throw err;
  }
  return text;
}

function isValidUpstreamRpcResponse(payload, expectedId) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  if (payload.jsonrpc !== '2.0') return false;
  const hasResult = Object.hasOwn(payload, 'result');
  const hasError = Object.hasOwn(payload, 'error');
  if (hasResult === hasError) return false;
  if (hasError) {
    if (!payload.error || typeof payload.error !== 'object' || Array.isArray(payload.error)) {
      return false;
    }
    if (!Number.isSafeInteger(payload.error.code) || typeof payload.error.message !== 'string') {
      return false;
    }
  }
  if (!Object.hasOwn(payload, 'id')) return false;
  if (payload.id === expectedId) return true;
  // Allow null id only for JSON-RPC parse/invalid-request/rate-limit errors returned before id correlation
  if (hasError && payload.id === null && (payload.error.code === -32700 || payload.error.code === -32600 || payload.error.code === -32000)) {
    return true;
  }
  return false;
}

/**
 * Forward a single JSON-RPC 2.0 line to the stateless IPclean HTTP MCP endpoint.
 * Returns a JSON-RPC response object to write to stdout, or null for notifications / blank lines.
 * Never logs request arguments or proxy credentials.
 */
export async function forwardJsonRpcLine(line, options = {}) {
  if (typeof line !== 'string') {
    return buildRpcError(null, -32600, 'Invalid Request: expected UTF-8 string line');
  }

  const maxLineBytes = options.maxLineBytes ?? MAX_LINE_BYTES;
  if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
    return buildRpcError(null, -32600, 'Request payload exceeds maximum supported size');
  }

  const trimmed = line.trim();
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return buildRpcError(null, -32700, 'Parse error: invalid JSON');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return buildRpcError(null, -32600, 'Invalid Request: expected JSON-RPC 2.0 object');
  }

  const hasId = Object.hasOwn(parsed, 'id');
  const idForError = hasId && isValidRpcId(parsed.id) ? parsed.id : null;

  if (parsed.jsonrpc !== '2.0' || typeof parsed.method !== 'string' || !parsed.method.trim()) {
    return buildRpcError(idForError, -32600, 'Invalid Request: missing jsonrpc "2.0" or method');
  }

  if (hasId && !isValidRpcId(parsed.id)) {
    return buildRpcError(null, -32600, 'Invalid Request: invalid id type');
  }

  if (Object.hasOwn(parsed, 'params')) {
    if (parsed.params === null || typeof parsed.params !== 'object') {
      return buildRpcError(idForError, -32600, 'Invalid Request: params must be an object or array');
    }
  }

  // Per JSON-RPC 2.0, a notification is strictly a request without an "id" member
  const isNotification = !hasId;

  const endpoint = validateEndpointUrl(options.endpoint ?? DEFAULT_MCP_ENDPOINT);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const controller = new AbortController();
  const externalSignal = options.signal;
  if (externalSignal?.aborted) {
    return null;
  }
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  let response;
  let text = '';

  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'ipclean-mcp-bridge/1.0.0',
      },
      body: JSON.stringify(parsed),
      signal: controller.signal,
    });

    if (isNotification) {
      await response.body?.cancel?.().catch(() => {});
      return null;
    }

    if (response.status === 202 || response.status === 204) {
      await response.body?.cancel?.().catch(() => {});
      return buildRpcError(
        parsed.id,
        -32603,
        `Upstream MCP returned HTTP ${response.status} without a JSON-RPC response`
      );
    }

    text = await readBoundedResponseText(response, maxResponseBytes);
  } catch (err) {
    if (isNotification || externalSignal?.aborted) return null;
    if (err && typeof err === 'object' && err.code === 'RESPONSE_TOO_LARGE') {
      return buildRpcError(parsed.id, -32603, 'Upstream MCP response exceeds maximum supported size');
    }
    const isAbort = timedOut || (err && typeof err === 'object' && err.name === 'AbortError');
    return buildRpcError(
      parsed.id,
      -32001,
      isAbort
        ? `Upstream MCP request timed out after ${timeoutMs}ms`
        : 'Upstream MCP endpoint unreachable or redirect rejected'
    );
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  if (!text.trim()) {
    return buildRpcError(
      parsed.id,
      response.status === 429 ? -32000 : -32603,
      response.status === 429
        ? 'Rate limit exceeded on IPclean MCP endpoint. Please retry shortly.'
        : `Upstream MCP returned empty body (HTTP ${response.status})`
    );
  }

  let rpcPayload;
  try {
    rpcPayload = JSON.parse(text);
  } catch {
    return buildRpcError(
      parsed.id,
      response.status === 429 ? -32000 : -32603,
      response.status === 429
        ? 'Rate limit exceeded on IPclean MCP endpoint. Please retry shortly.'
        : `Unexpected non-JSON response (HTTP ${response.status})`
    );
  }

  if (!isValidUpstreamRpcResponse(rpcPayload, parsed.id)) {
    return buildRpcError(parsed.id, -32603, 'Invalid or mismatched JSON-RPC response from upstream');
  }

  if (rpcPayload.id === null && parsed.id !== null) {
    return { ...rpcPayload, id: parsed.id };
  }
  return rpcPayload;
}
