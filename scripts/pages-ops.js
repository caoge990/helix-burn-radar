#!/usr/bin/env node
/**
 * 看板线上运维辅助：
 *   node scripts/pages-ops.js dispatch              触发 GitHub Actions workflow_dispatch（需要 GH_TOKEN）
 *   node scripts/pages-ops.js check YYYY-MM-DD      检查 GitHub Pages 线上 overview.json 的 latestDate 是否等于目标日期
 */
const REPO = "caoge990/helix-burn-radar";
const WF = "pages.yml";
const BASE = "https://caoge990.github.io/helix-burn-radar";
const cmd = process.argv[2];

(async () => {
  if (cmd === "dispatch") {
    const token = (process.env.GH_TOKEN || "").trim();
    if (!token) {
      console.error("GH_TOKEN 未设置");
      process.exit(2);
    }
    const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WF}/dispatches`, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        accept: "application/vnd.github+json",
        "user-agent": "helix-burn-radar-daily-sync",
        "content-type": "application/json",
      },
      body: JSON.stringify({ ref: "main" }),
    });
    if (r.status !== 204) {
      console.error("dispatch failed", r.status, (await r.text()).slice(0, 300));
      process.exit(1);
    }
    console.log("workflow_dispatch accepted", new Date().toISOString());
    return;
  }

  if (cmd === "check") {
    const want = process.argv[3];
    if (!want) {
      console.error("用法: node scripts/pages-ops.js check YYYY-MM-DD");
      process.exit(2);
    }
    const r = await fetch(`${BASE}/data/overview.json?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) {
      console.error("overview fetch failed", r.status);
      process.exit(1);
    }
    const j = await r.json();
    console.log(`online latestDate=${j.latestDate} dates=${j.dates ? j.dates.length : "?"} generatedAt=${j.generatedAt}`);
    if (j.latestDate === want) {
      process.exit(0);
    }
    process.exit(1);
  }

  console.error("用法: node scripts/pages-ops.js dispatch | check YYYY-MM-DD");
  process.exit(2);
})().catch((e) => {
  console.error("ERR", e.message);
  process.exit(1);
});
