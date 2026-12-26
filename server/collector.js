/**
 * 只读采集器：按 UTC+8 自然日读取 LEDGER burn 事件，按 tx.from 聚合为“车队”，
 * 并统计席位加权价格、gas 消耗、失败/重试燃气等信息。
 */
const fs = require("fs");
const path = require("path");
const { rpc, rpcBatchSoft } = require("./rpc");
const { mergeDayIntoHistory } = require("./wallet-history");

const ROOT = path.join(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const DAYS_DIR = path.join(DATA_DIR, "days");
const LABELS_FILE = path.join(DATA_DIR, "labels.json");

const LEDGER = "0x9e68f61e2615cc1d2c4a2d0026bfc1ebfdf68c1b";
const BURN_TOPIC = "0x16b309670cfc6e855d1def7ee55e395827e8a8694f4c701ffe0adbc7b75121cc";
const DAY = 86400;
const WINDOW_START_OFFSET = 11 * 3600 + 55 * 60; // 11:55 UTC+8
const WINDOW_END_OFFSET = 12 * 3600 + 5 * 60; // 12:05 UTC+8

const hx = (n) => "0x" + BigInt(n).toString(16);
const toNum = (x) => Number(BigInt(x));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadLabels() {
  try {
    return JSON.parse(fs.readFileSync(LABELS_FILE, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    return {};
  }
}

function levelOf(seats) {
  if (seats >= 50) return "巨鲸";
  if (seats >= 20) return "大型车队";
  if (seats >= 8) return "批量车队";
  if (seats >= 2) return "小队";
  return "散户";
}

function weightedQuantile(pairs, q) {
  if (!pairs.length) return null;
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  const total = sorted.reduce((s, x) => s + x[1], 0);
  if (!total) return null;
  if (q <= 0) return sorted[0][0];
  const target = total * q;
  let acc = 0;
  for (const [value, weight] of sorted) {
    acc += weight;
    if (acc >= target) return value;
  }
  return sorted[sorted.length - 1][0];
}

async function getBlock(n, full = false) {
  for (let i = 0; i < 3; i++) {
    try {
      const blk = await rpc("eth_getBlockByNumber", [hx(n), full]);
      if (blk) return blk;
    } catch (e) {}
    await sleep(150);
  }
  return null;
}

async function findBlockByTs(ts, latestNo) {
  let lo = 1, hi = latestNo;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const blk = await getBlock(mid, false);
    if (!blk) throw new Error("无法读取区块 " + mid);
    if (toNum(blk.timestamp) < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

async function getBurnLogs(fromBlock, toBlock, chunk = 4000) {
  const out = [];
  for (let s = fromBlock; s <= toBlock; s += chunk) {
    const e = Math.min(s + chunk - 1, toBlock);
    const logs = await rpc("eth_getLogs", [
      { address: LEDGER, topics: [BURN_TOPIC], fromBlock: hx(s), toBlock: hx(e) },
    ]);
    out.push(...logs);
    if (e < toBlock) await sleep(40);
  }
  return out;
}

async function collectDay(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("日期格式应为 YYYY-MM-DD");
  const dayStart = Math.floor(Date.parse(date + "T00:00:00+08:00") / 1000);
  const winStart = dayStart + WINDOW_START_OFFSET;
  const winEnd = dayStart + WINDOW_END_OFFSET;

  const latestNo = toNum(await rpc("eth_blockNumber", []));
  const head = await getBlock(latestNo, false);
  if (!head) throw new Error("无法读取最新区块");
  if (toNum(head.timestamp) < winEnd) {
    throw new Error(`${date} 的窗口尚未结束（需等到 12:05 UTC+8 之后）`);
  }

  const bStart = await findBlockByTs(winStart, latestNo);
  const bEndExclusive = await findBlockByTs(winEnd, latestNo);
  const bEnd = Math.max(bStart, bEndExclusive - 1);
  let logs = await getBurnLogs(bStart, bEnd);
  let scan = { mode: "window", fromBlock: bStart, toBlock: bEnd };

  if (!logs.length) {
    // 兜底：全天扫描
    const dStart = await findBlockByTs(dayStart, latestNo);
    const dEnd = Math.max(dStart, (await findBlockByTs(dayStart + DAY, latestNo)) - 1);
    logs = await getBurnLogs(dStart, dEnd);
    scan = { mode: "full-day", fromBlock: dStart, toBlock: dEnd };
  }
  if (!logs.length) throw new Error(date + " 未找到 burn 事件");

  // 按交易分组
  const byTx = new Map();
  for (const l of logs) {
    const h = String(l.transactionHash).toLowerCase();
    let e = byTx.get(h);
    if (!e) {
      e = { hash: l.transactionHash, logs: [] };
      byTx.set(h, e);
    }
    e.logs.push(l);
  }
  const hashes = [...byTx.keys()];

  const txs = await rpcBatchSoft(hashes.map((h) => ({ method: "eth_getTransactionByHash", params: [h] })));
  const rcs = await rpcBatchSoft(hashes.map((h) => ({ method: "eth_getTransactionReceipt", params: [h] })));

  const txRows = [];
  for (let i = 0; i < hashes.length; i++) {
    const tx = txs[i], rc = rcs[i];
    if (!tx || !rc) continue;
    const seats = byTx.get(hashes[i]).logs.length;
    if (!seats) continue;
    const effHex = rc.effectiveGasPrice || tx.gasPrice || "0x0";
    const priceWei = BigInt(effHex);
    const gasUsed = BigInt(rc.gasUsed || "0x0");
    const gasLimit = BigInt(tx.gas || tx.gasLimit || "0x0");
    const cost = Number(gasUsed * priceWei) / 1e18;
    const wallets = byTx.get(hashes[i]).logs
      .map((l) => (l.topics && l.topics[1] ? "0x" + String(l.topics[1]).slice(-40).toLowerCase() : null))
      .filter(Boolean);
    txRows.push({
      hash: tx.hash,
      from: String(tx.from).toLowerCase(),
      to: tx.to ? String(tx.to).toLowerCase() : null,
      block: toNum(rc.blockNumber),
      seats,
      wallets,
      price: Number(priceWei) / 1e9,
      gasUsed: Number(gasUsed),
      gasLimit: Number(gasLimit),
      cost,
      status: rc.status,
    });
  }
  if (!txRows.length) throw new Error(date + " 没有可用的 burn 交易回执");

  const burnBlockNums = [...new Set(txRows.map((t) => t.block))];
  const blockObjs = await rpcBatchSoft(
    burnBlockNums.map((b) => ({ method: "eth_getBlockByNumber", params: [hx(b), false] }))
  );
  const blockMap = new Map();
  burnBlockNums.forEach((b, i) => {
    if (blockObjs[i]) blockMap.set(b, blockObjs[i]);
  });
  for (const b of burnBlockNums) {
    if (!blockMap.has(b)) {
      const blk = await getBlock(b, false);
      if (blk) blockMap.set(b, blk);
    }
  }
  for (const t of txRows) {
    const blk = blockMap.get(t.block);
    t.timestamp = blk ? toNum(blk.timestamp) : null;
  }

  // 车队聚合（按 tx.from）
  const labels = loadLabels();
  const teamMap = new Map();
  for (const t of txRows) {
    let team = teamMap.get(t.from);
    if (!team) {
      team = {
        operator: t.from, seats: 0, txCount: 0, totalGas: 0, totalGasLimit: 0, totalCost: 0,
        weightedPriceSum: 0, minPrice: Infinity, maxPrice: 0, firstBlock: Infinity, lastBlock: 0, txs: [],
      };
    }
    team.seats += t.seats;
    team.txCount++;
    team.totalGas += t.gasUsed;
    team.totalGasLimit += t.gasLimit;
    team.totalCost += t.cost;
    team.weightedPriceSum += t.price * t.seats;
    team.minPrice = Math.min(team.minPrice, t.price);
    team.maxPrice = Math.max(team.maxPrice, t.price);
    team.firstBlock = Math.min(team.firstBlock, t.block);
    team.lastBlock = Math.max(team.lastBlock, t.block);
    team.txs.push({
      hash: t.hash, block: t.block, timestamp: t.timestamp, price: t.price,
      gasUsed: t.gasUsed, gasLimit: t.gasLimit, seats: t.seats, cost: t.cost,
    });
    teamMap.set(t.from, team);
  }
  const teams = [...teamMap.values()]
    .map((team) => {
      const lab = labels[team.operator] || null;
      return {
        operator: team.operator,
        name: lab ? lab.name : null,
        tags: lab && Array.isArray(lab.tags) ? lab.tags : [],
        level: levelOf(team.seats),
        seats: team.seats,
        txCount: team.txCount,
        avgPrice: team.weightedPriceSum / team.seats,
        minPrice: team.minPrice,
        maxPrice: team.maxPrice,
        gasPerSeat: team.totalGas / team.seats,
        gasLimitPerSeat: team.totalGasLimit / team.seats,
        costPerSeat: team.totalCost / team.seats,
        totalGas: team.totalGas,
        totalGasLimit: team.totalGasLimit,
        totalCost: team.totalCost,
        firstBlock: team.firstBlock,
        lastBlock: team.lastBlock,
        txs: team.txs.sort((a, b) => a.block - b.block || b.price - a.price),
      };
    })
    .sort((a, b) => b.seats - a.seats || b.totalCost - a.totalCost);

  const seatsTotal = txRows.reduce((s, t) => s + t.seats, 0);
  const totalCostDai = txRows.reduce((s, t) => s + t.cost, 0);
  const totalGas = txRows.reduce((s, t) => s + t.gasUsed, 0);
  const totalGasLimit = txRows.reduce((s, t) => s + t.gasLimit, 0);
  const pairs = txRows.map((t) => [t.price, t.seats]);
  const weighted = {
    min: weightedQuantile(pairs, 0),
    p25: weightedQuantile(pairs, 0.25),
    median: weightedQuantile(pairs, 0.5),
    p75: weightedQuantile(pairs, 0.75),
    p90: weightedQuantile(pairs, 0.9),
    max: weightedQuantile(pairs, 1),
  };
  const txMin = Math.min(...txRows.map((t) => t.price));
  const txMax = Math.max(...txRows.map((t) => t.price));

  // 燃烧块统计
  const blockAgg = new Map();
  for (const t of txRows) {
    let e = blockAgg.get(t.block);
    if (!e) {
      e = { block: t.block, timestamp: t.timestamp, seats: 0, burnTxCount: 0, minPrice: Infinity, maxPrice: 0 };
      blockAgg.set(t.block, e);
    }
    e.seats += t.seats;
    e.burnTxCount++;
    e.minPrice = Math.min(e.minPrice, t.price);
    e.maxPrice = Math.max(e.maxPrice, t.price);
  }
  const blocks = [...blockAgg.values()]
    .map((b) => {
      const blk = blockMap.get(b.block);
      return {
        block: b.block,
        timestamp: b.timestamp,
        gasUsed: blk ? toNum(blk.gasUsed) : null,
        gasLimit: blk ? toNum(blk.gasLimit) : null,
        txCount: blk ? blk.transactions.length : null,
        burnTxCount: b.burnTxCount,
        seats: b.seats,
        minPrice: b.minPrice,
        maxPrice: b.maxPrice,
      };
    })
    .sort((a, b) => a.block - b.block);
  const firstBlock = blocks[0];
  const lastBlock = blocks[blocks.length - 1];

  // 失败 / 重试燃气：窗口块（首块-1 ~ 末块+1）内非中签交易
  const firstB = Math.min(...txRows.map((t) => t.block));
  const lastB = Math.max(...txRows.map((t) => t.block));
  const winLo = Math.max(1, firstB - 1);
  const winHi = lastB + 1;
  const windowBlocks = [];
  for (let b = winLo; b <= winHi; b++) {
    let blk = blockMap.get(b);
    if (!blk) {
      const got = await getBlock(b, false);
      if (got) { blk = got; blockMap.set(b, got); }
    }
    if (blk) windowBlocks.push(blk);
  }
  const burnHashSet = new Set(txRows.map((t) => String(t.hash).toLowerCase()));
  const otherHashes = [];
  for (const blk of windowBlocks) {
    for (const h of blk.transactions || []) {
      const hh = String(h).toLowerCase();
      if (!burnHashSet.has(hh)) otherHashes.push(h);
    }
  }
  const knownTargets = new Set([LEDGER]);
  for (const t of txRows) if (t.to) knownTargets.add(t.to);
  const otherRcs = await rpcBatchSoft(
    otherHashes.map((h) => ({ method: "eth_getTransactionReceipt", params: [h] }))
  );
  let failedCost = 0, failedTxCount = 0, revertedCost = 0, revertedTxCount = 0;
  const failedFromSet = new Set();
  for (const rc of otherRcs) {
    if (!rc) continue;
    const to = rc.to ? String(rc.to).toLowerCase() : "";
    const reverted = rc.status !== "0x1";
    if (!knownTargets.has(to) && !reverted) continue;
    const gasUsed = BigInt(rc.gasUsed || "0x0");
    const eff = BigInt(rc.effectiveGasPrice || "0x0");
    const cost = Number(gasUsed * eff) / 1e18;
    failedCost += cost;
    failedTxCount++;
    failedFromSet.add(String(rc.from || "").toLowerCase());
    if (reverted) {
      revertedCost += cost;
      revertedTxCount++;
    }
  }

  // 燃烧钱包明细
  const burns = [];
  for (const t of txRows) {
    for (const w of t.wallets) {
      burns.push({ wallet: w, operator: t.from, txHash: t.hash, block: t.block, price: t.price });
    }
  }
  const uniqueWallets = new Set(burns.map((b) => b.wallet)).size;

  const tsList = txRows.map((t) => t.timestamp).filter((x) => x != null);
  const day = {
    date,
    generatedAt: new Date().toISOString(),
    source: {
      chainId: 6714,
      ledger: LEDGER,
      burnTopic: BURN_TOPIC,
      windowLocal: "11:55–12:05 UTC+8",
      scanMode: scan.mode,
    },
    scan,
    totals: {
      seats: seatsTotal,
      uniqueWallets,
      burnTxs: txRows.length,
      teams: teams.length,
      totalGas,
      totalGasLimit,
      totalCostDai,
      avgCostPerSeatDai: seatsTotal ? totalCostDai / seatsTotal : 0,
      weighted,
      txMin,
      txMax,
      firstBlock: firstBlock ? firstBlock.block : null,
      firstBlockSeats: firstBlock ? firstBlock.seats : null,
      firstBlockShare: firstBlock && seatsTotal ? firstBlock.seats / seatsTotal : null,
      lastBlock: lastBlock ? lastBlock.block : null,
      blockCount: blocks.length,
      durationSec: tsList.length ? Math.max(...tsList) - Math.min(...tsList) : null,
      failedCostDai: failedCost,
      failedTxCount,
      failedFromCount: failedFromSet.size,
      revertedCostDai: revertedCost,
      revertedTxCount,
      whaleTeams: teams.filter((t) => t.level === "巨鲸").length,
    },
    blocks,
    teams,
    prices: txRows.map((t) => ({ price: t.price, seats: t.seats })),
    burns,
  };

  fs.mkdirSync(DAYS_DIR, { recursive: true });
  const file = path.join(DAYS_DIR, date + ".json");
  fs.writeFileSync(file, JSON.stringify(day), "utf8");
  try {
    if (mergeDayIntoHistory(day)) console.log(`[history] 已把 ${date} 合并进全网钱包库`);
  } catch (e) {
    console.error(`[history] 合并 ${date} 失败：`, e.message);
  }
  return day;
}

module.exports = { collectDay, levelOf, loadLabels, DAYS_DIR, DATA_DIR };
