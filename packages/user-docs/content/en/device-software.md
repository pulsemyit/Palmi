# Software of a device

See the software installed on a device, search it, and export it to attach it to a file or compare two computers.

## Open the list

In **Devices**, open a device, then its **Software** tab. The list comes from the last inventory received: it does not query the device.

The search matches the name, the publisher and the version.

## Export

**Export (CSV)** saves the rows on screen: to export everything, clear the search. The button appears once the list has been read, and stays inactive when the search finds nothing.

The file has one row per program, with the device, the inventory date, the name, the publisher, the version and the installation date. The inventory date is given in universal time (UTC). An unknown value stays empty. A value a spreadsheet would read as a formula is preceded by an apostrophe.

## Limited list

The server keeps at most 5,000 programs per device, the first ones by name.

> [!WARNING]
> When the list reaches this limit, the screen says so. The exported file does not repeat it: programs may be missing from it.
