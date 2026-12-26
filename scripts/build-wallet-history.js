/**
 * 构建「全网钱包库」的全历史索引：扫描 LEDGER 从部署块到最新块的全部 burn 事件，
 * 按钱包 / 车队车头聚合，输出 data/wallet-history.json。
 *
 *   node scripts/build-wallet-history.js [--concurrency=4]
 *
 * 只读公共 RPC；不改动任何链上状态。首次全量扫描约 1500 个 5000-block 区间。
 * 之后每天的新增燃烧由 collector.js 调用 mergeDayIntoHistory 增量合并。
 */
const fs = require("fs");
const path = require("path");
const { rpc, rpcBatchSoft } = require("../server/rpc");

const ROOT = path.join(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const OUT_FILE = path.join(DATA_DIR, "wallet-history.json");

const LEDGER = "0x9e68f61e2615cc1d2c4a2d0026bfc1ebfdf68c1b";
const BURN_TOPIC = "0x16b309670cfc6e855d1def7ee55e395827e8a8694f4c701ffe0adbc7b75121cc";
const DEPLOY_BLOCK = 14922059; // Blockscout: LEDGER 创建区块
const CHUNK = 5000; // RPC 对 eth_getLogs 的单次区块上限
const EPOCH_BASE = "2026-12-21"; // E13D1
const DAY = 86400;

const hx = (n) => "0x" + n.toString(16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function epochOfDate(date) {
  const diff = Math.floor(
    (Date.parse(date + "T00:00:00+08:00") - Date.parse(EPOCH_BASE + "T00:00:00+08:00")) / 86400000
  );
  return { epoch: 13 + Math.floor(diff / 7), day: ((diff % 7) + 7) % 7 + 1 };
}

function dateOfTs(tsSeconds) {
  return new Date((Number(tsSeconds) + 8 * 3600) * 1000).toISOString().slice(0, 10);
}

function argValue(name, def) {
  const a = process.argv.slice(2).find((x) => x.startsWith("--" + name + "="));
  return a ? a.split("=").slice(1).join("=") : def;
}

(async () => {
  const t0 = Date.now();
  const concurrency = Math.max(1, Math.min(8, Number(argValue("concurrency", "4")) || 4));
  const startBlock = Number(argValue("start", String(DEPLOY_BLOCK)));
  const headNo = Number(BigInt(await rpc("eth_blockNumber", [])));
  const toBlock = Number(argValue("to", String(headNo)));
  if (!(startBlock >= 1 && toBlock >= startBlock)) throw new Error("区块范围不正确");
  console.log(`[history] 扫描 ${startBlock} → ${toBlock}（${toBlock - startBlock + 1} 块），chunk=${CHUNK}，并发=${concurrency}`);

  // 1) 分批扫描 burn 日志（只保留 wallet / tx / block）
  const ranges = [];
  for (let s = startBlock; s <= toBlock; s += CHUNK) ranges.push([s, Math.min(s + CHUNK - 1, toBlock)]);
  let cursor = 0, completed = 0;
  const logRows = [];
  let failed = [];
  const scanWorker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= ranges.length) break;
      const [a, b] = ranges[idx];
      let ok = false;
      for (let attempt = 1; attempt <= 5 && !ok; attempt++) {
        try {
          const logs = await rpc(
            "eth_getLogs",
            [{ address: LEDGER, topics: [BURN_TOPIC], fromBlock: hx(a), toBlock: hx(b) }],
            { timeoutMs: 30000 }
          );
          for (const l of logs || []) {
            const w = "0x" + String((l.topics && l.topics[1]) || "").slice(-40).toLowerCase();
            if (/^0x[0-9a-f]{40}$/.test(w) && l.transactionHash) {
              logRows.push({ wallet: w, tx: String(l.transactionHash).toLowerCase(), block: Number(BigInt(l.blockNumber)) });
            }
          }
          ok = true;
        } catch (e) {
          await sleep(300 * attempt);
        }
      }
      if (!ok) failed.push([a, b]);
      completed++;
      if (completed % 50 === 0) {
        console.log(`[scan] ${completed}/${ranges.length} chunk, logs=${logRows.length}, failed=${failed.length}, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => scanWorker()));

  // 对失败区间用更小的 1000-block 区间重试
  if (failed.length) {
    console.log(`[scan] 重试 ${failed.length} 个失败区间（切成 1000-block）`);
    for (const [a, b] of failed) {
      for (let s = a; s <= b; s += 1000) {
        const e = Math.min(s + 999, b);
        let ok = false;
        for (let attempt = 1; attempt <= 5 && !ok; attempt++) {
          try {
            const logs = await rpc(
              "eth_getLogs",
              [{ address: LEDGER, topics: [BURN_TOPIC], fromBlock: hx(s), toBlock: hx(e) }],
              { timeoutMs: 30000 }
            );
            for (const l of logs || []) {
              const w = "0x" + String((l.topics && l.topics[1]) || "").slice(-40).toLowerCase();
              if (/^0x[0-9a-f]{40}$/.test(w) && l.transactionHash) {
                logRows.push({ wallet: w, tx: String(l.transactionHash).toLowerCase(), block: Number(BigInt(l.blockNumber)) });
              }
            }
            ok = true;
          } catch (err) {
            await sleep(500 * attempt);
          }
        }
        if (!ok) throw new Error(`getLogs 失败且重试无效：${s}-${e}`);
      }
    }
  }
  console.log(`[history] 日志扫描完成：${logRows.length} 个 burn 席位，${((Date.now() - t0) / 1000).toFixed(0)}s`);
  if (!logRows.length) throw new Error("未找到 burn 日志");

  // 2) 取燃烧区块的时间戳（用于日期 / epoch）
  const blockNums = [...new Set(logRows.map((l) => l.block))].sort((a, b) => a - b);
  console.log(`[history] 燃烧区块 ${blockNums.length} 个，取区块头…`);
  const blockResults = await rpcBatchSoft(
    blockNums.map((n) => ({ method: "eth_getBlockByNumber", params: [hx(n), false] })),
    50,
    { timeoutMs: 30000 }
  );
  const blockTs = new Map();
  for (let i = 0; i < blockNums.length; i++) {
    const b = blockResults[i];
    if (b && b.timestamp) blockTs.set(blockNums[i], Number(BigInt(b.timestamp)));
  }
  for (let i = 0; i < blockNums.length; i++) {
    const n = blockNums[i];
    if (blockTs.has(n)) continue;
    for (let attempt = 0; attempt < 3 && !blockTs.has(n); attempt++) {
      try {
        const b = await rpc("eth_getBlockByNumber", [hx(n), false]);
        if (b && b.timestamp) blockTs.set(n, Number(BigInt(b.timestamp)));
      } catch (e) {
        await sleep(300);
      }
    }
  }
  const missingBlocks = blockNums.filter((n) => !blockTs.has(n));
  if (missingBlocks.length) throw new Error("缺少区块时间戳: " + missingBlocks.slice(0, 5).join(","));
  const blockDate = new Map(blockNums.map((n) => [n, dateOfTs(blockTs.get(n))]));

  // 3) 按交易分组并取回执（from / effectiveGasPrice / gasUsed）
  const txMap = new Map();
  for (const row of logRows) {
    let e = txMap.get(row.tx);
    if (!e) { e = { block: row.block, wallets: [] }; txMap.set(row.tx, e); }
    e.wallets.push(row.wallet);
  }
  const txHashes = [...txMap.keys()];
  console.log(`[history] 燃烧交易 ${txHashes.length} 笔，取回执…`);
  const receipts = await rpcBatchSoft(
    txHashes.map((h) => ({ method: "eth_getTransactionReceipt", params: [h] })),
    50,
    { timeoutMs: 60000 }
  );
  let missingReceipts = 0;
  for (let i = 0; i < txHashes.length; i++) {
    if (receipts[i]) continue;
    for (let attempt = 0; attempt < 3 && !receipts[i]; attempt++) {
      try {
        receipts[i] = await rpc("eth_getTransactionReceipt", [txHashes[i]], { timeoutMs: 30000 });
      } catch (e) { await sleep(300); }
    }
    if (!receipts[i]) missingReceipts++;
  }
  if (missingReceipts) throw new Error(`缺少 ${missingReceipts} 个 burn 交易回执`);
  console.log(`[history] 回执完成，开始聚合… (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

  // 4) 聚合钱包 / 车头
  const wallets = new Map();
  const operators = new Map();
  let totalBurns = 0;
  const includedDates = new Set();
  const epochSeats = {};

  for (let i = 0; i < txHashes.length; i++) {
    const rc = receipts[i];
    const e = txMap.get(txHashes[i]);
    const block = Number(BigInt(rc.blockNumber));
    const date = blockDate.get(block) || blockDate.get(e.block);
    if (!date) continue;
    const ep = epochOfDate(date).epoch;
    const seats = e.wallets.length;
    const from = String(rc.from).toLowerCase();
    const priceWei = BigInt(rc.effectiveGasPrice || "0x0");
    const gasUsed = BigInt(rc.gasUsed || "0x0");
    const price = Number(priceWei) / 1e9;
    const cost = Number(gasUsed * priceWei) / 1e18;
    if (!seats || !/^0x[0-9a-f]{40}$/.test(from)) continue;

    totalBurns += seats;
    includedDates.add(date);
    epochSeats[ep] = (epochSeats[ep] || 0) + seats;

    let o = operators.get(from);
    if (!o) {
      o = {
        address: from, days: new Set(), totalSeats: 0, totalCostDai: 0, weightedPriceSum: 0,
        txCount: 0, perDay: new Map(), firstDate: date, lastDate: date, lastBlock: block,
      };
      operators.set(from, o);
    }
    o.days.add(date);
    o.totalSeats += seats;
    o.totalCostDai += cost;
    o.weightedPriceSum += price * seats;
    o.txCount++;
    o.perDay.set(date, (o.perDay.get(date) || 0) + seats);
    if (date < o.firstDate) o.firstDate = date;
    if (block > o.lastBlock) { o.lastBlock = block; o.lastDate = date; }

    for (const wallet of e.wallets) {
      let w = wallets.get(wallet);
      if (!w) {
        w = {
          address: wallet, burns: 0, dates: new Set(), epochBurns: {}, operators: new Set(),
          firstDate: date, lastDate: date, lastBlock: 0, lastOperator: from, lastPrice: price,
        };
        wallets.set(wallet, w);
      }
      w.burns++;
      w.dates.add(date);
      w.epochBurns[ep] = (w.epochBurns[ep] || 0) + 1;
      w.operators.add(from);
      if (date < w.firstDate) w.firstDate = date;
      if (block > w.lastBlock) {
        w.lastBlock = block;
        w.lastDate = date;
        w.lastOperator = from;
        w.lastPrice = price;
      }
    }
  }
  if (!totalBurns) throw new Error("未聚合到任何燃烧记录");

  const walletArr = [...wallets.values()].map((w) => ({
    address: w.address,
    burns: w.burns,
    days: w.dates.size,
    firstDate: w.firstDate,
    lastDate: w.lastDate,
    firstEpoch: epochOfDate(w.firstDate).epoch,
    lastEpoch: epochOfDate(w.lastDate).epoch,
    epochBurns: w.epochBurns,
    operators: [...w.operators],
    lastOperator: w.lastOperator,
    lastPrice: w.lastPrice,
    lastBlock: w.lastBlock,
  })).sort((a, b) => b.burns - a.burns || b.lastDate.localeCompare(a.lastDate));

  const operatorArr = [...operators.values()].map((o) => {
    const epochDays = {};
    for (const d of o.days) {
      const ep = epochOfDate(d).epoch;
      epochDays[ep] = (epochDays[ep] || 0) + 1;
    }
    return {
      address: o.address,
      days: o.days.size,
      totalSeats: o.totalSeats,
      totalCostDai: o.totalCostDai,
      weightedPriceSum: o.weightedPriceSum,
      avgPrice: o.totalSeats ? o.weightedPriceSum / o.totalSeats : 0,
      txCount: o.txCount,
      maxDaySeats: Math.max(0, ...o.perDay.values()),
      firstDate: o.firstDate,
      lastDate: o.lastDate,
      epochDays,
    };
  }).sort((a, b) => b.totalSeats - a.totalSeats || b.totalCostDai - a.totalCostDai);

  const dates = [...includedDates].sort();
  const epochs = [...new Set(dates.map((d) => epochOfDate(d).epoch))].sort((a, b) => a - b);
  const out = {
    generatedAt: new Date().toISOString(),
    scan: {
      fromBlock: startBlock, toBlock, chainHeadAtScan: headNo, chunkSize: CHUNK,
      logs: logRows.length, burnTxs: txHashes.length, burnBlocks: blockNums.length,
    },
    range: {
      firstBlock: blockNums[0], lastBlock: blockNums[blockNums.length - 1],
      firstDate: dates[0], lastDate: dates[dates.length - 1],
      epochs, firstEpoch: epochs[0], lastEpoch: epochs[epochs.length - 1],
    },
    includedDates: dates,
    epochSeats,
    totals: {
      burns: totalBurns, wallets: walletArr.length, operators: operatorArr.length, burnTxs: txHashes.length,
    },
    wallets: walletArr,
    operators: operatorArr,
  };

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = OUT_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(out), "utf8");
  fs.renameSync(tmp, OUT_FILE);

  console.log(`[history] 完成：${dates[0]} ~ ${dates[dates.length - 1]}，epochs ${epochs.join(",")}`);
  console.log(`[history] 钱包 ${walletArr.length} 个，燃烧 ${totalBurns} 席，交易 ${txHashes.length} 笔，车头 ${operatorArr.length} 个`);
  console.log(`[history] 各 epoch 席位：${JSON.stringify(epochSeats)}`);
  console.log(`[history] 用时 ${((Date.now() - t0) / 1000).toFixed(0)}s → ${OUT_FILE}`);
})().catch((e) => {
  console.error("[history] 失败：", e.message);
  process.exit(1);
});
