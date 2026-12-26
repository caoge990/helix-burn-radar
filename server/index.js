/**
 * HELIX 抢烧情报站 —— 只读数据服务
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { collectDay, loadLabels } = require("./collector");
const { loadHistory } = require("./wallet-history");

const ROOT = path.join(__dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const DAYS_DIR = path.join(DATA_DIR, "days");
const PORT = Number(process.env.PORT || 8791);
const HOST = process.env.HOST || "127.0.0.1";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const refreshing = new Map();

function json(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function listDates() {
  fs.mkdirSync(DAYS_DIR, { recursive: true });
  return fs
    .readdirSync(DAYS_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .map((f) => f.slice(0, 10))
    .sort();
}

function readDay(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const err = new Error("日期格式应为 YYYY-MM-DD");
    err.statusCode = 400;
    throw err;
  }
  const file = path.join(DAYS_DIR, date + ".json");
  if (!fs.existsSync(file)) {
    const err = new Error(date + " 还没有数据");
    err.statusCode = 404;
    throw err;
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

const EPOCH_BASE = "2026-12-21";

function epochOfDate(date) {
  const diff = Math.floor(
    (Date.parse(date + "T00:00:00+08:00") - Date.parse(EPOCH_BASE + "T00:00:00+08:00")) / 86400000
  );
  return { epoch: 13 + Math.floor(diff / 7), day: ((diff % 7) + 7) % 7 + 1 };
}

function currentEpochInfo() {
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  return { today, ...epochOfDate(today) };
}

function summarizeDay(day) {
  const t = day.totals;
  const sorted = [...day.teams].sort((a, b) => b.seats - a.seats || b.totalCost - a.totalCost);
  const top3Seats = sorted.slice(0, 3).reduce((s, x) => s + x.seats, 0);
  return {
    date: day.date,
    seats: t.seats,
    teams: t.teams,
    burnTxs: t.burnTxs,
    totalCostDai: t.totalCostDai,
    failedCostDai: t.failedCostDai,
    totalWithFailedDai: t.totalCostDai + t.failedCostDai,
    totalGas: t.totalGas,
    gasPerSeat: t.seats ? t.totalGas / t.seats : null,
    avgCostPerSeatDai: t.avgCostPerSeatDai,
    weighted: t.weighted,
    txMin: t.txMin,
    txMax: t.txMax,
    firstBlock: t.firstBlock,
    firstBlockSeats: t.firstBlockSeats,
    firstBlockShare: t.firstBlockShare,
    blocks: t.blockCount,
    durationSec: t.durationSec,
    failedTxCount: t.failedTxCount,
    failedFromCount: t.failedFromCount,
    whaleTeams: t.whaleTeams,
    top3Share: t.seats ? top3Seats / t.seats : null,
    topTeam: sorted[0]
      ? { operator: sorted[0].operator, name: sorted[0].name, seats: sorted[0].seats, avgPrice: sorted[0].avgPrice }
      : null,
  };
}

function buildOverview() {
  const dates = listDates();
  const days = dates.map((d) => summarizeDay(readDay(d)));
  const labels = loadLabels();
  const whaleMap = new Map();
  for (const date of dates) {
    const day = readDay(date);
    for (const team of day.teams) {
      let w = whaleMap.get(team.operator);
      if (!w) {
        w = {
          operator: team.operator,
          name: team.name,
          tags: team.tags || [],
          totalSeats: 0,
          totalCostDai: 0,
          txCount: 0,
          days: 0,
          weightedPriceSum: 0,
          maxDaySeats: 0,
          perDay: {},
        };
        whaleMap.set(team.operator, w);
      }
      w.totalSeats += team.seats;
      w.totalCostDai += team.totalCost;
      w.txCount += team.txCount;
      w.days++;
      w.weightedPriceSum += team.avgPrice * team.seats;
      w.maxDaySeats = Math.max(w.maxDaySeats, team.seats);
      w.perDay[date] = team.seats;
      if (!w.name && team.name) w.name = team.name;
    }
  }
  const whales = [...whaleMap.values()]
    .map((w) => ({
      ...w,
      avgPrice: w.totalSeats ? w.weightedPriceSum / w.totalSeats : 0,
      level:
        w.maxDaySeats >= 50 ? "巨鲸"
        : w.maxDaySeats >= 20 ? "大型车队"
        : w.maxDaySeats >= 8 ? "批量车队"
        : w.maxDaySeats >= 2 ? "小队" : "散户",
    }))
    .sort((a, b) => b.totalSeats - a.totalSeats || b.totalCostDai - a.totalCostDai)
    .slice(0, 20);

  return {
    generatedAt: new Date().toISOString(),
    latestDate: dates[dates.length - 1] || null,
    currentEpoch: currentEpochInfo(),
    dates,
    days,
    whales,
    labels,
  };
}

function addressInfo(address) {
  const addr = String(address || "").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(addr)) {
    const err = new Error("地址格式不正确，需要 0x 开头的 40 位十六进制地址");
    err.statusCode = 400;
    throw err;
  }
  const dates = listDates();
  const labels = loadLabels();
  const opDays = [];
  const seatDays = [];
  for (const date of dates) {
    const day = readDay(date);
    const team = day.teams.find((t) => t.operator === addr);
    if (team) {
      opDays.push({
        date,
        seats: team.seats,
        txCount: team.txCount,
        avgPrice: team.avgPrice,
        totalCostDai: team.totalCost,
        costPerSeat: team.costPerSeat,
        gasPerSeat: team.gasPerSeat,
        level: team.level,
      });
    }
    for (const b of day.burns || []) {
      if (b.wallet === addr) seatDays.push({ date, block: b.block, price: b.price, txHash: b.txHash, operator: b.operator });
    }
  }
  const opTotals = {
    days: opDays.length,
    seats: opDays.reduce((s, d) => s + d.seats, 0),
    totalCostDai: opDays.reduce((s, d) => s + d.totalCostDai, 0),
    txCount: opDays.reduce((s, d) => s + d.txCount, 0),
  };
  opTotals.avgPrice = opTotals.seats
    ? opDays.reduce((s, d) => s + d.avgPrice * d.seats, 0) / opTotals.seats
    : 0;
  const h = loadHistory();
  let history = null;
  if (h) {
    const hw = (h.wallets || []).find((w) => w.address === addr) || null;
    const ho = (h.operators || []).find((o) => o.address === addr) || null;
    if (hw || ho) {
      history = {
        range: {
          firstDate: h.range && h.range.firstDate,
          lastDate: h.range && h.range.lastDate,
          firstEpoch: h.range && h.range.firstEpoch,
          lastEpoch: h.range && h.range.lastEpoch,
          epochs: (h.range && h.range.epochs) || [],
          epochCount: ((h.range && h.range.epochs) || []).length,
        },
        wallet: hw ? {
          burns: hw.burns, days: hw.days, firstDate: hw.firstDate, lastDate: hw.lastDate,
          firstEpoch: hw.firstEpoch, lastEpoch: hw.lastEpoch, epochBurns: hw.epochBurns,
          operatorCount: (hw.operators || []).length, lastOperator: hw.lastOperator, lastPrice: hw.lastPrice,
        } : null,
        operator: ho ? {
          days: ho.days, totalSeats: ho.totalSeats, totalCostDai: ho.totalCostDai,
          avgPrice: ho.avgPrice, txCount: ho.txCount, maxDaySeats: ho.maxDaySeats,
          firstDate: ho.firstDate, lastDate: ho.lastDate, epochDays: ho.epochDays,
        } : null,
      };
    }
  }
  return {
    address: addr,
    label: labels[addr] || null,
    operator: opDays.length ? { totals: opTotals, days: opDays } : null,
    seats: seatDays,
    history,
  };
}

function buildDirectory() {
  const dates = listDates();
  const labels = loadLabels();
  const epochInfo = currentEpochInfo();
  const wallets = new Map();
  const operators = new Map();
  let totalBurns = 0;
  for (const date of dates) {
    const day = readDay(date);
    const ep = epochOfDate(date);
    for (const b of day.burns || []) {
      totalBurns++;
      let w = wallets.get(b.wallet);
      if (!w) {
        w = {
          address: b.wallet, burns: 0, dates: new Set(), operators: new Set(),
          firstDate: date, lastDate: date, lastBlock: b.block, lastPrice: b.price,
          lastOperator: b.operator, currentEpochBurns: 0,
        };
        wallets.set(b.wallet, w);
      }
      w.burns++;
      w.dates.add(date);
      w.operators.add(b.operator);
      if (date > w.lastDate || (date === w.lastDate && b.block >= w.lastBlock)) {
        w.lastDate = date;
        w.lastBlock = b.block;
        w.lastPrice = b.price;
        w.lastOperator = b.operator;
      }
      if (ep.epoch === epochInfo.epoch) w.currentEpochBurns++;
    }
    for (const t of day.teams) {
      let o = operators.get(t.operator);
      if (!o) {
        o = {
          address: t.operator, days: 0, totalSeats: 0, totalCostDai: 0, weightedPriceSum: 0,
          txCount: 0, maxDaySeats: 0, firstDate: date, lastDate: date, currentEpochDays: 0,
        };
        operators.set(t.operator, o);
      }
      o.days++;
      o.totalSeats += t.seats;
      o.totalCostDai += t.totalCost;
      o.weightedPriceSum += t.avgPrice * t.seats;
      o.txCount += t.txCount;
      o.maxDaySeats = Math.max(o.maxDaySeats, t.seats);
      o.lastDate = date;
      if (ep.epoch === epochInfo.epoch) o.currentEpochDays++;
    }
  }
  return { labels, epochInfo, wallets, operators, totalBurns };
}

function handleWalletsFromHistory(u, res, h) {
  const type = u.searchParams.get("type") === "operators" ? "operators" : "wallets";
  const q = String(u.searchParams.get("q") || "").trim().toLowerCase();
  const filter = String(u.searchParams.get("filter") || "all");
  const sort = String(u.searchParams.get("sort") || "");
  const dir = u.searchParams.get("dir") === "asc" ? 1 : -1;
  const page = Math.max(1, parseInt(u.searchParams.get("page") || "1", 10) || 1);
  const pageSize = Math.min(200, Math.max(10, parseInt(u.searchParams.get("pageSize") || "50", 10) || 50));
  const labels = loadLabels();
  const epoch = currentEpochInfo().epoch;
  const historyMeta = {
    firstDate: h.range && h.range.firstDate,
    lastDate: h.range && h.range.lastDate,
    firstEpoch: h.range && h.range.firstEpoch,
    lastEpoch: h.range && h.range.lastEpoch,
    epochs: (h.range && h.range.epochs) || [],
    generatedAt: h.generatedAt,
    totalBurns: h.totals && h.totals.burns,
  };

  if (type === "wallets") {
    const all = h.wallets || [];
    const mapped = all.map((w) => {
      const lab = labels[w.address] || null;
      return {
        address: w.address,
        label: lab ? { name: lab.name, tags: lab.tags || [] } : null,
        burns: w.burns, days: w.days, firstDate: w.firstDate, lastDate: w.lastDate,
        firstEpoch: w.firstEpoch, lastEpoch: w.lastEpoch,
        lastPrice: w.lastPrice, lastOperator: w.lastOperator,
        operatorCount: (w.operators || []).length,
        currentEpochBurns: (w.epochBurns || {})[epoch] || 0,
      };
    });
    let list = mapped.filter((w) => {
      if (q && !(w.address.includes(q) || (w.label && w.label.name.toLowerCase().includes(q)))) return false;
      if (filter === "repeat") return w.burns >= 2;
      if (filter === "single") return w.burns === 1;
      if (filter === "epoch") return w.currentEpochBurns > 0;
      if (filter === "notEpoch") return w.currentEpochBurns === 0;
      return true;
    });
    const key = sort || "burns";
    list.sort((a, b) => {
      let c;
      if (key === "address") c = a.address.localeCompare(b.address);
      else if (key === "firstDate" || key === "lastDate") c = a[key].localeCompare(b[key]);
      else c = (a[key] || 0) - (b[key] || 0);
      if (c === 0) return b.burns - a.burns || b.lastDate.localeCompare(a.lastDate);
      return c * dir;
    });
    return json(res, {
      type, total: list.length, page, pageSize,
      items: list.slice((page - 1) * pageSize, page * pageSize),
      stats: {
        uniqueWallets: all.length,
        totalBurns: (h.totals && h.totals.burns) || 0,
        repeatWallets: all.filter((w) => w.burns >= 2).length,
        epochWallets: all.filter((w) => ((w.epochBurns || {})[epoch] || 0) > 0).length,
        totalOperators: (h.operators || []).length,
        epoch,
        epochCount: ((h.range && h.range.epochs) || []).length,
      },
      history: historyMeta,
    });
  }

  const all = h.operators || [];
  const mapped = all.map((o) => {
    const lab = labels[o.address] || null;
    return {
      address: o.address,
      label: lab ? { name: lab.name, tags: lab.tags || [] } : null,
      days: o.days, totalSeats: o.totalSeats, totalCostDai: o.totalCostDai,
      avgPrice: o.avgPrice, txCount: o.txCount, maxDaySeats: o.maxDaySeats,
      currentEpochDays: (o.epochDays || {})[epoch] || 0,
      firstDate: o.firstDate, lastDate: o.lastDate,
    };
  });
  let list = mapped.filter((o) => {
    if (q && !(o.address.includes(q) || (o.label && o.label.name.toLowerCase().includes(q)))) return false;
    if (filter === "whale") return o.maxDaySeats >= 50;
    if (filter === "big") return o.maxDaySeats >= 20;
    if (filter === "active") return o.currentEpochDays > 0;
    if (filter === "inactive") return o.currentEpochDays === 0;
    return true;
  });
  const key = sort || "totalSeats";
  list.sort((a, b) => {
    let c;
    if (key === "address") c = a.address.localeCompare(b.address);
    else if (key === "lastDate") c = a.lastDate.localeCompare(b.lastDate);
    else c = (a[key] || 0) - (b[key] || 0);
    if (c === 0) return b.totalSeats - a.totalSeats || b.totalCostDai - a.totalCostDai;
    return c * dir;
  });
  return json(res, {
    type, total: list.length, page, pageSize,
    items: list.slice((page - 1) * pageSize, page * pageSize),
    stats: {
      totalOperators: all.length,
      epochOperators: all.filter((o) => ((o.epochDays || {})[epoch] || 0) > 0).length,
      whaleOperators: all.filter((o) => o.maxDaySeats >= 50).length,
      totalSeats: all.reduce((s, o) => s + o.totalSeats, 0),
      totalCostDai: all.reduce((s, o) => s + o.totalCostDai, 0),
      epoch,
      epochCount: ((h.range && h.range.epochs) || []).length,
    },
    history: historyMeta,
  });
}

function handleWallets(u, res) {
  const h = loadHistory();
  if (h) return handleWalletsFromHistory(u, res, h);
  const type = u.searchParams.get("type") === "operators" ? "operators" : "wallets";
  const q = String(u.searchParams.get("q") || "").trim().toLowerCase();
  const filter = String(u.searchParams.get("filter") || "all");
  const sort = String(u.searchParams.get("sort") || "");
  const dir = u.searchParams.get("dir") === "asc" ? 1 : -1;
  const page = Math.max(1, parseInt(u.searchParams.get("page") || "1", 10) || 1);
  const pageSize = Math.min(200, Math.max(10, parseInt(u.searchParams.get("pageSize") || "50", 10) || 50));
  const d = buildDirectory();
  const labels = d.labels;
  const currentEpoch = d.epochInfo.epoch;

  if (type === "wallets") {
    const all = [...d.wallets.values()];
    let list = all.map((w) => {
      const lab = labels[w.address] || null;
      return {
        address: w.address,
        label: lab ? { name: lab.name, tags: lab.tags || [] } : null,
        burns: w.burns,
        days: w.dates.size,
        firstDate: w.firstDate,
        lastDate: w.lastDate,
        lastPrice: w.lastPrice,
        lastOperator: w.lastOperator,
        operatorCount: w.operators.size,
        currentEpochBurns: w.currentEpochBurns,
      };
    });
    list = list.filter((w) => {
      if (q && !(w.address.includes(q) || (w.label && w.label.name.toLowerCase().includes(q)))) return false;
      if (filter === "repeat") return w.burns >= 2;
      if (filter === "single") return w.burns === 1;
      if (filter === "epoch") return w.currentEpochBurns > 0;
      if (filter === "notEpoch") return w.currentEpochBurns === 0;
      return true;
    });
    const key = sort || "burns";
    list.sort((a, b) => {
      let c;
      if (key === "address") c = a.address.localeCompare(b.address);
      else if (key === "firstDate" || key === "lastDate") c = a[key].localeCompare(b[key]);
      else c = (a[key] || 0) - (b[key] || 0);
      if (c === 0) return b.burns - a.burns || b.lastDate.localeCompare(a.lastDate);
      return c * dir;
    });
    return json(res, {
      type, total: list.length, page, pageSize,
      items: list.slice((page - 1) * pageSize, page * pageSize),
      stats: {
        uniqueWallets: all.length,
        totalBurns: d.totalBurns,
        repeatWallets: all.filter((w) => w.burns >= 2).length,
        epochWallets: all.filter((w) => w.currentEpochBurns > 0).length,
        totalOperators: d.operators.size,
        epoch: currentEpoch,
      },
    });
  }

  const all = [...d.operators.values()];
  let list = all.map((o) => {
    const lab = labels[o.address] || null;
    return {
      address: o.address,
      label: lab ? { name: lab.name, tags: lab.tags || [] } : null,
      days: o.days,
      totalSeats: o.totalSeats,
      totalCostDai: o.totalCostDai,
      avgPrice: o.totalSeats ? o.weightedPriceSum / o.totalSeats : 0,
      txCount: o.txCount,
      maxDaySeats: o.maxDaySeats,
      currentEpochDays: o.currentEpochDays,
      firstDate: o.firstDate,
      lastDate: o.lastDate,
    };
  });
  list = list.filter((o) => {
    if (q && !(o.address.includes(q) || (o.label && o.label.name.toLowerCase().includes(q)))) return false;
    if (filter === "whale") return o.maxDaySeats >= 50;
    if (filter === "big") return o.maxDaySeats >= 20;
    if (filter === "active") return o.currentEpochDays > 0;
    if (filter === "inactive") return o.currentEpochDays === 0;
    return true;
  });
  const key = sort || "totalSeats";
  list.sort((a, b) => {
    let c;
    if (key === "address") c = a.address.localeCompare(b.address);
    else if (key === "lastDate") c = a.lastDate.localeCompare(b.lastDate);
    else c = (a[key] || 0) - (b[key] || 0);
    if (c === 0) return b.totalSeats - a.totalSeats || b.totalCostDai - a.totalCostDai;
    return c * dir;
  });
  return json(res, {
    type, total: list.length, page, pageSize,
    items: list.slice((page - 1) * pageSize, page * pageSize),
    stats: {
      totalOperators: all.length,
      epochOperators: all.filter((o) => o.currentEpochDays > 0).length,
      whaleOperators: all.filter((o) => o.maxDaySeats >= 50).length,
      totalSeats: all.reduce((s, o) => s + o.totalSeats, 0),
      totalCostDai: all.reduce((s, o) => s + o.totalCostDai, 0),
      epoch: currentEpoch,
    },
  });
}

function latestCompletedDate() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  const d = new Date(now.getTime() - (mins < 12 * 60 + 5 ? DAY_MS : 0));
  return d.toISOString().slice(0, 10);
}
const DAY_MS = 86400 * 1000;

function shiftDate(date, days) {
  const t = Date.parse(date + "T00:00:00+08:00") + days * DAY_MS;
  return new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function startCollect(date) {
  let p = refreshing.get(date);
  if (!p) {
    p = collectDay(date).finally(() => refreshing.delete(date));
    refreshing.set(date, p);
  }
  return p;
}

async function ensureDayFile(date) {
  const file = path.join(DAYS_DIR, date + ".json");
  if (fs.existsSync(file)) return;
  console.log(`[auto] 缺少 ${date} 数据，开始采集…`);
  try {
    const day = await startCollect(date);
    console.log(`[auto] ${date} 采集完成：seats=${day.totals.seats} teams=${day.totals.teams}`);
  } catch (e) {
    console.error(`[auto] ${date} 采集失败：${e.message}`);
  }
}

async function backfillRecent(days = 7) {
  const latest = latestCompletedDate();
  for (let i = days - 1; i >= 0; i--) {
    await ensureDayFile(shiftDate(latest, -i));
  }
}

async function handleRefresh(req, res) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  let body = {};
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch (e) {
    return json(res, { error: "请求体不是合法 JSON" }, 400);
  }
  const date = body.date || latestCompletedDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(res, { error: "日期格式应为 YYYY-MM-DD" }, 400);
  try {
    const day = await startCollect(date);
    return json(res, { ok: true, date, seats: day.totals.seats, teams: day.totals.teams });
  } catch (e) {
    return json(res, { error: e.message || String(e) }, 500);
  }
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch (e) {
    rel = pathname;
  }
  if (rel === "/") rel = "/index.html";
  const filePath = path.normalize(path.join(PUBLIC, rel));
  if (!filePath.startsWith(PUBLIC)) return json(res, { error: "not found" }, 404);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    return json(res, { error: "not found" }, 404);
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Cache-Control": "no-cache",
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  const p = u.pathname;
  try {
    if (p === "/api/overview" && req.method === "GET") return json(res, buildOverview());
    if (p.startsWith("/api/day/") && req.method === "GET") {
      const date = decodeURIComponent(p.slice("/api/day/".length));
      return json(res, readDay(date));
    }
    if (p.startsWith("/api/address/") && req.method === "GET") {
      const addr = decodeURIComponent(p.slice("/api/address/".length));
      return json(res, addressInfo(addr));
    }
    if (p === "/api/wallets" && req.method === "GET") return handleWallets(u, res);
    if (p === "/api/refresh" && req.method === "POST") return await handleRefresh(req, res);
    if (p === "/api/health") return json(res, { ok: true, dates: listDates().length });
    if (p.startsWith("/api/")) return json(res, { error: "not found" }, 404);
    return serveStatic(req, res, p);
  } catch (e) {
    const status = e.statusCode || 500;
    if (status >= 500) console.error("[server]", e.message);
    return json(res, { error: e.message || String(e) }, status);
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`HELIX 抢烧情报站已启动：http://${HOST}:${PORT}`);
    console.log(`已收录 ${listDates().length} 天数据`);
    // 自动采集：启动时补齐最近 7 天缺失；之后每 5 分钟检查一次最新已结束窗口
    backfillRecent(7).catch((e) => console.error("[auto] 补采失败：", e.message));
    setInterval(() => {
      ensureDayFile(latestCompletedDate()).catch((e) => console.error("[auto] 巡检失败：", e.message));
    }, 5 * 60 * 1000);
  });
}

module.exports = { server, buildOverview, listDates, readDay, addressInfo, currentEpochInfo, epochOfDate, summarizeDay };
