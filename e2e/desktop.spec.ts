// Desktop smoke test: the built Electron app starts headless (no window, Dock icon or system dialog) on a throwaway
// data folder and shows the fixture's tasks. `just e2e-desktop` builds it first. The temp folder matters: the app
// must never open the owner's real tasks.
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication } from '@playwright/test';
import { expect, test, watchErrors } from './fixtures.ts';

const DESKTOP = fileURLToPath(new URL('../apps/desktop', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/basic', import.meta.url));

/** Starts the built app headless on a throwaway copy of the fixture, runs `body`, then quits and cleans up. */
async function withApp(body: (app: ElectronApplication, userData: string) => Promise<void>): Promise<void> {
  // realpath: macOS's temp folder is behind a symlink, and the app reports the real path.
  const userData = realpathSync(mkdtempSync(path.join(tmpdir(), 'taskite-e2e-')));
  cpSync(FIXTURE, userData, { recursive: true });
  const app = await electron.launch({
    cwd: DESKTOP,
    // The main script by name (the built one package.json points at), so nothing else is read as an argument.
    args: ['out/main.js'],
    env: { ...process.env, TASKITE_HEADLESS: '1', TASKITE_USER_DATA: userData },
  });
  try {
    await body(app, userData);
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
}

/** The task names in the data folder's tasks file. */
const taskNames = (userData: string): string[] =>
  JSON.parse(readFileSync(path.join(userData, 'tasks.json'), 'utf8')).tasks.map(
    (t: { title: string }) => t.title,
  );

test.describe('Desktop, browser, NAS and CLI', () => {
  test('the desktop app starts on its own data folder and shows the tasks', async () => {
    await withApp(async (app, userData) => {
      expect(await app.evaluate(({ app }) => app.getPath('userData')), 'the throwaway data folder').toBe(
        userData,
      );
      const window = await app.firstWindow();
      const errors = watchErrors(window);
      await window.getByRole('button', { name: 'Inbox' }).click();
      await expect(window.getByRole('option', { name: /Book dentist appointment/ })).toBeVisible();
      // The data folder's long path wraps inside Settings instead of running out of it.
      await window.getByRole('button', { name: /^Settings/ }).click();
      const where = window.getByRole('dialog').locator('.tk-path');
      await expect(where).toContainText(userData);
      expect(
        await where.evaluate((el) => {
          const box = el.closest('dialog, [role=dialog]')!.getBoundingClientRect();
          const p = el.getBoundingClientRect();
          return p.right <= box.right && el.scrollWidth <= el.clientWidth;
        }),
        'the path stays inside the dialog',
      ).toBe(true);
      expect(
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible())),
        'no window shows on the screen',
      ).toBe(false);
      expect(errors).toEqual([]);
    });
  });

  test('the page hands the native menu bar its commands, and a menu item runs one', async () => {
    await withApp(async (app) => {
      const window = await app.firstWindow();
      await expect(window.getByRole('button', { name: 'Inbox' })).toBeVisible();
      const labels = () =>
        app.evaluate(({ Menu }) =>
          (Menu.getApplicationMenu()?.items ?? []).map((m) => ({
            menu: m.label,
            items: (m.submenu?.items ?? []).map((i) => i.label),
          })),
        );
      await expect
        .poll(async () => (await labels()).find((m) => m.menu === 'File')?.items ?? [])
        .toContain('New Project…');
      // The menu item sends its command to the page, which opens the dialog.
      await app.evaluate(({ Menu }) => {
        const file = Menu.getApplicationMenu()!.items.find((m) => m.label === 'File')!;
        file.submenu!.items.find((i) => i.label === 'New Project…')!.click();
      });
      await expect(window.getByRole('dialog', { name: 'New project' })).toBeVisible();
    });
  });

  test('the preload exposes one bridge, and it reads the data folder', async () => {
    await withApp(async (app) => {
      const window = await app.firstWindow();
      await expect(window.getByRole('button', { name: 'Inbox' })).toBeVisible();
      const bridge = await window.evaluate(async () => {
        const native = (window as unknown as { taskiteNative: Record<string, unknown> }).taskiteNative;
        return {
          version: native.version,
          // Node is not reachable from the page.
          node: typeof (window as unknown as { require?: unknown }).require,
          workspaces: await (native.loadWorkspaces as () => Promise<unknown>)(),
        };
      });
      expect(bridge.version).toBe(await app.evaluate(({ app }) => app.getVersion()));
      expect(bridge.node).toBe('undefined');
      expect(bridge.workspaces).toBeTruthy();
    });
  });

  test('an edit reaches tasks.json on disk even when the window closes straight after it', async () => {
    await withApp(async (app, userData) => {
      const window = await app.firstWindow();
      await window.getByRole('button', { name: 'Inbox' }).click();
      await window.getByRole('main').getByRole('button', { name: 'Add task' }).click();
      await window.keyboard.type('Saved before closing');
      await window.keyboard.press('Enter');
      await expect(window.getByRole('option', { name: /Saved before closing/ })).toBeVisible();
      // Closing asks the page first (close-requested), and the window waits for its close-ready after the save.
      const closed = app.waitForEvent('close');
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
      await closed;
      expect(taskNames(userData)).toContain('Saved before closing');
    });
  });
});
