const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

function range(envVal, fallbackMin, fallbackMax) {
  if (!envVal) return [fallbackMin, fallbackMax];
  const [a, b] = envVal.split('-').map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a > b) {
    throw new Error(`Invalid range "${envVal}", expected "min-max"`);
  }
  return [a, b];
}

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

const ROWS_RANGE = range(process.env.BENCH_ROWS_RANGE, 5000, 50000);
const READS_RANGE = range(process.env.BENCH_READS_RANGE, 20000, 200000);
const PAUSE_RANGE = range(process.env.BENCH_PAUSE_SEC_RANGE, 2, 10);
const RECORD_BYTES_RANGE = range(process.env.BENCH_RECORD_BYTES_RANGE, 32, 256);

const MAX_MIN = Number(process.env.BENCH_MAX_MINUTES || 10);
const INTERVAL_MIN_RANGE = range(process.env.BENCH_INTERVAL_MIN_RANGE, 60, 120);
const CPU_PERCENT = Math.min(40, Math.max(1, Number(process.env.BENCH_CPU_PERCENT) || 40));
const WORK_SLICE_MS = 50;
const MAX_RESOURCE_SHARE = 0.4;
const INDEX_BYTES_PER_ROW = 150;
const PROCESS_BASE_BYTES = 150 * 1024 * 1024;
const BASE_DIR = process.env.BENCH_DIR || os.tmpdir();
const MARKER = '.bench-marker';
const PREFIX = 'bench_tmp_';

const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH ||
                 path.join(__dirname, '..', 'data');

function realPath(target) {
  const resolved = path.resolve(target);
  return fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
}

function isInside(target, parent) {
  const relative = path.relative(realPath(parent), realPath(target));
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

if (isInside(BASE_DIR, DATA_DIR)) {
  console.error('BENCH_DIR must not be inside the panel data directory. Aborting.');
  process.exit(1);
}

let currentDir = null;
let currentFd = null;
let sliceStart = 0;
let throttledMs = 0;

function cleanup(dir) {
  if (!dir) return;
  const ok = path.basename(dir).startsWith(PREFIX) &&
             fs.existsSync(path.join(dir, MARKER));
  if (!ok) return console.warn('Skipping delete (not created by this script):', dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

function readCgroup(file) {
  try {
    return fs.readFileSync(`/sys/fs/cgroup/${file}`, 'utf8').trim();
  } catch {
    return '';
  }
}

function availableCores() {
  let [quota, period] = readCgroup('cpu.max').split(' ').map(Number);
  if (!period) {
    quota = Number(readCgroup('cpu/cpu.cfs_quota_us'));
    period = Number(readCgroup('cpu/cpu.cfs_period_us'));
  }
  return quota > 0 && period > 0 ? quota / period : 1;
}

const CPU_SHARE = CPU_PERCENT * Math.min(1, availableCores());

const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

async function throttle() {
  const workedMs = Date.now() - sliceStart;
  if (workedMs < WORK_SLICE_MS) return;
  const restMs = workedMs * (100 - CPU_SHARE) / CPU_SHARE;
  const restStart = Date.now();
  await sleep(restMs / 1000);
  sliceStart = Date.now();
  throttledMs += sliceStart - restStart;
}

function limitRows(rows, recordBytes) {
  fs.mkdirSync(BASE_DIR, { recursive: true });
  const disk = fs.statfsSync(BASE_DIR);
  const freeMemory = process.availableMemory ? process.availableMemory() : os.freemem();
  const rowBytes = recordBytes * 2 + 150;
  return Math.min(
    rows,
    Math.floor(disk.bavail * disk.bsize * MAX_RESOURCE_SHARE / rowBytes),
    Math.floor((freeMemory * MAX_RESOURCE_SHARE - PROCESS_BASE_BYTES) / INDEX_BYTES_PER_ROW)
  );
}

async function prepare(rows, recordBytes) {
  const dir = fs.mkdtempSync(path.join(BASE_DIR, PREFIX));
  fs.writeFileSync(path.join(dir, MARKER), 'created-by-temp-storage-bench');
  currentDir = dir;

  const file = path.join(dir, 'sample.ndjson');
  const fd = currentFd = fs.openSync(file, 'w');
  const index = [];
  let pos = 0;
  for (let i = 0; i < rows; i++) {
    const buf = Buffer.from(JSON.stringify({
      id: i,
      name: `bench_user_${i}`,
      uuid: crypto.randomUUID(),
      usedGB: +(Math.random() * 100).toFixed(2),
      note: crypto.randomBytes(recordBytes).toString('hex'),
    }) + '\n');
    fs.writeSync(fd, buf);
    index.push([pos, buf.length]);
    pos += buf.length;
    await throttle();
  }
  closeCurrentFile();
  return { dir, file, index };
}

async function readRandom({ file, index }, reads) {
  const fd = currentFd = fs.openSync(file, 'r');
  let bytes = 0;
  for (let i = 0; i < reads; i++) {
    const [off, len] = index[Math.floor(Math.random() * index.length)];
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, off);
    JSON.parse(buf.toString());
    bytes += len;
    await throttle();
  }
  closeCurrentFile();
  return bytes;
}

function closeCurrentFile() {
  if (currentFd === null) return;
  fs.closeSync(currentFd);
  currentFd = null;
}

function removeCurrentData() {
  closeCurrentFile();
  cleanup(currentDir);
  currentDir = null;
}

function shutdown() { removeCurrentData(); process.exit(0); }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

async function runRound(round) {
  const reads = randomInt(...READS_RANGE);
  const recordBytes = randomInt(...RECORD_BYTES_RANGE);
  const rows = limitRows(randomInt(...ROWS_RANGE), recordBytes);
  if (rows < 1) return console.warn(`round ${round}: skipped, not enough free disk or memory`);

  try {
    sliceStart = Date.now();
    throttledMs = 0;
    const t0 = Date.now();
    const db = await prepare(rows, recordBytes);
    const t1 = Date.now();
    const writeRestMs = throttledMs;
    const bytes = await readRandom(db, reads);
    const t2 = Date.now();
    const rss = Math.round(process.memoryUsage().rss / 1048576);

    console.log(
      `round ${round}: rows=${rows} reads=${reads} recordBytes=${recordBytes} | ` +
      `write ${t1 - t0 - writeRestMs}ms | read ${t2 - t1 - (throttledMs - writeRestMs)}ms ` +
      `(${(bytes / 1048576).toFixed(1)}MB) | rss ${rss}MB`
    );
  } finally {
    removeCurrentData();
  }
}

async function runCycle() {
  const deadline = Date.now() + MAX_MIN * 60 * 1000;
  let round = 0;
  while (Date.now() < deadline) {
    await runRound(++round);
    await sleep(randomInt(...PAUSE_RANGE));
  }
}

(async () => {
  const [minInterval, maxInterval] = INTERVAL_MIN_RANGE;
  let waitMin = null;
  while (true) {
    try {
      await runCycle();
    } catch (error) {
      console.error('Cycle failed:', error.message);
    }
    const previousWaitMin = waitMin;
    do {
      waitMin = randomInt(minInterval, maxInterval);
    } while (waitMin === previousWaitMin && minInterval < maxInterval);
    const nextRun = new Date(Date.now() + waitMin * 60 * 1000);
    console.log(`Cycle finished. Next run in ${waitMin} min (${nextRun.toISOString()}).`);
    await sleep(waitMin * 60);
  }
})();
