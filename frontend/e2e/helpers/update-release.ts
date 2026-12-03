import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm, copyFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { root } from './harness';
import { executableZip } from './zip';

const exec = promisify(execFile);
/** Uses the existing Go test-only Option through an overlay. Production files are never edited. */
export async function createUpdateRelease() {
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-update-e2e-'));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicHex = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  let manifest: Buffer = Buffer.alloc(0), signature: Buffer = Buffer.alloc(0), archive: Buffer = Buffer.alloc(0);
  const server = createServer((request, response) => {
    if (request.url?.endsWith('latest.json.sig')) response.end(signature);
    else if (request.url?.endsWith('latest.json')) response.end(manifest);
    else if (request.url?.endsWith('.zip')) { response.setHeader('Content-Length', archive.length); response.end(archive); }
    else { response.writeHead(404); response.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  async function close() {
    await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  try {
    const original = await readFile(join(root, 'cmd/portfolio/main.go'), 'utf8');
    const seam = 'routerHandler, closeRouter, err := server.NewRouterWithUpdater(database, stateDir, updater.Options{TargetExec: executable, Addr: listener.Addr().String(), Shutdown: cancel})';
    const run = 'func run(ctx context.Context, addr, stateDir string, desktop bool) (err error) {';
    assert.equal(original.split(seam).length, 2, 'updater integration seam changed');
    assert.equal(original.split(run).length, 2, 'engine run seam changed');
    const suffix = process.platform === 'win32' ? '.exe' : '';
    async function build(name: string, version: string, crash: boolean) {
      const source = original.replace(seam,
        `publicKey, _ := buildinfo.PublicKey()\nrouterHandler, closeRouter, err := server.NewRouterWithUpdater(database, stateDir, updater.Options{TargetExec: executable, Addr: listener.Addr().String(), Shutdown: cancel}, updater.WithTestSource(${JSON.stringify(url)}, publicKey))`)
        .replace(run, run + '\n_ = os.WriteFile(stateDir+"/test-pid", []byte(strconv.Itoa(os.Getpid())), 0600)\n' + (crash ? 'return errors.New("E2E injected startup crash")\n' : ''));
      const replacement = join(directory, `${name}-main.go`);
      const overlay = join(directory, `${name}-overlay.json`);
      const binary = join(directory, name + suffix);
      await writeFile(replacement, source, { encoding: 'utf8', mode: 0o600 });
      await writeFile(overlay, JSON.stringify({ Replace: { [join(root, 'cmd/portfolio/main.go')]: replacement } }), 'utf8');
      await exec('go', ['build', '-overlay', overlay, '-trimpath', '-ldflags', `-X portfolio/internal/buildinfo.Version=${version} -X portfolio/internal/buildinfo.PublicKeyHex=${publicHex}`, '-o', binary, './cmd/portfolio'], {
        cwd: root, env: { ...process.env, CGO_ENABLED: '0' }, timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
      });
      return binary;
    }
    const old = await build('old', 'v0.1.0', false);
    const good = await build('good', 'v0.2.0', false);
    const bad = await build('bad', 'v0.2.0', true);
    const install = join(directory, 'portfolio' + suffix);
    await copyFile(old, install); await chmod(install, 0o755);
    const [platform, arch] = (await exec('go', ['env', 'GOOS', 'GOARCH'], { cwd: root })).stdout.trim().split(/\s+/);
    const db = await readFile(join(root, 'internal/db/db.go'), 'utf8');
    const schema = Number(db.match(/const SchemaVersion = (\d+)/)?.[1]);
    assert.ok(schema > 0);
    async function publish(candidate: 'good' | 'bad') {
      archive = executableZip('portfolio' + suffix, await readFile(candidate === 'good' ? good : bad));
      const sha256 = createHash('sha256').update(archive).digest('hex');
      manifest = Buffer.from(JSON.stringify({ schema: 1, version: 'v0.2.0', published_at: new Date().toISOString(), min_schema_version: 1, ledger_schema_version: schema,
        notes: `E2E ${candidate} candidate`, assets: { [`${platform}/${arch}`]: { name: 'portfolio.zip', url: `${url}/releases/download/v0.2.0/portfolio.zip`, size_bytes: archive.length, sha256 } } }), 'utf8');
      signature = Buffer.from(sign(null, manifest, privateKey).toString('hex'), 'ascii');
      return { size: archive.length, sha256 };
    }
    return { install, publish, close };
  } catch (error) { await close(); throw error; }
}
