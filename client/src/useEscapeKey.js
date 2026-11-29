// Calls onEscape when the user presses the Esc key. Used so every pop-up can be closed from the keyboard.
import { useEffect } from 'react';

export function useEscapeKey(onEscape) {
  useEffect(() => {
    function handleKey(e) {
      if (e.key === 'Escape') onEscape();
    }
    window.addEventListener('keydown', handleKey);
    // Clean-up when the pop-up closes: stop listening for the key.
    return () => window.removeEventListener('keydown', handleKey);
  }, [onEscape]);
}
