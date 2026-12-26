# Exporting notes

Right-click a note or a folder in the notes list and choose **Export as Zip**. To export several at once, select them first: Ctrl+click (Cmd+click on a Mac) adds one, Shift+click selects everything in between. Then right-click the selection. The save window starts in your download folder.

In the zip, each note is a text file and each folder is a folder.

## Notes in a folder with a password

Key's Gate asks what to do with each such folder:

- **Keep it locked** (the default). The notes go into the zip as one web page, `<folder> (locked).html`. Open it in a current browser and type the folder's password to read them. It needs neither Key's Gate nor the internet, and it never sends anything. No password is needed to export this way.
- **Export unlocked**. Type the folder's password, even if the folder is unlocked in the app at the moment. The notes go into the zip as plain text files that anyone with the zip can read.

A folder with its own password inside a folder that stays locked is locked in with it, and the page asks for that password too. A locked folder inside one that was locked in the app while you exported stays locked.

## What to know about the locked page

- The notes in it are encrypted with AES-256-GCM, with a key made from the password by scrypt, the same as in the app. The folder's name can be read without the password; note titles and text cannot.
- It opens with the password the folder had when you exported it. Changing the password later does not change files you already exported.
- Someone who has the file can try passwords for as long as they like. Use a long one for anything that leaves your computer.
- It is for reading. Key's Gate can't import it again.
- Open the zip's folder first (extract it) if your system won't open the page from inside the zip.
