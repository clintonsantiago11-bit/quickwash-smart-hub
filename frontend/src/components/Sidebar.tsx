'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard,
  Cpu,
  Camera,
  BarChart3,
  Coins,
  Bell,
  Settings,
  ChevronLeft,
  ChevronRight,
  History,
  SlidersHorizontal,
  X
} from 'lucide-react';
import { useUI } from '@/providers/UIProvider';
import QuickWashMark from '@/components/QuickWashMark';

const navItems = [
  { label: 'Dashboard',  href: '/',           icon: LayoutDashboard },
  { label: 'Alerts', href: '/alerts', icon: Bell },
  { label: 'Devices',    href: '/devices',     icon: Cpu },
  { label: 'Cameras',    href: '/cameras',     icon: Camera },
  { label: 'Analytics',  href: '/analytics',   icon: BarChart3 },
  { label: 'Transactions',    href: '/vending',     icon: Coins },
  { label: 'Wash Pricing & Timers', href: '/vendo',     icon: SlidersHorizontal },
  { label: 'Audit Log',  href: '/audit',       icon: History },
  { label: 'Settings',   href: '/settings',    icon: Settings },
];

export default function Sidebar() {
  const pathname = usePathname();
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    let mounted = true;
    void api.getProfile().then(profile => {
      if (mounted) setIsAdmin(profile.role === 'admin');
    }).catch(() => {});
    return () => { mounted = false; };
  }, []);
  const { isMobileMenuOpen, closeMobileMenu, isSidebarCollapsed: collapsed, setSidebarCollapsed: setCollapsed } = useUI();

  return (
    <>
      {/* Mobile Backdrop */}
      {isMobileMenuOpen && (
        <div 
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 md:hidden"
          onClick={closeMobileMenu}
        />
      )}
      
      <aside
        className={`
          fixed top-0 left-0 h-screen z-50 flex flex-col
          transition-all duration-300 ease-out
          ${collapsed ? 'md:w-[72px] w-[260px]' : 'w-[260px]'}
          ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}
        `}
        style={{
          background: 'var(--bg-elevated)',
          borderRight: '1px solid var(--border)',
        }}
      >
      {/* Logo Area */}
      <div
        className="flex items-center gap-3 px-5 h-[72px] shrink-0"
        style={{ borderBottom: '1px solid var(--border)' }}
      >
        <QuickWashMark className="w-9 h-9 shrink-0" title="QuickWash" />
        {(!collapsed || isMobileMenuOpen) && (
          <div className="animate-fade-in flex-1 min-w-0">
            <div
              className="font-black tracking-normal leading-none"
              style={{ fontSize: '14px', fontFamily: 'var(--font-display)', color: 'var(--text-primary)' }}
            >
              Quick<span className="font-light text-[var(--accent)] ml-0.5">Wash</span>
            </div>
            <p
              className="text-[8px] font-bold tracking-[0.2em] uppercase mt-0.5 opacity-50"
              style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}
            >
              Smart Hub
            </p>
          </div>
        )}
        {/* Mobile close button */}
        {isMobileMenuOpen && (
          <button onClick={closeMobileMenu} aria-label="Close navigation menu" className="md:hidden text-[var(--text-muted)] p-1">
            <X size={20} />
          </button>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 py-4 px-3 space-y-1 overflow-y-auto">
        {navItems.filter(item => item.href !== '/audit' || isAdmin).map((item) => {
          const isActive = pathname === item.href || (item.href !== '/' && pathname.startsWith(`${item.href}/`));
          const Icon = item.icon;

          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive ? 'page' : undefined}
              className={`
                group flex items-center gap-3 px-3 py-2.5 rounded-lg
                transition-all duration-200 relative
                ${collapsed ? 'justify-center' : ''}
              `}
              style={{
                background: isActive ? 'var(--accent-glow)' : 'transparent',
                color: isActive ? 'var(--accent)' : 'var(--text-muted)',
              }}
              title={collapsed ? item.label : undefined}
            >
              {isActive && (
                <div
                  className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full"
                  style={{ background: 'var(--accent)' }}
                />
              )}
              <Icon size={20} strokeWidth={isActive ? 2 : 1.5} className="shrink-0" />
              {(!collapsed || isMobileMenuOpen) && (
                <span
                  className="text-[13px] font-medium whitespace-nowrap"
                  style={{
                    fontFamily: 'var(--font-ui)',
                    color: isActive ? 'var(--accent)' : undefined,
                  }}
                >
                  {item.label}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Collapse toggle (Desktop only) */}
      <div
        className="px-3 py-4 shrink-0 hidden md:block"
        style={{ borderTop: '1px solid var(--border)' }}
      >
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="w-full flex items-center justify-center gap-2 py-2 rounded-lg transition-colors duration-200"
          style={{
            background: 'var(--bg-elevated)',
            color: 'var(--text-muted)',
          }}
        >
          {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          {!collapsed && (
            <span className="text-xs" style={{ fontFamily: 'var(--font-mono)' }}>
              Collapse
            </span>
          )}
        </button>
      </div>
    </aside>
    </>
  );
}
