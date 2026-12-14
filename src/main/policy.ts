// Loads the machine-wide admin policy (see shared/policy.ts) when the app starts.
// Sources, all merged: SKRT_POLICY_FILE (for testing or a custom location), the platform's policy
// file, and on Windows the registry keys HKLM and HKCU\Software\Policies\SecureKeyRT that the ADMX
// template in policy/ writes.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mergePolicies, normalisePolicy, policyFromRegistry, type Policy } from '../shared/policy';

export function policyFiles(platform = process.platform, env = process.env): string[] {
  const files: string[] = [];
  if (platform === 'win32') files.push(join(env.ProgramData || 'C:\\ProgramData', 'SecureKeyRT', 'policy.json'));
  else if (platform === 'darwin') files.push('/Library/Application Support/SecureKeyRT/policy.json');
  else files.push('/etc/securekeyrt/policy.json');
  if (env.SKRT_POLICY_FILE) files.push(env.SKRT_POLICY_FILE);
  return files;
}

export interface LoadedPolicy {
  policy: Policy;
  /** Where settings came from, for Help > About. */
  sources: string[];
  /** Files that exist but could not be read. */
  problems: string[];
}

export function loadPolicy(platform = process.platform, env = process.env): LoadedPolicy {
  const parts: Policy[] = [];
  const sources: string[] = [];
  const problems: string[] = [];
  if (platform === 'win32') {
    for (const hive of ['HKLM', 'HKCU']) {
      const key = `${hive}\\Software\\Policies\\SecureKeyRT`;
      try {
        const out = execFileSync('reg', ['query', key], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
        const p = policyFromRegistry(out);
        if (Object.keys(p).length) { parts.push(p); sources.push(key); }
      } catch { /* the key doesn't exist */ }
    }
  }
  for (const file of policyFiles(platform, env)) {
    if (!existsSync(file)) continue;
    try {
      parts.push(normalisePolicy(JSON.parse(readFileSync(file, 'utf8'))));
      sources.push(file);
    } catch (err) {
      problems.push(`${file}: ${(err as Error).message}`);
    }
  }
  return { policy: mergePolicies(...parts), sources, problems };
}
