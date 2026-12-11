import { useEffect, useState } from 'react';
import { Toaster, toast as sonner } from 'sonner';
import { AlertCircle, CircleCheck, Info, X } from 'lucide-react';
import type { ToastAction } from '../lib/context';
import './toast.css';

export type ToastKind = 'success' | 'error';

const duration = 4000;
const errorDuration = 6000;

/** Shows a toast. Errors stay longer and are announced as alerts. */
export function showToast(message: string, kind: ToastKind = 'success', action?: ToastAction) {
  const options = {
    duration: kind === 'error' ? errorDuration : duration,
    action: action && {
      label: action.label,
      onClick: () => {
        void Promise.resolve()
          .then(action.onClick)
          .catch((error: Error) => showToast(error.message, 'error'));
      },
    },
  };
  // Sonner's list is a polite live region; an error also carries role="alert" so it interrupts.
  if (kind === 'error') sonner.error(<span role="alert">{message}</span>, options);
  else sonner.success(message, options);
}

/** The app's resolved theme (`data-theme` on <html>), not the operating system's. */
function useDocumentTheme() {
  const read = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const [theme, setTheme] = useState<'light' | 'dark'>(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/** The one toast stack, bottom right (bottom centre on phones). */
export function AppToaster({ hidden = false }: { hidden?: boolean }) {
  const theme = useDocumentTheme();
  return (
    <Toaster
      className={`app-toaster ${hidden ? 'is-hidden' : ''}`}
      theme={theme}
      position="bottom-right"
      offset={16}
      mobileOffset={12}
      visibleToasts={3}
      gap={8}
      duration={duration}
      containerAriaLabel="Notifications"
      closeButton
      icons={{
        success: <CircleCheck size={16} aria-hidden="true" />,
        error: <AlertCircle size={16} aria-hidden="true" />,
        info: <Info size={16} aria-hidden="true" />,
        close: <X size={14} aria-hidden="true" />,
      }}
      toastOptions={{
        unstyled: false,
        classNames: {
          toast: 'toast',
          actionButton: 'toast-action',
        },
      }}
    />
  );
}
