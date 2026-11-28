import * as React from 'react';
import { AGENT_NAME, HANDOFF_AVAILABLE, useRunner } from '../../utils/handoff';

/**
 * A strip under the topbar while the "Write with <agent>" switch is on.
 *
 * Hand-off mode changes where generated text comes from, so it should never be
 * on without it being obvious on every screen. Renders nothing when the switch
 * is off or the hand-off is not available on this machine.
 */
export function HandoffBanner(): React.ReactElement | null {
  const [runner, setRunner] = useRunner();
  if (!HANDOFF_AVAILABLE || runner !== 'agent') return null;

  return (
    <div className="handoff-banner" role="status">
      <span className="handoff-banner-text">
        Writing with {AGENT_NAME}: new stories are handed off instead of running on the local models.
      </span>
      <button
        type="button"
        className="handoff-banner-off"
        onClick={() => { setRunner('local'); }}
      >
        Switch to local models
      </button>
    </div>
  );
}
