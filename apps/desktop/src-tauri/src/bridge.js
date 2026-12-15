// Runs in the page before its own scripts: gives it `taskiteNative` (`TaskiteNative` in packages/ui), the only way it
// reaches the desktop app. `__HOST__` is replaced by the version, the window style and the old app's storage.
(() => {
  const host = __HOST__;
  const invoke = (name, args, options) => globalThis.__TAURI_INTERNALS__.invoke(name, args, options);
  // A command that fails answers with a string; the page expects an `Error`.
  const fail = (e) => {
    throw new Error(String(e));
  };
  const call = (name, args, options) => invoke(name, args, options).catch(fail);
  const tell = (name, args) => void call(name, args).catch((e) => console.warn(`${name} failed:`, e));
  const listeners = { command: [], closeRequested: [], fullScreen: [] };
  const on = (event) => (fn) => void listeners[event].push(fn);
  const send = (event, value) => listeners[event].forEach((fn) => fn(value));

  // What the Electron version kept in its own storage, once; anything this version saved already wins.
  if (!sessionStorage.getItem('taskite.imported'))
    for (const [key, value] of Object.entries(host.imported))
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  sessionStorage.setItem('taskite.imported', '1');

  /** The end of a copy's file name: `copy-2026-11-15-090507` in local time, or `corrupt-1800000000000`. */
  const copyName = (label, now) => {
    if (label === 'corrupt') return `corrupt-${now.getTime()}`;
    const two = (n) => String(n).padStart(2, '0');
    const day = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-');
    return `copy-${day}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  };

  // Called by the Rust side.
  Object.defineProperty(globalThis, '__taskiteHost', { value: Object.freeze({ send }) });

  Object.defineProperty(globalThis, 'taskiteNative', {
    value: Object.freeze({
      version: host.version,
      chrome: host.chrome,
      load: (workspace) => call('load', { workspace }),
      save: (workspace, text, expected) => call('save', { workspace, text, expected }),
      saveCopy: (workspace, text, label) =>
        call('save_copy', { workspace, text, name: copyName(label, new Date()) }),
      // The bytes go as they are, not as JSON.
      putFile: (workspace, id, bytes) => call('put_file', bytes, { headers: { workspace, id } }),
      getFile: (workspace, id) =>
        invoke('get_file', { workspace, id }).then(
          (bytes) => new Uint8Array(bytes),
          (e) => (e === null ? null : fail(e)),
        ),
      cleanFiles: (workspace) => call('clean_files', { workspace }),
      loadWorkspaces: () => call('load_workspaces'),
      saveWorkspaces: (text, expected) => call('save_workspaces', { text, expected }),
      deleteWorkspace: (workspace, stamp) => call('delete_workspace', { workspace, stamp }),
      restoreWorkspace: (workspace, stamp) => call('restore_workspace', { workspace, stamp }),
      setMenu: (items) => tell('set_menu', { items }),
      onCommand: on('command'),
      onCloseRequested: on('closeRequested'),
      closeReady: () => tell('close_ready'),
      onFullScreen: on('fullScreen'),
    }),
  });

  // The web view's own right-click menu (spelling, Cut, Copy, Paste) belongs on text. The page opens its menus
  // itself; anywhere else the web view would offer to reload the page.
  addEventListener('contextmenu', (e) => {
    const field = e.target instanceof Element && e.target.closest('input, textarea, [contenteditable]');
    if (!field && !getSelection()?.toString().trim()) e.preventDefault();
  });

  // With no title bar, the page's top row drags the window, and a double-click on it does what the title bar's
  // does. Styles mark the places that drag (`--app-region: drag`) and the controls in them that don't (`no-drag`).
  if (host.chrome === 'unified')
    addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.defaultPrevented || !(e.target instanceof Element)) return;
      const region = getComputedStyle(e.target).getPropertyValue('--app-region').trim();
      const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tk-titlebar'));
      if (region === 'no-drag' || (region !== 'drag' && !(e.clientY < top))) return;
      e.preventDefault();
      tell(e.detail === 2 ? 'title_bar_double_click' : 'drag_window');
    });
})();
