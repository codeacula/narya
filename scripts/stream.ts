/**
 * `bun run stream`: get the latest Narya and run it, in one command.
 *
 *   1. Refuse to start if Narya is already running (the port is taken).
 *   2. `git pull --ff-only`. If that fails (offline, local edits, a diverged
 *      branch) it says why and carries on with the code already here: a pull
 *      problem should not stop a stream from starting.
 *   3. `bun install --frozen-lockfile`, a no-op unless dependencies changed.
 *   4. Typecheck and build into dist-next/, then swap it into dist/. A failed
 *      build leaves the last good dist/ untouched, and this stops rather than
 *      quietly serving an old build (that is how a two-week-old build ended up
 *      live without anyone noticing).
 *   5. Start the server in the foreground. Ctrl+C stops it.
 *
 * tsc and vite run on Bun's runtime (`bun --bun`), not the system `node`, so a
 * broken Node install (a partial pacman upgrade, say) cannot block a stream.
 */
import { existsSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '..');
const dist = path.join(root, 'dist');
const distNext = path.join(root, 'dist-next');
const distOld = path.join(root, 'dist-old');
const port = Number(process.env.PORT ?? 4317);

function step(message: string) {
  console.log(`\n\x1b[1;36m▸ ${message}\x1b[0m`);
}

function warn(message: string) {
  console.log(`\x1b[1;33m! ${message}\x1b[0m`);
}

function fail(message: string): never {
  console.error(`\n\x1b[1;31m✗ ${message}\x1b[0m`);
  process.exit(1);
}

async function run(cmd: string[]): Promise<number> {
  const proc = Bun.spawn(cmd, { cwd: root, stdio: ['inherit', 'inherit', 'inherit'] });
  return proc.exited;
}

function portIsFree(p: number): Promise<boolean> {
  return new Promise(resolve => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(p);
  });
}

step(`Checking port ${port}`);
if (!(await portIsFree(port))) {
  fail(`Port ${port} is already in use. Narya is probably still running: stop it (Ctrl+C in its terminal), then run this again.`);
}

step('Pulling the latest from git');
if (await run(['git', 'pull', '--ff-only']) !== 0) {
  warn('git pull failed (see above). Continuing with the code already on this machine.');
}

step('Installing dependencies');
if (await run(['bun', 'install', '--frozen-lockfile']) !== 0) {
  fail('bun install failed. Nothing was started.');
}

step('Typechecking');
if (await run(['bun', '--bun', 'x', 'tsc']) !== 0) {
  fail('Typecheck failed. Nothing was started; the last good build is still in dist/ (`bun run start` serves it).');
}

step('Building');
rmSync(distNext, { recursive: true, force: true });
if (await run(['bun', '--bun', 'x', 'vite', 'build', '--outDir', distNext, '--emptyOutDir']) !== 0) {
  rmSync(distNext, { recursive: true, force: true });
  fail('Build failed. Nothing was started; the last good build is still in dist/ (`bun run start` serves it).');
}
rmSync(distOld, { recursive: true, force: true });
if (existsSync(dist)) renameSync(dist, distOld);
renameSync(distNext, dist);
rmSync(distOld, { recursive: true, force: true });

step(`Starting Narya on port ${port} (Ctrl+C to stop)`);
process.exit(await run(['bun', 'src/server/index.ts']));
