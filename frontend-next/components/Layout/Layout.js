'use client';

import React from 'react';
import Header from './Header';
import Sidebar from './Sidebar';
import { useAuth } from '@/context/AuthContext';
import { usePathname } from 'next/navigation';

import toast, { Toaster, ToastBar } from 'react-hot-toast';

// Color definitions matching clean 3D block-shadow cards
const TOAST_VARIANTS = {
  success: {
    bg: '#0e754d', // Solid deep forest green
    shadow: '0 5px 0 #094e33, 0 8px 16px rgba(0, 0, 0, 0.18)',
  },
  error: {
    bg: '#c01737', // Solid ruby crimson
    shadow: '0 5px 0 #830e24, 0 8px 16px rgba(0, 0, 0, 0.18)',
  },
  warning: {
    bg: '#945305', // Solid amber / mustard brown
    shadow: '0 5px 0 #683802, 0 8px 16px rgba(0, 0, 0, 0.18)',
  },
  info: {
    bg: '#0263c7', // Solid vibrant royal blue
    shadow: '0 5px 0 #014788, 0 8px 16px rgba(0, 0, 0, 0.18)',
  },
  loading: {
    bg: '#1e293b',
    shadow: '0 5px 0 #0f172a, 0 8px 16px rgba(0, 0, 0, 0.18)',
  },
};

const resolveToastVariant = (t) => {
  if (t.type === 'success' || t.className?.includes('success') || t.id?.includes('success')) {
    return 'success';
  }
  if (t.type === 'error' || t.className?.includes('error') || t.id?.includes('error')) {
    return 'error';
  }
  if (t.className?.includes('warning') || t.id?.includes('warning') || t.variant === 'warning') {
    return 'warning';
  }
  if (t.type === 'loading') {
    return 'loading';
  }
  return 'info';
};

// Polyfill convenience methods if not present
if (typeof toast.warning !== 'function') {
  toast.warning = (message, options) =>
    toast(message, { ...options, className: `warning ${options?.className || ''}` });
}
if (typeof toast.info !== 'function') {
  toast.info = (message, options) =>
    toast(message, { ...options, className: `info ${options?.className || ''}` });
}

const Layout = ({ children }) => {
  const { user } = useAuth();
  const pathname = usePathname();
  const isHomePage = pathname === '/';
  const [isMobile, setIsMobile] = React.useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = React.useState(false);
  const [sidebarWidth, setSidebarWidth] = React.useState(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('gurukul_sidebar_width');
      if (saved) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed) && parsed >= 200 && parsed <= 480) {
          return parsed;
        }
      }
    }
    return 256;
  });

  const handleSetSidebarWidth = (newWidth) => {
    setSidebarWidth(newWidth);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('gurukul_sidebar_width', String(newWidth));
      } catch {
        // ignore localStorage errors
      }
    }
  };

  // Automatically close sidebar when navigation / pathname changes (onsuccess)
  React.useEffect(() => {
    setIsSidebarOpen(false);
  }, [pathname]);

  React.useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
    };

    // Initial check
    handleResize();

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const toggleSidebar = () => {
    setIsSidebarOpen(!isSidebarOpen);
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-amber-50/60 via-yellow-50/40 to-amber-50/60 font-sans">
      <Toaster
        position="bottom-right"
        gutter={14}
        reverseOrder={false}
        toastOptions={{
          duration: 4000,
        }}
      >
        {(t) => {
          const variantKey = resolveToastVariant(t);
          const variant = TOAST_VARIANTS[variantKey] || TOAST_VARIANTS.info;

          return (
            <ToastBar
              toast={t}
              style={{
                ...t.style,
                background: variant.bg,
                boxShadow: variant.shadow,
                borderRadius: '8px',
                padding: '12px 18px',
                color: '#ffffff',
                fontFamily: 'var(--font-oswald), "Oswald", sans-serif',
                maxWidth: '420px',
                minWidth: '280px',
                border: 'none',
              }}
            >
              {({ message }) => {
                let displayContent = message;
                if (
                  typeof displayContent === 'object' &&
                  displayContent !== null &&
                  !React.isValidElement(displayContent)
                ) {
                  displayContent = displayContent.message || JSON.stringify(displayContent);
                }

                return (
                  <div className="flex items-center justify-between w-full gap-3 font-oswald">
                    <div className="flex-1 text-white text-[15px] sm:text-[16px] font-normal leading-snug tracking-wide">
                      {displayContent}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toast.dismiss(t.id);
                      }}
                      aria-label="Close notification"
                      className="text-white/80 hover:text-white transition-opacity p-0.5 -mr-1 cursor-pointer focus:outline-none flex-shrink-0"
                    >
                      <svg
                        className="w-4 h-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2.5}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </div>
                );
              }}
            </ToastBar>
          );
        }}
      </Toaster>
      <Header toggleSidebar={toggleSidebar} isSidebarOpen={isSidebarOpen} />
      <div className="flex">
        {user && (
          <Sidebar
            isOpen={isSidebarOpen}
            onClose={() => setIsSidebarOpen(false)}
            width={sidebarWidth}
            setWidth={handleSetSidebarWidth}
          />
        )}
        <main
          className={`flex-1 min-w-0 transition-all duration-300 ${!isHomePage ? 'pt-16' : ''}`}
          style={{
            marginLeft: user && isSidebarOpen && !isMobile ? `${sidebarWidth}px` : '0',
          }}
        >
          <div
            className={`w-full ${
              isHomePage ? 'p-0 max-w-none' : 'p-4 sm:p-6 lg:p-8 max-w-[1600px] mx-auto'
            }`}
          >
            {children}
          </div>
        </main>
      </div>
    </div>
  );
};

export default Layout;
