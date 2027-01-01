// Web Push straight from the PC (VAPID). A subscription Apple/Google say is gone (404/410) is deleted.
import webpush from 'web-push';
import type { Device, Store } from './store.ts';

export type PushKind = 'ring' | 'motion' | 'person' | 'near' | 'nearPerson' | 'package' | 'summary' | 'unusual' | 'knock' | 'unlock' | 'battery';
export interface PushPayload { title: string; body: string; url: string; tag: string; kind: PushKind }
// 'unusual' is only a fallback: the pipeline sends unusual alerts to the ring or motion audience (Home mode and
// "Only people" apply to unusual motion too).
const WANTS: Record<PushKind, (d: Device) => boolean> = {
  ring: (d) => d.rings, motion: (d) => d.motion && !d.peopleOnly && !d.nearOnly, person: (d) => d.motion && !!d.peopleOnly && !d.nearOnly,
  near: (d) => d.motion && !!d.nearOnly && !d.peopleOnly, nearPerson: (d) => d.motion && !!d.nearOnly && !!d.peopleOnly, package: (d) => !!d.packages, summary: (d) => !!d.summary, unusual: (d) => d.rings || d.motion, knock: (d) => d.rings,
  battery: (d) => d.rings,
  unlock: () => true,   // every phone with alerts on: nobody opts out of knowing the door opened
};
export const wants = (d: Device, kind: PushKind) => WANTS[kind](d);
export type SendFn = (sub: Device['subscription'], body: string) => Promise<{ statusCode: number }>;

export function vapidSender(keys: { publicKey: string; privateKey: string; subject: string }): SendFn {
  webpush.setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);
  return (sub, body) => webpush.sendNotification(sub, body, { TTL: 600, urgency: 'high' });
}

export class Pusher {
  constructor(private store: Store, private send: SendFn, private log: (m: string) => void = () => {}) {}
  /** Sends to every device whose owner wants this kind (or, given `audience`, that kind: an unusual motion goes only to
   * phones that want motion alerts). Returns how many were sent. `stale` is asked last thing, and true sends nothing.
   * `only` narrows it further. */
  async notify(p: PushPayload, audience: PushKind = p.kind, stale?: () => boolean, only: (d: Device) => boolean = () => true): Promise<number> {
    const devices = (await this.store.devices()).filter((d) => WANTS[audience](d) && only(d));
    if (stale?.()) return 0;
    let sent = 0;
    await Promise.all(devices.map(async (d) => {
      try { await this.send(d.subscription, JSON.stringify(p)); sent++; }
      catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) { await this.store.deleteDoc(d.path); this.log(`push: removed dead device ${d.path}`); }
        else this.log(`push to ${d.path} failed: ${(e as Error).message}`);
      }
    }));
    return sent;
  }
}
