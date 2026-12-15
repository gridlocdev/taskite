// Desktop checks: the built app starts headless (no window, Dock icon or system dialog) on a throwaway data folder.
// `just e2e-desktop` builds it first. The throwaway folder matters: the app must never open the owner's real tasks.
// What the page itself does is covered by the `webkit` and `web` projects.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DesktopApp } from './desktopApp.ts';
import { expect, ROOT, test } from './fixtures.ts';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
/** The second workspace of the `electron-profile` fixture. */
const GAMES = 'da514918-022d-4ef5-a6cd-f8ca73a4f552';

test.describe('Desktop, browser, NAS and CLI', () => {
  let temp: string;
  let data: string;
  let app: DesktopApp;

  /** Starts the app headless on the test's own data folder, and waits until it has drawn. */
  async function launch(extra: NodeJS.ProcessEnv = {}): Promise<void> {
    app = new DesktopApp({ ...process.env, TASKITE_HEADLESS: '1', TASKITE_USER_DATA: data, ...extra });
    await drawn();
  }

  const drawn = () => expect.poll(() => exists('[role=main], main'), 'the page has drawn').toBe(true);
  const exists = (selector: string) => app.evaluate((s) => document.querySelector(s) !== null, selector);
  const text = (selector: string) =>
    app.evaluate((s) => document.querySelector(s)?.textContent ?? '', selector);
  const main = () => text('main');

  /** Presses the first button or task whose name starts with `name`, once there is one. */
  async function press(name: string, within = 'body'): Promise<void> {
    const pressed = () =>
      app.evaluate(
        ([scope, start]) => {
          const all = [...document.querySelectorAll<HTMLElement>(`${scope} :is(button, [role=option])`)];
          const found = all.find((el) => (el.ariaLabel ?? el.innerText).trim().startsWith(start!));
          found?.click();
          return found !== undefined;
        },
        [within, name],
      );
    await expect.poll(pressed, `a button named ${name}`).toBe(true);
  }

  async function addTask(title: string): Promise<void> {
    await press('Inbox');
    await press('Add task', 'main');
    await expect.poll(() => app.evaluate(() => document.activeElement?.tagName)).toBe('INPUT');
    await app.type(title);
    await app.enter();
    await expect.poll(main).toContain(title);
  }

  const taskNames = (file = path.join(data, 'tasks.json')): string[] =>
    JSON.parse(readFileSync(file, 'utf8')).tasks.map((t: { title: string }) => t.title);

  /** What a bridge call answers, or the message of its error. */
  const bridge = (call: string, ...args: unknown[]) =>
    app.evaluate(
      async ([name, given]) => {
        const native = (
          globalThis as unknown as { taskiteNative: Record<string, (...a: unknown[]) => unknown> }
        ).taskiteNative;
        try {
          return await native[name]!(...given);
        } catch (e) {
          return e instanceof Error ? `Error: ${e.message}` : 'not an Error';
        }
      },
      [call, args] as [string, unknown[]],
    );

  test.beforeEach(() => {
    // realpath: macOS's temp folder is behind a symlink, and the app may report the real path.
    temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'taskite-e2e-')));
    data = path.join(temp, 'data');
    cpSync(fixture('basic'), data, { recursive: true });
  });

  test.afterEach(async () => {
    if (app.process.exitCode === null) app.process.kill();
    await app.exited;
    rmSync(temp, { recursive: true, force: true });
    // The web view keeps a store for each data folder, named for it (`check_storage` in window.rs): remove this one's.
    if (process.platform === 'darwin') {
      const hex = createHash('sha256').update(data).digest('hex');
      const id = [0, 8, 12, 16, 20].map((at, i) => hex.slice(at, [8, 12, 16, 20, 32][i])).join('-');
      rmSync(path.join(homedir(), 'Library/WebKit/taskite/WebsiteDataStore', id), {
        recursive: true,
        force: true,
      });
    }
  });

  test('the desktop app starts on its own data folder and shows the tasks', async () => {
    await launch();
    await app.evaluate(() => {
      const w = globalThis as { problems?: string[] };
      w.problems = [];
      addEventListener('error', (e) => w.problems!.push(e.message));
      addEventListener('unhandledrejection', (e) => w.problems!.push(String(e.reason)));
      addEventListener('securitypolicyviolation', (e) => w.problems!.push(`CSP: ${e.violatedDirective}`));
    });
    await press('Inbox');
    await expect.poll(main).toContain('Book dentist appointment');
    // The data folder's long path wraps inside Settings instead of running out of it.
    await press('Settings');
    await expect.poll(() => text('.tk-path')).toContain(data);
    const inside = await app.evaluate(() => {
      const el = document.querySelector('.tk-path')!;
      const box = el.closest('dialog, [role=dialog]')!.getBoundingClientRect();
      return el.getBoundingClientRect().right <= box.right && el.scrollWidth <= el.clientWidth;
    });
    expect(inside, 'the path stays inside the dialog').toBe(true);
    const info = await app.window();
    expect(info.visible, 'no window shows on the screen').toBe(false);
    expect(info.title).toBe('Taskite');
    expect([info.width, info.height]).toEqual([1100, 760]);
    if (process.platform === 'darwin') {
      // No title bar: the traffic lights line up with the buttons of the page's 52 px top row.
      expect(await exists('html.tk-unified')).toBe(true);
      const middle = await app.evaluate(() => {
        const box = document.querySelector('.tk-sidebar-top button')!.getBoundingClientRect();
        return box.y + box.height / 2;
      });
      expect(Math.abs(info.lights! - middle)).toBeLessThanOrEqual(1);
    }
    expect(await app.evaluate(() => (globalThis as { problems?: string[] }).problems)).toEqual([]);
    await app.close();
    expect(app.process.exitCode).toBe(0);
    expect(app.stderr).toBe('');
  });

  test('the page hands the menu bar its commands, and a menu item runs one', async () => {
    await launch();
    const items = async (menu: string) => (await app.menu()).find((m) => m.menu === menu)?.items ?? [];
    await expect.poll(() => items('File')).toContain('New Project…');
    expect((await app.menu()).map((m) => m.menu)).toEqual([
      ...(process.platform === 'darwin' ? ['Taskite'] : []),
      'File',
      'Edit',
      'Task',
      'Select',
      'Go',
      'View',
      'Window',
      'Help',
    ]);
    await app.clickMenu('project.new');
    await expect.poll(() => text('[role=dialog] h2')).toBe('New project');
  });

  test('the Go menu ticks the open workspace, and the window is named for it', async () => {
    for (const file of ['workspaces.json', 'workspaces'])
      cpSync(path.join(fixture('electron-profile'), file), path.join(data, file), { recursive: true });
    await launch();
    await expect.poll(() => app.checked('workspace.switch1')).toBe(true);
    expect(await app.checked('workspace.switch2')).toBe(false);
    // Choosing the one that is already open: the system unticks the item, and the app puts the tick back.
    await app.clickMenu('workspace.switch1');
    expect(await app.checked('workspace.switch1')).toBe(true);
    await app.clickMenu('workspace.switch2');
    await expect.poll(() => app.checked('workspace.switch2')).toBe(true);
    await expect.poll(async () => (await app.window()).title).toBe('Games — Taskite');
  });

  test('a ⌘ key the page and the menu bar both know runs once', async () => {
    test.skip(process.platform !== 'darwin', 'sends a macOS key event');
    await launch();
    await expect.poll(async () => (await app.menu()).length).toBeGreaterThan(2);
    // Run twice, ⌘/ would open the window and close it again.
    await app.command(44, '/');
    await expect.poll(() => text('[role=dialog] h2')).toBe('Keyboard shortcuts');
    await app.evaluate(() => new Promise((done) => setTimeout(done, 300)));
    expect(await text('[role=dialog] h2')).toBe('Keyboard shortcuts');
  });

  test('the page has one bridge, which reads the data folder and refuses any other path', async () => {
    await launch();
    const page = await app.evaluate(() => ({
      version: (globalThis as unknown as { taskiteNative: { version: string } }).taskiteNative.version,
      node: typeof (globalThis as { require?: unknown }).require,
    }));
    const { version } = JSON.parse(readFileSync(`${ROOT}apps/desktop/package.json`, 'utf8'));
    expect(page).toEqual({ version, node: 'undefined' });
    expect(await bridge('loadWorkspaces')).toEqual({ text: null, version: null });
    expect(await bridge('load', 'main')).toMatchObject({
      path: path.join(data, 'tasks.json'),
      legacy: false,
    });
    expect(await bridge('load', '../data')).toContain('Error: Not a workspace id');
    expect(await bridge('save', '..', 'x', null)).toContain('Error: Not a workspace id');
    expect(await bridge('getFile', 'main', '../tasks.json')).toContain('Error: Not an attachment id');
    expect(await bridge('getFile', 'main', GAMES)).toBe(null);
    expect(await bridge('deleteWorkspace', 'main', 1)).toContain('Error: ');
    expect(await bridge('deleteWorkspace', GAMES, -1)).toContain('Error: ');
    expect(await bridge('save', 'main', 'x', 'an old version')).toEqual({ ok: false, reason: 'conflict' });
    // Tauri's own commands (files, shell, windows) aren't open to the page.
    const other = await app.evaluate(async () => {
      const { invoke } = (globalThis as unknown as Record<string, { invoke(c: string): Promise<unknown> }>)
        .__TAURI_INTERNALS__!;
      const tried = ['plugin:dialog|open', 'plugin:opener|open_url', 'plugin:window|close'];
      return Promise.all(
        tried.map((name) =>
          invoke(name).then(
            () => 'ran',
            () => 'refused',
          ),
        ),
      );
    });
    expect(other).toEqual(['refused', 'refused', 'refused']);
  });

  test('copies, corrupt files and the old app’s file are handled on disk', async () => {
    const old = path.join(temp, 'old.json');
    cpSync(path.join(data, 'tasks.json'), old);
    rmSync(path.join(data, 'tasks.json'));
    await launch({ TASKITE_LEGACY_FILE: old });
    expect(await bridge('load', 'main')).toMatchObject({ version: null, legacy: true });
    const before = readFileSync(old, 'utf8');
    await addTask('Moved over');
    await expect.poll(() => existsSync(path.join(data, 'tasks.json')) && taskNames()).toContain('Moved over');
    expect(readFileSync(old, 'utf8'), 'the old file stays as it was').toBe(before);
    expect(await bridge('saveCopy', 'main', 'mine', 'copy')).toMatch(
      /^tasks\.copy-\d{4}-\d\d-\d\d-\d{6}\.json$/,
    );
    expect(await bridge('saveCopy', 'main', 'bad', 'corrupt')).toMatch(/^tasks\.corrupt-\d{13}\.json$/);
    await app.close();

    writeFileSync(path.join(data, 'tasks.json'), '{ not json');
    await launch();
    const kept = () =>
      readdirSync(data).filter((f) => readFileSync(path.join(data, f), 'utf8') === '{ not json');
    await expect
      .poll(kept, 'the damaged file is kept')
      .toContainEqual(expect.stringMatching(/^tasks\.corrupt-/));
  });

  test('an attached file is saved beside the tasks, and opening it asks where to put it', async () => {
    await launch();
    await press('Inbox');
    await press('Book dentist appointment', 'main');
    await app.clickMenu('task.edit');
    await expect.poll(() => exists('[role=dialog] .tk-add-fields')).toBe(true);
    await press('Attachments', '[role=dialog]');
    expect(
      await app.evaluate(() => (globalThis as { __pickers?: number }).__pickers),
      'the button asks for a file',
    ).toBe(1);
    await app.evaluate(() => {
      const dataTransfer = new DataTransfer();
      const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
      dataTransfer.items.add(new File([bytes], 'every byte.bin'));
      const field = document.querySelector('[role=dialog] textarea')!;
      for (const type of ['dragover', 'drop'])
        field.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    });
    await expect.poll(() => text('[role=dialog] .tk-attachments')).toContain('every byte.bin');
    const all = Buffer.from(Uint8Array.from({ length: 256 }, (_, i) => i));
    const folder = path.join(data, 'attachments');
    expect(readdirSync(folder).map((f) => readFileSync(path.join(folder, f)))).toEqual([all]);

    await press('every byte.bin', '[role=dialog] .tk-attachments');
    const saved = path.join(data, 'Downloads', 'every byte.bin');
    await expect.poll(() => existsSync(saved) && readFileSync(saved)).toEqual(all);
    expect((await app.log()).dialogs).toEqual(['Save every byte.bin']);
  });

  test('help opens in the browser, and nothing else leaves the app', async () => {
    await launch();
    await app.evaluate(() => {
      open('https://github.com/gridlocdev/taskite', '_blank', 'noopener');
      open('file:///etc/hosts', '_blank');
      location.href = 'https://example.com/';
    });
    const links = async () => (await app.log()).opened_links;
    await expect.poll(links).toEqual(['https://github.com/gridlocdev/taskite']);
    await app.evaluate(() => new Promise((done) => setTimeout(done, 300)));
    expect(await main(), 'the page is still there').toContain('Today');
    expect(await links()).toHaveLength(1);
  });

  test('the top row moves the window, and the controls in it don’t', async () => {
    test.skip(process.platform !== 'darwin', 'other systems have a title bar');
    await launch();
    const down = (selector: string, y: number, detail = 1) =>
      app.evaluate(
        ([s, clientY, clicks]) => {
          const init = { clientX: 400, clientY, detail: clicks, button: 0, bubbles: true, cancelable: true };
          document.querySelector(s)!.dispatchEvent(new MouseEvent('mousedown', init));
        },
        [selector, y, detail] as [string, number, number],
      );
    await down('.tk-sidebar-top', 20);
    await down('main', 20, 2);
    await down('.tk-sidebar-top button', 20);
    await down('main', 300);
    await expect.poll(async () => (await app.log()).title_bar).toEqual(['drag', 'double-click']);
  });

  test('a change the CLI makes shows when the window comes back', async () => {
    await launch();
    await press('Inbox');
    const file = path.join(data, 'tasks.json');
    execFileSync(process.execPath, [
      `${ROOT}apps/cli/src/main.ts`,
      '--file',
      file,
      'add',
      'From the terminal',
    ]);
    await app.evaluate(() => void dispatchEvent(new Event('focus')));
    await expect.poll(main).toContain('From the terminal');
  });

  test('an edit reaches tasks.json on disk even when the window closes straight after it', async () => {
    await launch();
    await addTask('Saved before closing');
    await app.close();
    expect(app.process.exitCode).toBe(0);
    expect(taskNames()).toContain('Saved before closing');
  });

  test('closing the window leaves a Mac app running, and quitting saves first', async () => {
    test.skip(process.platform !== 'darwin', 'other systems quit with the window');
    await launch();
    await app.request('outlive-window');
    await addTask('Before the window closed');
    await app.request('close');
    await expect.poll(app.hasWindow).toBe(false);
    expect(taskNames()).toContain('Before the window closed');
    await app.request('come-back');
    await expect.poll(app.loads).toBe(2);
    await drawn();
    await addTask('Before the app quit');
    // As Quit in the Dock, logging out and shutting down do.
    app.request('terminate').catch(() => {});
    expect(await app.exited).toBe(0);
    expect(taskNames()).toContain('Before the app quit');
  });

  test('Quit in the menu ends an app whose window is closed', async () => {
    test.skip(process.platform !== 'darwin', 'other systems quit with the window');
    await launch();
    await app.request('outlive-window');
    await app.request('close');
    await expect.poll(app.hasWindow).toBe(false);
    app.clickMenu('app:quit').catch(() => {});
    expect(await app.exited).toBe(0);
  });

  test('an edit that can’t be saved doesn’t keep the window open, and is offered again', async () => {
    await launch();
    chmodSync(data, 0o500);
    try {
      await addTask('Nowhere to go');
      await app.close();
    } finally {
      chmodSync(data, 0o700);
    }
    expect(taskNames()).not.toContain('Nowhere to go');
    await launch();
    await expect.poll(() => text('[role=dialog] h2')).toBe('Restore unsaved changes?');
    await press('Restore', '[role=dialog]');
    await expect.poll(() => taskNames()).toContain('Nowhere to go');
  });

  test('the first start takes over what the Electron version kept, once', async () => {
    cpSync(fixture('electron-profile'), data, { recursive: true });
    await launch();
    // The workspace that was open, and the edit it could not save.
    await expect.poll(() => text('[role=dialog] h2')).toBe('Restore unsaved changes?');
    await press('Restore', '[role=dialog]');
    const games = path.join(data, 'workspaces', GAMES, 'tasks.json');
    await expect.poll(() => taskNames(games)).toEqual(['Draw the map', 'Write the ending 🎉']);
    await expect.poll(() => app.checked('workspace.switch2')).toBe(true);
    await app.clickMenu('workspace.switch1');
    await expect.poll(async () => (await app.window()).title).toBe('Tasks — Taskite');
    await app.close();
    await launch();
    expect(await exists('[role=dialog]'), 'nothing is offered twice').toBe(false);
    await expect.poll(() => app.checked('workspace.switch1'), 'the workspace chosen since').toBe(true);
  });

  test('--headless alone runs on a throwaway profile and never meets the running app', async () => {
    const { TASKITE_HEADLESS: _headless, TASKITE_USER_DATA: _data, ...inherited } = process.env;
    // The app's temporary folder goes in one of the test's own, which the test removes afterwards.
    const own = { ...inherited, TMPDIR: temp, TEMP: temp, TMP: temp };
    app = new DesktopApp(own, ['--headless']);
    await drawn();
    const { path: file } = (await bridge('load', 'main')) as { path: string };
    expect(file).toContain(path.join(temp, 'taskite-headless-'));
    // A second one runs beside it instead of handing over to the first.
    const first = app;
    app = new DesktopApp(own, ['--headless']);
    await drawn();
    expect(first.process.exitCode).toBe(null);
    await first.close();
  });

  test('the page comes back when its process ends', async () => {
    test.skip(process.platform !== 'darwin', 'only the Mac’s web view can be asked to end it');
    await launch();
    await app.request('eval', 'globalThis.before = true');
    await app.request('crash');
    // A page that is gone doesn't answer, so each question has a time limit.
    const back = () =>
      Promise.race([
        app.request('eval', "!('before' in globalThis) && document.querySelector('button') !== null"),
        new Promise((resolve) => setTimeout(() => resolve('no answer'), 300)),
      ]);
    await expect.poll(back).toBe(true);
  });

  test('a check that dies leaves no app behind', async () => {
    await launch();
    app.process.stdin!.end();
    expect(await app.exited).toBe(0);
  });
});
