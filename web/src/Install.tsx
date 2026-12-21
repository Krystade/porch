// One-time sheet in an iOS Safari tab: alerts only work from the Home Screen app.
// Steps checked against Apple's iPhone User Guide, "Open as Web App" (support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios,
// read 2026-12-21): tap the Page Menu button then Share (or the Share button when the Tabs layout is Bottom or Top),
// scroll and tap Add to Home Screen (if missing: Edit Actions at the bottom), turn on Open as Web App, tap Add.
const SEEN_KEY = 'porch.installSheet';
export const installSheetSeen = () => { try { return localStorage.getItem(SEEN_KEY) === 'seen'; } catch { return true; } };
export const markInstallSheetSeen = () => { try { localStorage.setItem(SEEN_KEY, 'seen'); } catch { /* private mode */ } };

const ShareIcon = () => (
  <svg className="sicon" viewBox="0 0 16 18" aria-label="Share"><path d="M8 11V1.5M4.5 5L8 1.5 11.5 5M3 8H2v8.5h12V8h-1" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
const MoreIcon = () => (
  <svg className="sicon" viewBox="0 0 18 18" aria-label="Page Menu"><circle cx="9" cy="9" r="8" fill="none" stroke="currentColor" strokeWidth="1.4" /><circle cx="5.2" cy="9" r="1.2" fill="currentColor" /><circle cx="9" cy="9" r="1.2" fill="currentColor" /><circle cx="12.8" cy="9" r="1.2" fill="currentColor" /></svg>
);
const AddIcon = () => (
  <svg className="sicon" viewBox="0 0 18 18" aria-hidden><rect x="1.5" y="1.5" width="15" height="15" rx="4" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M9 5.5v7M5.5 9h7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
);

export function InstallSheet({ signedIn, onClose }: { signedIn: boolean; onClose: () => void }) {
  return (
    <div className="scrim" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="install-title" data-testid="install-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="grab" aria-hidden />
        <h2 id="install-title">Get ring alerts on this iPhone</h2>
        <p className="lead">Alerts only work when Porch is on your Home Screen. It takes four taps in Safari:</p>
        <ol className="steps">
          <li><span className="n">1</span><span>Tap <MoreIcon /> at the bottom, then <b>Share</b> <ShareIcon />. If you see <ShareIcon /> on its own, tap that.</span></li>
          <li><span className="n">2</span><span>Scroll down and tap <b>Add to Home Screen</b> <AddIcon />.</span></li>
          <li><span className="n">3</span><span>Leave <b>Open as Web App</b> on, then tap <b>Add</b>.</span></li>
          <li><span className="n">4</span><span>Open Porch from your Home Screen{signedIn ? ' and type the household code once more' : ' and type the household code there'}.</span></li>
        </ol>
        <button className="btn primary" onClick={onClose}>Got it</button>
        <button className="link" onClick={onClose}>Not now</button>
      </div>
    </div>
  );
}
