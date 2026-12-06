'use client';

import { CheckCircle2 } from 'lucide-react';
import { useEffect, useRef } from 'react';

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
  const continueRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    continueRef.current?.focus();
  }, []);
  return (
    <div
      className="login-welcome"
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
      aria-describedby="welcome-detail"
    >
      <div className="login-welcome-card">
        <span className="login-welcome-mark" aria-hidden="true">
          <CheckCircle2 size={30} />
        </span>

        <h2 id="welcome-title" className="login-welcome-title">{text}</h2>
        <p id="welcome-detail" className="login-welcome-detail">{detail}</p>
        <button
          ref={continueRef}
          type="button"
          className="login-btn mt-4"
          onKeyDown={event => {
            if (event.key === 'Tab') event.preventDefault();
          }}
          onClick={onContinue}
        >
          Continue to dashboard
        </button>
      </div>
    </div>
  );
}
