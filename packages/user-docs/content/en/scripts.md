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
