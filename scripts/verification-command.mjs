import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export async function runVerificationCommand(executable, args, {
  label, cwd, env = process.env, timeout = 600_000, log = console.log,
}) {
  log(`[${label}] $ ${executable} ${args.join(' ')}`);
  const started = Date.now();
  const processGroup = process.platform !== 'win32';
  const child = spawn(executable, args, { cwd, env, detached: processGroup, stdio: ['ignore', 'pipe', 'pipe'] });
  let timedOut = false;
  let spawnError;
  let killTimer;
  function signalChild(signal) {
    if (!child.pid) return;
    try {
      if (processGroup) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }

  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream, crlfDelay: Infinity }).on('line', (line) => {
      log(`[${label}] | ${line}`);
    });
  }
  const completed = new Promise((resolve) => {
    child.on('error', (error) => { spawnError = error; });
    child.once('close', (status, signal) => resolve({ status, signal }));
  });
  const timer = setTimeout(() => {
    timedOut = true;
    log(`[${label}] TIMEOUT after ${timeout / 1000}s, terminating command and its workers`);
    signalChild('SIGTERM');
    killTimer = setTimeout(() => signalChild('SIGKILL'), 5_000);
  }, timeout);

  const { status, signal } = await completed;
  clearTimeout(timer);
  clearTimeout(killTimer);
  if (timedOut) signalChild('SIGKILL');
  const code = timedOut ? 124 : status ?? 1;
  log(`[${label}] exit=${code} duration=${((Date.now() - started) / 1000).toFixed(1)}s` +
    (signal ? ` signal=${signal}` : '') + (spawnError ? ` error=${spawnError.message}` : ''));
  return code;
}
