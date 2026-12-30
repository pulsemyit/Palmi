# Script library

The library keeps your organization’s scripts, ready to run on a selection of devices. It is under **Scripts › Library**. Owners, administrators and technicians can read and change it.

## Find a script

Type part of a **name** or **description** in the search field: case and accents are ignored. The **All interpreters** list restricts the display to PowerShell, cmd, sh or Bash. The search and the filter are kept in the page address: you can bookmark it or send it to a colleague.

## Duplicate a script

In a script’s **More actions** menu (three dots), **Duplicate** opens a copy with an unused name, parameters included. Nothing is saved until you select **Add script**.

A secret parameter never has a stored value: the copy keeps its declaration, and its value is typed at each run.

## Import a file

The **Import** button reads a `.ps1`, `.cmd`, `.bat` or `.sh` file and fills in the form: the name comes from the file, the interpreter from its extension (`.sh`: Bash if its first line asks for it, sh otherwise). Review it, then select **Add script**. Nothing is saved or run without that click.

The file must be a text file of at most 256 KiB:

- in **UTF-8**, with or without BOM;
- or in **UTF-16 with BOM** (PowerShell’s “Unicode” format).

Windows line endings are accepted. An empty, binary or oversized file, or one in another encoding (ANSI, for instance), is rejected: save it as UTF-8, then import it again.

## Download a script

In the same menu, **Download** saves the script content to a file. Parameters and their values are not in the file.

- PowerShell: `.ps1`, Windows line endings, UTF-8 with BOM if the script contains accented or other non-ASCII characters;
- cmd: `.cmd`, Windows line endings, UTF-8 without BOM. On a computer, run `chcp 65001` before the script if it contains accented characters;
- sh and Bash: `.sh`, Unix line endings, UTF-8 without BOM.

## Scheduled tasks

A scheduled task runs a library script on a recurring schedule: **Scripts › Scheduled tasks**. In the **⋯** menu of a row, and on the task’s page:

- **Run now**: after confirmation, an immediate run with the task’s settings, without moving the next one. It is marked **Run by hand**, with its author. It takes over the devices still waiting for the previous run. Outside the task’s maintenance window, nothing is started and the next opening is shown. Two requests close together, even from two people, start a single run, unless the first one was cancelled, or the task or its script changed in between. After cancelling a script already sent, wait for the device to confirm it before running again.
- **Pause** and **Resume**: no more runs, then runs again. Other settings do not change. Pausing also cancels sends still waiting; a script already sent to a device is not stopped. Pausing stays possible when the Scripts feature is turned off.
- **Duplicate**: the form opens prefilled, under another name and paused. Nothing is saved until **Create task**; then resume the copy so that it runs.

A script with a secret parameter, or a parameter without a default value, cannot be scheduled: no value is stored with a task.

## Restart a device

On the page of an online Windows, Linux or macOS device, open the **More actions** menu and choose **Restart…**. You need the right to run scripts. On a Windows device, the **Updates** tab also offers it when a listed update needs a restart; the console does not know whether the device is already waiting for one.

The confirmation names the device, says whether a session was open at the last inventory and offers a delay of 1, 5 or 15 minutes. **Unsaved work is lost** when the delay ends. The optional message (200 characters at most) is shown by Windows to the signed-in user; on Linux and macOS it only appears in open terminals.

During the delay, **Cancel restart** stops it, even if “Scripts” has since been turned off for the organization. A second request does not replace the first: the page says so and keeps following the restart already scheduled. The request and the cancellation are script executions: they appear in the execution history and in the audit log.

The page says **Restart requested**, then **back online** only if it saw the device disconnect at the deadline and reconnect. If you leave the page in between, it claims nothing: check the device status. Linux devices need systemd.
