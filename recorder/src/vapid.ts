// One-time: make the Web Push (VAPID) key pair and store it in .secrets/config.json. Prints the public key for the app.
import webpush from 'web-push';
import { loadConfig, saveConfig } from './config.ts';

const cfg = loadConfig();
if (!cfg.vapid) { const k = webpush.generateVAPIDKeys(); cfg.vapid = { ...k, subject: cfg.appUrl.startsWith('https://') ? cfg.appUrl : 'https://krystade.github.io/porch/' }; saveConfig(cfg); }
console.log(cfg.vapid.publicKey);
