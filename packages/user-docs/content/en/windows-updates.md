# Fleet updates

See on a single screen the Windows updates missing on the organization’s devices, without opening each device.

## Open the screen

In **Devices**, open the **Updates** tab. The screen reads the last scans already received: it does not query any device. The server asks connected Windows devices for one scan a day.

Only the organization’s active Windows devices are counted: neither disabled devices nor devices removed from the fleet.

## By update

Each row gives the title, the KB number, the severity, whether a restart is required and the number of affected devices. Click the title or that number to open the update’s page and its devices; that page has its own address. **Show all** lists the rest when the list is long. Updates are sorted by severity (an unspecified severity comes after “Important”), then by number of devices.

A row is one Windows Update update, recognized by its identifier: two updates sharing a KB number (x64 and ARM64 versions, for instance) stay on two rows, and the same update seen by devices in different languages makes a single row. When devices did not scan the same revision, the row says so.

**Install updates**, on an update’s page, opens a deployment on the listed devices: **all** their pending updates will be installed, not only this one. To install only some of them, open a device: its **Updates** tab lets you select them.

## By device

Each row gives the number of pending updates, the date of the last scan and its state:

- **Recent scan**: successful scan less than 3 days old.
- **Old scan**: the last successful scan is more than 3 days old.
- **Scan failed**: the last attempt failed; the date and reason are shown.
- **Never scanned**: no number is shown, it is not “zero”.

> [!WARNING]
> A device without a recent scan is not necessarily up to date. A banner says so as long as there is one, and **See devices** lists only those.

## Filter and export

Filter by group or severity, or search a title or KB number. The view, filters and page are in the address: you can share it or bookmark it.

In the **By device** view, with a severity or a search, the number only counts the matching updates; devices without a recent scan stay listed.

**Export as CSV** saves the whole filtered view, not just the page on screen. In the **By update** view, the file holds one row per update and per device. Above 50,000 rows the export is refused: narrow the filters.

## Windows end of support

In **Devices**, open the **⋯** menu, then **Windows end of support**. Active Windows devices of the organization are grouped by system and version, with the end of support date published by Microsoft, paid extended support not included. Under each system, a link leads to the official page and shows when it was checked.

- **Support ended**: from the day after the date.
- **Ending soon**: 180 days or less before the end.
- **Unknown date**: a system or edition the console cannot identify with certainty; check with the vendor. It does not mean “up to date”.
- **Supported**: more than 180 days.

Click the device count to list the devices. **Export to CSV** saves one row per device. Above 10,000 Windows devices, the screen says the read is incomplete and the counts are minimums.
