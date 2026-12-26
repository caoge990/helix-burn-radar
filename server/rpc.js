/**
 * 只读 JSON-RPC 客户端：多节点故障切换 + 批量请求 + 超时保护
 */
const URLS = [
  "https://rpc2.anubispace.org",
  "https://rpc.anubispace.org",
  "https://zjgame.web3origin.com/bondrpc",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let active = 0;

async function rpcAt(url, method, params, timeoutMs = 12000) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params || [] }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const j = await res.json();
  if (j.error) throw new Error(j.error.message || "rpc error");
  return j.result;
}

async function rpc(method, params, opts = {}) {
  let lastErr;
  for (let k = 0; k < URLS.length; k++) {
    const i = (active + k) % URLS.length;
    try {
      const result = await rpcAt(URLS[i], method, params || [], opts.timeoutMs || 12000);
      active = i;
      return result;
    } catch (e) {
      lastErr = e;
      await sleep(80);
    }
  }
  throw lastErr || new Error("所有 RPC 都不可用");
}

async function rpcBatchAt(url, calls, timeoutMs = 30000) {
  const payload = calls.map((c, i) => ({
    jsonrpc: "2.0",
    id: i + 1,
    method: c.method,
    params: c.params || [],
  }));
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const j = await res.json();
  if (!Array.isArray(j)) throw new Error("批量 RPC 不支持");
  const byId = new Map(j.map((x) => [Number(x.id), x]));
  return calls.map((c, i) => {
    const item = byId.get(i + 1);
    if (!item) throw new Error("批量 RPC 缺少响应");
    if (item.error) throw new Error(item.error.message || "rpc error");
    return item.result;
  });
}

/**
 * 批量请求：失败时切换节点；整批仍失败则逐条兜底，单条失败返回 null。
 */
async function rpcBatchSoft(calls, chunk = 50, opts = {}) {
  const out = [];
  for (let i = 0; i < calls.length; i += chunk) {
    const part = calls.slice(i, i + chunk);
    let done = false;
    for (let k = 0; k < URLS.length; k++) {
      const idx = (active + k) % URLS.length;
      try {
        const results = await rpcBatchAt(URLS[idx], part, opts.timeoutMs || 30000);
        active = idx;
        out.push(...results);
        done = true;
        break;
      } catch (e) {
        await sleep(100);
      }
    }
    if (!done) {
      for (const c of part) {
        try {
          out.push(await rpc(c.method, c.params, opts));
        } catch (e) {
          out.push(null);
        }
      }
    }
    await sleep(30);
  }
  return out;
}

module.exports = { rpc, rpcBatchSoft, URLS };
