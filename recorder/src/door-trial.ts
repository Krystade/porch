// What the PorchDoor task runs: keeps the door watcher (door-watch.ts) going, and starts it again with new code after
// `npm -w recorder run door-update`, without admin rights. Kept tiny because a change to this file or keep-running.ts
// still needs install-door-task.ps1.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, paths } from './config.ts';
import { keepRunning } from './keep-running.ts';
import { fileLog, guardProcess, singleInstance } from './ops.ts';

const log = fileLog(paths.doorLog), say = (m: string) => log(`keeper: ${m}`);
guardProcess(say);
if (!(await singleInstance('porch-door-keeper'))) { say('already running'); process.exit(0); }
keepRunning({
  log: say, request: paths.doorUpdate,
  start: () => spawn(process.execPath, ['--import', import.meta.resolve('tsx'), join(ROOT, 'src', 'door-watch.ts')],
    { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'inherit', 'pipe', 'ipc'] }),
});
