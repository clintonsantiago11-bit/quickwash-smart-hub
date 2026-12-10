'use client';

import React from 'react';
import Sidebar from "@/components/Sidebar";
import { useUI } from "@/providers/UIProvider";
import { useRouter, usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { hasStoredSession } from '@/lib/api';
import { inDemoMode, toggleDemoMode } from '@/lib/demo-data.mjs';

export default function LayoutContent({ children }: { children: React.ReactNode }) {
  const { isSidebarCollapsed } = useUI();
  const router = useRouter();
  const pathname = usePathname();
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  useEffect(() => {
    // One helper, one source of truth. The old inline version read
    // `isAuthenticated` and treated it as a boolean, but what is in storage is
    // the string 'false' - truthy - so this branch never fired and the guard
    // was decorative. It also read only localStorage, missing the token that
    // lives in sessionStorage unless "keep me signed in" was ticked.
    if (pathname !== '/login' && !hasStoredSession()) {
      router.push('/login');
    }
  }, [pathname, router]);

  const demo = mounted && inDemoMode();

  if (pathname === '/login') {
    return <>{children}</>;
  }

  return (
    <div className="flex h-screen w-full overflow-hidden">
      <Sidebar />
      <div 
        className="flex-1 flex flex-col min-w-0 relative transition-all duration-300 ease-out overflow-y-auto"
        style={{ 
          marginLeft: mounted && typeof window !== 'undefined' && window.innerWidth >= 768 
            ? (isSidebarCollapsed ? '72px' : '260px') 
            : '0px'
        }}
      >
        {mounted && <aside aria-label="Website data" className={`flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2 text-sm ${demo ? 'bg-[var(--warning-muted)]' : 'bg-[var(--bg-elevated)]'}`}>
          {demo ? <p><strong>Demo mode.</strong> Sample data only. Equipment controls and alert changes are disabled.</p> : <span>Live data</span>}
          <button type="button" className="btn btn-ghost min-h-11 px-3" onClick={() => toggleDemoMode()}>
            {demo ? 'Back to live data' : 'Show demo data'}
          </button>
        </aside>}
        {children}
      </div>
    </div>
  );
}
