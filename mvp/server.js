/**
 * server.js v0.6 · 2026-12-01
 * mvp-v0.9：用户第三轮试用反馈——单任务文献上限 60 → 100 篇（multer array 限制与两处校验同步）。
 * 保留 v0.5 去费用化（health 无费用字段、usage 仅调用量）与 v0.4 任务 name 字段及 v0.3 基线
 * （V1 24h 自动清理、V2 45min 硬超时看门狗、V5 重复哈希去重、V6 重启续跑、V7 删除失败告警、
 * V3 HTML 导出、V12/V10 展示字段）。
 */
import express from 'express';
import multer from 'multer';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import {
  AppError,
  CHARS_TO_TOKENS,
  FOLLOWUP_LIMIT,
  answerQuestion,
  buildHtmlReport,
  buildMarkdown,
  buildReport,
  precheckUpload,
  runPipeline,
  statusLabel,
} from './pipeline.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// MVP_DATA_DIR 仅用于隔离自测/运维迁移；默认仍是 mvp/data。
const DATA_DIR = process.env.MVP_DATA_DIR
  ? path.resolve(String(process.env.MVP_DATA_DIR))
  : path.join(__dirname, 'data');
const TASKS_DIR = path.join(DATA_DIR, 'tasks');
const REPORTS_DIR = path.join(DATA_DIR, 'reports');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const TMP_DIR = path.join(DATA_DIR, 'tmp');
const CLEANUP_LOG = path.join(DATA_DIR, 'cleanup.log');
const PUBLIC_DIR = path.join(__dirname, 'public');

const ID_RE = /^[a-zA-Z0-9_-]{6,80}$/;
const ACTIVE_STATUSES = new Set(['draft', 'parsing', 'extracting', 'gapping', 'topics']);

/* ============================================================
 * 配置与 API Key（只读环境变量/文件，绝不输出 Key 值）
 * ============================================================ */

function parseEnvContent(content) {
  const out = {};
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

function loadApiKey() {
  const fromEnv = String(process.env.DEEPSEEK_API_KEY || '').trim();
  if (fromEnv) return { key: fromEnv, source: '环境变量 DEEPSEEK_API_KEY' };
  for (const name of ['.env', '.env.txt']) {
    const file = path.join(__dirname, name);
    try {
      if (!fs.existsSync(file)) continue;
      const obj = parseEnvContent(fs.readFileSync(file, 'utf8'));
      const key = String(obj.DEEPSEEK_API_KEY || '').trim();
      if (key) return { key, source: name };
    } catch {
      /* 文件读取失败则继续尝试下一个 */
    }
  }
  return { key: '', source: null };
}

const { key: API_KEY, source: API_KEY_SOURCE } = loadApiKey();

function positiveIntEnv(name, fallback) {
  const n = Number.parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function positiveNumberEnv(name, fallback) {
  const n = Number.parseFloat(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const PORT = positiveIntEnv('PORT', 3000);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_DOC_CHARS = positiveIntEnv('MAX_DOC_CHARS', 0);

/* ---------- M1 运维配置（可用环境变量注入，供测试/运维） ---------- */
const CLEANUP_INTERVAL_MIN = positiveNumberEnv('CLEANUP_INTERVAL_MIN', 10);
const RETENTION_HOURS = positiveNumberEnv('DATA_RETENTION_HOURS', 24);
const TASK_TIMEOUT_MIN = positiveNumberEnv('TASK_TIMEOUT_MIN', 45);
const WATCHDOG_INTERVAL_SEC = positiveNumberEnv('WATCHDOG_INTERVAL_SEC', 30);

/* ============================================================
 * 基础工具
 * ============================================================ */

function short(s, n = 200) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatDateTime(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
    d.getMinutes()
  )}`;
}

function fixUploadName(name) {
  const s = String(name || '');
  if (!/[\u0080-ÿ]/.test(s)) return s;
  try {
    const decoded = Buffer.from(s, 'latin1').toString('utf8');
    if (!decoded.includes('�') && /[一-鿿]/.test(decoded)) return decoded;
  } catch {
    /* ignore */
  }
  return s;
}

async function ensureDirs() {
  for (const dir of [DATA_DIR, TASKS_DIR, REPORTS_DIR, UPLOADS_DIR, TMP_DIR, PUBLIC_DIR]) {
    await fsp.mkdir(dir, { recursive: true });
  }
}

async function writeJsonAtomic(file, obj) {
  const data = JSON.stringify(obj, null, 2);
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  await fsp.writeFile(tmp, data, 'utf8');

  // Windows 下并发读取（前端轮询）时，覆盖式 rename 可能短暂返回 EPERM/EBUSY；重试后回退为直接写入。
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await fsp.rename(tmp, file);
      return;
    } catch (e) {
      if (!['EPERM', 'EACCES', 'EBUSY', 'EEXIST'].includes(e?.code)) throw e;
      await new Promise((r) => setTimeout(r, 60 * (attempt + 1)));
    }
  }
  try {
    await fsp.writeFile(file, data, 'utf8');
  } finally {
    await fsp.unlink(tmp).catch(() => {});
  }
}

const saveChains = new Map();
/** V2：正在本进程内运行的任务与超时中止标记 */
const runningTasks = new Set();
const abortFlags = new Map();
const cleanupTimerState = { timer: null };
const watchdogTimerState = { timer: null };
function queueSave(key, fn) {
  const prev = saveChains.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const stored = run.catch(() => {});
  saveChains.set(key, stored);
  run.then(
    () => {
      if (saveChains.get(key) === stored) saveChains.delete(key);
    },
    () => {
      if (saveChains.get(key) === stored) saveChains.delete(key);
    }
  );
  return run;
}

const taskFile = (id) => path.join(TASKS_DIR, `${id}.json`);
const reportFile = (id) => path.join(REPORTS_DIR, `${id}.json`);
const uploadMetaFile = (id) => path.join(UPLOADS_DIR, id, 'meta.json');

async function readJson(file) {
  const raw = await fsp.readFile(file, 'utf8');
  return JSON.parse(raw);
}

async function loadTask(id) {
  if (!ID_RE.test(String(id || ''))) return null;
  try {
    return await readJson(taskFile(id));
  } catch {
    return null;
  }
}

async function loadUpload(id) {
  if (!ID_RE.test(String(id || ''))) return null;
  try {
    return await readJson(uploadMetaFile(id));
  } catch {
    return null;
  }
}

function saveTask(task) {
  task.updatedAt = new Date().toISOString();
  task.statusLabel = statusLabel(task.status);
  return queueSave(`task:${task.id}`, async () => {
    await writeJsonAtomic(taskFile(task.id), task);
    if (task.report) {
      await writeJsonAtomic(reportFile(task.id), task.report);
    }
  });
}

function saveUpload(upload) {
  upload.updatedAt = new Date().toISOString();
  return queueSave(`upload:${upload.id}`, () => writeJsonAtomic(uploadMetaFile(upload.id), upload));
}

function usagePublic(task) {
  const u = task?.usage || {};
  const inputTokens =
    (u.promptTokens || 0) + (u.estimatedPromptTokens || 0) || Math.round((u.chars || 0) * CHARS_TO_TOKENS);
  const outputTokens = (u.completionTokens || 0) + (u.estimatedCompletionTokens || 0);
  const totalTokens = u.totalTokens || inputTokens + outputTokens;
  // 仅暴露调用量计数；旧任务 JSON 中的费用字段不随接口返回。
  return {
    chars: u.chars || 0,
    calls: u.calls || 0,
    promptTokens: u.promptTokens || 0,
    completionTokens: u.completionTokens || 0,
    estimatedPromptTokens: u.estimatedPromptTokens || 0,
    estimatedCompletionTokens: u.estimatedCompletionTokens || 0,
    inputTokens,
    outputTokens,
    totalTokens,
    estimatedTokens: totalTokens,
  };
}

function publicUpload(upload) {
  const files = (upload.files || []).map((f) => ({
    index: f.index,
    name: f.name,
    size: f.size,
    status: f.status,
    reason: f.reason || '',
    advice: f.advice || '',
    notice: f.notice || '',
    pages: f.pages || 0,
    chars: f.chars || 0,
  }));
  return {
    id: upload.id,
    done: Boolean(upload.done),
    passed: files.filter((f) => f.status === 'ok').length,
    failed: files.filter((f) => f.status === 'failed').length,
    files,
  };
}

function publicTask(task, { detail = false } = {}) {
  const base = {
    id: task.id,
    name: String(task.name || '').trim() || '未命名任务',
    status: task.status,
    statusLabel: statusLabel(task.status),
    progress: task.progress || 0,
    statusText: task.statusText || '',
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    fileCount: (task.files || []).length,
    okCount: (task.files || []).filter((f) => f.status === 'ok').length,
    docTotal: task.docTotal || 0,
    docDone: task.docDone || 0,
    note: task.note || '',
    hasReport: Boolean(task.report),
    reportMode: task.report?.mode || null,
    reliableGapCount: task.gap?.reliableGapCount ?? null,
    followupCount: task.followups?.count || 0,
    followupLimit: FOLLOWUP_LIMIT,
    startedAt: task.startedAt || task.createdAt,
    timedOut: Boolean(task.timedOut),
    usage: usagePublic(task),
  };
  if (!detail) return base;

  return {
    ...base,
    files: (task.files || []).map((f) => ({
      index: f.index,
      name: f.name,
      size: f.size,
      status: f.status,
      reason: f.reason || '',
      advice: f.advice || '',
      notice: f.notice || '',
      pages: f.pages || 0,
      chars: f.chars || 0,
    })),
    docs: (task.docs || []).map((d) => ({
      index: d.index,
      name: d.name,
      author: d.author || '',
      title: d.title,
      year: d.year,
      numPages: d.numPages,
      chars: d.chars,
      findingsCount: d.findingsCount || 0,
      methods: d.methods || '',
      limitations: d.limitations || '',
      error: d.error || '',
    })),
    stages: task.stages || [],
    evidenceCount: (task.evidence || []).length,
    usage: usagePublic(task),
    error: task.error || '',
  };
}

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ============================================================
 * 上传与预检
 * ============================================================ */

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, TMP_DIR),
  filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}.upload`),
});

const uploader = multer({
  storage,
  limits: {
    fileSize: 80 * 1024 * 1024,
    files: 60,
  },
});

async function quickCheck(file, name) {
  if (!/\.pdf$/i.test(name)) {
    return {
      ok: false,
      reason: '非 PDF 文件（扩展名不是 .pdf）',
      advice: '请把文件转换为 PDF 后重新上传',
    };
  }
  if (file.size > 50 * 1024 * 1024) {
    return {
      ok: false,
      reason: `文件超过 50MB 上限（${(file.size / 1048576).toFixed(1)}MB）`,
      advice: '请压缩 PDF 或拆分后重新上传',
    };
  }
  let buf = Buffer.alloc(0);
  try {
    const fh = await fsp.open(file.path, 'r');
    try {
      const tmp = Buffer.alloc(1024);
      const { bytesRead } = await fh.read(tmp, 0, tmp.length, 0);
      buf = tmp.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  } catch {
    return {
      ok: false,
      reason: '读取上传文件失败',
      advice: '请重新选择文件后上传',
    };
  }
  if (!buf.toString('latin1').includes('%PDF-')) {
    return {
      ok: false,
      reason: '文件内容不是有效的 PDF（可能只是把扩展名改成了 .pdf）',
      advice: '请提供原始 PDF 文件，或先用办公软件「导出为 PDF」',
    };
  }
  return { ok: true };
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hasher = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hasher.update(chunk));
    stream.on('end', () => resolve(hasher.digest('hex')));
  });
}

/** V5：不同批次 24h 内相同内容 → 提示（不阻断） */
async function findRecentDuplicateHash(hash, excludeUploadId) {
  const cutoff = Date.now() - 24 * 3600 * 1000;
  const entries = await fsp.readdir(UPLOADS_DIR).catch(() => []);
  for (const id of entries) {
    if (id === excludeUploadId || !ID_RE.test(id)) continue;
    try {
      const meta = await readJson(uploadMetaFile(id));
      if (!meta?.createdAt || new Date(meta.createdAt).getTime() < cutoff) continue;
      const hit = (meta.files || []).find((f) => f.hash && f.hash === hash && f.status !== 'failed');
      if (hit) return { uploadId: id, name: hit.name };
    } catch {
      /* 跳过损坏/缺失的上传记录 */
    }
  }
  return null;
}

async function cleanupTempFiles(req) {
  for (const f of req.files || []) {
    try {
      await fsp.unlink(f.path);
    } catch {
      /* ignore */
    }
  }
}

/* ============================================================
 * Express 应用
 * ============================================================ */

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

/* ---------- 健康检查 ---------- */
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'AI 研究缺口挖掘助手 MVP',
    time: new Date().toISOString(),
    apiKeyLoaded: Boolean(API_KEY),
    apiKeySource: API_KEY ? API_KEY_SOURCE : null,
    ops: {
      cleanupIntervalMin: CLEANUP_INTERVAL_MIN,
      retentionHours: RETENTION_HOURS,
      taskTimeoutMin: TASK_TIMEOUT_MIN,
      watchdogIntervalSec: WATCHDOG_INTERVAL_SEC,
    },
  });
});

/* ---------- 上传 + 逐文件预检 ---------- */
app.post(
  '/api/uploads',
  uploader.array('files', 100),
  asyncRoute(async (req, res) => {
    const files = req.files || [];
    if (!files.length) {
      throw new AppError('没有收到文件，请选择 PDF 后重试。', 400);
    }
    if (files.length > 100) {
      throw new AppError('单任务最多 100 篇文献，请拆分为多个任务后上传。', 400);
    }

    const uploadId = crypto.randomUUID();
    const uploadDir = path.join(UPLOADS_DIR, uploadId);
    await fsp.mkdir(path.join(uploadDir, 'source'), { recursive: true });

    const metaFiles = [];
    const seenHashes = new Map();
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const name = fixUploadName(f.originalname);
        const qc = await quickCheck(f, name);
        const dest = path.join(uploadDir, 'source', `${i}.pdf`);
        let status = qc.ok ? 'pending' : 'failed';
        let reason = qc.reason || '';
        let advice = qc.advice || '';
        let notice = '';
        let hash = '';

        if (qc.ok) {
          try {
            hash = await hashFile(f.path);
          } catch {
            status = 'failed';
            reason = '读取文件内容失败，无法计算重复校验值';
            advice = '请重新选择文件后上传；若反复失败，请检查磁盘或安全软件是否拦截';
            await fsp.unlink(f.path).catch(() => {});
          }
          if (status !== 'failed') {
            const first = seenHashes.get(hash);
            if (first) {
              // V5：同批内容相同 → 仅保留首篇，其余标失败。
              status = 'failed';
              reason = `与第 ${first.index + 1} 篇《${first.name}》内容相同，已跳过`;
              advice = '同一篇文献只需上传一次；请删除重复文件后再开始分析';
              await fsp.unlink(f.path).catch(() => {});
            } else {
              const prev = await findRecentDuplicateHash(hash, uploadId);
              if (prev) {
                notice = `24 小时内已上传过相同内容（《${prev.name}》），本批仍按独立文件处理。`;
              }
              seenHashes.set(hash, { index: i, name });
              await fsp.rename(f.path, dest);
            }
          }
        } else {
          await fsp.unlink(f.path).catch(() => {});
        }

        metaFiles.push({
          index: i,
          name,
          size: f.size,
          hash,
          status,
          reason,
          advice,
          notice,
          pages: 0,
          chars: 0,
          avgChars: 0,
          textFile: '',
        });
      }
    } catch (e) {
      await cleanupTempFiles(req);
      await fsp.rm(uploadDir, { recursive: true, force: true }).catch(() => {});
      throw new AppError(`保存上传文件失败：${short(e?.message || e, 160)}`, 500);
    }

    const upload = {
      id: uploadId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      done: false,
      taskId: null,
      files: metaFiles,
    };
    await saveUpload(upload);

    setImmediate(() => {
      precheckUpload(upload, { uploadDir, save: saveUpload, concurrency: 2 })
        .then(() => {
          const passed = upload.files.filter((f) => f.status === 'ok').length;
          const failed = upload.files.filter((f) => f.status === 'failed').length;
          console.log(`[upload ${uploadId}] 预检完成：通过 ${passed}，失败 ${failed}`);
        })
        .catch((e) => {
          upload.done = true;
          upload.precheckError = short(e?.message || e, 300);
          for (const f of upload.files) {
            if (f.status === 'pending' || f.status === 'parsing') {
              f.status = 'failed';
              f.reason = '预检过程异常中断，请重新上传该文件';
              f.advice = '请检查文件是否可正常打开；若反复失败，尝试另存为 PDF 后重传';
            }
          }
          saveUpload(upload).catch(() => {});
          console.error(`[upload ${uploadId}] 预检异常：${short(e?.message || e, 200)}`);
        });
    });

    res.status(201).json(publicUpload(upload));
  })
);

app.get(
  '/api/uploads/:id',
  asyncRoute(async (req, res) => {
    const upload = await loadUpload(req.params.id);
    if (!upload) throw new AppError('预检记录不存在或已过期，请重新上传。', 404);
    res.json(publicUpload(upload));
  })
);

/* ---------- 创建任务并启动流水线 ---------- */
app.post(
  '/api/tasks',
  asyncRoute(async (req, res) => {
    const uploadId = String(req.body?.uploadId || '').trim();
    if (!uploadId) throw new AppError('缺少 uploadId，请先上传文献。', 400);
    const upload = await loadUpload(uploadId);
    if (!upload) throw new AppError('上传批次不存在，请重新上传。', 404);
    if (!upload.done) throw new AppError('文献仍在预检中，请等待预检完成后再开始分析。', 409);
    if (upload.taskId) throw new AppError('该批文献已经创建过任务，请勿重复提交。', 409);

    const total = (upload.files || []).length;
    const passed = (upload.files || []).filter((f) => f.status === 'ok');
    if (total < 3) {
      throw new AppError('至少需要 3 篇文献（建议同主题 10 篇以上）。请补充文献后重新上传。', 400);
    }
    if (total > 100) {
      throw new AppError('单任务最多 100 篇文献，请拆分为多个任务后分别提交。', 400);
    }
    if (passed.length < 3) {
      throw new AppError(
        `通过预检的文献只有 ${passed.length} 篇，至少需要 3 篇。请移除失败文件并补充文献。`,
        400
      );
    }

    const now = new Date();
    const taskId = `t_${crypto.randomUUID()}`;
    const name = String(req.body?.name || '').trim().slice(0, 60) || '未命名任务';
    const task = {
      id: taskId,
      name,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      startedAt: now.toISOString(),
      uploadId,
      status: 'draft',
      statusLabel: statusLabel('draft'),
      progress: 0,
      statusText: '任务已创建，等待开始分析…',
      files: upload.files.map((f) => ({
        index: f.index,
        name: f.name,
        size: f.size,
        hash: f.hash || '',
        notice: f.notice || '',
        status: f.status,
        reason: f.reason || '',
        advice: f.advice || '',
        pages: f.pages || 0,
        chars: f.chars || 0,
        textFile: f.textFile || '',
      })),
      docs: [],
      evidence: [],
      gap: null,
      topics: [],
      summaryPoints: [],
      summaryEvidence: [],
      writingAdvice: null,
      lowConfidence: [],
      expansionSuggestions: [],
      reliableGapCount: null,
      followups: { count: 0, messages: [] },
      usage: {
        chars: 0,
        calls: 0,
        promptTokens: 0,
        completionTokens: 0,
        estimatedPromptTokens: 0,
        estimatedCompletionTokens: 0,
        totalTokens: 0,
      },
      stages: [],
      unverifiedFindings: 0,
      timedOut: false,
      note: '',
      error: '',
      report: null,
    };

    upload.taskId = taskId;
    await saveUpload(upload);
    await saveTask(task);

    const uploadDir = path.join(UPLOADS_DIR, uploadId);
    console.log(
      `[${taskId}] 任务创建：${passed.length}/${total} 篇通过预检` +
        (MAX_DOC_CHARS ? `，单篇截断 ${MAX_DOC_CHARS} 字符` : '')
    );

    runningTasks.add(taskId);
    abortFlags.delete(taskId);
    setImmediate(() => {
      runPipeline(task, {
        saveTask,
        uploadDir,
        apiKey: API_KEY,
        maxDocChars: MAX_DOC_CHARS,
        timeoutMinutes: TASK_TIMEOUT_MIN,
        isAborted: () => abortFlags.get(taskId) === true,
        log: (msg) => console.log(msg),
      })
        .catch(async (e) => {
          console.error(`[${taskId}] 流水线异常：${short(e?.message || e, 240)}`);
          try {
            const current = (await loadTask(taskId)) || task;
            if (ACTIVE_STATUSES.has(current.status)) {
              const timedOut = abortFlags.get(taskId) === true;
              current.status = 'failed';
              current.statusLabel = statusLabel('failed');
              current.statusText = '分析结束 · 任务失败';
              current.timedOut = timedOut;
              current.note = timedOut
                ? `任务超时（超过 ${TASK_TIMEOUT_MIN} 分钟硬上限），已停止后续分析。`
                : `任务失败：${short(e?.message || e, 240)}`;
              current.error = short(current.note, 300);
              current.report = null;
              await saveTask(current);
            }
          } catch {
            /* ignore */
          }
        })
        .finally(() => {
          runningTasks.delete(taskId);
          abortFlags.delete(taskId);
        });
    });

    res.status(202).json(publicTask(task, { detail: true }));
  })
);

/* ---------- 任务列表 / 详情 ---------- */
app.get(
  '/api/tasks',
  asyncRoute(async (req, res) => {
    const entries = await fsp.readdir(TASKS_DIR).catch(() => []);
    const tasks = [];
    for (const name of entries) {
      if (!name.endsWith('.json')) continue;
      try {
        const task = await readJson(path.join(TASKS_DIR, name));
        tasks.push(publicTask(task));
      } catch {
        /* 跳过损坏文件 */
      }
    }
    tasks.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.json({ tasks });
  })
);

app.get(
  '/api/tasks/:id',
  asyncRoute(async (req, res) => {
    const task = await loadTask(req.params.id);
    if (!task) throw new AppError('任务不存在或已删除。', 404);
    res.json(publicTask(task, { detail: true }));
  })
);

app.get(
  '/api/tasks/:id/report',
  asyncRoute(async (req, res) => {
    const task = await loadTask(req.params.id);
    if (!task) throw new AppError('任务不存在或已删除。', 404);
    if (!task.report) {
      if (task.status === 'failed') {
        throw new AppError(`任务失败，没有可查看的报告：${task.error || task.note || '未知原因'}`, 409);
      }
      throw new AppError(`报告尚未生成（当前状态：${statusLabel(task.status)}）。`, 409);
    }
    res.json(task.report);
  })
);

/* ---------- 追问 ---------- */
app.get(
  '/api/tasks/:id/followups',
  asyncRoute(async (req, res) => {
    const task = await loadTask(req.params.id);
    if (!task) throw new AppError('任务不存在或已删除。', 404);
    res.json({
      count: task.followups?.count || 0,
      limit: FOLLOWUP_LIMIT,
      messages: task.followups?.messages || [],
    });
  })
);

app.post(
  '/api/tasks/:id/followups',
  asyncRoute(async (req, res) => {
    const task = await loadTask(req.params.id);
    if (!task) throw new AppError('任务不存在或已删除。', 404);
    const question = String(req.body?.question || '').trim();
    if (!question) throw new AppError('请输入问题后再追问。', 400);
    if (question.length > 500) throw new AppError('问题太长，请控制在 500 字以内。', 400);

    try {
      const result = await answerQuestion(task, question, {
        apiKey: API_KEY,
        saveTask,
        log: (msg) => console.log(msg),
      });
      res.json(result);
    } catch (e) {
      await saveTask(task).catch(() => {});
      throw e;
    }
  })
);

/* ---------- 导出 Markdown ---------- */
app.get(
  '/api/tasks/:id/export',
  asyncRoute(async (req, res) => {
    const task = await loadTask(req.params.id);
    if (!task) throw new AppError('任务不存在或已删除。', 404);
    if (!task.report) throw new AppError('报告尚未生成，无法导出。', 409);
    const markdown = buildMarkdown(task.report);
    const filename = `研究缺口分析报告_${task.id.slice(0, 12)}.md`;
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="report_${task.id.slice(0, 12)}.md"; filename*=UTF-8''${encodeURIComponent(
        filename
      )}`
    );
    res.send(markdown);
  })
);

/* ---------- 导出 HTML（单文件离线） ---------- */
app.get(
  '/api/tasks/:id/export/html',
  asyncRoute(async (req, res) => {
    const task = await loadTask(req.params.id);
    if (!task) throw new AppError('任务不存在或已删除。', 404);
    if (!task.report) throw new AppError('报告尚未生成，无法导出。', 409);
    const html = buildHtmlReport(task.report);
    const filename = `研究缺口分析报告_${task.id.slice(0, 12)}.html`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="report_${task.id.slice(0, 12)}.html"; filename*=UTF-8''${encodeURIComponent(
        filename
      )}`
    );
    res.send(html);
  })
);

/* ---------- 删除任务（V7：失败明确告警，任务保留可重试） ---------- */
app.delete(
  '/api/tasks/:id',
  asyncRoute(async (req, res) => {
    const task = await loadTask(req.params.id);
    if (!task) throw new AppError('任务不存在或已删除。', 404);
    if (ACTIVE_STATUSES.has(task.status)) {
      throw new AppError('任务仍在进行中，暂时无法删除；请等待完成后再删除。', 409);
    }

    const deleteAdvice =
      '请关闭正在打开这些文件的程序（如 PDF 阅读器、资源管理器预览、同步盘）后重试；任务仍保留在列表中，可再次删除。';
    const failMessage = (e) =>
      `删除失败：文件可能被占用或权限不足（${e?.code || '未知错误'}）。${deleteAdvice}`;

    // 先删上传目录（原文/解析文本），失败则任务完整保留。
    if (task.uploadId && ID_RE.test(task.uploadId)) {
      try {
        await fsp.rm(path.join(UPLOADS_DIR, task.uploadId), { recursive: true, force: true });
      } catch (e) {
        if (e?.code !== 'ENOENT') throw new AppError(failMessage(e), 409);
      }
    }
    // 再删报告，最后删任务 JSON；任何一步失败都不静默吞掉。
    try {
      await fsp.unlink(reportFile(task.id));
    } catch (e) {
      if (e?.code !== 'ENOENT') throw new AppError(failMessage(e), 409);
    }
    try {
      await fsp.unlink(taskFile(task.id));
    } catch (e) {
      if (e?.code !== 'ENOENT') throw new AppError(failMessage(e), 409);
    }
    res.json({ ok: true, message: '任务已删除，报告与上传原文已一并删除。' });
  })
);

/* ---------- API 404 与静态页面 ---------- */
app.use('/api', (req, res) => {
  res.status(404).json({ error: '接口不存在，请检查请求地址。' });
});

app.use(express.static(PUBLIC_DIR, { index: 'index.html' }));

/* ---------- 统一错误处理（中文白话） ---------- */
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  cleanupTempFiles(req).catch(() => {});

  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: '单个文件超过上传大小上限（单篇上限 50MB），请压缩或拆分后重新上传。',
      });
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ error: '单次最多上传 60 篇文献，请拆分为多个任务。' });
    }
    return res.status(400).json({ error: `上传失败：${err.message}` });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: '请求 JSON 格式不正确，请刷新页面后重试。' });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: '请求内容过大，请刷新页面后重试。' });
  }
  if (err instanceof AppError) {
    return res.status(err.status || 400).json({ error: err.message });
  }
  console.error('[server] 未处理错误：', short(err?.message || err, 300));
  return res.status(500).json({
    error: `服务器内部错误：${short(err?.message || err, 200) || '未知错误'}`,
  });
});

/* ============================================================
 * 启动
 * ============================================================ */

async function logCleanup(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  try {
    await fsp.appendFile(CLEANUP_LOG, line + '\n', 'utf8');
  } catch {
    /* 日志失败不影响清理 */
  }
  console.log(`[cleanup] ${message}`);
}

/** V1：删除任务关联的上传目录/报告/任务 JSON；失败则保留任务等待下轮重试 */
async function deleteTaskArtifacts(task, reason) {
  if (task.uploadId && ID_RE.test(task.uploadId)) {
    try {
      await fsp.rm(path.join(UPLOADS_DIR, task.uploadId), { recursive: true, force: true });
    } catch (e) {
      if (e?.code !== 'ENOENT') {
        await logCleanup(
          `删除失败：任务 ${task.id}《${task.name}》的上传目录被占用/权限不足（${e?.code || '未知'}），原因：${reason}；下轮重试`
        );
        return false;
      }
    }
  }
  try {
    await fsp.unlink(reportFile(task.id));
  } catch (e) {
    if (e?.code !== 'ENOENT') {
      await logCleanup(`删除失败：任务 ${task.id}《${task.name}》的报告文件（${e?.code || '未知'}）；下轮重试`);
      return false;
    }
  }
  try {
    await fsp.unlink(taskFile(task.id));
  } catch (e) {
    if (e?.code !== 'ENOENT') {
      await logCleanup(`删除失败：任务 ${task.id}《${task.name}》的任务记录（${e?.code || '未知'}）；下轮重试`);
      return false;
    }
  }
  await logCleanup(`删除任务 ${task.id}《${task.name}》：${reason}`);
  return true;
}

async function listTaskRecords() {
  const entries = await fsp.readdir(TASKS_DIR).catch(() => []);
  const tasks = [];
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    try {
      tasks.push(await readJson(path.join(TASKS_DIR, name)));
    } catch {
      /* 跳过损坏记录 */
    }
  }
  return tasks;
}

/** V1：报告可读 ≥24h 的任务、失败 ≥24h、无任务关联的上传批 ≥24h 自动清理 */
async function runCleanup() {
  const cutoff = Date.now() - RETENTION_HOURS * 3600 * 1000;
  const tasks = await listTaskRecords();

  for (const task of tasks) {
    if (ACTIVE_STATUSES.has(task.status)) continue;
    let when = '';
    let reason = '';
    if (task.status === 'ready' || task.status === 'gapless' || task.status === 'partial') {
      when = task.report?.generatedAt || task.updatedAt || task.createdAt;
      reason = `报告可读超过 ${RETENTION_HOURS} 小时，自动清理原文/解析文本/报告`;
    } else if (task.status === 'failed') {
      when = task.updatedAt || task.createdAt;
      reason = `失败任务超过 ${RETENTION_HOURS} 小时，自动清理`;
    } else {
      continue;
    }
    const ts = new Date(when).getTime();
    if (!Number.isFinite(ts) || ts > cutoff) continue;
    await deleteTaskArtifacts(task, reason);
  }

  // 清理孤儿上传批：未被任何现存任务引用，且创建超过保留期。
  const remaining = await listTaskRecords();
  const referenced = new Set(remaining.map((t) => t.uploadId).filter(Boolean));
  const uploads = await fsp.readdir(UPLOADS_DIR).catch(() => []);
  for (const id of uploads) {
    if (!ID_RE.test(id) || referenced.has(id)) continue;
    const dir = path.join(UPLOADS_DIR, id);
    let meta = null;
    try {
      meta = await readJson(uploadMetaFile(id));
    } catch {
      /* meta 缺失时按目录时间判断 */
    }
    let created = meta?.createdAt ? new Date(meta.createdAt).getTime() : NaN;
    if (!Number.isFinite(created)) {
      try {
        created = (await fsp.stat(dir)).mtimeMs;
      } catch {
        continue;
      }
    }
    if (created > cutoff) continue;
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      await logCleanup(
        `删除孤儿上传批次 ${id}${meta?.files?.[0]?.name ? `（${meta.files[0].name} 等）` : ''}：未关联任务且超过 ${RETENTION_HOURS} 小时`
      );
    } catch (e) {
      await logCleanup(`删除失败：孤儿上传批次 ${id}（${e?.code || '未知'}）；下轮重试`);
    }
  }
}

/** V2：无进程内 runner 的 active 任务在磁盘上直接进入超时终态 */
async function finalizeTimedOutOnDisk(task) {
  if (!ACTIVE_STATUSES.has(task.status)) return;
  const produced =
    (task.docs || []).length > 0 || (task.evidence || []).length > 0 || Boolean(task.gap) || Boolean(task.report);
  const missing = [];
  if (!task.gap) missing.push('缺口矩阵', '候选选题', '写作建议');
  else if (!task.topics?.length) missing.push('候选选题', '写作建议');
  const note =
    `任务超时（超过 ${TASK_TIMEOUT_MIN} 分钟硬上限）：已停止后续阶段。` +
    (produced ? '已生成部分按 partial 规则交付，可新建任务重试。' : '未产出可用内容，请重试或减少文献数量。');
  task.timedOut = true;
  task.error = `任务超时（超过 ${TASK_TIMEOUT_MIN} 分钟硬上限）`;
  task.note = note;
  task.status = 'failed';
  task.statusLabel = statusLabel('failed');
  task.statusText = produced ? '分析结束 · 任务超时：已交付已生成部分' : '分析结束 · 任务超时';
  task.report = produced ? buildReport(task, { mode: 'partial', note, missingSections: missing }) : null;
  if (!task.expansionSuggestions?.length) {
    task.expansionSuggestions = ['任务触发硬超时，已停止后续分析；建议减少单任务文献数量或拆分后重试。'];
  }
  await saveTask(task);
  await logCleanup(`任务超时：${task.id}《${task.name}》超过 ${TASK_TIMEOUT_MIN} 分钟，已置为 failed（已产出部分已交付）`);
}

let watchdogBusy = false;
async function checkTaskTimeouts() {
  if (watchdogBusy) return;
  watchdogBusy = true;
  try {
    const now = Date.now();
    const tasks = await listTaskRecords();
    for (const task of tasks) {
      if (!ACTIVE_STATUSES.has(task.status)) continue;
      const started = new Date(task.startedAt || task.createdAt).getTime();
      if (!Number.isFinite(started) || now - started <= TASK_TIMEOUT_MIN * 60000) continue;
      if (runningTasks.has(task.id)) {
        if (abortFlags.get(task.id) !== true) {
          abortFlags.set(task.id, true);
          console.log(`[watchdog] 任务 ${task.id} 超过 ${TASK_TIMEOUT_MIN} 分钟，已请求停止后续阶段`);
        }
      } else {
        await finalizeTimedOutOnDisk(task);
      }
    }
  } finally {
    watchdogBusy = false;
  }
}

/** V6：启动扫描 active 任务；文件在则按持久化阶段续跑，缺失则 failed 说明原因 */
async function resumeActiveTasks() {
  const tasks = await listTaskRecords();
  let resumed = 0;
  for (const task of tasks) {
    if (!ACTIVE_STATUSES.has(task.status)) continue;
    const uploadId = String(task.uploadId || '');
    const uploadDir = ID_RE.test(uploadId) ? path.join(UPLOADS_DIR, uploadId) : '';
    const missing = [];

    if (!uploadDir) {
      missing.push('上传批次编号');
    } else {
      let stat = null;
      try {
        stat = await fsp.stat(uploadDir);
      } catch {
        /* 目录缺失 */
      }
      if (!stat?.isDirectory()) {
        missing.push('上传目录');
      } else {
        const okFiles = (task.files || []).filter((f) => f.status === 'ok');
        if (!okFiles.length) missing.push('可用文献文件');
        for (const f of okFiles) {
          if (!f.textFile) {
            missing.push(`解析文本（${f.name}）`);
            continue;
          }
          try {
            await fsp.access(path.join(uploadDir, f.textFile));
          } catch {
            missing.push(`解析文本（${f.name}）`);
          }
        }
      }
    }

    if (missing.length) {
      task.status = 'failed';
      task.statusLabel = statusLabel('failed');
      task.statusText = '分析结束 · 任务失败';
      task.note = `服务重启后无法续跑：任务文件缺失（${missing.join('、')}）。请重新提交文献。`;
      task.error = task.note;
      task.report = null;
      await saveTask(task);
      console.log(`[resume] 任务 ${task.id} 文件缺失（${missing.join('、')}），已标记失败`);
      await logCleanup(`续跑失败：任务 ${task.id}《${task.name}》文件缺失（${missing.join('、')}），已标记 failed`);
      continue;
    }

    console.log(`[resume] 任务 ${task.id} 从阶段「${statusLabel(task.status)}」续跑（${uploadDir}）`);
    await logCleanup(`服务重启续跑：任务 ${task.id}《${task.name}》从阶段「${statusLabel(task.status)}」继续`);
    resumed += 1;
    runningTasks.add(task.id);
    abortFlags.delete(task.id);
    setImmediate(() => {
      runPipeline(task, {
        saveTask,
        uploadDir,
        apiKey: API_KEY,
        maxDocChars: MAX_DOC_CHARS,
        timeoutMinutes: TASK_TIMEOUT_MIN,
        resume: true,
        isAborted: () => abortFlags.get(task.id) === true,
        log: (msg) => console.log(msg),
      })
        .catch((e) => console.error(`[resume] 任务 ${task.id} 续跑异常：${short(e?.message || e, 240)}`))
        .finally(() => {
          runningTasks.delete(task.id);
          abortFlags.delete(task.id);
        });
    });
  }
  if (resumed) console.log(`启动续跑：${resumed} 个 active 任务已恢复。`);
  else console.log('启动扫描：没有需要续跑的 active 任务。');
}

function startBackgroundJobs() {
  if (cleanupTimerState.timer) clearInterval(cleanupTimerState.timer);
  if (watchdogTimerState.timer) clearInterval(watchdogTimerState.timer);

  runCleanup().catch((e) => console.error(`[cleanup] 启动清理异常：${short(e?.message || e, 200)}`));
  cleanupTimerState.timer = setInterval(() => {
    runCleanup().catch((e) => console.error(`[cleanup] 定时清理异常：${short(e?.message || e, 200)}`));
  }, Math.max(1000, CLEANUP_INTERVAL_MIN * 60000));

  watchdogTimerState.timer = setInterval(() => {
    checkTaskTimeouts().catch((e) => console.error(`[watchdog] 检查异常：${short(e?.message || e, 200)}`));
  }, Math.max(500, WATCHDOG_INTERVAL_SEC * 1000));
}

async function main() {
  await ensureDirs();

  if (!API_KEY) {
    console.warn(
      '警告：未找到 DEEPSEEK_API_KEY。请在 mvp/.env 或 mvp/.env.txt 中写入 DEEPSEEK_API_KEY=... 后重启；' +
        '当前服务可启动，但分析/追问会失败。'
    );
  } else {
    console.log(`DeepSeek API Key 已加载（来源：${API_KEY_SOURCE}，内容不显示）。`);
  }
  console.log(
    `运维配置：清理间隔 ${CLEANUP_INTERVAL_MIN} 分钟 ｜ 保留 ${RETENTION_HOURS} 小时 ｜ ` +
      `硬超时 ${TASK_TIMEOUT_MIN} 分钟 ｜ 看门狗 ${WATCHDOG_INTERVAL_SEC} 秒`
  );
  if (MAX_DOC_CHARS) console.log(`证据抽取单篇文本截断：${MAX_DOC_CHARS} 字符（MAX_DOC_CHARS）`);

  // 先执行一次硬超时判定（启动前已超时的任务不应再被续跑），再扫描续跑。
  await checkTaskTimeouts();
  await resumeActiveTasks();
  startBackgroundJobs();

  app.listen(PORT, HOST, () => {
    console.log(`AI 研究缺口挖掘助手 MVP 已启动：http://${HOST}:${PORT}`);
    console.log(`单用户本地版：无登录、无计费；数据保存在 ${DATA_DIR}`);
  });
}

main().catch((e) => {
  console.error('服务启动失败：', short(e?.message || e, 300));
  process.exit(1);
});
