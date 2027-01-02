# Fleet software

See which software is installed on the organization’s devices, and find the devices that have one of them.

## Open the catalog

In **Devices**, open the **Software** tab. The catalog reads the last inventories already received: it does not query any device. The agent sends its inventory on each connection and after a package deployment.

Only the organization’s active devices are counted: neither disabled devices nor devices removed from the fleet.

Each row gives the software name with its publisher, the number of versions and the number of devices. The most widespread software comes first. Names are grouped regardless of capitals; a device counts only once.

## Search for software

Type part of the name in **Software name**. The search and the page are in the address: you can share it or bookmark it.

## See versions and devices

Click a software title. Its page, which has its own address, first gives its versions with the number of devices of each, then the devices. Pick a version to list only its devices. **No version** gathers the devices whose inventory does not give it.

## Devices without a recent inventory

An inventory is recent if it was received less than 3 days ago. A banner counts the devices that have none, and **View devices** lists them with the date of their last inventory.

> [!WARNING]
> Without a recent inventory, what is installed on a device today is unknown. A device left connected for several days without a restart or a deployment can appear in this list.

## Find the devices without an application

In the **Devices** list, open **Filters**, type part of the name in **Without software** and press Enter. The filter combines with the others; the selection and the CSV export follow it. Applying it clears the current selection.

A device is said to be without it only when its inventory allows that. It is counted apart, as **unknown**, when its inventory is missing, older than 3 days, lists no software (always the case on Android) or is truncated (5,000 applications or more). Unknown devices are not in the list, the selection or the export.

The text is compared with names regardless of capitals: a short text excludes every application whose name contains it. The compared list is what the agent could read: check on one device before a wide deployment.

## Export

The **⋯** menu saves the whole filtered view as CSV, with the inventory date: one row per software, version and device. Above 50,000 rows the export is refused: narrow the name or open one application.
