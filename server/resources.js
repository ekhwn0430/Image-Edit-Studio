import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const cpuTimes = () => os.cpus().reduce((sum, cpu) => ({ idle: sum.idle + cpu.times.idle, total: sum.total + Object.values(cpu.times).reduce((a, b) => a + b, 0) }), { idle: 0, total: 0 });
const numeric = text => Number.isFinite(Number.parseFloat(text)) ? Number.parseFloat(text) : null;

export class ResourceMonitor {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.previous = cpuTimes();
    this.value = { cpu: null, cpuName: os.cpus()[0]?.model || 'CPU', cores: os.cpus().length, memoryTotal: os.totalmem(), memoryUsed: os.totalmem() - os.freemem(), gpus: [], gpuError: 'GPU 측정 준비 중', sampledAt: null };
  }

  async sample() {
    if (this.sampling) return;
    this.sampling = true;
    try {
      const current = cpuTimes();
      const total = current.total - this.previous.total;
      const cpu = total ? Math.max(0, Math.min(100, 100 * (1 - (current.idle - this.previous.idle) / total))) : null;
      this.previous = current;
      const gpus = [];
      let gpuError = null;
      try {
        const { stdout } = await execute('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 3000 });
        for (const line of stdout.trim().split(/\r?\n/).filter(Boolean)) {
          const [name, utilization, used, totalMemory, temperature, power] = line.split(',').map(value => value.trim());
          gpus.push({ name, utilization: numeric(utilization), memoryUsed: numeric(used), memoryTotal: numeric(totalMemory), temperature: numeric(temperature), power: numeric(power) });
        }
      } catch { gpuError = 'NVIDIA GPU 지표를 읽을 수 없습니다. nvidia-smi와 드라이버를 확인하세요.'; }
      this.value = { ...this.value, cpu, memoryTotal: os.totalmem(), memoryUsed: os.totalmem() - os.freemem(), processMemory: process.memoryUsage().rss, gpus, gpuError, sampledAt: new Date().toISOString() };
      this.onUpdate(this.value);
    } finally { this.sampling = false; }
  }

  start() { this.sample(); this.timer = setInterval(() => this.sample(), 2000); this.timer.unref(); }
  stop() { clearInterval(this.timer); }
}
