// Which phone is a resident's? Compares Wi-Fi joins with the visits where only they were recognized, by our own face
// groups or by Ring (whose names end with its plan).
//   npm -w recorder run phone-guess
import { existsSync, readFileSync } from 'node:fs';
import { loadConfig, paths } from './config.ts';
import { joinsNear } from './phone-arrival.ts';
import { loadResidents } from './residents.ts';
import { Store, type EventDoc } from './store.ts';

const text = existsSync(paths.joins) ? readFileSync(paths.joins, 'utf8') : '';
const joins = [...text.matchAll(/^(\S+Z) ([0-9a-f]{12}) (\S+)/gm)].map(([, t, mac, ip]) => ({ at: Date.parse(t), mac, ip }));
if (!joins.length) { console.log('no Wi-Fi joins logged yet'); process.exit(); }
const all = loadResidents(), known = new Set(all.filter((r) => r.phone.mac).map((r) => r.phone.mac.replace(/[^0-9a-f]/gi, '').toLowerCase()));
const cfg = loadConfig();
const store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
const events = (await store.db.collection('events').where('at', '>=', joins[0].at).get()).docs.map((d) => d.data() as EventDoc);
const people = new Map((await store.db.collection('people').get()).docs.filter((d) => d.get('gone') !== true).map((d) => [d.id, d.get('name') as string | undefined]));
/** Our own groups first; someone unnamed in the picture means it wasn't only them. */
const onlyOne = (e: EventDoc) => (e.people?.length ? (e.people.length === 1 ? people.get(e.people[0]) : undefined) : e.names?.length === 1 ? e.names[0] : undefined);
for (const r of all.filter((x) => !x.phone.mac)) {
  const visits = events.filter((e) => onlyOne(e) === r.name).map((e) => e.at);
  const near = joinsNear(visits, joins.filter((j) => !known.has(j.mac))).slice(0, 4);
  console.log(`${r.name}: ${visits.length} visit(s) since logging began. ${near.map((n) => `${n.mac} (${joins.findLast((j) => j.mac === n.mac)!.ip}) joined around ${n.visits}`).join(', ') || 'No phone joined around them.'}`);
}
process.exit();
