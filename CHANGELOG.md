# Changelog

## Unreleased

### What's new

- **Workspaces.** Keep separate sets of tasks, projects, labels and settings, such as one for work, one for the games you're making and one for home. Switch from the button at the top of the sidebar, with `⌃1` to `⌃9` (`Ctrl+1` to `Ctrl+9` on Windows and Linux), from ⌘K or from the Go menu. Each workspace has its own file, theme and undo, and Taskite opens the one you last had open. Deleting a workspace asks first and can be undone. Your existing tasks become the first workspace, with nothing moved. On the command line, `--workspace <name>` works on another workspace and `taskite workspaces` lists them.

- **Copy tasks.** `⌘C` (`Ctrl+C` on Windows and Linux) copies the chosen tasks as a Markdown task list, such as `- [ ] Pay rent 2026-12-01 every month p1 #Home @bills`, with notes and subtasks indented under them. Paste one into a note or a chat, or back into Taskite's add row.
- **Drag a stack.** Dragging several chosen tasks carries them as one stack with a count on it, so you can see how many are moving.
- **Breadcrumbs.** A project's title now reads Projects / Work.
- **Undo in the task editor.** `⌘Z` and `⇧⌘Z` now work while a task is open. Adding a field is a step of its own, so Undo hides it again, and taking a field away comes back with its value.
- **Taskite for iPhone and iPad.** Build it from source with your own Apple developer account and install it from Xcode; see [Development](docs/development.md#the-ios-app). Your tasks are kept in a `tasks.json` you can see in the Files app, under On My iPhone › Taskite.
- **Made for phones.** On a narrow screen a tab bar along the bottom holds Today, Upcoming, Inbox and Browse (search, projects, labels, Completed, Trash), and a round + button adds a task. With a finger, tap a task to open it, swipe right to complete it, swipe left to trash it, and hold it for its menu, which opens as a sheet along the bottom. This works in a phone's browser and in the iPhone app.
- **Within reach of your thumb.** On a phone, Browse's search box sits at the bottom, and the new-task box docks there too with a ✓ to add; both ride on top of the keyboard. Dialogs open from the bottom, with the due date's quick picks next to Set Date and no keyboard until you tap a field. Hold the tab you're on for the view's menu, pick a priority from one row of flags, and tap a little outside a check circle to complete a task.
- **Press a Shortcut.** In the Keyboard Shortcuts window (`?`), press any key to see which command it runs, or that it runs none. Nothing runs while it listens; **Stop** or `Esc` ends it.

### Improvements

- **⌘↵ in Settings.** `⌘↵` (`Ctrl+Enter` on Windows and Linux) now closes Settings too, as it already saved and closed the task editor and the project, label, section, workspace, due date, automations and sign-in dialogs from any field in them.
- **Dates in words in the task editor.** Choose **In words** for the due date field in Settings to see "Today", "Tomorrow" or "Fri, Jan 15" instead of the system's date box, and type a date the way you would in Quick Add (`fri`, `next week`, `jan 5`). The calendar button, or `↓` in the field, opens a month calendar. **System**, the browser's own date box, stays the default.
- **You can always see where the keyboard is.** The task you're on has a ring of the theme's own colour (or its tint, when it's the only one chosen), menus mark the item you're on, and the browser's own focus outline is gone. After a click, a menu, a dialog or a command, the keyboard is back on the task you see marked.
- **A much smaller desktop app that uses less memory.** The Mac app is about 4 MB instead of 259 MB and takes less than half the memory, because it uses the system's web view instead of bringing its own browser. Your tasks, zoom, window position and any edits that weren't saved carry over. On a Mac it needs macOS 15.4 or later.

### Bugs fixed

- **Safari: the keyboard reaches every button.** Tab stops on buttons such as Add task, and a button you click has the keyboard, as in other browsers.
- **Safari: Backspace with no task chosen stays in Taskite** instead of going back a page.
- **Safari on a touch screen: the ✓ in the new-task box and the items in a task's menu respond to a tap.**
- **Safari: Edit › Copy works on chosen tasks** and isn't dimmed.
- **Letters typed the moment a task opens, and keys pressed the moment Taskite starts, are no longer lost.**

## 1.0.0

Taskite is a to-do list for one person. Type a task in one line, and see what's due today and this week. It runs as a desktop app, in a browser, on your NAS and from the command line. This is its first release.

### What's new

- **Add a task in one line.** Press `N`, or `⌘N` (`Ctrl+N` on Windows and Linux), and type `Call mum friday p1 #Home @phone`: Taskite sets the date, priority, project and label. Repeats such as `every weekday` work too.
- **See what's due.** **Today** shows today's tasks with anything overdue above them. **Upcoming** lists the rest of this week day by day, then next week, then later.
- **Pick a date your way.** Press `D` and type "fri" or "next tue", or choose a day on the month calendar.
- **Sections and boards.** Split a project into sections, and choose **View as Board** to show them as columns of cards. Drag tasks between sections or move them with the keyboard.
- **Section automations.** Give a section rules that change a task when it enters, leaves or is completed there, such as setting a due date or adding a label. A section named **Done** completes tasks moved into it and reopens tasks moved out; you can turn that off in **Settings**.
- **Subtasks, labels and attachments.** Break a task into subtasks, and give labels their own colours. Drop files on the task editor or paste a screenshot to attach them, up to 25 MB each.
- **Work from the keyboard.** `⌘K` (`Ctrl+K`) finds any command, project or label, and `?` lists every shortcut. Enter renames a task and `⌘Enter` (`Ctrl+Enter`) opens its editor.
- **Look back at finished tasks.** **Completed** groups them by the day you finished them, and **Show Completed Tasks** lists them after the open ones in other views. Search finds them too.
- **Undo and a 30-day Trash.** Every change saves at once and can be undone. Deleted tasks wait 30 days in the Trash, and changes that couldn't be saved are offered back the next time Taskite starts.
- **Safe to open in two places.** Changes made in another window, on another device or from the command line show up on their own. If they clash with yours, Taskite asks whether to save yours as a copy, keep yours or use theirs.
- **Run it on your NAS.** A small Docker image serves Taskite and one tasks file to any browser on your network, behind a token.
- **A `taskite` command.** From a checkout, `just cli` lists, adds, completes and moves tasks by name, with `--json` for scripts and agents.
- **Light and dark themes.** Choose one, or follow the system, in **Settings**.
