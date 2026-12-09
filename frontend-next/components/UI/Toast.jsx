'use client';

import React from 'react';
import toast, { Toaster as HotToaster, ToastBar } from 'react-hot-toast';

/**
 * Toast variant styles matching clean 3D block-shadow cards
 */
export const TOAST_VARIANTS = {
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

/**
 * Presentational component for rendering a structured notification card
 * No icon on the left, solid background, 3D bottom-shadow bar, Oswald font, right close button
 */
export function ToastNotification({
  type = 'info',
  title,
  message,
  action,
  t, // toast instance from react-hot-toast if rendered custom
  onClose,
}) {
  const variant = TOAST_VARIANTS[type] || TOAST_VARIANTS.info;

  const handleDismiss = () => {
    if (onClose) {
      onClose();
    } else if (t?.id) {
      toast.dismiss(t.id);
    }
  };

  return (
    <div
      style={{
        backgroundColor: variant.bg,
        boxShadow: variant.shadow,
        borderRadius: '8px',
        padding: '12px 18px',
        fontFamily: 'var(--font-oswald), "Oswald", sans-serif',
      }}
      className="pointer-events-auto flex w-full max-w-md items-center justify-between gap-3 text-white transition-all duration-200 ease-out font-oswald"
      role="alert"
    >
      <div className="flex-1 min-w-0 pr-1">
        {title && <h4 className="text-sm font-semibold tracking-wide text-white">{title}</h4>}
        {message && (
          <p
            className={`text-[15px] sm:text-[16px] leading-snug tracking-wide text-white ${
              title ? 'opacity-95 mt-0.5' : 'font-normal'
            }`}
          >
            {message}
          </p>
        )}
        {action && (
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                action.onClick?.();
                handleDismiss();
              }}
              className="text-xs font-semibold px-2.5 py-1 rounded bg-black/20 hover:bg-black/30 text-white transition-colors"
            >
              {action.label}
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Close notification"
        className="flex-shrink-0 -mr-1 p-0.5 text-white/80 hover:text-white transition-opacity cursor-pointer focus:outline-none"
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
}

/**
 * Dependency Inversion & Open-Closed: High-level toast helper facade
 */
export const showToast = {
  success(message, options = {}) {
    return toast.success(message, options);
  },

  error(message, options = {}) {
    const errorMsg =
      typeof message === 'string' ? message : message?.message || 'Something went wrong';
    return toast.error(errorMsg, options);
  },

  warning(message, options = {}) {
    return toast(message, { ...options, className: `warning ${options.className || ''}` });
  },

  info(message, options = {}) {
    return toast(message, { ...options, className: `info ${options.className || ''}` });
  },

  loading(message, options = {}) {
    return toast.loading(message, options);
  },

  promise(promise, messages, options = {}) {
    return toast.promise(
      promise,
      {
        loading: messages.loading || 'Loading...',
        success: (data) =>
          typeof messages.success === 'function' ? messages.success(data) : messages.success,
        error: (err) =>
          typeof messages.error === 'function'
            ? messages.error(err)
            : err?.response?.data?.message || err?.message || messages.error || 'Failed',
      },
      {
        ...options,
        style: {
          borderRadius: '8px',
          background: TOAST_VARIANTS.info.bg,
          boxShadow: TOAST_VARIANTS.info.shadow,
          color: '#ffffff',
          fontFamily: 'var(--font-oswald), "Oswald", sans-serif',
          fontSize: '15px',
        },
      },
    );
  },

  dismiss(toastId) {
    toast.dismiss(toastId);
  },
};

/**
 * Universal Toaster container
 */
export function ToastProvider({ position = 'bottom-right', ...props }) {
  return (
    <HotToaster
      position={position}
      gutter={14}
      toastOptions={{
        duration: 4000,
      }}
      {...props}
    >
      {(t) => {
        let variantKey = 'info';
        if (t.type === 'success' || t.className?.includes('success')) {
          variantKey = 'success';
        } else if (t.type === 'error' || t.className?.includes('error')) {
          variantKey = 'error';
        } else if (t.className?.includes('warning') || t.id?.includes('warning')) {
          variantKey = 'warning';
        } else if (t.type === 'loading') {
          variantKey = 'loading';
        }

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
            {({ message }) => (
              <div className="flex items-center justify-between w-full gap-3 font-oswald">
                <div className="flex-1 text-white text-[15px] sm:text-[16px] font-normal leading-snug tracking-wide">
                  {message}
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
            )}
          </ToastBar>
        );
      }}
    </HotToaster>
  );
}

export default showToast;
