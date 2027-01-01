// How early a phone's "I'm home" over cellular (worker/src/home.ts) comes, next to when the same arrival was noticed here.
//   npm -w recorder run home-trial
import { readFileSync } from 'node:fs';
import { loadConfig, paths } from './config.ts';
import { Store } from './store.ts';

const cfg = loadConfig(), store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
const lines = readFileSync(paths.doorLog, 'utf8').split('\n');
/** The first line with `what` from a minute before the signal to 20 minutes after it, as seconds after the signal. */
const next = (at: number, what: string) => {
  const l = lines.find((x) => { const t = Date.parse(x.slice(0, 24)); return t >= at - 60_000 && t <= at + 20 * 60_000 && x.includes(what); });
  return l ? `${((Date.parse(l.slice(0, 24)) - at) / 1000).toFixed(0)} s` : 'never';
};
const got = (await store.db.collection('homes').orderBy('at').get()).docs.map((d) => d.data() as { at: number; how: string });
for (const g of got) console.log(`${new Date(g.at).toLocaleString('en-US')}  ${g.how.padEnd(8)} on the Wi-Fi after ${next(g.at, ': ARRIVED')}, face matched after ${next(g.at, ' matches (')}, unlock sent after ${next(g.at, 'UNLOCKING for ')}`);
if (!got.length) console.log('No signals yet.');
process.exit(0);
