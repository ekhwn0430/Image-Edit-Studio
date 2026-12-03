import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

import { createApp } from '../server/app.js';
import { GROUND_SYSTEM, PromptRewriter, REWRITE_SYSTEM, groundRequest, groundResult, rewriteRequest, rewriteResult } from '../server/rewrite.js';

const JPEG = Buffer.from([255, 216, 255, 224, 0, 16]);
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const testsDirectory = path.dirname(fileURLToPath(import.meta.url));

const completion = (content, finish = 'stop') => ({ choices: [{ finish_reason: finish, message: { content } }] });

// Stands in for llama-server: serves /health and /v1/chat/completions on the --port it was given.
function fakeSpawn({ health = [503, 200], reply = completion('Remove the toilet.'), status = 200, crash = null } = {}) {
  const calls = [];
  const spawnServer = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const call = { command, args, options, bodies: [], killed: false, child };
    calls.push(call);
    if (crash) {
      child.kill = () => { call.killed = true; };
      setImmediate(() => { child.stderr.write(crash); child.emit('close', 1); });
      return child;
    }
    let checks = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.statusCode = health[Math.min(checks++, health.length - 1)];
        res.end();
        return;
      }
      let text = '';
      req.on('data', chunk => { text += chunk; });
      req.on('end', () => {
        call.bodies.push(JSON.parse(text));
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
      });
    });
    server.listen(Number(args[args.indexOf('--port') + 1]), '127.0.0.1');
    child.kill = () => {
      call.killed = true;
      server.closeAllConnections();
      server.close(() => child.emit('close', null));
    };
    return child;
  };
  return { spawnServer, calls };
}

function fakeLibrary(root, { models = true } = {}) {
  const items = models ? [
    { family: 'qwen21-turbo', role: 'text_encoder', exists: true, path: path.join(root, 'Qwen3VL-8B-Instruct-Q4_K_M.gguf') },
    { family: 'qwen21-turbo', role: 'vision_encoder', exists: true, path: path.join(root, 'mmproj-Qwen3VL-8B-Instruct-F16.gguf') },
  ] : [];
  return { items, scan: async () => {}, config: () => ({ rewriteGpu: '6' }) };
}

let root;
let photo;

before(() => {
  root = fs.mkdtempSync(path.join(testsDirectory, '.tmp-rewrite-'));
  fs.mkdirSync(path.join(root, 'runtime', 'analysis'), { recursive: true });
  fs.writeFileSync(path.join(root, 'runtime', 'analysis', 'llama-server'), '');
  photo = path.join(root, 'photo.jpg');
  fs.writeFileSync(photo, JPEG);
});

after(() => fs.rmSync(root, { recursive: true, force: true }));

describe('rewriteRequest', () => {
  test('sends the experiment settings with the image before the text', () => {
    const body = rewriteRequest(JPEG, '변기 지워줘');
    assert.equal(body.messages[0].content, REWRITE_SYSTEM);
    const [image, text] = body.messages[1].content;
    assert.equal(image.image_url.url, `data:image/jpeg;base64,${JPEG.toString('base64')}`);
    assert.deepEqual(text, { type: 'text', text: '변기 지워줘' });
    assert.equal(body.temperature, 0);
    assert.equal(body.max_tokens, 256);
  });

  test('labels PNG input as image/png', () => {
    assert.match(rewriteRequest(PNG, 'x').messages[1].content[0].image_url.url, /^data:image\/png;base64,/);
  });

  test('rejects files that are not images', () => {
    assert.throws(() => rewriteRequest(Buffer.from('hello'), 'x'), { status: 400 });
  });
});

describe('rewriteResult', () => {
  test('returns the trimmed instruction', () => {
    assert.equal(rewriteResult(completion('  Remove the toilet.\n')), 'Remove the toilet.');
  });

  test('fails when the output hit max_tokens', () => {
    assert.throws(() => rewriteResult(completion('Remove the', 'length')), /256토큰/);
  });

  test('fails on empty or missing output', () => {
    assert.throws(() => rewriteResult(completion('   ')), /비어 있습니다/);
    assert.throws(() => rewriteResult({}), /비어 있습니다/);
  });
});

describe('PromptRewriter', () => {
  test('starts llama-server on the rewrite GPU and keeps it for the next rewrite', async t => {
    const fake = fakeSpawn();
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    t.after(() => rewriter.close());
    assert.equal(await rewriter.rewrite({ path: photo }, '  변기 지워줘 '), 'Remove the toilet.');
    assert.equal(await rewriter.rewrite({ path: photo }, '후드 지워줘'), 'Remove the toilet.');
    assert.equal(fake.calls.length, 1);
    const [call] = fake.calls;
    assert.equal(call.options.env.CUDA_VISIBLE_DEVICES, '6');
    assert.ok(call.args.includes(path.join(root, 'Qwen3VL-8B-Instruct-Q4_K_M.gguf')));
    assert.deepEqual(call.bodies.map(body => body.messages[1].content[1].text), ['변기 지워줘', '후드 지워줘']);
    assert.equal(call.killed, false);
    assert.equal(rewriter.view().loaded, true);
    assert.equal(rewriter.busy, false);
  });

  test('preloading and an early rewrite share one llama-server', async t => {
    const fake = fakeSpawn({ health: [503, 503, 200] });
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    t.after(() => rewriter.close());
    const preload = rewriter.start();
    assert.equal(await rewriter.rewrite({ path: photo }, 'x'), 'Remove the toilet.');
    await preload;
    assert.equal(fake.calls.length, 1);
  });

  test('starts llama-server again after it dies', async t => {
    const fake = fakeSpawn();
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    t.after(() => rewriter.close());
    await rewriter.rewrite({ path: photo }, 'x');
    fake.calls[0].child.kill();
    await new Promise(resolve => fake.calls[0].child.once('close', resolve));
    assert.equal(rewriter.view().loaded, false);
    assert.equal(await rewriter.rewrite({ path: photo }, 'y'), 'Remove the toilet.');
    assert.equal(fake.calls.length, 2);
  });

  test('close stops the loaded llama-server', async () => {
    const fake = fakeSpawn();
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    await rewriter.start();
    rewriter.close();
    assert.ok(fake.calls[0].killed);
  });

  test('reports a crash during loading with the log tail as 502', async () => {
    const fake = fakeSpawn({ crash: 'CUDA error: out of memory' });
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    await assert.rejects(rewriter.rewrite({ path: photo }, 'x'), error => {
      assert.equal(error.status, 502);
      assert.match(error.message, /out of memory/);
      return true;
    });
    assert.equal(rewriter.busy, false);
    assert.equal(rewriter.view().loaded, false);
  });

  test('passes a llama-server error response through as 502 and keeps the server', async t => {
    const fake = fakeSpawn({ status: 400, reply: { error: { message: 'image too large' } } });
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    t.after(() => rewriter.close());
    await assert.rejects(rewriter.rewrite({ path: photo }, 'x'), { status: 502, message: /image too large/ });
    assert.equal(fake.calls[0].killed, false);
  });

  test('refuses a second rewrite while one is running', async t => {
    const fake = fakeSpawn({ health: [503, 503, 200] });
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    t.after(() => rewriter.close());
    const first = rewriter.rewrite({ path: photo }, 'x');
    await assert.rejects(rewriter.rewrite({ path: photo }, 'y'), { status: 409 });
    await first;
    assert.equal(fake.calls.length, 1);
  });

  test('rejects bad input before starting llama-server', async () => {
    const fake = fakeSpawn();
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    await assert.rejects(rewriter.rewrite(null, 'x'), { status: 400 });
    await assert.rejects(rewriter.rewrite({ path: photo }, '   '), { status: 400 });
    await assert.rejects(rewriter.rewrite({ path: photo }, 'a'.repeat(8001)), { status: 400 });
    assert.equal(fake.calls.length, 0);
  });

  test('is not ready without model files or llama-server', async () => {
    const fake = fakeSpawn();
    const noModels = new PromptRewriter(root, fakeLibrary(root, { models: false }), fake.spawnServer);
    await assert.rejects(noModels.rewrite({ path: photo }, 'x'), { status: 400, message: /모델 파일/ });
    const noServer = new PromptRewriter(path.join(root, 'missing'), fakeLibrary(root), fake.spawnServer);
    assert.match(noServer.view().reason, /llama-server/);
    assert.equal(fake.calls.length, 0);
  });
});

// The real app on a free port with only the rewrite server faked.
async function startApp(name, spawnRewrite) {
  const appRoot = path.join(root, name);
  fs.mkdirSync(path.join(appRoot, 'models'), { recursive: true });
  fs.mkdirSync(path.join(appRoot, 'runtime', 'analysis'), { recursive: true });
  fs.writeFileSync(path.join(appRoot, 'runtime', 'analysis', 'llama-server'), '');
  fs.writeFileSync(path.join(appRoot, 'models', 'Qwen3VL-8B-Instruct-Q4_K_M.gguf'), '');
  fs.writeFileSync(path.join(appRoot, 'models', 'mmproj-Qwen3VL-8B-Instruct-F16.gguf'), '');
  fs.writeFileSync(path.join(appRoot, 'config.json'), JSON.stringify({ rewriteGpu: '6' }));
  const workspace = await createApp({ root: appRoot, configPath: path.join(appRoot, 'config.json'), spawnRewrite, monitor: false });
  const server = workspace.app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  return { workspace, server, base: `http://127.0.0.1:${server.address().port}` };
}

async function emptyUploads(name) {
  // The route deletes the upload in finally, right after the response is sent.
  const uploads = path.join(root, name, 'data', 'uploads');
  for (let i = 0; i < 20 && fs.readdirSync(uploads).length; i++) await new Promise(resolve => setTimeout(resolve, 50));
  return fs.readdirSync(uploads);
}

describe('POST /api/rewrite', () => {
  let workspace;
  let server;
  let base;
  const fake = fakeSpawn();

  before(async () => {
    ({ workspace, server, base } = await startApp('app', fake.spawnServer));
  });

  after(async () => {
    workspace.close();
    await new Promise(resolve => server.close(resolve));
  });

  const send = (image, prompt) => {
    const form = new FormData();
    if (image) form.append('image', new Blob([image]), 'photo.jpg');
    if (prompt !== undefined) form.append('prompt', prompt);
    return fetch(`${base}/api/rewrite`, { method: 'POST', body: form });
  };

  test('returns the English prompt and removes the upload', async () => {
    const response = await send(JPEG, '변기 지워줘');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { prompt: 'Remove the toilet.' });
    assert.deepEqual(await emptyUploads('app'), []);
  });

  test('answers 400 with a message for a missing prompt or a non-image file', async () => {
    const noPrompt = await send(JPEG);
    assert.equal(noPrompt.status, 400);
    assert.match((await noPrompt.json()).error, /지시문/);
    const notImage = await send(Buffer.from('hello'), 'x');
    assert.equal(notImage.status, 400);
    assert.match((await notImage.json()).error, /이미지/);
  });
});

const BOXES = '[{"label": "toilet", "bbox_2d": [400, 300, 600, 900]}, {"label": "add: flower bed", "bbox_2d": [380, 600, 640, 950]}]';
const photoOf = (width, height) => sharp({ create: { width, height, channels: 3, background: '#808080' } }).jpeg().toBuffer();

describe('groundRequest', () => {
  test('shrinks a large photo to a 768 JPEG like the box experiments', async () => {
    const body = await groundRequest(await photoOf(3000, 2000), 'Remove the toilet.');
    assert.equal(body.messages[0].content, GROUND_SYSTEM);
    const [image, text] = body.messages[1].content;
    const sent = Buffer.from(image.image_url.url.replace('data:image/jpeg;base64,', ''), 'base64');
    const meta = await sharp(sent).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 768, 512]);
    assert.equal(text.text, 'Remove the toilet.');
    assert.equal(body.temperature, 0);
  });

  test('does not enlarge a small photo', async () => {
    const body = await groundRequest(await photoOf(300, 200), 'x');
    const sent = Buffer.from(body.messages[1].content[0].image_url.url.split(',')[1], 'base64');
    assert.equal((await sharp(sent).metadata()).width, 300);
  });

  test('rejects files that are not images, and images it cannot decode', async () => {
    await assert.rejects(groundRequest(Buffer.from('hello'), 'x'), { status: 400 });
    await assert.rejects(groundRequest(JPEG, 'x'), { status: 400, message: /읽을 수 없습니다/ });
  });
});

describe('groundResult', () => {
  test('returns labels and boxes on the 0-1000 grid', () => {
    assert.deepEqual(groundResult(completion(BOXES)), [
      { label: 'toilet', box: [400, 300, 600, 900] },
      { label: 'add: flower bed', box: [380, 600, 640, 950] },
    ]);
  });

  test('reads a list wrapped in a code block', () => {
    assert.equal(groundResult(completion('```json\n' + BOXES + '\n```')).length, 2);
  });

  test('clamps out-of-range values and drops malformed boxes', () => {
    const reply = '[{"label": "a", "bbox_2d": [-5, 10, 1004, 990]}, {"label": "b", "bbox_2d": [10, 10, 5, 20]}, {"label": "c", "bbox_2d": [1, 2, 3]}, {"label": "d"}]';
    assert.deepEqual(groundResult(completion(reply)), [{ label: 'a', box: [0, 10, 1000, 990] }]);
  });

  test('returns an empty list when the model found nothing', () => {
    assert.deepEqual(groundResult(completion('[]')), []);
  });

  test('fails without a JSON list or when the output was cut', () => {
    assert.throws(() => groundResult(completion('I cannot find it.')), /JSON 목록/);
    assert.throws(() => groundResult(completion('[{"label": "toilet", "bbox_2d": [1, 2')), /JSON 목록/);
    assert.throws(() => groundResult(completion('[{"label"', 'length')), /256토큰/);
  });
});

describe('PromptRewriter.ground', () => {
  let picture;
  before(async () => {
    picture = path.join(root, 'picture.jpg');
    fs.writeFileSync(picture, await photoOf(1200, 800));
  });

  test('shares one llama-server with rewrite', async t => {
    const fake = fakeSpawn({ reply: completion(BOXES) });
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    t.after(() => rewriter.close());
    await rewriter.rewrite({ path: picture }, '변기 지워줘');
    const boxes = await rewriter.ground({ path: picture }, 'Remove the toilet.');
    assert.equal(boxes.length, 2);
    assert.equal(fake.calls.length, 1);
    assert.deepEqual(fake.calls[0].bodies.map(body => body.messages[0].content), [REWRITE_SYSTEM, GROUND_SYSTEM]);
  });

  test('refuses boxes while a rewrite is running', async t => {
    const fake = fakeSpawn({ health: [503, 503, 200], reply: completion(BOXES) });
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    t.after(() => rewriter.close());
    const first = rewriter.rewrite({ path: picture }, 'x');
    await assert.rejects(rewriter.ground({ path: picture }, 'y'), { status: 409 });
    await first;
  });

  test('reports a reply without boxes as 502', async t => {
    const fake = fakeSpawn({ reply: completion('No objects.') });
    const rewriter = new PromptRewriter(root, fakeLibrary(root), fake.spawnServer);
    t.after(() => rewriter.close());
    await assert.rejects(rewriter.ground({ path: picture }, 'x'), { status: 502, message: /JSON 목록/ });
  });
});

describe('POST /api/ground', () => {
  let workspace;
  let server;
  let base;
  const fake = fakeSpawn({ reply: completion(BOXES) });

  before(async () => {
    ({ workspace, server, base } = await startApp('ground-app', fake.spawnServer));
  });

  after(async () => {
    workspace.close();
    await new Promise(resolve => server.close(resolve));
  });

  test('returns the boxes and removes the upload', async () => {
    const form = new FormData();
    form.append('image', new Blob([await photoOf(640, 480)]), 'photo.jpg');
    form.append('prompt', 'Remove the toilet.');
    const response = await fetch(`${base}/api/ground`, { method: 'POST', body: form });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).boxes[0].label, 'toilet');
    assert.deepEqual(await emptyUploads('ground-app'), []);
  });
});
