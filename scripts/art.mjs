import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
for (const name of ['tern','ladies1','ladies2','court']) {
  const out = 'app/'+name+'.webp';
  const r = spawnSync('cwebp',['-quiet','-q','89','-m','6','app/'+name+'.png','-o',out],{stdio:'inherit'});
  if (r.error?.code === 'ENOENT' && existsSync(out)) continue;
  if (r.status !== 0) throw Error('cwebp required for '+name);
}
