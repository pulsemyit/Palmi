# Export the organization data

The owner can save all the data of the organization in a single ZIP file, to archive it or to move to another tool.

## Start the export

1. Open **Settings**, then **Organization**, **General**.
2. Under **Data and ownership**, click **Export**, read the warning and confirm.
3. If you signed in more than 15 minutes ago, enter the code from your authenticator app, or sign in again.
4. Keep the page open until the end: your browser then saves the file.

## What the file contains

- Devices with their latest inventory, software, missing updates, tags and note.
- Groups, scripts with their text, packages without their file, scheduled tasks and maintenance windows.
- Executions and deployments with their results.
- Members and their roles, settings and the audit log.

The `json` folder holds all the data. The `csv` folder holds the main lists for a spreadsheet. The files `LISEZ-MOI.txt` and `README.txt` describe each file.

## What is not included

- Passwords, keys and tokens, including enrolment tokens and download links.
- Package files.
- The content of recorded terminal sessions: the file lists them, and each one can be replayed in the console.
- The subscription status, on a hosted instance.
- History already deleted by the server retention period.

## Good to know

- Keep the file in a safe place: script text and results are included as they are, with the addresses of members.
- One export at a time per organization, and one hour at most.
- Leaving the page stops the export. An interrupted export saves no file; start it again.
- The audit log shows who started the export, when, and whether it finished or was interrupted.
- The file cannot be imported back.
