// npm -w recorder run invite -- someone@example.com "Name": makes their login + member doc, prints a set-password link.
import { loadConfig, paths } from './config.ts';
import { Store } from './store.ts';

const [email, ...name] = process.argv.slice(2);
if (!email || !name.length) { console.error('usage: invite <email> <name>'); process.exit(2); }
const cfg = loadConfig();
const store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
const { link } = await store.invite(email, name.join(' '));
console.log(`Invited ${name.join(' ')}. Send them this link to set a password, then open ${cfg.appUrl} and Add to Home Screen:\n${link}`);
process.exit(0);
