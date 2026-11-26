import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

import { fail } from './storage.js';
import { imageExtension } from './jobs.js';


export const REWRITE_SYSTEM =
    "You turn a user's image editing request, written in any language, into one precise English instruction " +
    'for an image editing model. Look at the photo. For each object to remove, name it clearly and say where it is ' +
    'and what it looks like. Say what should fill the removed area so it matches the surrounding surfaces. ' +
    'For each object to add, say what it is, how big it is, and exactly where it goes. ' +
    'End by saying that everything else in the photo stays unchanged. ' +
    'Output only the instruction as one paragraph, nothing else.' +
    ' Rules: only remove or add what the user asked for. ' +
    'A removed area is filled with the surrounding surfaces only, never with a new object, unless the user asked for that. ' +
    'If the user said where to add an object, keep that place. If not, choose one natural spot in the open area and name it.';

const MIME = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.bmp': 'image/bmp' }
const LOAD_TIMEOUT = 180000; // 3분
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));


export function rewriteRequest(image, prompt) {
    const url = `data:${MIME[imageExtension(image)]};base64,${image.toString('base64')}`;

    return {
        messages: [
            { role: 'system', content: REWRITE_SYSTEM },
            { role: 'user', content: [{ type: 'image_url', image_url: { url } }, { type: 'text', text: prompt }] }
        ],
        temperature: 0,
        max_tokens: 256,
    };
}

export function rewriteResult(reply) {
    const choice = reply.choices?.[0];
    if (choice?.finish_reason === 'length') throw new Error('재작성 결과가 256토큰에서 잘렸습니다. 지시문을 나눠서 다시 시도하세요.');
    const text = choice?.message?.content?.trim();
    if (!text) throw new Error('재작성 결과가 비어 있습니다. 모델 파일과 llama-server 로그를 확인하세요.');
    return text;
}

async function freePort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    return port;
}

async function healthy(base, signal) {
    try {
        const response = await fetch(`${base}/health`, { signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]) });
        return response.ok;
    } catch {
        return false; // not listening yet while the model loads
    }
}

export class PromptRewriter {
    constructor(root, library, spawnServer = spawn) {
        this.library = library;
        this.spawn = spawnServer;
        this.executable = path.join(root, 'runtime', 'analysis', process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
        this.busy = false;
        this.child = null;
        this.controller = null;
    }

    settings() {
        const find = role => this.library.items.find(item => item.family === 'qwen21-turbo' && item.role === role && item.exists)?.path;
        return { model: find('text_encoder'), projector: find('vision_encoder'), gpu: this.library.config().rewriteGpu };
    }

    view() {
        const { model, projector } = this.settings();
        let reason = '';
        if (!fs.existsSync(this.executable)) reason = 'llama-server가 없습니다. runtime/analysis/llama-server 링크를 확인하세요.';
        else if (!model || !projector) reason = 'Qwen3-VL-8B 모델 파일이 없습니다. models/ 폴더를 확인하세요.';
        return { ready: !reason, busy: this.busy, reason };
    }

    /** Rewrites an edit request in any language into one English instruction for the given photo. */
    async rewrite(file, prompt) {
        if (this.busy) throw fail(409, '지시문 재작성이 진행 중입니다.');
        if (!file) throw fail(400, '재작성할 이미지를 선택하세요.');
        prompt = String(prompt ?? '').trim();
        if (!prompt || prompt.length > 8000) throw fail(400, '편집 지시문은 1~8,000자로 입력하세요.');
        this.busy = true;
        this.controller = new AbortController();
        try {
            await this.library.scan();
            const { ready, reason } = this.view();
            if (!ready) throw fail(400, reason);
            const image = await fsp.readFile(file.path);
            return await this.run(rewriteRequest(image, prompt), this.settings());
        } catch (error) {
            // The app's error handler hides 500 messages; 502 keeps the llama-server log tail visible.
            error.status ??= 502;
            throw error;
        } finally {
            this.busy = false;
            this.controller = null;
        }
    }

    async run(body, settings) {
        const signal = this.controller.signal;
        const port = await freePort();
        const args = ['--host', '127.0.0.1', '--port', String(port), '-m', settings.model, '--mmproj', settings.projector, 
            '-ngl', '99', '-c', '8192', '-np', '1', '--image-max-tokens', '2048', '--no-warmup', '--no-webui', '--jinja'];
        // start-web.sh pins the whole app to the generation GPU, so the rewrite server overrides it.
        const env = settings.gpu ? { ...process.env, CUDA_VISIBLE_DEVICES: String(settings.gpu) } : process.env;
        const logs = [];
        let closed = false;
        this.child = this.spawn(this.executable, args, { cwd: path.dirname(this.executable), env, shell: false, windowsHide: true });
        const exit = new Promise(resolve => {
            this.child.once('error', error => logs.push(error.message));
            this.child.once('close', code => { closed = true; logs.push(`llama-server 종료 (${code})`); resolve(); });
        });
        for (const stream of [this.child.stdout, this.child.stderr]) {
            stream.setEncoding('utf8');
            stream.on('data', chunk => { logs.push(chunk.slice(-2000)); logs.splice(0, logs.length - 5); });
        }
        const base = `http://127.0.0.1:${port}`;
        try {
            const deadline = Date.now() + LOAD_TIMEOUT;
            for (;;) {
                signal.throwIfAborted();
                if (closed) throw new Error(`llama-server가 로딩 중에 종료됐습니다. GPU 메모리와 로그를 확인하세요: ${logs.join(' ').slice(-600)}`);
                if (await healthy(base, signal)) break;
                if (Date.now() > deadline) throw new Error('재작성 모델 로딩이 3분을 넘었습니다. nvidia-smi로 GPU 사용 현황을 확인하세요.');
                await pause(250);
            }
            const response = await fetch(`${base}/v1/chat/completions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: AbortSignal.any([signal, AbortSignal.timeout(LOAD_TIMEOUT)]),
            });
            const reply = await response.json();
            if (!response.ok) throw new Error(`재작성 요청 실패: ${reply.error?.message || response.status}. llama-server 로그를 확인하세요.`);
            return rewriteResult(reply);
        } finally {
            this.child.kill();
            await exit;
            this.child = null;
        }
    }

    close() {
        this.controller?.abort();
        this.child?.kill();
    }
}
