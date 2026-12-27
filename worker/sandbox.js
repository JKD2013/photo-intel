// Runs the pinned ExifTool for one job.
//
// Two modes, chosen at start-up. The worker refuses to start with neither.
//   bwrap      every run gets fresh namespaces: no network, no other processes,
//              a read-only /usr, and only its own job directory.
//   container  the worker itself lives in a locked-down container (see
//              compose.yaml: no network, read-only root, no capabilities).
// Both apply CPU, memory, file-size and open-file rlimits plus a wall-clock kill.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { EXIFTOOL, LIMITS, ROOT } from '../shared/config.js';
import { errors } from '../shared/errors.js';

const TOOL_DIR = path.join(ROOT, 'vendor', 'exiftool');
const ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8', HOME: '/nonexistent' };

function rlimits() {
  return ['prlimit', '--core=0', `--cpu=${LIMITS.cpuSeconds}`, `--as=${LIMITS.memoryBytes}`,
    `--fsize=${LIMITS.uploadBytes * 2 + 1024 * 1024}`, '--nofile=64', '--'];
}

function command(mode, jobDir, args) {
  // `-config ""` must come first: it stops ExifTool loading any .ExifTool_config.
  if (mode === 'container') {
    return { argv: [...rlimits(), 'perl', path.join(TOOL_DIR, 'exiftool'), '-config', '', ...args(jobDir)], cwd: '/' };
  }
  const bwrap = ['bwrap', '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
    '--setenv', 'PATH', ENV.PATH, '--setenv', 'LC_ALL', ENV.LC_ALL, '--setenv', 'HOME', ENV.HOME,
    '--uid', '65534', '--gid', '65534', '--cap-drop', 'ALL', '--hostname', 'sandbox',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    '--dev', '/dev', '--ro-bind', path.join(TOOL_DIR, 'exiftool'), '/tool/exiftool', '--ro-bind', path.join(TOOL_DIR, 'lib'), '/tool/lib'];
  if (jobDir) {
    bwrap.push('--dir', '/job', '--ro-bind', path.join(jobDir, 'in'), '/job/in', '--bind', path.join(jobDir, 'out'), '/job/out');
  }
  bwrap.push('--remount-ro', '/', '--chdir', '/');
  return { argv: [...rlimits(), ...bwrap, '--', 'perl', '/tool/exiftool', '-config', '', ...args('/job')], cwd: '/' };
}

let mode = null;

/** Picks a sandbox and proves it can run the pinned version. */
export function initSandbox(wanted = process.env.PHOTO_INTEL_SANDBOX || 'bwrap') {
  if (!['bwrap', 'container'].includes(wanted)) throw new Error('PHOTO_INTEL_SANDBOX must be "bwrap" or "container"');
  const { argv } = command(wanted, null, () => ['-ver']);
  const r = spawnSync(argv[0], argv.slice(1), { env: ENV, cwd: '/', encoding: 'utf8', timeout: 15_000 });
  const version = r.stdout?.trim();
  if (r.error || r.status !== 0) {
    throw new Error(`Sandbox "${wanted}" is not usable: ${r.error?.message || r.stderr?.trim()}\n`
      + 'Install bubblewrap (apt install bubblewrap) or use the provided compose.yaml. See README.md.');
  }
  if (version !== EXIFTOOL.version) throw new Error(`Expected ExifTool ${EXIFTOOL.version}, found "${version}". Run: npm run setup`);
  mode = wanted;
  return { mode, version };
}

/**
 * Runs ExifTool. `args` receives the job directory as seen inside the sandbox.
 * No shell is involved: each argument is passed as a separate argv entry.
 */
export function runExifTool(jobDir, args, { timeoutMs, signal }) {
  if (!mode) throw new Error('sandbox not initialised');
  const { argv, cwd } = command(mode, jobDir, args);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const child = spawn(argv[0], argv.slice(1), { env: ENV, cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const out = []; const err = [];
    let outBytes = 0; let errBytes = 0; let failure = null;

    const kill = (reason) => {
      failure ??= reason;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => kill(errors.timeout()), timeoutMs);
    const onAbort = () => kill(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (d) => {
      outBytes += d.length;
      if (outBytes > LIMITS.stdoutBytes) kill(errors.tooMuch()); else out.push(d);
    });
    child.stderr.on('data', (d) => {
      if (errBytes < LIMITS.stderrBytes) err.push(d.subarray(0, LIMITS.stderrBytes - errBytes));
      errBytes += d.length;
    });
    child.on('error', (e) => { failure ??= e; });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (failure) return reject(failure);
      // SIGXCPU / SIGKILL from an rlimit.
      if (sig || code >= 128) return reject(errors.timeout());
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    });
  });
}
