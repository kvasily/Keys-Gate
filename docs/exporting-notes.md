# Exporting and importing notes

Right-click a note or a folder in the notes list and choose **Export as Zip**. To export several at once, select them first: Ctrl+click (Cmd+click on a Mac) adds one, Shift+click selects everything in between. Then right-click the selection. The save window starts in your download folder.

In the zip, each note is a text file and each folder is a folder. A note with formatting (headings, colors, lists) is a web page instead, `<title>.html`, which opens in any current browser and prints.

## Notes in a folder with a password

Key's Gate asks what to do with each such folder:

- **Keep it locked** (the default). The notes go into the zip as one web page, `<folder> (locked).html`. Open it in a current browser and type the folder's password to read them. It needs neither Key's Gate nor the internet, and it never sends anything. No password is needed to export this way.
- **Export unlocked**. Type the folder's password, even if the folder is unlocked in the app at the moment. The notes go into the zip as text files and web pages that anyone with the zip can read.

A folder with its own password inside a folder that stays locked is locked in with it, and the page asks for that password too. A locked folder inside one that was locked in the app while you exported stays locked.

The password can come from the password vault: **From Vault** beside the field fills it, and it fills by itself when the vault is open and already holds that folder's password.

## Importing notes

Choose **File > Import Notes**, or right-click a folder (or the empty part of the list) and choose **Import Notes**. Pick the zip, or a single `(locked).html` page. A zip you unpacked, changed and zipped again works too.

- For each locked folder, type the password it had when it was exported, or take it from the password vault. The folder comes back with that password and is unlocked until you lock it or quit. If there are several, leave a password empty to leave that folder out.
- A locked folder inside another one comes back locked, and asks for its own password when you open it.
- Nothing you already have is replaced. If the name is taken, the imported one gets "(imported)" after it.
- Notes that were exported unlocked come back as plain notes: their link to an extension and their read-only mark are not in a text file. In a locked folder both are kept.
- A formatted note comes back with its formatting. What comes back is the note as it was exported: changes made to its web page in another program are not read.
- Files in the zip that aren't text are left out, and the status bar says how many.

## What to know about the locked page

- The notes in it are encrypted with AES-256-GCM, with a key made from the password by scrypt, the same as in the app. The folder's name can be read without the password; note titles and text cannot.
- It opens with the password the folder had when you exported it. Changing the password later does not change files you already exported.
- Someone who has the file can try passwords for as long as they like. Use a long one for anything that leaves your computer.
- The page is for reading. To change the notes, import it into Key's Gate.
- Open the zip's folder first (extract it) if your system won't open the page from inside the zip.
