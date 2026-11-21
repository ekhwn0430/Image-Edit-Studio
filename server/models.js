import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readJson, writeJson, fail } from './storage.js';
import { MODEL_PROFILES, profileFor, auxiliaryKind } from '../public/model-profiles.js';

export const ROLES = ['model', 'vae', 'text_encoder', 'vision_encoder'];
export const ROLE_NAMES = { model: '메인 모델', vae: 'VAE', text_encoder: '텍스트 인코더', vision_encoder: '비전 인코더' };
const normalize = value => path.resolve(value).toLowerCase();
const modelId = (file, role) => createHash('sha256').update(`${role}:${normalize(file)}`).digest('hex').slice(0, 20);

function inferRole(file) {
  const name = path.basename(file).toLowerCase();
  const auxiliary = auxiliaryKind(name);
  if (auxiliary) return auxiliary.role;
  if (/qwen[_-]image|flux/i.test(name)) return 'model';
  return null;
}

export class ModelLibrary {
  constructor(root, configPath = path.join(root, 'config.json')) {
    this.root = root;
    this.configPath = configPath;
    this.registryPath = path.join(root, 'data', 'models.json');
    this.hiddenPath = path.join(root, 'data', 'hidden-models.json');
    this.items = [];
  }

  config() {
    const settings = readJson(this.configPath, {});
    const base = path.dirname(this.configPath);
    return { ...settings, ...Object.fromEntries(['engine', ...ROLES].map(role => [role, settings[role] ? path.resolve(base, settings[role]) : ''])) };
  }

  async scan() {
    const config = this.config();
    const candidates = new Map();
    const registered = readJson(this.registryPath, []);
    const hidden = new Set(readJson(this.hiddenPath, []));
    const add = (file, role) => { if (file && role && !hidden.has(modelId(file, role))) candidates.set(modelId(file, role), { file: path.resolve(file), role }); };
    for (const role of ROLES) add(config[role], role);
    for (const saved of Object.values(config.modelProfiles || {})) for (const role of ROLES) if (saved[role]) add(path.resolve(path.dirname(this.configPath), saved[role]), role);
    for (const item of registered) add(item.path, item.role);
    for (const job of readJson(path.join(this.root, 'data', 'history.json'), [])) {
      for (const role of ROLES) add(job.models?.[role]?.path, role);
    }
    const roots = new Set([path.join(this.root, 'models'), ...ROLES.filter(role => config[role]).map(role => path.dirname(config[role]))]);
    const visited = new Set();
    const walk = async (directory, depth = 0) => {
      if (depth > 6 || visited.has(normalize(directory))) return;
      visited.add(normalize(directory));
      let entries;
      try { entries = await fs.readdir(directory, { withFileTypes: true }); }
      catch (error) { if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) return; throw error; }
      for (const entry of entries) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) await walk(file, depth + 1);
        else if (entry.isFile() && /\.(gguf|safetensors)$/i.test(entry.name)) add(file, inferRole(file));
      }
    };
    for (const directory of roots) await walk(directory);
    this.items = await Promise.all([...candidates].map(async ([id, { file, role }]) => {
      let stat;
      try { stat = await fs.stat(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const profile = role === 'model' ? profileFor(path.basename(file)) : null;
      const kind = auxiliaryKind(path.basename(file));
      const family = role === 'model' ? profile?.id : kind?.role === role ? kind.family : null;
      const supported = !!family;
      return {
        id, path: file, role, roleName: ROLE_NAMES[role], name: path.basename(file),
        bytes: stat?.isFile() ? stat.size : 0, exists: !!stat?.isFile(), supported, profile, family, familyName: MODEL_PROFILES[family]?.name || '',
        selected: normalize(file) === normalize(config[role] || path.join(this.root, '__unset__')),
        source: normalize(file).startsWith(`${normalize(this.root)}${path.sep}`) ? '프로젝트' : '외부 경로',
        reason: supported ? '' : '지원하는 메인 모델 또는 보조 파일 형식이 아닙니다.'
      };
    }));
    for (const item of this.items.filter(model => model.profile)) {
      item.ready = item.profile.roles.every(role => this.items.some(model => model.role === role && model.family === item.profile.id && model.exists));
      if (!item.ready) item.reason = `${item.profile.name}용 보조 모델을 준비하세요. setup.cmd -DownloadExtraModels로 추가 파일을 받을 수 있습니다.`;
    }
    this.items.sort((a, b) => Number(b.selected) - Number(a.selected) || a.name.localeCompare(b.name));
    return this.items;
  }

  async register(file, role) {
    if (!ROLES.includes(role) || typeof file !== 'string' || !path.isAbsolute(file) || !/\.(gguf|safetensors)$/i.test(file)) {
      throw fail(400, '모델 역할과 GGUF 또는 safetensors 파일의 절대 경로를 지정하세요.');
    }
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) throw fail(400, '해당 모델 파일을 찾을 수 없습니다.');
    const registered = readJson(this.registryPath, []);
    if (!registered.some(item => normalize(item.path) === normalize(file) && item.role === role)) {
      registered.push({ path: path.resolve(file), role });
      writeJson(this.registryPath, registered);
    }
    writeJson(this.hiddenPath, readJson(this.hiddenPath, []).filter(id => id !== modelId(file, role)));
    return this.scan();
  }

  async remove(id) {
    await this.scan();
    const model = this.items.find(item => item.id === id);
    if (!model) throw fail(404, '모델 경로를 찾을 수 없습니다.');
    if (model.source !== '외부 경로') throw fail(400, '프로젝트 내부 모델은 목록에서 삭제할 수 없습니다.');
    if (model.selected) throw fail(400, '다른 모델을 선택한 뒤 이 경로를 삭제하세요.');
    writeJson(this.registryPath, readJson(this.registryPath, []).filter(item => modelId(item.path, item.role) !== id));
    writeJson(this.hiddenPath, [...new Set([...readJson(this.hiddenPath, []), id])]);
    return this.scan();
  }

  async files(directory) {
    directory ||= path.dirname(this.config().model || path.join(this.root, 'models', 'model.gguf'));
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw fail(400, '폴더의 절대 경로를 입력하세요.');
    directory = path.resolve(directory);
    let entries;
    try { entries = await fs.readdir(directory, { withFileTypes: true }); }
    catch { throw fail(400, '폴더를 읽을 수 없습니다. 경로와 접근 권한을 확인하세요.'); }
    const files = entries.filter(entry => entry.isDirectory() || (entry.isFile() && /\.(gguf|safetensors)$/i.test(entry.name))).map(entry => ({ name: entry.name, path: path.join(directory, entry.name), directory: entry.isDirectory() }));
    files.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
    return { directory, parent: path.dirname(directory), entries: files };
  }

  async select(role, id) {
    await this.scan();
    const model = this.items.find(item => item.id === id && item.role === role);
    if (!model?.exists || !model.supported) throw fail(400, '사용 가능한 모델을 선택하세요.');
    const settings = readJson(this.configPath, {});
    const current = profileFor(path.basename(settings.model || ''));
    settings.modelProfiles ||= {};
    const capture = () => Object.fromEntries(ROLES.map(key => [key, settings[key] ? path.resolve(path.dirname(this.configPath), settings[key]) : '']));
    if (current) settings.modelProfiles[current.id] = capture();
    if (role === 'model') {
      settings.model = model.path;
      for (const key of ['vae', 'text_encoder', 'vision_encoder']) {
        const savedPath = settings.modelProfiles[model.profile.id]?.[key];
        const compatible = this.items.filter(item => item.role === key && item.family === model.profile.id && item.exists);
        settings[key] = model.profile.roles.includes(key) ? (compatible.find(item => savedPath && normalize(item.path) === normalize(path.resolve(path.dirname(this.configPath), savedPath))) || compatible[0])?.path || '' : '';
      }
    } else {
      if (model.family !== current?.id) throw fail(400, '현재 메인 모델과 호환되는 보조 모델을 선택하세요.');
      settings[role] = model.path;
    }
    const selected = role === 'model' ? model.profile : current;
    settings.modelProfiles[selected.id] = capture();
    writeJson(this.configPath, settings);
    return this.scan();
  }

  async resolve(ids = {}) {
    await this.scan();
    const config = this.config();
    const main = ids.model ? this.items.find(item => item.id === ids.model && item.role === 'model') : this.items.find(item => item.role === 'model' && item.selected);
    if (!main?.exists || !main.profile) throw fail(400, '지원하는 메인 모델을 선택하세요.');
    const profile = main.profile;
    const saved = config.modelProfiles?.[profile.id] || {};
    const models = { model: { id: main.id, path: main.path, name: main.name } };
    for (const role of profile.roles) {
      const compatible = this.items.filter(item => item.role === role && item.family === profile.id && item.exists);
      const savedPath = saved[role];
      const item = ids[role] ? compatible.find(entry => entry.id === ids[role]) : compatible.find(entry => entry.selected) || compatible.find(entry => savedPath && normalize(entry.path) === normalize(path.resolve(path.dirname(this.configPath), savedPath))) || compatible[0];
      if (!item) throw fail(400, `${profile.name}용 ${ROLE_NAMES[role]} 파일을 준비하거나 선택하세요.`);
      models[role] = { id: item.id, path: item.path, name: item.name };
    }
    if (!config.backend || !config.engine || !(await fs.stat(config.engine).catch(() => null))?.isFile()) {
      throw fail(400, '실행 엔진을 찾을 수 없습니다. setup.cmd를 먼저 실행하세요.');
    }
    return { models, profile, engine: config.engine, backend: config.backend };
  }
}
