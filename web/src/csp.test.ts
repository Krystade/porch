import { describe, expect, it } from 'vitest';
import { AUTH_DOMAIN, CSP, cspPlugin, cspString } from '../csp';
import { firebaseConfig } from './config';
import { framed } from './framed';

describe('content security policy', () => {
  it('runs only our own scripts: no inline, no eval, no wildcard', () => {
    const s = CSP['script-src'];
    expect(s).toContain("'self'");
    for (const bad of ["'unsafe-inline'", "'unsafe-eval'", '*', 'https:', 'data:']) expect(s).not.toContain(bad);
    expect(CSP['object-src']).toEqual(["'none'"]);
    expect(CSP['default-src']).toEqual(["'self'"]);
  });
  it('still allows Firebase: auth iframe on the real auth domain, Firestore/Auth/Storage, clip and still media', () => {
    expect(AUTH_DOMAIN).toBe(`https://${firebaseConfig.authDomain}`);
    expect(CSP['frame-src']).toContain(AUTH_DOMAIN);
    expect(CSP['script-src']).toContain('https://apis.google.com');
    expect(CSP['connect-src']).toContain('https://*.googleapis.com');
    expect(CSP['media-src']).toContain('https://firebasestorage.googleapis.com');
    expect(CSP['img-src']).toContain('https://firebasestorage.googleapis.com');
    expect(CSP['worker-src']).toContain("'self'");
  });
  it('is injected as the first <meta> of built pages only', () => {
    const p = cspPlugin();
    expect(p.apply).toBe('build');
    const tags = (p.transformIndexHtml as unknown as () => { attrs: Record<string, string>; injectTo: string }[])();
    expect(tags[0].attrs['http-equiv']).toBe('Content-Security-Policy');
    expect(tags[0].attrs.content).toBe(cspString());
    expect(tags[0].injectTo).toBe('head-prepend');
  });
});

describe('frame guard', () => {
  it('a page inside someone else\'s frame is framed; the top page is not', () => {
    const top = {} as Window;
    expect(framed({ self: top, top } as unknown as Window)).toBe(false);
    expect(framed({ self: top, top: {} } as unknown as Window)).toBe(true);
    expect(framed({ self: top, get top(): Window { throw new Error('cross-origin'); } } as unknown as Window)).toBe(true);
  });
});
