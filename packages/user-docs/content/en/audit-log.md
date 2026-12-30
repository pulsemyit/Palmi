# Audit log and CSV export

The **Events** log shows who did what, on what, when and with which outcome. Organization owners and administrators can read it and export it.

## Filter the log

The outcome (succeeded, failed, denied) is chosen next to the **Filters** button. That button gives the category, AI agent actions, the target, the actor and the dates.

## Export as CSV

1. Open **Events** and set the filters you want.
2. Click **Export (CSV)**.
3. Your browser saves the file.

The file follows the filters on screen, across every page and not only the page you see. Its columns: date in UTC, actor and actor identifier, action in words and its code, target type, name of the targeted device, target identifier, outcome, IP address, details.

## Limit of an export

An export holds **up to 50,000 entries**, and the file is **at most 64 MiB**. Beyond that, no file is produced: the console says so, and you narrow the period with the **From** and **To** filters. A file is never cut.

## Good to know

- Every export, successful or refused, is written to the log (**Audit log exported**), with the filters and the number of entries.
- Very long names are shortened to 256 characters. Beyond 10,000 members, some actors may appear by identifier only.
- Values masked on screen stay masked in the file.
- A cell that would start with `=`, `+`, `-` or `@` gets a leading apostrophe, so that a spreadsheet does not read it as a formula.
- A spreadsheet may cut off a very long cell on screen, for instance a whole script in the details. The file itself is complete.
- The instance log, reserved for the instance administrator, cannot be exported from this screen.
