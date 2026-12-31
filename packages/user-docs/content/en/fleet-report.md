# Fleet report

Show the state of a fleet to someone who does not open the console: a page to print or save as PDF.

## Open the report

In **Devices**, open the **⋯** menu, then **Fleet report**. Quick search offers it too. The report covers the active organization and reads data already received: it does not query any device.

Pick a device group to keep only that group. The group is written at the top of the report, with the organization name, its logo when one is set, the date and the time.

## Contents

- **Systems and versions**: the number of devices per system and per version.
- **Not seen**: devices offline for more than 30 days, or never connected.
- **Windows updates**: the number of different missing updates, by severity.
- **Disks**: devices with a disk that has less than 10% free.
- **Software**: the 20 most installed software. The catalog cannot be filtered by group: this section is left out when a group is picked.
- **Device list**: name, system, last connection and missing updates. It stops at 500 devices and says how many are missing.

Disabled devices are not counted.

> [!WARNING]
> An old, failed or missing scan is written on the report. It does not mean the device is up to date.

A section that your role or the organization policy does not allow reading is left out, and the report says so. A section that could not be loaded says so too.

## Print or save as PDF

Wait until loading ends, then choose **Print or save as PDF**. In the browser window, pick a printer or **Save as PDF**, in A4. The page prints on a light background, without menus or buttons.
