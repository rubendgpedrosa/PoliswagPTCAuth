/**
 * Remembers whether the control page's Settings group is open.
 *
 * The disclosure itself is the browser's: <details> opens and closes on its own, and
 * with no script it stays closed. This only restores the last choice and writes the new
 * one back, so a reload does not re-close a group the person is working in.
 */
(() => {
  const KEY = 'poliswag.control.settings-open';
  const panel = document.getElementById('settingsPanel');
  if (!panel) return;

  let saved = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch (_) {
    // Storage can be refused; the disclosure still works, it just forgets.
  }
  panel.open = saved === 'true';

  panel.addEventListener('toggle', () => {
    try {
      localStorage.setItem(KEY, String(panel.open));
    } catch (_) {
      // Same as above: no storage, no memory.
    }
  });
})();
