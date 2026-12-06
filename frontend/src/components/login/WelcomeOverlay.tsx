'use client';

import { CheckCircle2 } from 'lucide-react';

interface WelcomeOverlayProps {
  text: string;
  detail: string;
  onContinue: () => void;
}

/**
 * Shown after a successful sign-in.
 *
 * The parent automatically opens the dashboard after the greeting.
 * Operators can continue immediately from the same screen.
 */
export default function WelcomeOverlay({ text, detail, onContinue }: WelcomeOverlayProps) {
  return (
    <div
      className="login-welcome"
      role="status"
      aria-live="polite"
    >
      <div className="login-welcome-card">
        <span className="login-welcome-mark" aria-hidden="true">
          <CheckCircle2 size={30} />
        </span>

        <h2 className="login-welcome-title">{text}</h2>
        <p className="login-welcome-detail">{detail}</p>
        <button type="button" className="login-btn mt-4" onClick={onContinue}>Continue to dashboard</button>
      </div>
    </div>
  );
}
