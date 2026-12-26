/**
 * 采集指定日期（UTC+8）的抢烧战报并写入 data/days/YYYY-MM-DD.json
 *   node scripts/collect.js --days=14 [--force]
 *   node scripts/collect.js 2026-12-12 2026-12-25 [--force]
 *   node scripts/collect.js 2026-12-25 [--force]
 */
const { collectDay } = require("../server/collector");
const fs = require("fs");
const path = require("path");

const DAYS_DIR = path.join(__dirname, "..", "data", "days");

function localDate(offsetDays = 0) {
  return new Date(Date.now() + 8 * 3600 * 1000 + offsetDays * 86400 * 1000).toISOString().slice(0, 10);
}

function shiftDate(date, days) {
  const t = Date.parse(date + "T00:00:00+08:00") + days * 86400 * 1000;
  return new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

(async () => {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const daysArg = args.find((a) => a.startsWith("--days="));
  let dates = [];

  if (daysArg) {
    const n = Math.max(1, Number(daysArg.split("=")[1]) || 14);
    const now = new Date(Date.now() + 8 * 3600 * 1000);
    const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    let end = localDate(0);
    if (mins < 12 * 60 + 5) end = localDate(-1);
    for (let i = n - 1; i >= 0; i--) dates.push(shiftDate(end, -i));
  } else {
    const plain = args.filter((a) => !a.startsWith("--"));
    if (plain.length === 1) {
      dates = [plain[0]];
    } else if (plain.length >= 2) {
      let d = plain[0];
      const end = plain[1];
      let guard = 0;
      while (d <= end && guard < 400) {
        dates.push(d);
        d = shiftDate(d, 1);
        guard++;
      }
    } else {
      console.error("用法：node scripts/collect.js --days=14 [--force] | <from> <to> [--force] | <date> [--force]");
      process.exit(1);
    }
  }

  fs.mkdirSync(DAYS_DIR, { recursive: true });
  let ok = 0, skip = 0, fail = 0;
  for (const date of dates) {
    const file = path.join(DAYS_DIR, date + ".json");
    if (fs.existsSync(file) && !force) {
      console.log(date, "已存在，跳过");
      skip++;
      continue;
    }
    try {
      const t0 = Date.now();
      const day = await collectDay(date);
      const t = day.totals;
      console.log(
        date,
        "OK",
        `seats=${t.seats}`,
        `teams=${t.teams}`,
        `txs=${t.burnTxs}`,
        `cost=${t.totalCostDai.toFixed(2)} DAI`,
        `failed=${t.failedCostDai.toFixed(2)} DAI`,
        `(${((Date.now() - t0) / 1000).toFixed(1)}s)`
      );
      ok++;
    } catch (e) {
      console.error(date, "ERR", e.message);
      fail++;
    }
  }
  console.log(`done: ok=${ok} skip=${skip} fail=${fail} / total=${dates.length}`);
  if (fail > 0) process.exitCode = 1;
})();
