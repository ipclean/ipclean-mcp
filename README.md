# IPclean MCP Server (`ipclean-mcp`)

[![CI](https://github.com/ipclean/ipclean-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/ipclean/ipclean-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![MCP Endpoint](https://img.shields.io/badge/MCP-Streamable%20HTTP%20%28Free%29-10b981.svg)](https://ipclean.cc/mcp)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1.0-0284c7.svg)](https://ipclean.cc/openapi.json)

> **Language**: **English** | **[简体中文 (README.zh-CN.md)](README.zh-CN.md)**

Free, zero-auth **Model Context Protocol (MCP)** server and zero-dependency stateless JSON-response `stdio`-to-HTTP bridge for [IPclean.cc](https://ipclean.cc/) — giving AI coding agents and automation workflows real-time IP purity scoring, 5-source GeoIP + RIR RDAP verification, 14 live IPv4 DNSBL checks, live HTTP(S)/SOCKS5 proxy audits, and ASN/BGP prefix lookups.

- **Hosted Streamable HTTP Endpoint**: `POST https://ipclean.cc/api/mcp` (stateless JSON-RPC 2.0, MCP `2025-03-26` & `2024-11-05`)
- **Developer & AI Docs**: [https://ipclean.cc/docs](https://ipclean.cc/docs) · OpenAPI 3.1 Spec: [https://ipclean.cc/openapi.json](https://ipclean.cc/openapi.json)
- **No API Key Required**: Free public fair-use rate limits (`30 req/min`; batch `check_ips` `6 req/min`; `check_proxy` `15 req/min`)
- **Open Scoring Algorithm**: Transparent `0–100` deduction ledger (`Cumulative Score = clamp(100 + sum(signed_deductions), 0, 100)`) with zero paid score adjustments
- **Application-Layer Privacy**: Submitted proxy credentials are used for single live in-memory handshakes and are not persisted by the application

---

## Quick Start (8 MCP Clients)

### 1. Claude Code CLI (Remote HTTP — Recommended)

```bash
claude mcp add --transport http ipclean https://ipclean.cc/api/mcp
```

### 2. Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "ipclean": {
      "url": "https://ipclean.cc/api/mcp"
    }
  }
}
```

### 3. VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "ipclean": {
      "type": "http",
      "url": "https://ipclean.cc/api/mcp"
    }
  }
}
```

### 4. Windsurf (`~/.codeium/windsurf/mcp_config.json`)

```json
{
  "mcpServers": {
    "ipclean": {
      "serverUrl": "https://ipclean.cc/api/mcp"
    }
  }
}
```

### 5. Cline (`cline_mcp_settings.json`)

```json
{
  "mcpServers": {
    "ipclean": {
      "type": "streamableHttp",
      "url": "https://ipclean.cc/api/mcp"
    }
  }
}
```

### 6. OpenAI Codex CLI (`~/.codex/config.toml`)

```toml
[mcp_servers.ipclean]
url = "https://ipclean.cc/api/mcp"
```

### 7. OpenCode (`opencode.json`)

```json
{
  "mcp": {
    "ipclean": {
      "type": "remote",
      "url": "https://ipclean.cc/api/mcp",
      "enabled": true
    }
  }
}
```

### 8. Claude Desktop & Local `stdio` MCP Client Bridge (Zero Dependencies)

For local `stdio` integrations, including Claude Desktop's local MCP configuration, run this repository's stateless JSON-response Node.js (`>= 20`) bridge directly (note: the bridge targets stateless JSON-response HTTP endpoints like `https://ipclean.cc/api/mcp` and does not consume SSE streams):

```bash
git clone https://github.com/ipclean/ipclean-mcp.git
cd ipclean-mcp
node bin/ipclean-mcp.mjs --help
```

Example `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "ipclean": {
      "command": "node",
      "args": ["/absolute/path/to/ipclean-mcp/bin/ipclean-mcp.mjs"],
      "env": {
        "IPCLEAN_MCP_URL": "https://ipclean.cc/api/mcp"
      }
    }
  }
}
```

Or run directly from GitHub via `npx`:

```bash
# Display CLI help
npx -y github:ipclean/ipclean-mcp --help

# Start the stateless stdio-to-HTTP bridge
npx -y github:ipclean/ipclean-mcp
```

---

## Direct HTTP / REST / CLI Usage

### Direct Stateless JSON-RPC Call (`curl`)

Because `https://ipclean.cc/api/mcp` is stateless, you can invoke a tool directly with `curl` (full MCP clients still run the standard `initialize` → `notifications/initialized` → `tools/call` lifecycle):

```bash
curl -s https://ipclean.cc/api/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"check_ip","arguments":{"ip":"1.1.1.1"}}}'
```

### Plain-Text CLI (`curl`)

```bash
# Inspect your current outbound IP
curl https://ipclean.cc/api/cli

# Inspect any public IPv4 or IPv6 address
curl "https://ipclean.cc/api/cli?ip=1.1.1.1"
```

### REST API & OpenAPI 3.1.0 Spec

- **OpenAPI 3.1.0 JSON**: [https://ipclean.cc/openapi.json](https://ipclean.cc/openapi.json)
- **Full Developer & AI Docs (curl / Python / Node.js / Go)**: [https://ipclean.cc/docs](https://ipclean.cc/docs)

---

## Available MCP Tools

| Tool | Required Input | Description |
| --- | --- | --- |
| `check_ip` | `ip: string` | Audits a single public IPv4/IPv6 address or hostname across 5 independent GeoIP databases, IANA-bootstrapped RIR RDAP, public BGP/RPKI routing telemetry, 14 live IPv4 DNSBL checks, aggregated `/24` subnet threat intelligence, internet exposure telemetry, FCrDNS, and 8-platform regional risk fit. |
| `check_ips` | `ips: string[]` (`1–10`) | Batch-compares up to 10 public IPs or hostnames side by side for purity score, GeoIP/RDAP alignment, network class, and blacklist status. |
| `check_proxy` | `proxy: string`, `protocol?: "auto" \| "http" \| "https" \| "socks5"` | Performs a live in-memory HTTP, HTTPS, or SOCKS5 proxy handshake to verify reachability, latency, real exit IP behind gateways, and full exit-IP purity report. |
| `lookup_asn` | `asn: string` | Inspects an Autonomous System Number (`AS13335` or `13335`) for holder metadata, RIR registry, BGP announcement status, and live announced IPv4/IPv6 prefixes. |

---

## Open 0–100 Purity Scoring Ledger

Every IP starts at **100** (requiring at least 1 reachable GeoIP source and at least 2 independent signals; otherwise IPclean reports `N/A` instead of a misleading `100`):

`Cumulative Score = clamp(100 + sum(signed_deductions), 0, 100)`

| Risk Signal | Deduction | Telemetry Category |
| --- | --- | --- |
| Datacenter / Cloud Hosting Range | `-32` | Multi-source GeoIP + ASN + PTR cross-check |
| Hosted Static ISP Architecture | `-14` | ASN + hosting classification cross-check |
| Anonymous Relay / Exit Node Match | `-35` | Relay & exit-node telemetry |
| Proxy / Relay Flag (Single / Multi-Source) | `-14 / -20` | Multi-source GeoIP flags |
| Cross-Region GeoIP Country Conflict (Broadcast Drift) | `-22` | 5 independent GeoIP databases |
| RIR Registered Country Differs from Consensus GeoIP (Leased Range) | `-10` | Authoritative RIR RDAP (ARIN / RIPE / APNIC / LACNIC / AFRINIC) |
| Real-Time IPv4 DNSBL Listing | `-12` / list (cap `-35`) | 14 live IPv4 DNSBL checks |
| Open Threat Feed or Recent Abuse Flag | `-15 / -25` | Aggregated open threat intelligence |
| `/24` Subnet Neighbor Contamination (`>= 6` flagged, IPv4) | `-6 / -12` | IPv4 `/24` subnet reputation aggregation |
| Datacenter Keywords in Reverse PTR | `-5` | Reverse DNS (FCrDNS) |

Full rubric & methodology: **[https://ipclean.cc/methodology](https://ipclean.cc/methodology)**

---

## Related Web Tools & AI Discovery Docs

- **Developer & AI Docs Hub**: [https://ipclean.cc/docs](https://ipclean.cc/docs)
- **OpenAPI 3.1.0 Specification**: [https://ipclean.cc/openapi.json](https://ipclean.cc/openapi.json)
- **IP Purity Dashboard**: [https://ipclean.cc/](https://ipclean.cc/)
- **Live HTTP(S) & SOCKS5 Proxy Audit**: [https://ipclean.cc/proxy-check](https://ipclean.cc/proxy-check)
- **Multi-Region Proxy Speed Test (Tokyo + Los Angeles, 3-round Mbps & TTFB)**: [https://ipclean.cc/proxy-speed](https://ipclean.cc/proxy-speed)
- **AI & Cross-Border Platform IP Eligibility**: [https://ipclean.cc/ai](https://ipclean.cc/ai)
- **ASN & BGP Prefix Lookup (incl. Top 30 Global ASN Profiles)**: [https://ipclean.cc/asn](https://ipclean.cc/asn)
- **Email Deliverability, Mail RBL & FCrDNS Audit**: [https://ipclean.cc/spam-test](https://ipclean.cc/spam-test)
- **Browser Environment Consistency & HTTP Headers**: [https://ipclean.cc/fingerprint](https://ipclean.cc/fingerprint) · [https://ipclean.cc/headers](https://ipclean.cc/headers)
- **Machine-Readable LLM Docs**: [https://ipclean.cc/llms.txt](https://ipclean.cc/llms.txt) · [https://ipclean.cc/llms-full.txt](https://ipclean.cc/llms-full.txt)

---

## Development & Testing

```bash
npm test
```

Environment variables supported by `bin/ipclean-mcp.mjs`:

- `IPCLEAN_MCP_URL`: Override remote endpoint (must use `https://`, or `http://localhost`, `http://127.0.0.1`, `http://[::1]` for local development; embedded URL credentials are rejected).
- `IPCLEAN_TIMEOUT_MS`: Upstream request timeout in milliseconds (integer `1000`–`120000`, default `30000`).
- Numeric JSON-RPC `id` values must be JavaScript safe integers (`-(2^53 - 1)` to `2^53 - 1`); use string IDs for arbitrary-precision identifiers.

## License

[MIT](LICENSE)
