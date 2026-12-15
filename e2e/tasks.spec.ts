import { readFileSync } from 'node:fs';
import { DATA, expect, fileTask, openApp, runCommand, test } from './fixtures.ts';

test.describe('Working on tasks', () => {
  test.beforeEach(async ({ seed, page }) => {
    seed('basic');
    await openApp(page);
  });

  test('the editor dropdowns draw their own chevron, with room for it, in light and dark', async ({
    page,
  }) => {
    await page.getByRole('option', { name: /Water the plants/ }).click();
    await page.keyboard.press('ControlOrMeta+Enter');
    const project = page.getByRole('dialog', { name: 'Task' }).getByRole('combobox', { name: 'Project' });
    const look = () =>
      project.evaluate((el) => {
        const s = getComputedStyle(el);
        return { appearance: s.appearance, padRight: parseFloat(s.paddingRight), image: s.backgroundImage };
      });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const { appearance, padRight, image } = await look();
      expect(appearance).toBe('none');
      // The chevron is 14px wide, 10px in from the edge: the text must stop before it.
      expect(padRight).toBeGreaterThanOrEqual(10 + 14);
      expect(image).toContain('svg');
    }
  });

  test('⌘Enter saves and closes a dialog from any field, Enter still types a newline, and a bad form stays open', async ({
    page,
  }) => {
    // The task editor, from its description: Enter is a newline there, ⌘Enter is Done.
    await page.getByRole('option', { name: /Water the plants/ }).click();
    await page.keyboard.press('ControlOrMeta+Enter');
    const editor = page.getByRole('dialog', { name: 'Task' });
    const description = editor.getByPlaceholder('Description');
    await description.fill('Fern');
    await description.press('Enter');
    await description.pressSequentially('Cactus');
    await description.press('ControlOrMeta+Enter');
    await expect(editor).toBeHidden();
    await expect.poll(() => fileTask('Water the plants')?.description).toBe('Fern\nCactus');

    // A text field: an empty name shows its error and keeps the dialog open; a name saves it.
    await runCommand(page, 'New Project…');
    const dialog = page.getByRole('dialog', { name: 'New project' });
    const name = dialog.getByRole('textbox', { name: 'Name' });
    await name.press('ControlOrMeta+Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('status')).not.toBeEmpty();
    await name.fill('Garden');
    await name.press('ControlOrMeta+Enter');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: /Garden/ })).toBeVisible();

    // Settings saves as you go: ⌘Enter on a choice is Done.
    await runCommand(page, 'Settings…');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('checkbox').press('ControlOrMeta+Enter');
    await expect(settings).toBeHidden();
  });

  test('completing a task with its circle saves it as done', async ({ page }) => {
    await page.getByRole('checkbox', { name: 'Complete "Water the plants"' }).click();
    await expect.poll(() => fileTask('Water the plants')?.completed).toBe(true);
    await expect(page.getByRole('option', { name: /Water the plants/ })).toBeHidden();
  });

  test('renaming a task in its editor saves the new name', async ({ page }) => {
    await page.getByRole('option', { name: /Water the plants/ }).click();
    await page.keyboard.press('ControlOrMeta+Enter');
    // Type as a person does, once focus is in the field: fill() can land before the editor has set itself up.
    await expect(page.getByRole('textbox', { name: 'Task name' })).toBeFocused();
    await page.keyboard.press('ControlOrMeta+KeyA');
    await page.keyboard.type('Water the ferns');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('option', { name: /Water the ferns/ })).toBeVisible();
    await expect.poll(() => fileTask('Water the ferns')?.due).toBe('2027-01-15');
  });

  test('Enter renames a task in its row, the field survives switching windows, and Esc puts the name back', async ({
    page,
  }) => {
    const row = page.getByRole('option', { name: /Water the plants/ });
    await row.click();
    await page.keyboard.press('Enter');
    const field = row.getByRole('textbox', { name: 'Task name' });
    await expect(field).toBeFocused();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.type(' twice');
    // Another window takes the keyboard: the field stays open with what was typed, and saves nothing yet.
    await page.evaluate(() => {
      document.hasFocus = () => false;
      (document.activeElement as HTMLElement).blur();
      window.dispatchEvent(new Event('blur'));
    });
    await page.evaluate(() => {
      document.hasFocus = () => true;
      window.dispatchEvent(new Event('focus'));
    });
    await expect(field).toHaveValue('Water the plants twice');
    await field.focus();
    await page.keyboard.press('Enter');
    await expect(field).toBeHidden();
    await expect(page.getByRole('option', { name: /Water the plants twice/ })).toBeFocused();
    await expect.poll(() => fileTask('Water the plants twice')?.due).toBe('2027-01-15');

    // Esc puts the name back; ⌘Enter saves and opens the full editor.
    await page.keyboard.press('Enter');
    await page.keyboard.type(' more');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('option', { name: /plants twice Today/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await page.keyboard.type('!');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(page.getByRole('dialog', { name: 'Task' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Task name' })).toHaveValue('Water the plants twice!');
  });

  test('files attach from the editor button, a drop or a paste, show their size, open, and come off with ×', async ({
    page,
  }) => {
    await page.getByRole('option', { name: /Water the plants/ }).click();
    await page.keyboard.press('ControlOrMeta+Enter');
    const editor = page.getByRole('dialog', { name: 'Task' });
    const chooser = page.waitForEvent('filechooser');
    await editor.getByRole('button', { name: 'Attachments' }).click();
    await (
      await chooser
    ).setFiles([
      { name: 'plant care.txt', mimeType: 'text/plain', buffer: Buffer.from('Water weekly.') },
      { name: 'fern.png', mimeType: 'image/png', buffer: Buffer.alloc(2048) },
    ]);
    const files = editor.getByRole('list', { name: 'Attachments' });
    await expect(files.getByRole('listitem')).toHaveText([/plant care\.txt\s*13 B/, /fern\.png\s*2 KB/]);
    await expect(page.getByRole('status')).toContainText('Attached 2 files.');
    await expect.poll(() => fileTask('Water the plants')?.attachments?.length).toBe(2);
    const [care] = fileTask('Water the plants')?.attachments ?? [];
    expect(readFileSync(`${DATA}/attachments/${care?.id}`, 'utf8')).toBe('Water weekly.');
    await expect(editor).toHaveScreenshot('editor-attachments.png');

    // Dropping a file on the editor attaches it too.
    const dropped = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['notes'], 'repotting.md', { type: 'text/markdown' }));
      return transfer;
    });
    const body = editor.getByRole('textbox', { name: 'Description' });
    await body.dispatchEvent('dragover', { dataTransfer: dropped });
    await body.dispatchEvent('drop', { dataTransfer: dropped });
    await expect(files.getByRole('listitem')).toHaveCount(3);

    // So does pasting a screenshot, but not rich text that carries a picture of itself.
    const paste = (rich: boolean) =>
      editor.getByRole('textbox', { name: 'Task name' }).evaluate((field, html) => {
        const data = new DataTransfer();
        if (html) data.setData('text/html', '<p>Water weekly</p>');
        data.items.add(new File(['png'], 'image.png', { type: 'image/png' }));
        field.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        );
      }, rich);
    await paste(true);
    await paste(false);
    await expect(files.getByRole('listitem')).toHaveCount(4);
    await expect(files.getByRole('listitem').last()).toContainText('image.png');

    const download = page.waitForEvent('download');
    await files.getByRole('button', { name: /^plant care\.txt/ }).click();
    expect((await download).suggestedFilename()).toBe('plant care.txt');

    await editor.getByRole('button', { name: 'Remove plant care.txt' }).click();
    await expect
      .poll(() => fileTask('Water the plants')?.attachments?.map((a) => a.name))
      .toEqual(['fern.png', 'repotting.md', 'image.png']);
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('option', { name: /Water the plants/ }).getByTitle('3 attachments'),
    ).toHaveText('3');
  });

  test('both due date fields set the same date, and the choice in Settings stays after a reload', async ({
    page,
  }) => {
    const openEditor = async () => {
      await page.getByRole('option', { name: /Water the plants/ }).click();
      await page.keyboard.press('ControlOrMeta+Enter');
      return page.getByRole('dialog', { name: 'Task' });
    };
    // The system field, the default.
    let editor = await openEditor();
    await editor.locator('input[type=date]').fill('2027-01-22');
    await editor.getByRole('textbox', { name: 'Task name' }).focus();
    await expect.poll(() => fileTask('Water the plants')?.due).toBe('2027-01-22');
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);

    // In words: shows the date the app's way, and reads it typed the way Quick Add does.
    await runCommand(page, 'Settings…');
    await page.getByRole('dialog', { name: 'Settings' }).getByText('In words').click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
    await openApp(page);
    await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toBeVisible();
    await runCommand(page, 'Settings…');
    await expect(page.getByRole('radio', { name: 'In words' })).toBeChecked();
    await page.keyboard.press('Escape');

    // The task is no longer due today: open it from its project.
    await runCommand(page, 'Go to Home');
    editor = await openEditor();
    const field = editor.getByRole('textbox', { name: 'Due date' });
    await expect(field).toHaveValue(/Fri.*Jan.*22/);
    await field.fill('tomorrow');
    await expect(editor.getByText('Due tomorrow (2027-01-16)')).toBeVisible();
    await field.press('Enter');
    await expect.poll(() => fileTask('Water the plants')?.due).toBe('2027-01-16');
    await expect(field).toHaveValue('Tomorrow');
    // The same date as the system field set, typed.
    await field.fill('jan 22');
    await field.press('Enter');
    await expect.poll(() => fileTask('Water the plants')?.due).toBe('2027-01-22');
    // Text that isn't a date says so and saves nothing.
    await field.fill('soonish');
    await field.press('Enter');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(editor.getByText('Not a date I understand yet.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(field).toHaveValue(/Fri.*Jan.*22/);
    await expect(editor).toBeVisible();

    // The calendar, from the keyboard: ↓ opens it on the date, → moves a day, Enter picks it.
    await field.press('ArrowDown');
    const day = editor.getByRole('gridcell', { name: /January 22, 2027/ });
    await expect(day).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(editor.getByRole('gridcell', { name: /January 23, 2027/ })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => fileTask('Water the plants')?.due).toBe('2027-01-23');
    await expect(field).toBeFocused();
    await expect(editor.getByRole('grid')).toHaveCount(0);
    // And by pointer (a tap on a phone): the button, then a day.
    await editor.getByRole('button', { name: 'Show calendar' }).click();
    await editor.getByRole('gridcell', { name: /January 25, 2027/ }).click();
    await expect.poll(() => fileTask('Water the plants')?.due).toBe('2027-01-25');
    // Esc closes the calendar, not the editor.
    await editor.getByRole('button', { name: 'Show calendar' }).click();
    await page.keyboard.press('Escape');
    await expect(editor.getByRole('grid')).toHaveCount(0);
    await expect(editor).toBeVisible();
  });

  test('the editor adds a field from its button and focuses it; taking the value away brings the button back', async ({
    page,
  }) => {
    await page.getByRole('option', { name: /Water the plants/ }).click();
    await page.keyboard.press('ControlOrMeta+Enter');
    const editor = page.getByRole('dialog', { name: 'Task' });
    const buttons = editor.getByRole('group', { name: 'Add to the task' });
    // The task has a date, so Due date shows as a field, not a button.
    await expect(buttons.getByRole('button')).toHaveText([
      'Repeat',
      'Priority',
      'Labels',
      'Subtasks',
      'Attachments',
    ]);
    await expect(editor).toHaveScreenshot('editor-add-buttons.png');

    await buttons.getByRole('button', { name: 'Priority' }).click();
    const priority = editor.getByRole('combobox', { name: 'Priority' });
    await expect(priority).toBeFocused();
    await expect(buttons.getByRole('button', { name: 'Priority' })).toHaveCount(0);
    await priority.selectOption('2');
    await expect.poll(() => fileTask('Water the plants')?.priority).toBe(2);
    await editor.getByRole('button', { name: 'Remove priority' }).click();
    await expect.poll(() => fileTask('Water the plants')?.priority).toBe(4);
    await expect(priority).toBeHidden();
    await expect(buttons.getByRole('button', { name: 'Priority' })).toBeFocused();

    // Emptying a field by hand works the same way.
    await buttons.getByRole('button', { name: 'Labels' }).click();
    await expect(editor.getByRole('textbox', { name: 'Labels' })).toBeFocused();
    await page.keyboard.type('errands');
    await page.keyboard.press('Tab');
    await expect.poll(() => fileTask('Water the plants')?.labels).toEqual(['errands']);
    await editor.getByRole('textbox', { name: 'Labels' }).fill('');
    await page.keyboard.press('Tab');
    await expect.poll(() => fileTask('Water the plants')?.labels).toEqual([]);
    await expect(editor.getByRole('textbox', { name: 'Labels' })).toBeHidden();
    await expect(buttons.getByRole('button', { name: 'Labels' })).toBeVisible();
  });

  test('in the editor, Undo and Redo take back and bring back fields added, along with their values', async ({
    page,
  }) => {
    await page.getByRole('option', { name: /Water the plants/ }).click();
    await page.keyboard.press('ControlOrMeta+Enter');
    const editor = page.getByRole('dialog', { name: 'Task' });
    const buttons = editor.getByRole('group', { name: 'Add to the task' });
    const labels = editor.getByRole('textbox', { name: 'Labels' });

    // Adding a field is a step of its own.
    await buttons.getByRole('button', { name: 'Labels' }).click();
    await expect(labels).toBeFocused();
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(labels).toBeHidden();
    await expect(buttons.getByRole('button', { name: 'Labels' })).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
    await expect(labels).toBeVisible();

    // A value comes off first, then the field.
    await labels.click();
    await page.keyboard.type('errands');
    await page.keyboard.press('Tab');
    await expect.poll(() => fileTask('Water the plants')?.labels).toEqual(['errands']);
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect.poll(() => fileTask('Water the plants')?.labels).toEqual([]);
    await expect(labels).toHaveValue('');
    await expect(labels).toBeVisible();
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(labels).toBeHidden();
    await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
    await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
    await expect(labels).toHaveValue('errands');
    await expect.poll(() => fileTask('Water the plants')?.labels).toEqual(['errands']);

    // Taking a field away by hand, and with ×, is undone the same way.
    await editor.getByRole('button', { name: 'Remove labels' }).click();
    await expect(labels).toBeHidden();
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(labels).toHaveValue('errands');
    const priority = editor.getByRole('combobox', { name: 'Priority' });
    await buttons.getByRole('button', { name: 'Priority' }).click();
    await priority.selectOption('2');
    await priority.selectOption('4');
    await expect(priority).toBeHidden();
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(priority).toHaveValue('2');
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(priority).toHaveValue('4');
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(priority).toBeHidden();
    await expect.poll(() => fileTask('Water the plants')?.priority).toBe(4);

    // Text typed and not yet saved is the field's to undo; the task keeps its name.
    const name = editor.getByRole('textbox', { name: 'Task name' });
    await name.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' now');
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(name).not.toHaveValue('Water the plants now');
    await expect(labels).toHaveValue('errands');
    await expect(editor).toBeVisible();
  });

  test('Shift and the arrow keys choose several tasks, and Space completes them all', async ({ page }) => {
    await page.getByRole('option', { name: /Book dentist appointment/ }).click();
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Space');
    await expect.poll(() => fileTask('Book dentist appointment')?.completed).toBe(true);
    await expect.poll(() => fileTask('Water the plants')?.completed).toBe(true);
  });
  test('⌘C copies the chosen tasks as a Markdown task list with their fields', async ({ page }) => {
    // The page's copy event is caught here, so the run never touches the real clipboard.
    await page.evaluate(() => {
      const w = window as Window & { copied?: string };
      document.execCommand = (command: string) => {
        if (command !== 'copy') return false;
        const data = new DataTransfer();
        document.dispatchEvent(
          new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }),
        );
        w.copied = data.getData('text/plain');
        return true;
      };
    });
    await page.getByRole('button', { name: /^Work/ }).click();
    await page.getByRole('option', { name: /Draft quarterly report/ }).click();
    await page.getByRole('option', { name: /Plan team offsite/ }).click({ modifiers: ['ControlOrMeta'] });
    await page.keyboard.press('ControlOrMeta+KeyC');
    await expect(page.getByRole('status')).toContainText('Copied 2 tasks.');
    expect(await page.evaluate(() => (window as Window & { copied?: string }).copied)).toBe(
      '- [ ] Draft quarterly report 2027-01-18 p2 #Work @writing\n- [ ] Plan team offsite #Work',
    );
  });

  test('the Copy command asks the browser for a copy, and the browser lets it', async ({ page }) => {
    // The copy event stops here and the other way to the clipboard is closed, so the real one is never touched.
    await page.evaluate(() => {
      const w = window as Window & { copies?: number };
      w.copies = 0;
      const caught = (e: Event) => {
        w.copies!++;
        e.stopImmediatePropagation();
      };
      document.addEventListener('copy', caught, true);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject() } });
    });
    // Edit › Copy in the menu bar is dimmed when this is false.
    const enabled = () => page.evaluate(() => document.queryCommandEnabled('copy'));
    await page.getByRole('option', { name: /Water the plants/ }).click();
    expect(await enabled(), 'with a task chosen').toBe(true);
    await page.getByRole('searchbox', { name: 'Search tasks' }).click();
    expect(await enabled(), 'in an empty field').toBe(false);
    await page.getByRole('option', { name: /Water the plants/ }).click();
    await page.keyboard.press('Shift+F10');
    await page.getByRole('menuitem', { name: /^Copy/ }).click();
    expect(await page.evaluate(() => (window as Window & { copies?: number }).copies)).toBe(1);
  });

  test('dragging several chosen tasks carries them as one stack that counts them', async ({ page }) => {
    await page.getByRole('button', { name: /^Work/ }).click();
    await expect(page.locator('.tk-view-header .tk-crumb')).toHaveText('Projects');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Work');
    const draft = page.getByRole('option', { name: /Draft quarterly report/ });
    const plan = page.getByRole('option', { name: /Plan team offsite/ });
    await draft.click();
    await plan.click({ modifiers: ['ControlOrMeta'] });
    await draft.hover();
    await page.mouse.down();
    const box = (await plan.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + box.height - 4, { steps: 5 });
    await expect(page.locator('.tk-drag-stack .tk-drag-count')).toHaveText('2 tasks');
    await expect(page.locator('.tk-drag-stack .tk-drag-sheet')).toHaveCount(1);
    await expect(page.locator('html')).toHaveClass(/tk-dragging-many/);
    await page.mouse.up();
    await expect(page.locator('.tk-drag-holder')).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveClass(/tk-dragging-many/);
  });
});
