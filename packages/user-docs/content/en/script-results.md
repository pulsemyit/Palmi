# Run a script again and export the results

When a script failed on some devices, or others were offline, run it again without redoing the selection, and save the results to a file.

## Run again

Open the execution in **Scripts › Executions**. Once it is finished (no device still running or waiting), choose **Run again…**, then the devices:

- **failed**: exit code other than 0, timeout or execution failure;
- **that did not run the script**: offline, cancelled or not run for another reason;
- **all**.

The launch form opens prefilled: devices, the script as it was executed, context and timeout. Nothing is sent before you confirm, and the execution is launched under your name, even if the first one came from an AI agent or a scheduled task.

> [!NOTE]
> A secret parameter is never carried over: enter it again.

If the library script has changed since, the console says so and lets you choose between the executed script (the default) and the current version.

Devices removed from the fleet or moved out of the organization are left out, and the console says so. Running again requires the right to run scripts.

## Export the results

**Export results (CSV)** produces a file with every device of the execution: device, status, exit code, duration in milliseconds, start and end (UTC), output and errors.

The **Output truncated** column says whether the output was cut during the execution, or by the export: a spreadsheet cell takes no more than 32,000 characters. Text that a spreadsheet would read as a formula is prefixed with an apostrophe.

> [!WARNING]
> A script’s output may contain sensitive data: keep the file accordingly.
