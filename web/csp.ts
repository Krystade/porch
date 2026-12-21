// Content-Security-Policy for production builds, as a <meta> tag (GitHub Pages can't send headers).
// Dev builds get none: Vite's dev server injects inline scripts and styles.
import type { Plugin } from 'vite';

export const AUTH_DOMAIN = 'https://krystade-porch.firebaseapp.com';
export const CSP: Record<string, string[]> = {
  'default-src': ["'self'"],
  // apis.google.com: Firebase Auth's helper iframe loader (loaded proactively on iOS Safari).
  // recaptcha: Identity Platform's invisible bot check on sign-in, if it is ever switched on.
  'script-src': ["'self'", 'https://apis.google.com', 'https://www.google.com/recaptcha/', 'https://www.gstatic.com/recaptcha/'],
  // Firebase Auth's hidden iframe and gapi set inline style attributes.
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'blob:', 'https://firebasestorage.googleapis.com'],
  'media-src': ["'self'", 'blob:', 'https://firebasestorage.googleapis.com'],
  // Auth (identitytoolkit, securetoken), Firestore, Storage. WebRTC itself isn't governed by connect-src.
  'connect-src': ["'self'", 'https://*.googleapis.com'],
  'frame-src': [AUTH_DOMAIN, 'https://www.google.com/recaptcha/', 'https://recaptcha.google.com/recaptcha/'],
  'worker-src': ["'self'"],
  'manifest-src': ["'self'"],
  'font-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
};
export const cspString = (p = CSP) => Object.entries(p).map(([k, v]) => `${k} ${v.join(' ')}`).join('; ');

export function cspPlugin(): Plugin {
  return {
    name: 'porch-csp', apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: cspString() }, injectTo: 'head-prepend' }],
  };
}
