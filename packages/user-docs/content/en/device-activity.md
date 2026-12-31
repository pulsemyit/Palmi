# Device activity

The **Activity** tab of a device brings together what was done on it, newest first, with the date, the author and the result.

## Opening the activity

Open **Devices**, choose the device, then the **Activity** tab. It lists:

- **scripts** run by hand, by a scheduled task or by an AI agent;
- deployed **packages** and **Windows updates**;
- **remote control** and **terminal sessions**, with the people who joined them;
- **files** sent, retrieved or deleted, and folders created;
- **group changes** and the user’s **help requests**.

An action run on several devices appears on the page of each one, with the result for that device.

## Filtering and opening details

1. Choose a type in the list, or keep **All types**.
2. In **Filters**, set a period with **From** and **To**.
3. Follow the link on a row to open the execution, the deployment or the terminal session recording.

**Restart requested** usually comes from the **Restart** action on the device page; a script written by hand that follows the same pattern gets the same name. **No effect** means a restart was already planned, or there was nothing to cancel. **Run by hand** marks a scheduled task run started by the person shown.

**End not recorded** marks a session whose end the server did not log: it is still in progress, or a server shutdown cut it off.

## What your role lets you see

Remote control, terminal sessions, files, group changes and closed help requests come from the audit log. Only the organization’s **owners** and **administrators** can read it. For other roles, the tab shows the rest and says what is missing.

## How long it is kept

History is deleted after the period set on the server (`RMM_AUDIT_RETENTION_DAYS`, 365 days by default), except help requests, which remain. The tab shows this period. A device transferred to another organization starts there with no activity: its history stays in the original organization.
