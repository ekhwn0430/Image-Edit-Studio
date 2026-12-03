import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ModelLibrary } from './models.js';
import { JobManager } from './jobs.js';
import { ResourceMonitor } from './resources.js';
import { EngineManager } from './engine.js';
import { ImageAnalysis } from './analysis.js';
import { PromptRewriter } from './rewrite.js';
import { fail } from './storage.js';

const publicDirectory = fileURLToPath(new URL('../public', import.meta.url));

export async function createApp({ root, configPath, spawnEngine, spawnServer, spawnAnalysis, spawnRewrite, monitor = true }) {
  const app = express();
  app.disable('x-powered-by');
  const clients = new Set();
  const publish = (type, data) => {
    for (const client of clients) {
      if (!client.destroyed) client.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };
  const library = new ModelLibrary(root, configPath);
  await library.scan();
  const engine = new EngineManager(root, library, publish, spawnServer);
  const jobs = new JobManager(root, library, publish, spawnEngine, engine);
  const analysis = new ImageAnalysis(root, library, publish, spawnAnalysis);
  const rewriter = new PromptRewriter(root, library, spawnRewrite);
  const resources = new ResourceMonitor(value => publish('resources', value));
  if (monitor) resources.start();
  const tempDirectory = path.join(root, 'data', 'uploads');
  fs.mkdirSync(tempDirectory, { recursive: true });
  const upload = multer({ dest: tempDirectory, limits: { fileSize: 20 * 1024 * 1024, files: 4, fields: 20, fieldSize: 40000 }, preservePath: false }).fields([{ name: 'mainImage', maxCount: 1 }, { name: 'referenceImages', maxCount: 2 }, { name: 'editMask', maxCount: 1 }]);
  const analysisUpload = multer({ dest: tempDirectory, limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 1, fieldSize: 1000 } }).single('image');
  const rewriteUpload = multer({ dest: tempDirectory, limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 1, fieldSize: 40000 } }).single('image');

  app.use((req, res, next) => {
    const host = (req.headers.host || '').toLowerCase();
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return next(fail(403, '로컬 주소로 접속하세요.'));
    if (req.headers.origin && req.headers.origin !== `http://${host}`) return next(fail(403, '다른 사이트에서 요청할 수 없습니다.'));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    next();
  });
  app.use(express.json({ limit: '64kb' }));
  app.use(['/api/jobs', '/api/models/selection', '/api/engine'], (req, _res, next) => {
    if (req.method !== 'GET' && analysis.busy) return next(fail(409, '이미지 분석이 끝나거나 중단된 뒤 실행하세요.'));
    next();
  });
  app.get('/api/analysis', (_req, res) => res.json(analysis.view()));
  app.get('/api/analysis/history', (_req, res) => res.json(analysis.list()));
  app.get('/api/analysis/history/:id', (req, res) => res.json(analysis.jobView(analysis.get(req.params.id))));
  app.get('/analysis-media/:id/:file', (req, res) => {
    const job = analysis.get(req.params.id);
    if (![job.inputFile, 'preview.jpg'].includes(req.params.file)) throw fail(404, '분석 이미지를 찾을 수 없습니다.');
    res.sendFile(req.params.file, { root: analysis.directory(job.id), dotfiles: 'allow' });
  });
  app.post('/api/analysis/cancel', (_req, res) => { analysis.cancel(); res.json(analysis.view()); });
  app.post('/api/analysis', (req, res, next) => {
    if (analysis.busy || jobs.busy || engine.session) return next(fail(409, '이미지 작업을 완료하고 로드된 생성 모델을 중지한 뒤 분석하세요.'));
    analysisUpload(req, res, async error => {
      try {
        if (error) throw error;
        if (jobs.busy || engine.session) throw fail(409, '생성 모델을 중지한 뒤 분석하세요.');
        res.status(202).json(await analysis.start(req.file, req.body.region));
      } catch (issue) { next(issue); }
      finally { if (req.file) await fsp.rm(req.file.path, { force: true }).catch(() => {}); }
    });
  });
  // Runs on its own GPU (config rewriteGpu), so it does not wait for generation or analysis.
  app.post('/api/rewrite', (req, res, next) => {
    rewriteUpload(req, res, async error => {
      try {
        if (error) throw error;
        res.json({ prompt: await rewriter.rewrite(req.file, req.body.prompt) });
      } catch (issue) { next(issue); }
      finally { if (req.file) await fsp.rm(req.file.path, { force: true }).catch(() => {}); }
    });
  });
  app.post('/api/ground', (req, res, next) => {
    rewriteUpload(req, res, async error => {
      try {
        if (error) throw error;
        res.json({ boxes: await rewriter.ground(req.file, req.body.prompt) });
      } catch (issue) { next(issue); }
      finally { if (req.file) await fsp.rm(req.file.path, { force: true }).catch(() => {}); }
    });
  });
  app.get('/api/state', (_req, res) => {
    const config = library.config();
    res.json({ models: library.items, backend: config.backend, engineReady: !!config.engine && fs.existsSync(config.engine), engine: engine.view(), analysis: analysis.view(), analysisHistory: analysis.list(), history: jobs.list(), activeJobId: jobs.active?.job.id || null, resources: resources.value });
  });
  app.get('/api/events', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    clients.add(res);
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15000);
    heartbeat.unref();
    req.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
  });
  app.post('/api/models/scan', async (_req, res) => res.json(await library.scan()));
  app.post('/api/models/register', async (req, res) => res.json(await library.register(req.body.path, req.body.role)));
  app.get('/api/models/files', async (req, res) => res.json(await library.files(req.query.directory)));
  app.delete('/api/models/:id', async (req, res) => res.json(await library.remove(req.params.id)));
  app.patch('/api/models/selection', async (req, res) => {
    if (jobs.busy || engine.session) throw fail(409, '모델 중지 후 선택을 변경하세요.');
    res.json(await library.select(req.body.role, req.body.id));
  });
  app.patch('/api/engine/mode', async (req, res) => {
    if (jobs.busy) throw fail(409, '이미지 작업을 완료하거나 중단한 뒤 모드를 변경하세요.');
    res.json(await engine.setMode(req.body?.mode));
  });
  app.post('/api/engine/load', async (req, res) => {
    if (jobs.busy) throw fail(409, '이미지 작업이 끝난 뒤 모델을 로드하세요.');
    if (engine.mode !== 'standby') throw fail(400, '스탠바이 모드를 선택한 뒤 로드하세요.');
    const selection = await library.resolve(Object.fromEntries(['model', 'vae', 'text_encoder', 'vision_encoder'].map(role => [role, req.body?.[role]])));
    if (jobs.busy) throw fail(409, '이미지 작업이 끝난 뒤 모델을 로드하세요.');
    engine.load(selection).catch(() => {});
    res.status(202).json(engine.view());
  });
  app.post('/api/engine/stop', async (_req, res) => {
    if (jobs.busy) throw fail(409, '이미지 작업을 먼저 중단하거나 완료하세요.');
    await engine.stop(); res.json(engine.view());
  });
  app.post('/api/jobs', (req, res, next) => {
    if (jobs.busy) return next(fail(409, '이미 실행 중인 작업이 있습니다.'));
    upload(req, res, async error => {
      const files = Object.values(req.files || {}).flat();
      try {
        if (error) throw error;
        if (analysis.busy) throw fail(409, '이미지 분석이 끝나거나 중단된 뒤 실행하세요.');
        res.status(201).json(await jobs.create(req.body, req.files || {}));
      } catch (issue) { next(issue); }
      finally { await Promise.all(files.map(file => fsp.rm(file.path, { force: true }).catch(() => {}))); }
    });
  });
  app.post('/api/jobs/:id/cancel', (req, res) => { jobs.cancel(req.params.id); res.json({ ok: true }); });
  app.patch('/api/history/:id', (req, res) => res.json(jobs.update(req.params.id, req.body)));
  app.delete('/api/history/:id', async (req, res) => { await jobs.remove(req.params.id); res.json({ ok: true }); });
  app.get('/media/:id/:file', (req, res) => {
    const job = jobs.get(req.params.id);
    const allowed = [job.input.file, ...job.references.map(image => image.file), ...(job.mask ? [job.mask.file] : []), ...(job.status === 'completed' ? ['output.png'] : [])];
    if (!allowed.includes(req.params.file)) throw fail(404, '이미지를 찾을 수 없습니다.');
    if (req.query.download === '1') res.attachment(`qwen-edit-${job.id.slice(0, 8)}${path.extname(req.params.file)}`);
    res.sendFile(req.params.file, { root: jobs.directory(job.id), dotfiles: 'allow' });
  });
  app.use(express.static(publicDirectory));
  app.use('/api', (_req, _res, next) => next(fail(404, '요청한 API를 찾을 수 없습니다.')));
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : error instanceof multer.MulterError ? 400 : error.status || 500;
    const message = error.code === 'LIMIT_FILE_SIZE' ? '이미지는 한 장에 20MB 이하로 업로드하세요.' : status === 500 ? '서버 처리 중 오류가 발생했습니다. 터미널 로그를 확인하세요.' : error.message;
    if (status === 500) console.error(error);
    res.status(status).json({ error: message });
  });
  return { app, jobs, library, resources, engine, analysis, rewriter, close() { resources.stop(); jobs.stop(); engine.close(); analysis.close(); rewriter.close(); for (const client of clients) client.end(); } };
}
