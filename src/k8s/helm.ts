import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as yaml from 'js-yaml';

export interface HelmSession {
  dir: string;
  kubeconfigPath: string;
  cleanup: () => Promise<void>;
}

/** Drop a private kubeconfig for helm/kubectl and return a cleanup handle. */
export async function withKubeconfig(kubeconfig: string): Promise<HelmSession> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ot-helm-'));
  const kubeconfigPath = path.join(dir, 'config');
  await fs.writeFile(kubeconfigPath, kubeconfig, { mode: 0o600 });
  return {
    dir,
    kubeconfigPath,
    cleanup: () =>
      fs.rm(dir, { recursive: true, force: true }).catch(() => undefined),
  };
}

/**
 * Write a values object to the session's temp dir and return the `-f <path>`
 * args. Pass `[]` if there's nothing to override.
 */
export async function writeValuesFile(
  session: HelmSession,
  values: Record<string, unknown> | undefined,
): Promise<string[]> {
  if (!values || Object.keys(values).length === 0) return [];
  const p = path.join(session.dir, 'values.yaml');
  await fs.writeFile(p, yaml.dump(values), { mode: 0o600 });
  return ['-f', p];
}

/** Run helm/kubectl. Same contract as ESO's private `run`. */
export function runCommand(
  cmd: string,
  args: string[],
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout?.on('data', (b: Buffer) => {
      console.info('[helm]', b.toString());
      out = (out + b.toString()).slice(-4096);
    });
    child.stderr?.on('data', (b: Buffer) => {
      console.error('[helm]', b.toString());
      err = (err + b.toString()).slice(-4096);
    });
    child.on('error', (e) => {
      console.error('[helm]', `${cmd} failed to start: ${e.message}`);
      reject(new Error(`${cmd} failed to start: ${e.message}`));
    });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else {
        console.error(
          '[helm]',
          `${cmd} ${args.join(' ')} exited ${code}\n` +
            `stdout: ${out.trim()}\nstderr: ${err.trim()}`,
        );
        reject(
          new Error(
            `${cmd} ${args.join(' ')} exited ${code}\n` +
              `stdout: ${out.trim()}\nstderr: ${err.trim()}`,
          ),
        );
      }
    });
  });
}
