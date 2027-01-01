// The Scheduled Task that keeps the recorder running, and the ffmpeg path it relies on. Nothing is registered: the
// script is read and parsed, never run. No emulators.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ffmpegPath } from '../src/ffmpeg.ts';

const root = join(import.meta.dirname, '..');
const script = readFileSync(join(root, 'install-task.ps1'), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'porch-install-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
/** The script without its comments, so a setting that is only described doesn't count. */
const code = script.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');

describe('install-task.ps1', () => {
  it('starts the recorder at boot without a logon, and again whenever it is not running', () => {
    expect(code).toMatch(/New-ScheduledTaskTrigger -AtStartup/);
    expect(code).toMatch(/New-ScheduledTaskPrincipal [^\n]*-LogonType S4U/);
    expect(code).toMatch(/New-ScheduledTaskTrigger -Once [^\n]*-RepetitionInterval \(New-TimeSpan -Minutes 5\)/);
    expect(code).not.toMatch(/-RepetitionDuration/);   // none: repeats indefinitely
    expect(code).toMatch(/-MultipleInstances IgnoreNew/);
    expect(code).toMatch(/-ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/);
    expect(code).toMatch(/Register-ScheduledTask [^\n]*-Trigger \$triggers [^\n]*-Principal \$principal [^\n]*-Settings \$settings/);
  });
  it('runs the keeper, and stops it before the recorder it would start again', () => {
    expect(code).toMatch(/--headless [^\n]*src\\recorder-keep\.ts/);
    expect(code).toMatch(/Sort-Object \{ \$_\.CommandLine -notlike '\*src\\recorder-keep\.ts\*' \}/);
  });
  it("saves ffmpeg's path before registering, and stops if it can't", () => {
    const save = code.indexOf("src\\save-ffmpeg.ts"), register = code.indexOf('Register-ScheduledTask');
    expect(save).toBeGreaterThan(0);
    expect(save).toBeLessThan(register);
    expect(code.slice(save, register)).toMatch(/if \(\$LASTEXITCODE -ne 0\) \{ throw /);
  });
  it.runIf(process.platform === 'win32')('parses as PowerShell', () => {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${join(root, 'install-task.ps1')}', [ref]$null, [ref]$e); $e.Count`],
    { encoding: 'utf8', timeout: 60_000, windowsHide: true });
    expect(r.stdout.trim()).toBe('0');
  }, 60_000);
});

describe('install-door-task.ps1', () => {
  const door = readFileSync(join(root, 'install-door-task.ps1'), 'utf8').split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');
  it('keeps the door watcher running with no window or terminal, with or without admin rights', () => {
    expect(door).toMatch(/--headless [^\n]*src\\door-trial\.ts/);
    expect(door).toMatch(/-Once [^\n]*-RepetitionInterval \(New-TimeSpan -Minutes 5\)/);
    expect(door).toMatch(/if \(\$admin\) \{ 'S4U' \} else \{ 'Interactive' \}/);
    expect(door).toMatch(/-MultipleInstances IgnoreNew/);
    expect(door).toMatch(/-ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/);
  });
  it.runIf(process.platform === 'win32')('parses as PowerShell', () => {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${join(root, 'install-door-task.ps1')}', [ref]$null, [ref]$e); $e.Count`],
    { encoding: 'utf8', timeout: 60_000, windowsHide: true });
    expect(r.stdout.trim()).toBe('0');
  }, 60_000);
});

describe('ffmpeg path', () => {
  const exe = process.execPath;   // any file that exists stands in for ffmpeg.exe
  it('uses the saved path when the environment has no LOCALAPPDATA or PATH (the task without a logon)', () => {
    const cfg = join(dir, 'a.json');
    writeFileSync(cfg, JSON.stringify({ projectId: 'p', ffmpeg: exe }));
    expect(ffmpegPath({ env: {}, configFile: cfg })).toBe(exe);
    expect(ffmpegPath({ env: { FFMPEG: 'C:\\x\\ffmpeg.exe' }, configFile: cfg })).toBe('C:\\x\\ffmpeg.exe');
  });
  it('ignores a saved path that no longer exists', () => {
    const cfg = join(dir, 'b.json');
    writeFileSync(cfg, JSON.stringify({ ffmpeg: join(dir, 'gone', 'ffmpeg.exe') }));
    expect(ffmpegPath({ env: { LOCALAPPDATA: join(dir, 'none') }, configFile: cfg })).toBe('ffmpeg');
  });
  it('save-ffmpeg.ts writes the path found into config.json, keeping the rest; with no ffmpeg it fails and writes nothing', () => {
    const secrets = join(dir, 'secrets');
    mkdirSync(secrets);
    writeFileSync(join(secrets, 'config.json'), JSON.stringify({ projectId: 'demo', appUrl: 'https://example.test/' }));
    const run = (env: NodeJS.ProcessEnv) => spawnSync(process.execPath, ['--import', 'tsx', 'src/save-ffmpeg.ts'],
      { encoding: 'utf8', cwd: root, timeout: 30_000, env: { SystemRoot: process.env.SystemRoot, PORCH_SECRETS: secrets, ...env } });
    const empty = join(dir, 'empty');
    mkdirSync(empty);
    const none = run({ LOCALAPPDATA: empty, PATH: empty });
    expect(none.status).toBe(1);
    expect(JSON.parse(readFileSync(join(secrets, 'config.json'), 'utf8')).ffmpeg).toBeUndefined();
    const ok = run({ FFMPEG: exe });
    expect(ok.status, ok.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(secrets, 'config.json'), 'utf8'))).toEqual({ projectId: 'demo', appUrl: 'https://example.test/', ffmpeg: exe });
  }, 60_000);
});
