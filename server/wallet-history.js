/**
 * 全网钱包库的全历史索引：读取 data/wallet-history.json，
 * 并把每日新采集的 day JSON 增量合并进去（由 collector 在成功采集一天后调用）。
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const HISTORY_FILE = path.join(ROOT, "data", "wallet-history.json");
const EPOCH_BASE = "2026-12-21"; // E13D1

let cache = { mtimeMs: 0, data: null };

function epochOfDate(date) {
  const diff = Math.floor(
    (Date.parse(date + "T00:00:00+08:00") - Date.parse(EPOCH_BASE + "T00:00:00+08:00")) / 86400000
  );
  return { epoch: 13 + Math.floor(diff / 7), day: ((diff % 7) + 7) % 7 + 1 };
}

function loadHistory() {
  try {
    const st = fs.statSync(HISTORY_FILE);
    if (!cache.data || st.mtimeMs !== cache.mtimeMs) {
      cache = { mtimeMs: st.mtimeMs, data: JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8")) };
    }
    return cache.data;
  } catch (e) {
    return null;
  }
}

function writeHistory(data) {
  const tmp = HISTORY_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data), "utf8");
  fs.renameSync(tmp, HISTORY_FILE);
  cache = { mtimeMs: 0, data: null };
}

/**
 * 把一天的采集结果合并进全历史索引。若 history 文件不存在或该日期已收录则不做任何事。
 * @param {object} day 由 collector.collectDay() 生成的 day JSON
 * @returns {boolean} 是否发生了合并
 */
function mergeDayIntoHistory(day) {
  const history = loadHistory();
  if (!history) return false;
  if (!day || !day.date || !Array.isArray(day.burns) || !day.totals) return false;
  if (!Array.isArray(history.wallets) || !Array.isArray(history.operators)) return false;
  if ((history.includedDates || []).includes(day.date)) return false;

  const ep = epochOfDate(day.date).epoch;
  const walletMap = new Map(history.wallets.map((w) => [w.address, w]));
  const operatorMap = new Map(history.operators.map((o) => [o.address, o]));

  for (const b of day.burns || []) {
    let w = walletMap.get(b.wallet);
    if (!w) {
      w = {
        address: b.wallet, burns: 0, days: 1, firstDate: day.date, lastDate: day.date,
        firstEpoch: ep, lastEpoch: ep, epochBurns: {}, operators: [],
        lastOperator: b.operator, lastPrice: b.price, lastBlock: b.block || 0,
      };
      walletMap.set(b.wallet, w);
    } else {
      if (day.date !== w.lastDate) w.days = (w.days || 0) + 1;
    }
    if (!w.epochBurns) w.epochBurns = {};
    if (!w.operators) w.operators = [];
    w.burns = (w.burns || 0) + 1;
    w.epochBurns[ep] = (w.epochBurns[ep] || 0) + 1;
    if (!w.operators.includes(b.operator)) w.operators.push(b.operator);
    if (day.date > w.lastDate || (day.date === w.lastDate && (b.block || 0) >= (w.lastBlock || 0))) {
      w.lastDate = day.date;
      w.lastBlock = b.block || 0;
      w.lastOperator = b.operator;
      w.lastPrice = b.price;
    }
    if (day.date < (w.firstDate || day.date)) w.firstDate = day.date;
    w.firstEpoch = Math.min(w.firstEpoch || ep, ep);
    w.lastEpoch = Math.max(w.lastEpoch || ep, ep);
  }

  for (const t of day.teams || []) {
    let o = operatorMap.get(t.operator);
    if (!o) {
      o = {
        address: t.operator, days: 1, totalSeats: 0, totalCostDai: 0, weightedPriceSum: 0,
        avgPrice: 0, txCount: 0, maxDaySeats: 0, firstDate: day.date, lastDate: day.date, epochDays: {},
      };
      operatorMap.set(t.operator, o);
    } else if (day.date !== o.lastDate) {
      o.days = (o.days || 0) + 1;
    }
    if (!o.epochDays) o.epochDays = {};
    o.totalSeats = (o.totalSeats || 0) + t.seats;
    o.totalCostDai = (o.totalCostDai || 0) + t.totalCost;
    o.weightedPriceSum = (o.weightedPriceSum || 0) + t.avgPrice * t.seats;
    o.txCount = (o.txCount || 0) + t.txCount;
    o.maxDaySeats = Math.max(o.maxDaySeats || 0, t.seats);
    o.epochDays[ep] = (o.epochDays[ep] || 0) + 1;
    o.avgPrice = o.totalSeats ? o.weightedPriceSum / o.totalSeats : 0;
    if (day.date > (o.lastDate || "")) o.lastDate = day.date;
    if (!o.firstDate || day.date < o.firstDate) o.firstDate = day.date;
  }

  history.epochSeats = history.epochSeats || {};
  history.epochSeats[ep] = (history.epochSeats[ep] || 0) + day.totals.seats;
  history.includedDates = [...(history.includedDates || []), day.date].sort();
  history.totals = history.totals || {};
  history.totals.burns = (history.totals.burns || 0) + day.totals.seats;
  history.totals.wallets = walletMap.size;
  history.totals.operators = operatorMap.size;
  history.totals.burnTxs = (history.totals.burnTxs || 0) + day.totals.burnTxs;
  history.range = history.range || {};
  history.range.lastDate = history.includedDates[history.includedDates.length - 1];
  history.range.epochs = [...new Set(history.includedDates.map((d) => epochOfDate(d).epoch))].sort((a, b) => a - b);
  history.range.lastEpoch = Math.max(history.range.lastEpoch || ep, ep);
  history.range.lastBlock = Math.max(history.range.lastBlock || 0, day.totals.lastBlock || 0);
  history.wallets = [...walletMap.values()];
  history.operators = [...operatorMap.values()];
  history.updatedAt = new Date().toISOString();

  writeHistory(history);
  return true;
}

module.exports = { HISTORY_FILE, epochOfDate, loadHistory, mergeDayIntoHistory };
