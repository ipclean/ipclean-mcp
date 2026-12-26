# IPclean MCP Server（`ipclean-mcp`）

[![CI](https://github.com/ipclean/ipclean-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/ipclean/ipclean-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![MCP Endpoint](https://img.shields.io/badge/MCP-Streamable%20HTTP%20%28Free%29-10b981.svg)](https://ipclean.cc/mcp)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1.0-0284c7.svg)](https://ipclean.cc/openapi.json)

> **语言 / Language**: **[English (README.md)](README.md)** | **简体中文**

面向 AI 编程助手与自动化 Agent 的免费免密钥 **[IPclean.cc](https://ipclean.cc/) Model Context Protocol（MCP）服务端** 与零依赖无状态 `stdio`-to-HTTP 桥接器——让 Claude Code、Cursor、VS Code、Windsurf、Cline、Claude Desktop、Codex 与 OpenCode 实时获取 0–100 透明 IP 纯净度评分、5 源 GeoIP + 官方 RIR RDAP 归属校验、14 项实时 IPv4 DNSBL 黑名单、HTTP(S)/SOCKS5 代理在线验货与 ASN/BGP 活跃前缀信息。

- **托管 Streamable HTTP 端点**：`POST https://ipclean.cc/api/mcp`（无状态 JSON-RPC 2.0，兼容 MCP `2025-03-26` 与 `2024-11-05`）
- **开发者与 AI 文档中心**：[https://ipclean.cc/docs](https://ipclean.cc/docs) · OpenAPI 3.1 规范：[https://ipclean.cc/openapi.json](https://ipclean.cc/openapi.json)
- **完全免费免 API Key**：公平限流（总计 `30 次/分钟`；批量 `check_ips` `6 次/分钟`；`check_proxy` `15 次/分钟`）
- **全透明扣分算法**：`Cumulative Score = clamp(100 + sum(signed_deductions), 0, 100)`，绝不接受任何供应商付费调分
- **应用层隐私保障**：提交的代理凭证仅在应用内存中用于单次实时握手，应用层不进行持久化存储

---

## 快速接入（8 大主流 MCP 客户端）

### 1. Claude Code CLI（推荐 · 远程 Streamable HTTP）

```bash
claude mcp add --transport http ipclean https://ipclean.cc/api/mcp
```

### 2. Cursor（`.cursor/mcp.json`）

```json
{
  "mcpServers": {
    "ipclean": {
      "url": "https://ipclean.cc/api/mcp"
    }
  }
}
```

### 3. VS Code（`.vscode/mcp.json`）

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

### 4. Windsurf（`~/.codeium/windsurf/mcp_config.json`）

```json
{
  "mcpServers": {
    "ipclean": {
      "serverUrl": "https://ipclean.cc/api/mcp"
    }
  }
}
```

### 5. Cline（`cline_mcp_settings.json`）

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

### 6. OpenAI Codex CLI（`~/.codex/config.toml`）

```toml
[mcp_servers.ipclean]
url = "https://ipclean.cc/api/mcp"
```

### 7. OpenCode（`opencode.json`）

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

### 8. Claude Desktop 与本地 `stdio` 客户端（零依赖桥接器）

对于本地 `stdio` 接入方式（包括 Claude Desktop 的本地 MCP 配置），可运行本仓库提供的零依赖 Node.js（`>= 20`）桥接程序（注意：该桥接器仅适用于返回 JSON 响应的无状态 HTTP MCP 端点，不支持 SSE 流式响应）：

```bash
git clone https://github.com/ipclean/ipclean-mcp.git
cd ipclean-mcp
node bin/ipclean-mcp.mjs --help
```

在 `claude_desktop_config.json` 中配置：

```json
{
  "mcpServers": {
    "ipclean": {
      "command": "node",
      "args": ["/绝对路径/ipclean-mcp/bin/ipclean-mcp.mjs"],
      "env": {
        "IPCLEAN_MCP_URL": "https://ipclean.cc/api/mcp"
      }
    }
  }
}
```

也可直接通过 `npx` 从 GitHub 运行：

```bash
# 查看命令行帮助
npx -y github:ipclean/ipclean-mcp --help

# 启动本地 stdio-to-HTTP 桥接器
npx -y github:ipclean/ipclean-mcp
```

---

## 内置 4 项 MCP 工具

| 工具名 | 必填参数 | 功能说明 |
| --- | --- | --- |
| `check_ip` | `ip: string` | 单 IP 完整体检：5 源 GeoIP、IANA 引导 RIR RDAP、BGP/RPKI、14 项实时 IPv4 DNSBL、`/24` 邻段威胁、FCrDNS 与 8 大平台地区适配评估。 |
| `check_ips` | `ips: string[]`（`1–10`） | 并发横向对比最多 10 个公网 IP/域名的纯净度分、归属对齐、网络分类与黑名单状态。 |
| `check_proxy` | `proxy: string`，`protocol?: "auto" \| "http" \| "https" \| "socks5"` | 仅内存实时握手验证 HTTP / HTTPS / SOCKS5 代理连通性、延迟、真实出口 IP 与完整纯净度报告。 |
| `lookup_asn` | `asn: string` | 查询任意 ASN（如 `AS13335` 或 `13335`）的持有机构、RIR 注册局、BGP 广播状态与活跃 IPv4/IPv6 前缀样本。 |

---

## 终端 CLI 与开放 REST API

```bash
# 查看当前出口 IP 纯净度
curl https://ipclean.cc/api/cli

# 查询任意指定公网 IP
curl "https://ipclean.cc/api/cli?ip=1.1.1.1"
```

- **OpenAPI 3.1.0 规范**：[https://ipclean.cc/openapi.json](https://ipclean.cc/openapi.json)
- **完整开发者与 AI 文档中心（curl / Python / Node.js / Go）**：[https://ipclean.cc/docs](https://ipclean.cc/docs)
- **公开评分算法说明**：[https://ipclean.cc/methodology](https://ipclean.cc/methodology)
- **Top 30 全球公网 ASN 档案**：[https://ipclean.cc/asn](https://ipclean.cc/asn)
- **大模型机器可读索引**：[https://ipclean.cc/llms.txt](https://ipclean.cc/llms.txt) · [https://ipclean.cc/llms-full.txt](https://ipclean.cc/llms-full.txt)

---

## 开发与测试

```bash
npm test
```

## 开源协议

[MIT](LICENSE)
