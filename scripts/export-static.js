/**
 * 把当前数据构建成可部署到 GitHub Pages 的纯静态站点（dist/）。
 *
 *   node scripts/export-static.js
 *
 * 生成：
 *   dist/data/overview.json
 *   dist/data/days/YYYY-MM-DD.json
 *   dist/data/directory.json   全网钱包库（钱包 + 车头）
 *   dist/data/addresses.json   地址档案（近 14 天明细 + 全部周期汇总）
 * 前端静态模式下只读这些 JSON，不需要任何后端服务。
 */
const fs = require("fs");
const path = require("path");
const { buildOverview, listDates, readDay } = require("../server/index.js");
const { loadHistory } = require("../server/wallet-history.js");

const ROOT = path.join(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const DIST_DIR = path.join(ROOT, "dist");
const DATA_DIR = path.join(ROOT, "data");

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value), "utf8");
}

function buildDirectory(overview, h) {
  const labels = overview.labels || {};
  const epoch = overview.currentEpoch.epoch;
  const epochCount = (h.range.epochs || []).length;
  const historyMeta = {
    firstDate: h.range.firstDate,
    lastDate: h.range.lastDate,
    firstEpoch: h.range.firstEpoch,
    lastEpoch: h.range.lastEpoch,
    epochs: h.range.epochs || [],
    generatedAt: h.generatedAt,
    totalBurns: h.totals.burns,
  };
  const wallets = h.wallets.map((w) => {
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
  const operators = h.operators.map((o) => {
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
  const walletStats = {
    uniqueWallets: h.wallets.length,
    totalBurns: h.totals.burns,
    repeatWallets: h.wallets.filter((w) => w.burns >= 2).length,
    epochWallets: h.wallets.filter((w) => ((w.epochBurns || {})[epoch] || 0) > 0).length,
    totalOperators: h.operators.length,
    epoch,
    epochCount,
  };
  const operatorStats = {
    totalOperators: h.operators.length,
    epochOperators: h.operators.filter((o) => ((o.epochDays || {})[epoch] || 0) > 0).length,
    whaleOperators: h.operators.filter((o) => o.maxDaySeats >= 50).length,
    totalSeats: h.operators.reduce((s, o) => s + o.totalSeats, 0),
    totalCostDai: h.operators.reduce((s, o) => s + o.totalCostDai, 0),
    epoch,
    epochCount,
  };
  return {
    generatedAt: new Date().toISOString(),
    epoch,
    history: historyMeta,
    stats: { wallets: walletStats, operators: operatorStats },
    wallets,
    operators,
  };
}

function buildAddresses(days, h, labels) {
  const opDays = new Map();
  const seatDays = new Map();
  const push = (map, key, val) => {
    let arr = map.get(key);
    if (!arr) { arr = []; map.set(key, arr); }
    arr.push(val);
  };
  for (const day of days) {
    for (const team of day.teams) {
      push(opDays, team.operator, {
        date: day.date, seats: team.seats, txCount: team.txCount, avgPrice: team.avgPrice,
        totalCostDai: team.totalCost, costPerSeat: team.costPerSeat, gasPerSeat: team.gasPerSeat, level: team.level,
      });
    }
    for (const b of day.burns || []) {
      push(seatDays, b.wallet, { date: day.date, block: b.block, price: b.price, txHash: b.txHash, operator: b.operator });
    }
  }
  const hwMap = new Map((h.wallets || []).map((w) => [w.address, w]));
  const hoMap = new Map((h.operators || []).map((o) => [o.address, o]));
  const hrange = {
    firstDate: h.range.firstDate,
    lastDate: h.range.lastDate,
    firstEpoch: h.range.firstEpoch,
    lastEpoch: h.range.lastEpoch,
    epochs: h.range.epochs || [],
    epochCount: (h.range.epochs || []).length,
  };
  const addresses = {};
  const all = new Set([...opDays.keys(), ...seatDays.keys(), ...hwMap.keys(), ...hoMap.keys()]);
  for (const addr of all) {
    const od = opDays.get(addr) || [];
    const seats = seatDays.get(addr) || [];
    let operator = null;
    if (od.length) {
      const totals = {
        days: od.length,
        seats: od.reduce((s, d) => s + d.seats, 0),
        totalCostDai: od.reduce((s, d) => s + d.totalCostDai, 0),
        txCount: od.reduce((s, d) => s + d.txCount, 0),
      };
      totals.avgPrice = totals.seats ? od.reduce((s, d) => s + d.avgPrice * d.seats, 0) / totals.seats : 0;
      operator = { totals, days: od };
    }
    const hw = hwMap.get(addr) || null;
    const ho = hoMap.get(addr) || null;
    const history = (hw || ho) ? {
      range: hrange,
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
    } : null;
    addresses[addr] = { address: addr, label: labels[addr] || null, operator, seats, history };
  }
  return addresses;
}

(function main() {
  const dates = listDates();
  if (!dates.length) throw new Error("没有 data/days 数据，请先运行采集器");
  const h = loadHistory();
  if (!h || !Array.isArray(h.wallets)) {
    throw new Error("缺少 data/wallet-history.json，请先运行 node scripts/build-wallet-history.js");
  }
  const days = dates.map(readDay);
  const overview = buildOverview();
  const labels = overview.labels || {};

  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.cpSync(PUBLIC_DIR, DIST_DIR, { recursive: true });
  let html = fs.readFileSync(path.join(DIST_DIR, "index.html"), "utf8");
  if (!html.includes("window.HELIX_STATIC")) {
    html = html.replace('<script src="app.js"></script>', '<script>window.HELIX_STATIC = true;</script>\n<script src="app.js"></script>');
  }
  fs.writeFileSync(path.join(DIST_DIR, "index.html"), html, "utf8");
  fs.writeFileSync(path.join(DIST_DIR, ".nojekyll"), "");
  fs.mkdirSync(path.join(DIST_DIR, "data", "days"), { recursive: true });

  writeJson(path.join(DIST_DIR, "data", "overview.json"), overview);
  for (const date of dates) {
    fs.copyFileSync(path.join(DATA_DIR, "days", date + ".json"), path.join(DIST_DIR, "data", "days", date + ".json"));
  }
  const directory = buildDirectory(overview, h);
  writeJson(path.join(DIST_DIR, "data", "directory.json"), directory);
  const addresses = buildAddresses(days, h, labels);
  writeJson(path.join(DIST_DIR, "data", "addresses.json"), addresses);

  const size = (p) => (fs.statSync(p).size / 1048576).toFixed(2) + "MB";
  console.log(`[static] dist 构建完成：${dates.length} 天（${dates[0]} ~ ${dates[dates.length - 1]}）`);
  console.log(`[static] data/overview.json ${size(path.join(DIST_DIR, "data", "overview.json"))}`);
  console.log(`[static] data/directory.json ${size(path.join(DIST_DIR, "data", "directory.json"))} · 钱包 ${directory.wallets.length} / 车头 ${directory.operators.length}`);
  console.log(`[static] data/addresses.json ${size(path.join(DIST_DIR, "data", "addresses.json"))} · 地址 ${Object.keys(addresses).length}`);
  console.log(`[static] 静态站点目录：${DIST_DIR}`);
})(/* 运行入口，便于出错时直接退出 */);
