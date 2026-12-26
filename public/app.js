(() => {
  "use strict";

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));

  const STATIC_MODE = window.HELIX_STATIC === true;
  const DATA_ROOT = new URL("data/", document.baseURI).href;
  function dataUrl(path) { return DATA_ROOT + path; }

  const state = {
    overview: null,
    dates: [],
    date: null,
    day: null,
    sortKey: "seats",
    expanded: new Set(),
    walletDb: { type: "wallets", q: "", filter: "all", sort: "burns", page: 1, pageSize: 50, total: 0 },
    directory: null,
    directoryPromise: null,
    addresses: null,
    addressesPromise: null,
  };

  const fmtInt = (n) => (n === null || n === undefined || Number.isNaN(Number(n))) ? "—" : Math.round(Number(n)).toLocaleString("en-US");
  const fmtDai = (n) => (n === null || n === undefined || Number.isNaN(Number(n))) ? "—" : Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtPct = (x) => (x === null || x === undefined || Number.isNaN(Number(x))) ? "—" : (Number(x) * 100).toFixed(1) + "%";
  const shortAddr = (a) => a ? a.slice(0, 6) + "…" + a.slice(-4) : "";
  const esc = (s) => String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function getJSON(url, opts) {
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) throw new Error((data && data.error) || ("HTTP " + res.status));
    return data;
  }

  function toast(msg, type) {
    const el = document.createElement("div");
    el.className = "toast" + (type ? " " + type : "");
    el.textContent = msg;
    $("#toasts").appendChild(el);
    setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 300); }, 3400);
  }

  /* ---------------- boot / load ---------------- */

  async function boot() {
    try {
      state.overview = await getJSON(STATIC_MODE ? dataUrl("overview.json") : "/api/overview");
    } catch (e) {
      $("#loading").textContent = "读取总览失败：" + e.message;
      return;
    }
    if (STATIC_MODE) {
      const syncBtn = $("#btn-sync");
      if (syncBtn) syncBtn.style.display = "none";
    }
    state.dates = state.overview.dates || [];
    $("#status-days").textContent = state.dates.length;
    $("#side-generated").textContent = "数据更新 " + new Date(state.overview.generatedAt).toLocaleString("zh-CN", { hour12: false });
    if (!state.dates.length) {
      $("#loading").textContent = "还没有采集到任何一天的数据。请在项目目录运行：node scripts/collect.js --days=14";
      return;
    }
    const sel = $("#date-select");
    sel.innerHTML = state.dates.slice().reverse().map((d) => `<option value="${d}">${d}</option>`).join("");
    state.date = state.overview.latestDate || state.dates[state.dates.length - 1];
    sel.value = state.date;

    bind();
    renderWhales();
    renderTrends();
    await loadDay(true);
    renderForecast();
    populateWalletDbControls();
    loadWalletDb();
    updateCountdown();
    setInterval(updateCountdown, 1000);
  }

  async function loadDay(showContent) {
    try {
      state.day = await getJSON(STATIC_MODE ? dataUrl("days/" + state.date + ".json") : "/api/day/" + encodeURIComponent(state.date));
    } catch (e) {
      $("#loading").classList.remove("hidden");
      $("#loading").textContent = "读取 " + state.date + " 数据失败：" + e.message;
      return;
    }
    state.expanded.clear();
    renderDay();
    if (showContent) {
      $("#loading").classList.add("hidden");
      $("#content").classList.remove("hidden");
    }
  }

  /* ---------------- render day ---------------- */

  function renderDay() {
    const day = state.day;
    if (!day) return;
    const t = day.totals;
    const sorted = [...day.teams].sort((a, b) => b.seats - a.seats || b.totalCost - a.totalCost);
    const top3 = sorted.slice(0, 3).reduce((s, x) => s + x.seats, 0);
    const cards = [
      { label: "本场中签席位", value: `${fmtInt(t.seats)} <span class="unit">席</span>`, sub: `${fmtInt(t.teams)} 支车队 · ${fmtInt(t.burnTxs)} 笔燃烧交易 · 唯一钱包 ${fmtInt(t.uniqueWallets ?? t.seats)}` },
      { label: "成交总耗（成功交易）", value: `${fmtDai(t.totalCostDai)} <span class="unit">DAI</span>`, sub: `单席均耗 ${fmtDai(t.avgCostPerSeatDai)} DAI · 总 gas ${fmtInt(t.totalGas)}` },
      { label: "出价分布（gwei，席位加权）", value: fmtInt(t.weighted.median), sub: `最低 ${fmtInt(t.weighted.min)} · P25 ${fmtInt(t.weighted.p25)} · P75 ${fmtInt(t.weighted.p75)} · 最高 ${fmtInt(t.weighted.max)}` },
      { label: "失败 / 重试燃气", value: `${fmtDai(t.failedCostDai)} <span class="unit">DAI</span>`, sub: `${fmtInt(t.failedTxCount)} 笔 · ${fmtInt(t.failedFromCount)} 个地址 · 回滚 ${fmtDai(t.revertedCostDai)} DAI` },
      { label: "首块占比", value: fmtPct(t.firstBlockShare), sub: `首块 #${fmtInt(t.firstBlock)} 吃 ${fmtInt(t.firstBlockSeats)} 席 · 共 ${fmtInt(t.blockCount)} 块 / ${fmtInt(t.durationSec)} 秒` },
      { label: "巨鲸集中度", value: fmtPct(t.seats ? top3 / t.seats : null), sub: `Top3 占 ${fmtInt(top3)} 席 · 巨鲸车队 ${fmtInt(t.whaleTeams)} 支` },
    ];
    $("#overview").innerHTML = cards.map((c) =>
      `<div class="kpi"><div class="kpi-label">${c.label}</div><div class="kpi-value">${c.value}</div><div class="kpi-sub">${c.sub}</div></div>`
    ).join("");
    $("#page-title").textContent = day.date + " · 每日战报";
    $("#teams-sub").textContent = `首块 #${fmtInt(t.firstBlock)} – 末块 #${fmtInt(t.lastBlock)} · 共 ${fmtInt(t.seats)} 席 · ${fmtInt(t.teams)} 支车队`;
    renderTeams();
    $$("#sort-group [data-sort]").forEach((b) => b.classList.toggle("active", b.dataset.sort === state.sortKey));
  }

  function sortTeams(teams) {
    const key = state.sortKey;
    const get = (t) => key === "avgPrice" ? t.avgPrice : key === "totalCost" ? t.totalCost : key === "txCount" ? t.txCount : key === "costPerSeat" ? t.costPerSeat : t.seats;
    return [...teams].sort((a, b) => (get(b) - get(a)) || (b.seats - a.seats) || (b.totalCost - a.totalCost));
  }

  function levelTag(team) {
    const map = { "巨鲸": "whale", "大型车队": "large", "批量车队": "batch", "小队": "small", "散户": "small" };
    const parts = [];
    if (team.level) parts.push(`<span class="tag ${map[team.level] || "small"}">${esc(team.level)}</span>`);
    for (const tg of team.tags || []) {
      const cls = String(tg).includes("第三方") ? "third" : String(tg).includes("我方") ? "ours" : "small";
      parts.push(`<span class="tag ${cls}">${esc(tg)}</span>`);
    }
    return parts.join("");
  }

  function renderTeams() {
    const day = state.day;
    if (!day) return;
    const list = sortTeams(day.teams);
    const rows = [];
    list.forEach((t, idx) => {
      const op = t.operator;
      const open = state.expanded.has(op);
      const name = t.name ? esc(t.name) : `车队 ${shortAddr(op)}`;
      rows.push(`<tr class="team-row">
        <td>${idx + 1}</td>
        <td class="team-cell">
          <div class="team-name"><strong>${name}</strong> ${levelTag(t)}</div>
          <div class="addr" data-addr="${op}" title="${op}">${op}</div>
        </td>
        <td><strong>${fmtInt(t.seats)}</strong></td>
        <td>${fmtInt(t.txCount)}</td>
        <td>${fmtInt(t.avgPrice)}</td>
        <td>${fmtInt(t.gasPerSeat)}</td>
        <td>${fmtInt(t.gasLimitPerSeat)}</td>
        <td>${fmtDai(t.costPerSeat)}</td>
        <td><strong>${fmtDai(t.totalCost)}</strong></td>
        <td><button class="link-btn" data-toggle="${op}">${open ? "收起" : "明细"}</button></td>
      </tr>`);
      if (open) {
        const txRows = t.txs.map((x, i) => `<tr>
          <td>${i + 1}</td>
          <td class="tx-hash" title="${x.hash}">${shortAddr(x.hash)}</td>
          <td>${fmtInt(x.block)}</td>
          <td>${fmtInt(x.seats)}</td>
          <td>${fmtInt(x.price)}</td>
          <td>${fmtInt(x.gasUsed)}</td>
          <td>${fmtInt(x.gasLimit)}</td>
          <td>${fmtDai(x.cost)}</td>
        </tr>`).join("");
        rows.push(`<tr class="detail-row"><td colspan="10"><div class="detail">
          <div class="detail-title">${name} · ${fmtInt(t.txCount)} 笔交易 · 席位加权均价 ${fmtInt(t.avgPrice)} gwei · 价差 ${fmtInt(t.minPrice)}–${fmtInt(t.maxPrice)}</div>
          <div class="table-wrap"><table class="tx-table">
            <thead><tr><th>#</th><th>交易哈希</th><th>区块</th><th>席位</th><th>出价 gwei</th><th>gasUsed</th><th>gasLimit</th><th>成本 DAI</th></tr></thead>
            <tbody>${txRows}</tbody>
          </table></div>
        </div></td></tr>`);
      }
    });
    $("#teams-tbody").innerHTML = rows.join("");
  }

  /* ---------------- whales heatmap ---------------- */

  function renderWhales() {
    const ov = state.overview;
    if (!ov) return;
    const dates = (ov.dates || []).slice(-14);
    const whales = (ov.whales || []).slice(0, 12);
    const legend = $("#heat-legend");
    if (legend) legend.innerHTML = `<span><i class="lg c1"></i>1–2</span><span><i class="lg c2"></i>3–7</span><span><i class="lg c3"></i>8–19</span><span><i class="lg c4"></i>20–49</span><span><i class="lg c5"></i>≥50</span>`;
    if (!whales.length) { $("#whale-table").innerHTML = ""; return; }
    const cellClass = (s) => !s ? "cell-0" : s >= 50 ? "c5" : s >= 20 ? "c4" : s >= 8 ? "c3" : s >= 3 ? "c2" : "c1";
    const head = `<tr><th>#</th><th>车队 / 车头</th><th>累计席位</th><th>出勤</th><th>总耗 DAI</th>${dates.map((d) => `<th>${d.slice(5)}</th>`).join("")}</tr>`;
    const body = whales.map((w, i) => {
      const name = w.name ? esc(w.name) : `车队 ${shortAddr(w.operator)}`;
      const tag = w.level ? `<span class="tag ${w.level === "巨鲸" ? "whale" : w.level === "大型车队" ? "large" : w.level === "批量车队" ? "batch" : "small"}">${esc(w.level)}</span>` : "";
      const cells = dates.map((d) => {
        const s = w.perDay && w.perDay[d] ? w.perDay[d] : 0;
        return `<td class="${cellClass(s)}" title="${d}: ${s} 席">${s || "·"}</td>`;
      }).join("");
      return `<tr><td>${i + 1}</td>
        <td class="name-cell"><div class="team-name"><strong>${name}</strong> ${tag}</div><div class="addr" data-addr="${w.operator}" title="${w.operator}">${w.operator}</div></td>
        <td><strong>${fmtInt(w.totalSeats)}</strong></td><td>${fmtInt(w.days)}</td><td>${fmtDai(w.totalCostDai)}</td>${cells}</tr>`;
    }).join("");
    $("#whale-table").innerHTML = `<thead>${head}</thead><tbody>${body}</tbody>`;
    $("#whales-sub").textContent = `近 ${dates.length} 天累计席位 Top ${whales.length} · 最近 ${dates[dates.length - 1] || ""}`;
  }

  /* ---------------- trend charts ---------------- */

  function renderTrends() {
    const ov = state.overview;
    if (!ov) return;
    const days = (ov.days || []).slice(-14);
    if (!days.length) return;
    $("#trend-sub").textContent = `共 ${days.length} 天 · ${days[0].date} ~ ${days[days.length - 1].date}`;
    $("#chart-price").innerHTML = buildLineChart(days);
    $("#chart-cost").innerHTML = buildCostChart(days);
  }

  function buildLineChart(days) {
    const w = 720, h = 250, m = { l: 54, r: 14, t: 14, b: 28 };
    const iw = w - m.l - m.r, ih = h - m.t - m.b;
    const series = [
      { key: "p75", color: "#6fb496", width: 1.6, dash: "4 3" },
      { key: "p25", color: "#a7cdbd", width: 1.6, dash: "4 3" },
      { key: "median", color: "#1d8b5e", width: 2.4 },
    ];
    const values = days.flatMap((d) => series.map((s) => d.weighted[s.key]));
    const min = Math.min(...values), max = Math.max(...values);
    const pad = (max - min) * 0.08 || Math.max(1, max * 0.01);
    const yMin = Math.max(0, min - pad), yMax = max + pad;
    const X = (i) => days.length <= 1 ? m.l + iw / 2 : m.l + (i / (days.length - 1)) * iw;
    const Y = (v) => m.t + ih - ((v - yMin) / (yMax - yMin)) * ih;
    let svg = `<svg viewBox="0 0 ${w} ${h}" class="chart-svg" preserveAspectRatio="xMidYMid meet">`;
    for (let i = 0; i <= 4; i++) {
      const v = yMin + ((yMax - yMin) * i) / 4;
      const y = Y(v);
      svg += `<line x1="${m.l}" y1="${y}" x2="${w - m.r}" y2="${y}" stroke="#e8f0ea" stroke-width="1"/>`;
      svg += `<text x="${m.l - 6}" y="${y + 4}" text-anchor="end" class="axis">${Math.round(v / 1000)}k</text>`;
    }
    const step = Math.max(1, Math.ceil(days.length / 7));
    days.forEach((d, i) => {
      if (i % step === 0 || i === days.length - 1) svg += `<text x="${X(i)}" y="${h - 8}" text-anchor="middle" class="axis">${d.date.slice(5)}</text>`;
    });
    series.forEach((s) => {
      const pts = days.map((d, i) => `${X(i)},${Y(d.weighted[s.key])}`).join(" ");
      svg += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="${s.width}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ""} stroke-linejoin="round" stroke-linecap="round"/>`;
      days.forEach((d, i) => {
        svg += `<circle cx="${X(i)}" cy="${Y(d.weighted[s.key])}" r="${s.key === "median" ? 3 : 2}" fill="${s.color}"><title>${d.date} ${s.key}：${Math.round(d.weighted[s.key])} gwei</title></circle>`;
      });
    });
    svg += "</svg>";
    return svg;
  }

  function buildCostChart(days) {
    const w = 720, h = 250, m = { l: 54, r: 14, t: 14, b: 28 };
    const iw = w - m.l - m.r, ih = h - m.t - m.b;
    const max = Math.max(...days.map((d) => d.totalCostDai + d.failedCostDai)) * 1.08 || 1;
    const band = iw / days.length;
    const bw = Math.min(34, band * 0.58);
    const X = (i) => m.l + (i + 0.5) * band;
    const Y = (v) => m.t + ih - (v / max) * ih;
    let svg = `<svg viewBox="0 0 ${w} ${h}" class="chart-svg" preserveAspectRatio="xMidYMid meet">`;
    for (let i = 0; i <= 4; i++) {
      const v = (max * i) / 4;
      const y = Y(v);
      svg += `<line x1="${m.l}" y1="${y}" x2="${w - m.r}" y2="${y}" stroke="#e8f0ea" stroke-width="1"/>`;
      svg += `<text x="${m.l - 6}" y="${y + 4}" text-anchor="end" class="axis">${Math.round(v / 1000)}k</text>`;
    }
    const step = Math.max(1, Math.ceil(days.length / 7));
    days.forEach((d, i) => {
      const ok = d.totalCostDai, failed = d.failedCostDai;
      const y = Y(ok);
      const hOk = (ok / max) * ih;
      const hFailed = (failed / max) * ih;
      svg += `<rect x="${X(i) - bw / 2}" y="${y}" width="${bw}" height="${Math.max(0, hOk)}" rx="2" fill="#1d8b5e"><title>${d.date} 成交 ${Math.round(ok)} DAI</title></rect>`;
      svg += `<rect x="${X(i) - bw / 2}" y="${y - hFailed}" width="${bw}" height="${Math.max(0, hFailed)}" rx="2" fill="#d6a445"><title>${d.date} 失败/重试 ${Math.round(failed)} DAI</title></rect>`;
      if (i % step === 0 || i === days.length - 1) svg += `<text x="${X(i)}" y="${h - 8}" text-anchor="middle" class="axis">${d.date.slice(5)}</text>`;
    });
    svg += "</svg>";
    return svg;
  }

  /* ---------------- address lookup ---------------- */

  async function loadAddresses() {
    if (!state.addressesPromise) {
      state.addressesPromise = getJSON(dataUrl("addresses.json")).then((d) => { state.addresses = d; return d; });
    }
    return state.addressesPromise;
  }

  async function searchAddress(input) {
    const addr = String(input || "").trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) { toast("请输入合法的 0x 地址", "err"); return; }
    const box = $("#address-result");
    box.classList.remove("hidden");
    box.innerHTML = `<div class="loading small">查询 ${esc(addr)} …</div>`;
    try {
      if (STATIC_MODE) {
        const map = await loadAddresses();
        const info = map[addr.toLowerCase()] || { address: addr.toLowerCase(), label: null, operator: null, seats: [], history: null };
        renderAddress(info);
      } else {
        const info = await getJSON("/api/address/" + encodeURIComponent(addr));
        renderAddress(info);
      }
      if (box.scrollIntoView) box.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      box.innerHTML = `<div class="panel-head"><h3>地址查询</h3><button class="link-btn" id="addr-close">关闭</button></div><div class="err">${esc(e.message)}</div>`;
    }
  }

  function renderAddress(info) {
    const box = $("#address-result");
    const label = labelNameHtml(info.label) + " " + labelTagsHtml(info.label);
    const op = info.operator;
    const hist = info.history;
    let html = `<div class="panel-head"><div><h3>地址档案 <span class="mono">${info.address}</span> ${label}</h3>
      <div class="sub">近 ${state.dates.length} 天：作为车头 ${op ? op.totals.days : 0} 天 · 作为燃烧钱包 ${info.seats.length} 次</div></div>
      <button class="link-btn" id="addr-close">关闭</button></div>`;
    if (hist) {
      const hw = hist.wallet || null;
      const ho = hist.operator || null;
      html += `<div class="hist-box"><div class="sub" style="margin-bottom:6px">全网钱包库 · 全部周期（${hist.range.firstDate} ~ ${hist.range.lastDate}，${formatEpochRanges(hist.range.epochs)}）</div>`;
      if (hw) {
        html += `<div class="stat-row">
          <div class="stat"><span>累计燃烧</span><b>${fmtInt(hw.burns)} 次</b></div>
          <div class="stat"><span>出勤天数</span><b>${fmtInt(hw.days)}</b></div>
          <div class="stat"><span>首次燃烧</span><b>${hw.firstDate} <small>E${hw.firstEpoch}</small></b></div>
          <div class="stat"><span>最近燃烧</span><b>${hw.lastDate} <small>E${hw.lastEpoch}</small></b></div>
          <div class="stat"><span>历史车头数</span><b>${fmtInt(hw.operatorCount)}</b></div>
          <div class="stat"><span>最近出价 gwei</span><b>${fmtInt(hw.lastPrice)}</b></div>
        </div>`;
      }
      if (ho) {
        html += `<div class="stat-row">
          <div class="stat"><span>累计席位（作为车头）</span><b>${fmtInt(ho.totalSeats)}</b></div>
          <div class="stat"><span>累计总耗 DAI</span><b>${fmtDai(ho.totalCostDai)}</b></div>
          <div class="stat"><span>出勤天数</span><b>${fmtInt(ho.days)}</b></div>
          <div class="stat"><span>加权均价 gwei</span><b>${fmtInt(ho.avgPrice)}</b></div>
          <div class="stat"><span>交易笔数</span><b>${fmtInt(ho.txCount)}</b></div>
          <div class="stat"><span>单日最大席位</span><b>${fmtInt(ho.maxDaySeats)}</b></div>
        </div>`;
      }
      html += `</div>`;
    }
    if (op) {
      const t = op.totals;
      html += `<div class="sub" style="margin:10px 0 6px">近 ${state.dates.length} 天 · 作为车头的逐日明细</div>`;
      html += `<div class="stat-row">
        <div class="stat"><span>累计席位</span><b>${fmtInt(t.seats)}</b></div>
        <div class="stat"><span>累计总耗 DAI</span><b>${fmtDai(t.totalCostDai)}</b></div>
        <div class="stat"><span>出勤天数</span><b>${fmtInt(t.days)}</b></div>
        <div class="stat"><span>加权均价 gwei</span><b>${fmtInt(t.avgPrice)}</b></div>
        <div class="stat"><span>累计交易笔数</span><b>${fmtInt(t.txCount)}</b></div>
      </div>`;
      html += `<div class="table-wrap"><table class="tx-table">
        <thead><tr><th>日期</th><th>席位</th><th>笔数</th><th>均出价 gwei</th><th>单号 gas</th><th>单号 DAI</th><th>当日总耗 DAI</th></tr></thead>
        <tbody>${op.days.slice().reverse().map((d) => `<tr><td>${d.date}</td><td>${fmtInt(d.seats)}</td><td>${fmtInt(d.txCount)}</td><td>${fmtInt(d.avgPrice)}</td><td>${fmtInt(d.gasPerSeat)}</td><td>${fmtDai(d.costPerSeat)}</td><td>${fmtDai(d.totalCostDai)}</td></tr>`).join("")}</tbody>
      </table></div>`;
    }
    if (info.seats.length) {
      html += `<div class="sub" style="margin:12px 0 4px">近 ${state.dates.length} 天 · 作为燃烧钱包的席位记录</div>
      <div class="table-wrap"><table class="tx-table">
        <thead><tr><th>日期</th><th>区块</th><th>出价 gwei</th><th>车头</th><th>交易哈希</th></tr></thead>
        <tbody>${info.seats.map((s) => `<tr><td>${s.date}</td><td>${fmtInt(s.block)}</td><td>${fmtInt(s.price)}</td><td class="addr" data-addr="${s.operator}" title="${s.operator}">${shortAddr(s.operator)}</td><td class="tx-hash" title="${s.txHash}">${shortAddr(s.txHash)}</td></tr>`).join("")}</tbody>
      </table></div>`;
    }
    if (!op && !info.seats.length) {
      if (hist) {
        html += `<div class="muted">该地址最近 ${state.dates.length} 天没有作为车头或燃烧钱包出现；以上是全部周期的汇总。</div>`;
      } else {
        html += STATIC_MODE
          ? `<div class="muted">在全部历史数据里，这个地址既没有作为车头（tx.from）出现，也没有作为燃烧钱包出现。</div>`
          : `<div class="muted">在已收录的 ${state.dates.length} 天数据里，这个地址既没有作为车头（tx.from）出现，也没有作为燃烧钱包出现。</div>`;
      }
    }
    box.innerHTML = html;
    if (info.address) $("#addr-input").value = info.address;
  }

  /* ---------------- forecast ---------------- */

  const EPOCH_BASE = "2026-12-21";

  function epochOf(date) {
    const diff = Math.floor(
      (Date.parse(date + "T00:00:00+08:00") - Date.parse(EPOCH_BASE + "T00:00:00+08:00")) / 86400000
    );
    return { epoch: 13 + Math.floor(diff / 7), day: ((diff % 7) + 7) % 7 + 1 };
  }

  function epochLabel(date) {
    const e = epochOf(date);
    return "E" + e.epoch + "D" + e.day;
  }

  function formatEpochRanges(epochs) {
    if (!epochs || !epochs.length) return "—";
    const arr = [...new Set(epochs)].sort((a, b) => a - b);
    const parts = [];
    let start = arr[0], prev = arr[0];
    for (let i = 1; i < arr.length; i++) {
      if (arr[i] === prev + 1) { prev = arr[i]; continue; }
      parts.push(start === prev ? `E${start}` : `E${start}–E${prev}`);
      start = prev = arr[i];
    }
    parts.push(start === prev ? `E${start}` : `E${start}–E${prev}`);
    return parts.join("、");
  }

  function nextWindow() {
    const now = Date.now();
    const shifted = new Date(now + 8 * 3600 * 1000);
    const y = shifted.getUTCFullYear(), m = shifted.getUTCMonth(), d = shifted.getUTCDate();
    let target = Date.UTC(y, m, d, 11, 59, 0) - 8 * 3600 * 1000;
    if (target <= now) target += 86400000;
    const date = new Date(target + 8 * 3600 * 1000).toISOString().slice(0, 10);
    return { target, date };
  }

  const avg = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  const pctChange = (cur, prev) => prev ? (cur - prev) / prev : null;

  function linSlope(values) {
    const n = values.length;
    if (n < 2) return 0;
    const mx = (n - 1) / 2;
    const my = avg(values);
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
      num += (i - mx) * (values[i] - my);
      den += (i - mx) * (i - mx);
    }
    return den ? num / den : 0;
  }

  function arrowFor(pct) {
    if (pct === null || Math.abs(pct) < 0.01) return "≈ 持平";
    return (pct > 0 ? "▲ " : "▼ ") + (Math.abs(pct) * 100).toFixed(1) + "%";
  }

  function fmtSignedInt(n) {
    return (n >= 0 ? "+" : "−") + fmtInt(Math.abs(n));
  }

  function buildForecastChart(days, projection, next) {
    const w = 720, h = 260, m = { l: 54, r: 16, t: 16, b: 30 };
    const iw = w - m.l - m.r, ih = h - m.t - m.b;
    const n = days.length;
    const X = (i) => m.l + (i / n) * iw;
    const vals = [];
    for (const d of days) vals.push(d.weighted.p25, d.weighted.p75, d.weighted.median, d.weighted.min);
    vals.push(projection);
    const min = Math.min(...vals), max = Math.max(...vals);
    const pad = (max - min) * 0.08 || Math.max(1, max * 0.01);
    const yMin = Math.max(0, min - pad), yMax = max + pad;
    const Y = (v) => m.t + ih - ((v - yMin) / (yMax - yMin)) * ih;
    let svg = `<svg viewBox="0 0 ${w} ${h}" class="chart-svg" preserveAspectRatio="xMidYMid meet">`;
    for (let i = 0; i <= 4; i++) {
      const v = yMin + ((yMax - yMin) * i) / 4;
      const y = Y(v);
      svg += `<line x1="${m.l}" y1="${y}" x2="${w - m.r}" y2="${y}" stroke="#e8f0ea" stroke-width="1"/>`;
      svg += `<text x="${m.l - 6}" y="${y + 4}" text-anchor="end" class="axis">${Math.round(v / 1000)}k</text>`;
    }
    const top = days.map((d, i) => `${X(i)},${Y(d.weighted.p75)}`).join(" ");
    const bottom = days.slice().reverse().map((d, ri) => `${X(n - 1 - ri)},${Y(d.weighted.p25)}`).join(" ");
    svg += `<polygon points="${top} ${bottom}" fill="#e3f1e9" opacity="0.9"/>`;
    svg += `<polyline points="${days.map((d, i) => `${X(i)},${Y(d.weighted.min)}`).join(" ")}" fill="none" stroke="#d6a445" stroke-width="1.4" stroke-dasharray="4 3" stroke-linejoin="round"/>`;
    svg += `<polyline points="${days.map((d, i) => `${X(i)},${Y(d.weighted.median)}`).join(" ")}" fill="none" stroke="#1d8b5e" stroke-width="2.4" stroke-linejoin="round"/>`;
    for (let i = 0; i < n; i++) {
      svg += `<circle cx="${X(i)}" cy="${Y(days[i].weighted.median)}" r="3" fill="#1d8b5e"><title>${days[i].date}（${epochLabel(days[i].date)}）中位 ${Math.round(days[i].weighted.median)} gwei · 地板 ${Math.round(days[i].weighted.min)}</title></circle>`;
    }
    const last = days[n - 1];
    svg += `<polyline points="${X(n - 1)},${Y(last.weighted.median)} ${X(n)},${Y(projection)}" fill="none" stroke="#1d8b5e" stroke-width="2" stroke-dasharray="5 4" opacity="0.65"/>`;
    svg += `<circle cx="${X(n)}" cy="${Y(projection)}" r="4" fill="#fff" stroke="#1d8b5e" stroke-width="2"><title>模型外推 ${next.date}（${epochLabel(next.date)}）：${Math.round(projection)} gwei</title></circle>`;
    const step = Math.max(1, Math.ceil(n / 7));
    days.forEach((d, i) => {
      if (i % step === 0 || i === n - 1) svg += `<text x="${X(i)}" y="${h - 8}" text-anchor="middle" class="axis">${d.date.slice(5)}</text>`;
    });
    svg += `<text x="${X(n)}" y="${h - 8}" text-anchor="middle" class="axis" style="fill:#1d8b5e;font-weight:600">${next.date.slice(5)} 外推</text>`;
    svg += "</svg>";
    return svg;
  }

  function updateCountdown() {
    const el = $("#forecast-countdown");
    if (!el) return;
    const next = nextWindow();
    const total = Math.max(0, Math.floor((next.target - Date.now()) / 1000));
    const hh = String(Math.floor(total / 3600)).padStart(2, "0");
    const mm = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
    const ss = String(total % 60).padStart(2, "0");
    el.textContent = `距下一窗口 ${next.date} 11:59（${epochLabel(next.date)}） ${hh}:${mm}:${ss}`;
  }

  function renderForecast() {
    const ov = state.overview;
    if (!ov || !ov.days || !ov.days.length) return;
    const days = ov.days.slice(-14);
    const last7 = days.slice(-7);
    const last3 = days.slice(-3);
    const prev3 = days.slice(-6, -3);
    const last = days[days.length - 1];
    const med7 = avg(last7.map((d) => d.weighted.median));
    const p25avg = avg(last7.map((d) => d.weighted.p25));
    const p75avg = avg(last7.map((d) => d.weighted.p75));
    const p90avg = avg(last7.map((d) => d.weighted.p90));
    const cost7 = avg(last7.map((d) => d.avgCostPerSeatDai));
    const gas7 = avg(last7.map((d) => d.gasPerSeat || d.totalGas / (d.seats || 1)));
    const teams7 = avg(last7.map((d) => d.teams));
    const whales7 = avg(last7.map((d) => d.whaleTeams));
    const top3avg = avg(last7.map((d) => d.top3Share || 0));
    const medSlope = linSlope(last7.map((d) => d.weighted.median));
    const medMin = Math.min(...last7.map((d) => d.weighted.median));
    const medMax = Math.max(...last7.map((d) => d.weighted.median));
    const proj = Math.min(medMax * 1.15, Math.max(medMin * 0.9, last.weighted.median + medSlope));
    const med3 = avg(last3.map((d) => d.weighted.median));
    const medPrev3 = avg(prev3.map((d) => d.weighted.median));
    const cost3 = avg(last3.map((d) => d.avgCostPerSeatDai));
    const costPrev3 = avg(prev3.map((d) => d.avgCostPerSeatDai));
    const next = nextWindow();
    const nextLabel = epochLabel(next.date);

    const cards = [
      {
        label: "近 7 天加权中位价",
        value: `${fmtInt(med7)} <span class="unit">gwei</span>`,
        sub: `最近一天 ${fmtInt(last.weighted.median)} · 近3天较前3天 ${arrowFor(pctChange(med3, medPrev3))}`,
      },
      {
        label: `模型外推 · 下一窗口 ${nextLabel}`,
        value: `${fmtInt(proj)} <span class="unit">gwei</span>`,
        sub: `近7天斜率 ${fmtSignedInt(medSlope)}/天 · 中位区间 ${fmtInt(medMin)}–${fmtInt(medMax)} · 仅统计参考`,
      },
      {
        label: "近 7 天单席成本",
        value: `${fmtDai(cost7)} <span class="unit">DAI</span>`,
        sub: `最近一天 ${fmtDai(last.avgCostPerSeatDai)} · 近3天较前3天 ${arrowFor(pctChange(cost3, costPrev3))}`,
      },
      {
        label: "近 7 天竞争结构",
        value: `${teams7.toFixed(1)} <span class="unit">支车队/天</span>`,
        sub: `巨鲸车队均 ${whales7.toFixed(1)} 支 · Top3 占 ${fmtPct(top3avg)}`,
      },
    ];
    $("#forecast-cards").innerHTML = cards.map((c) =>
      `<div class="kpi"><div class="kpi-label">${c.label}</div><div class="kpi-value">${c.value}</div><div class="kpi-sub">${c.sub}</div></div>`
    ).join("");
    $("#forecast-sub").textContent = `基于近 ${days.length} 天链上数据 · 下一窗口 ${next.date} 11:59（${nextLabel}）`;

    const tiers = [
      { name: "保守", price: p25avg, note: "近7天 P25 均值" },
      { name: "均衡", price: med7, note: "近7天中位均值" },
      { name: "激进", price: p75avg, note: "近7天 P75 均值" },
      { name: "极限", price: p90avg, note: "近7天 P90 均值" },
    ].map((t) => ({
      ...t,
      cost: (t.price * gas7) / 1e9,
      coverFloor: last7.filter((d) => t.price >= d.weighted.min).length,
      coverP25: last7.filter((d) => t.price >= d.weighted.p25).length,
    }));
    $("#forecast-tiers").innerHTML =
      `<thead><tr><th>档位</th><th>参考价 gwei</th><th>相对中位</th><th>≥地板天数</th><th>≥P25 天数</th><th>估算单席 DAI</th></tr></thead><tbody>` +
      tiers.map((t) => `<tr><td>${t.name}</td><td><strong>${fmtInt(t.price)}</strong></td><td>${((t.price / med7 - 1) * 100).toFixed(1)}%</td><td>${t.coverFloor}/${last7.length}</td><td>${t.coverP25}/${last7.length}</td><td>${fmtDai(t.cost)}</td></tr>`).join("") +
      `</tbody>`;

    $("#forecast-days").innerHTML =
      `<thead><tr><th>日期</th><th>周期</th><th>地板 gwei</th><th>P25</th><th>中位</th><th>P75</th><th>单席成本 DAI</th><th>车队</th><th>巨鲸</th><th>Top3 集中度</th></tr></thead><tbody>` +
      last7.slice().reverse().map((d) => `<tr><td>${d.date}</td><td>${epochLabel(d.date)}</td><td>${fmtInt(d.weighted.min)}</td><td>${fmtInt(d.weighted.p25)}</td><td>${fmtInt(d.weighted.median)}</td><td>${fmtInt(d.weighted.p75)}</td><td>${fmtDai(d.avgCostPerSeatDai)}</td><td>${fmtInt(d.teams)}</td><td>${fmtInt(d.whaleTeams)}</td><td>${fmtPct(d.top3Share)}</td></tr>`).join("") +
      `</tbody>`;

    $("#forecast-note").textContent = "模型方法：近 7 天席位加权中位价的线性外推，限制在近 7 天中位价区间（上下外扩约 10%–15%）内；参考价 = 近 7 天 P25/中位/P75/P90 均值；估算单席成本 = 参考价 × 近 7 天平均单席 gas ÷ 1e9。注意：近期快速上涨时，历史分位均值会低于最新一天价格，趋势外推更贴近当前动能。以上仅作研究参考，不是预测或保证；行情会受新号、巨鲸临时缺席、区块空间等影响。";
    $("#chart-forecast").innerHTML = buildForecastChart(days, proj, next);
    updateCountdown();
  }

  /* ---------------- wallet database ---------------- */

  const WD_OPTIONS = {
    wallets: {
      filters: [["all", "全部钱包"], ["repeat", "重复燃烧 ≥2 次"], ["single", "只烧过 1 次"], ["epoch", "本 epoch 已烧"], ["notEpoch", "本 epoch 未烧"]],
      sorts: [["burns", "按燃烧次数"], ["lastDate", "按最近燃烧"], ["days", "按出勤天数"], ["firstDate", "按首次出现"], ["address", "按地址"]],
    },
    operators: {
      filters: [["all", "全部车头"], ["whale", "巨鲸（单日≥50席）"], ["big", "大型（单日≥20席）"], ["active", "本 epoch 活跃"], ["inactive", "本 epoch 未出勤"]],
      sorts: [["totalSeats", "按累计席位"], ["totalCostDai", "按累计总耗"], ["days", "按出勤天数"], ["maxDaySeats", "按单日最大席位"], ["lastDate", "按最近出勤"], ["address", "按地址"]],
    },
  };

  function populateWalletDbControls() {
    const cfg = WD_OPTIONS[state.walletDb.type];
    $("#wd-filter").innerHTML = cfg.filters.map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
    $("#wd-sort").innerHTML = cfg.sorts.map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
    $("#wd-filter").value = state.walletDb.filter;
    $("#wd-sort").value = state.walletDb.sort;
    $$("#wd-tabs [data-wtype]").forEach((b) => b.classList.toggle("active", b.dataset.wtype === state.walletDb.type));
  }

  async function loadDirectory() {
    if (!state.directoryPromise) {
      state.directoryPromise = getJSON(dataUrl("directory.json")).then((d) => { state.directory = d; return d; });
    }
    return state.directoryPromise;
  }

  function staticDirectoryQuery(wd, D) {
    const q = String(wd.q || "").trim().toLowerCase();
    const matches = (it) => !q || it.address.includes(q) || (it.label && it.label.name.toLowerCase().includes(q));
    if (wd.type === "wallets") {
      let list = D.wallets.filter((w) => {
        if (!matches(w)) return false;
        if (wd.filter === "repeat") return w.burns >= 2;
        if (wd.filter === "single") return w.burns === 1;
        if (wd.filter === "epoch") return w.currentEpochBurns > 0;
        if (wd.filter === "notEpoch") return w.currentEpochBurns === 0;
        return true;
      });
      const key = wd.sort || "burns";
      list = list.slice().sort((a, b) => {
        let c;
        if (key === "address") c = a.address.localeCompare(b.address);
        else if (key === "firstDate" || key === "lastDate") c = a[key].localeCompare(b[key]);
        else c = (a[key] || 0) - (b[key] || 0);
        if (c === 0) return b.burns - a.burns || b.lastDate.localeCompare(a.lastDate);
        return -c;
      });
      return {
        type: "wallets", total: list.length, page: wd.page, pageSize: wd.pageSize,
        items: list.slice((wd.page - 1) * wd.pageSize, wd.page * wd.pageSize),
        stats: D.stats.wallets, history: D.history,
      };
    }
    let list = D.operators.filter((o) => {
      if (!matches(o)) return false;
      if (wd.filter === "whale") return o.maxDaySeats >= 50;
      if (wd.filter === "big") return o.maxDaySeats >= 20;
      if (wd.filter === "active") return o.currentEpochDays > 0;
      if (wd.filter === "inactive") return o.currentEpochDays === 0;
      return true;
    });
    const key = wd.sort || "totalSeats";
    list = list.slice().sort((a, b) => {
      let c;
      if (key === "address") c = a.address.localeCompare(b.address);
      else if (key === "lastDate") c = a.lastDate.localeCompare(b.lastDate);
      else c = (a[key] || 0) - (b[key] || 0);
      if (c === 0) return b.totalSeats - a.totalSeats || b.totalCostDai - a.totalCostDai;
      return -c;
    });
    return {
      type: "operators", total: list.length, page: wd.page, pageSize: wd.pageSize,
      items: list.slice((wd.page - 1) * wd.pageSize, wd.page * wd.pageSize),
      stats: D.stats.operators, history: D.history,
    };
  }

  async function loadWalletDb() {
    const wd = state.walletDb;
    try {
      if (STATIC_MODE) {
        const D = await loadDirectory();
        const data = staticDirectoryQuery(wd, D);
        wd.total = data.total;
        renderWalletDb(data);
        return;
      }
      const params = new URLSearchParams({
        type: wd.type, q: wd.q, filter: wd.filter, sort: wd.sort,
        page: String(wd.page), pageSize: String(wd.pageSize),
      });
      const data = await getJSON("/api/wallets?" + params.toString());
      wd.total = data.total;
      renderWalletDb(data);
    } catch (e) {
      $("#wd-tbody").innerHTML = `<tr><td colspan="10" class="err">读取钱包库失败：${esc(e.message)}</td></tr>`;
    }
  }

  function labelTagClass(tag) {
    const s = String(tag);
    return s.includes("第三方") ? "third" : s.includes("我方") ? "ours" : "small";
  }

  function labelNameHtml(label) {
    if (!label) return "";
    const tags = label.tags || [];
    const cls = tags.some((t) => String(t).includes("第三方")) ? "third" : tags.some((t) => String(t).includes("我方")) ? "ours" : "small";
    return `<span class="tag ${cls}">${esc(label.name)}</span>`;
  }

  function labelTagsHtml(label) {
    if (!label) return "";
    return (label.tags || []).map((tg) => `<span class="tag ${labelTagClass(tg)}">${esc(tg)}</span>`).join("");
  }

  function renderWalletDb(data) {
    const wd = state.walletDb;
    const isWal = wd.type === "wallets";
    const items = data.items || [];
    const s = data.stats;
    const hist = data.history || null;
    const coverText = hist && hist.firstDate
      ? `全部历史周期（${hist.firstDate} ~ ${hist.lastDate}，${formatEpochRanges(hist.epochs)}）`
      : `已采集 ${state.dates.length} 天`;
    const coverChip = hist && hist.epochs
      ? `<span>覆盖周期 <b>${formatEpochRanges(hist.epochs)}</b>（${hist.epochs.length} 个）</span>`
      : "";
    if (isWal) {
      $("#wd-stats").innerHTML =
        coverChip +
        `<span>唯一燃烧钱包 <b>${fmtInt(s.uniqueWallets)}</b></span>` +
        `<span>燃烧事件 <b>${fmtInt(s.totalBurns)}</b></span>` +
        `<span>重复燃烧 <b>${fmtInt(s.repeatWallets)}</b></span>` +
        `<span>本 epoch 已烧 <b>${fmtInt(s.epochWallets)}</b></span>` +
        `<span>车队车头 <b>${fmtInt(s.totalOperators)}</b></span>`;
      $("#wallet-db-sub").textContent = `${coverText} 燃烧过的全部钱包（全网钱包库）；当前 epoch ${s.epoch ?? "—"}，可按地址/标签搜索、筛选。`;
      $("#wd-thead").innerHTML =
        `<tr><th>#</th><th>钱包地址 / 标签</th><th>燃烧次数</th><th>出勤天数</th><th>首次出现</th><th>最近燃烧</th><th>最近车头</th><th>历史车头数</th><th>最近出价 gwei</th><th>本 epoch</th></tr>`;
      $("#wd-tbody").innerHTML = items.map((w, i) => {
        const idx = (wd.page - 1) * wd.pageSize + i + 1;
        return `<tr>
          <td>${idx}</td>
          <td class="team-cell"><div class="team-name"><span class="addr" data-addr="${w.address}" title="${w.address}">${w.address}</span> ${labelNameHtml(w.label)} ${labelTagsHtml(w.label)}</div></td>
          <td><strong>${fmtInt(w.burns)}</strong></td>
          <td>${fmtInt(w.days)}</td>
          <td>${w.firstDate}<div class="muted" style="font-size:10px">${epochLabel(w.firstDate)}</div></td>
          <td>${w.lastDate}<div class="muted" style="font-size:10px">${epochLabel(w.lastDate)}</div></td>
          <td class="addr" data-addr="${w.lastOperator}" title="${w.lastOperator}">${shortAddr(w.lastOperator)}</td>
          <td>${fmtInt(w.operatorCount)}</td>
          <td>${fmtInt(w.lastPrice)}</td>
          <td>${w.currentEpochBurns > 0 ? `<span class="tag batch">已烧 ${w.currentEpochBurns} 次</span>` : `<span class="muted">未烧</span>`}</td>
        </tr>`;
      }).join("");
    } else {
      $("#wd-stats").innerHTML =
        coverChip +
        `<span>车队车头 <b>${fmtInt(s.totalOperators)}</b></span>` +
        `<span>本 epoch 活跃 <b>${fmtInt(s.epochOperators)}</b></span>` +
        `<span>巨鲸车头（单日≥50席）<b>${fmtInt(s.whaleOperators)}</b></span>` +
        `<span>累计席位 <b>${fmtInt(s.totalSeats)}</b></span>` +
        `<span>累计总耗 <b>${fmtDai(s.totalCostDai)} DAI</b></span>`;
      $("#wallet-db-sub").textContent = `${coverText} 车队车头（tx.from）汇总；当前 epoch ${s.epoch ?? "—"}。`;
      $("#wd-thead").innerHTML =
        `<tr><th>#</th><th>车头地址 / 标签</th><th>出勤天数</th><th>累计席位</th><th>累计总耗 DAI</th><th>加权均价 gwei</th><th>交易笔数</th><th>单日最大席位</th><th>本 epoch 出勤</th><th>最近出勤</th></tr>`;
      $("#wd-tbody").innerHTML = items.map((o, i) => {
        const idx = (wd.page - 1) * wd.pageSize + i + 1;
        return `<tr>
          <td>${idx}</td>
          <td class="team-cell"><div class="team-name"><span class="addr" data-addr="${o.address}" title="${o.address}">${o.address}</span> ${labelNameHtml(o.label)} ${labelTagsHtml(o.label)}</div></td>
          <td>${fmtInt(o.days)}</td>
          <td><strong>${fmtInt(o.totalSeats)}</strong></td>
          <td>${fmtDai(o.totalCostDai)}</td>
          <td>${fmtInt(o.avgPrice)}</td>
          <td>${fmtInt(o.txCount)}</td>
          <td>${fmtInt(o.maxDaySeats)}</td>
          <td>${o.currentEpochDays > 0 ? `<span class="tag batch">${o.currentEpochDays} 天</span>` : `<span class="muted">—</span>`}</td>
          <td>${o.lastDate}<div class="muted" style="font-size:10px">${epochLabel(o.lastDate)}</div></td>
        </tr>`;
      }).join("");
    }
    if (!items.length) {
      $("#wd-tbody").innerHTML = `<tr><td colspan="10" class="muted" style="text-align:center;padding:18px">没有匹配的钱包 / 车头</td></tr>`;
    }
    const pages = Math.max(1, Math.ceil(data.total / wd.pageSize));
    $("#wd-count").textContent = `共 ${fmtInt(data.total)} 条`;
    $("#wd-pageinfo").textContent = `第 ${wd.page} / ${pages} 页`;
    $("#wd-prev").disabled = wd.page <= 1;
    $("#wd-next").disabled = wd.page >= pages;
  }

  /* ---------------- events ---------------- */

  function bind() {
    const sel = $("#date-select");
    sel.addEventListener("change", async (e) => {
      state.date = e.target.value;
      $("#content").classList.add("hidden");
      $("#loading").classList.remove("hidden");
      $("#loading").textContent = "读取 " + state.date + " 战报…";
      await loadDay(true);
      renderWhales();
    });
    $("#btn-reload").addEventListener("click", () => location.reload());
    $("#btn-sync").addEventListener("click", syncCurrent);
    $("#addr-search-btn").addEventListener("click", () => searchAddress($("#addr-input").value));
    $("#addr-input").addEventListener("keydown", (e) => { if (e.key === "Enter") searchAddress(e.target.value); });
    $("#sort-group").addEventListener("click", (e) => {
      const b = e.target.closest("[data-sort]");
      if (!b) return;
      state.sortKey = b.dataset.sort;
      renderTeams();
      $$("#sort-group [data-sort]").forEach((x) => x.classList.toggle("active", x.dataset.sort === state.sortKey));
    });
    $("#teams-tbody").addEventListener("click", (e) => {
      const tg = e.target.closest("[data-toggle]");
      if (tg) {
        const op = tg.dataset.toggle;
        if (state.expanded.has(op)) state.expanded.delete(op); else state.expanded.add(op);
        renderTeams();
        return;
      }
      const ad = e.target.closest("[data-addr]");
      if (ad) { $("#addr-input").value = ad.dataset.addr; searchAddress(ad.dataset.addr); }
    });
    $("#whale-table").addEventListener("click", (e) => {
      const ad = e.target.closest("[data-addr]");
      if (ad) { $("#addr-input").value = ad.dataset.addr; searchAddress(ad.dataset.addr); }
    });
    $("#address-result").addEventListener("click", (e) => {
      if (e.target.closest("#addr-close")) { $("#address-result").classList.add("hidden"); return; }
      const ad = e.target.closest("[data-addr]");
      if (ad) { searchAddress(ad.dataset.addr); }
    });
    $("#wd-tabs").addEventListener("click", (e) => {
      const b = e.target.closest("[data-wtype]");
      if (!b) return;
      const type = b.dataset.wtype;
      if (state.walletDb.type === type) return;
      state.walletDb.type = type;
      state.walletDb.q = "";
      state.walletDb.filter = "all";
      state.walletDb.sort = type === "wallets" ? "burns" : "totalSeats";
      state.walletDb.page = 1;
      $("#wd-search").value = "";
      populateWalletDbControls();
      loadWalletDb();
    });
    let wdSearchTimer = null;
    $("#wd-search").addEventListener("input", (e) => {
      clearTimeout(wdSearchTimer);
      const val = e.target.value;
      wdSearchTimer = setTimeout(() => {
        state.walletDb.q = val.trim();
        state.walletDb.page = 1;
        loadWalletDb();
      }, 300);
    });
    $("#wd-filter").addEventListener("change", (e) => {
      state.walletDb.filter = e.target.value;
      state.walletDb.page = 1;
      loadWalletDb();
    });
    $("#wd-sort").addEventListener("change", (e) => {
      state.walletDb.sort = e.target.value;
      state.walletDb.page = 1;
      loadWalletDb();
    });
    $("#wd-prev").addEventListener("click", () => {
      if (state.walletDb.page > 1) { state.walletDb.page--; loadWalletDb(); }
    });
    $("#wd-next").addEventListener("click", () => {
      const pages = Math.max(1, Math.ceil(state.walletDb.total / state.walletDb.pageSize));
      if (state.walletDb.page < pages) { state.walletDb.page++; loadWalletDb(); }
    });
    $("#wd-tbody").addEventListener("click", (e) => {
      const ad = e.target.closest("[data-addr]");
      if (ad) searchAddress(ad.dataset.addr);
    });
  }

  async function syncCurrent() {
    if (!state.date) return;
    if (STATIC_MODE) { toast("GitHub Pages 静态站点：数据由 GitHub Actions 每日自动更新", "info"); return; }
    const btn = $("#btn-sync");
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "同步中…";
    try {
      await getJSON("/api/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date: state.date }) });
      state.overview = await getJSON("/api/overview");
      state.dates = state.overview.dates || [];
      const sel = $("#date-select");
      sel.innerHTML = state.dates.slice().reverse().map((d) => `<option value="${d}">${d}</option>`).join("");
      if (!state.dates.includes(state.date)) state.date = state.overview.latestDate;
      sel.value = state.date;
      await loadDay(true);
      renderWhales();
      renderTrends();
      renderForecast();
      loadWalletDb();
      toast(state.date + " 已从链上重新同步", "ok");
    } catch (e) {
      toast("同步失败：" + e.message, "err");
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }

  boot();
})();
