import { useState } from 'react';

/**
 * Independent <Backdrop> component.
 * Displays the static hawker-centre image if available, otherwise a dark background.
 * Contains ZERO ordering logic so it can be replaced with a Genie-generated environment later.
 */
export function Backdrop() {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <section className="backdrop" aria-label="Mei Ling Market Kopitiam Stall">
      {!imageFailed && (
        <img
          src="/hawker-backdrop.png"
          alt="Mei Ling Market Singapore kopitiam drinks stall"
          className="backdrop-image"
          onError={() => setImageFailed(true)}
        />
      )}
      <div className="backdrop-overlay">
        <div className="backdrop-title-group">
          <span className="backdrop-badge">Mei Ling Market · Singapore</span>
          <h1 className="backdrop-title">Kopitiam Practice</h1>
          <p className="backdrop-subtitle">
            Order your kopi or teh by voice — Uncle will teach you how to say it like a local.
          </p>
        </div>
      </div>
    </section>
  );
}
