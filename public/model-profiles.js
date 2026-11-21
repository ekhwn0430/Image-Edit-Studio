export const MODEL_PROFILES = {
  'qwen-edit-2511': { id: 'qwen-edit-2511', name: 'Qwen Image Edit 2511', badge: '2511', roles: ['vae', 'text_encoder', 'vision_encoder'], cfg: 2.5, regionCfg: 4, steps: 20, multiple: 16, flowShift: 3, modelArgs: 'qwen_image_zero_cond_t=true' },
  'flux2-klein-9b': { id: 'flux2-klein-9b', name: 'FLUX.2 Klein 9B', badge: 'KLEIN 9B', roles: ['vae', 'text_encoder'], cfg: 1, regionCfg: 1, steps: 4, multiple: 16 },
  'qwen21-turbo': { id: 'qwen21-turbo', name: 'Qwen Image 2.1 Turbo', badge: '2.1 TURBO', roles: ['vae', 'text_encoder', 'vision_encoder'], cfg: 1, regionCfg: 1, steps: 8, fixedSteps: true, multiple: 32, sigmas: [1, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0] }
};

export function profileFor(file = '') {
  if (/qwen[_-]image[_-]edit[_-]2511/i.test(file)) return MODEL_PROFILES['qwen-edit-2511'];
  if (/flux[_-]?2[_-]klein[_-]9b/i.test(file)) return MODEL_PROFILES['flux2-klein-9b'];
  if (/qwen[_-]image[_-]2[._]1[_-]turbo/i.test(file)) return MODEL_PROFILES['qwen21-turbo'];
  return null;
}

export function auxiliaryKind(file) {
  if (/flux[_-]?2[_-](vae|ae)/i.test(file)) return { role: 'vae', family: 'flux2-klein-9b' };
  if (/qwen[_-]image[_-]2[._]1[_-]vae/i.test(file)) return { role: 'vae', family: 'qwen21-turbo' };
  if (/qwen[_-]image[_-]vae/i.test(file)) return { role: 'vae', family: 'qwen-edit-2511' };
  if (/qwen[_-]?2[._]5[_-]?vl/i.test(file)) return { role: /mmproj/i.test(file) ? 'vision_encoder' : 'text_encoder', family: 'qwen-edit-2511' };
  if (/qwen[_-]?3[_-]?vl/i.test(file)) return { role: /mmproj/i.test(file) ? 'vision_encoder' : 'text_encoder', family: 'qwen21-turbo' };
  if (/qwen[_-]?3[_-]8b/i.test(file)) return { role: 'text_encoder', family: 'flux2-klein-9b' };
  return null;
}

export const jobProfile = job => MODEL_PROFILES[job.profile?.id] || profileFor(job.models.model.name) || MODEL_PROFILES['qwen-edit-2511'];
