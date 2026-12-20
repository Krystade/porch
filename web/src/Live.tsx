// Live view and talk come to Porch next (TODO N2/N3). Until then Ring's own app does both for free.
export function Live() {
  return (
    <div className="page">
      <h1 className="big">Live</h1>
      <div className="card">
        <p><b>Live view and talking at the door are coming to Porch.</b></p>
        <p className="muted">Until then the Ring app does both for free.</p>
        <a className="btn primary" href="https://account.ring.com/account/dashboard" target="_blank" rel="noreferrer">Open Ring</a>
      </div>
    </div>
  );
}
