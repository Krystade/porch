// What the PorchRecorder task runs: keeps the recorder (main.ts) going, and starts it again with new code after
// `npm -w recorder run recorder-update`, without admin rights. Kept tiny because a change to this file or
// keep-running.ts still needs install-task.ps1.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, paths } from './config.ts';
import { keepRunning } from './keep-running.ts';
import { fileLog, guardProcess, singleInstance } from './ops.ts';

const log = fileLog(paths.log), say = (m: string) => log(`keeper: ${m}`);
guardProcess(say);
if (!(await singleInstance('porch-recorder-keeper'))) { say('already running'); process.exit(0); }
keepRunning({
  log: say, request: paths.recorderUpdate,
  start: () => spawn(process.execPath, ['--import', import.meta.resolve('tsx'), join(ROOT, 'src', 'main.ts')],
    { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'inherit', 'pipe', 'ipc'] }),
});
