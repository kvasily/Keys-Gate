# Password vault

Tools > Password Vault is a password manager built into Key’s Gate. It keeps passwords in one
encrypted file that you choose, and sessions can log in with an entry from it.

## The file

- Vaults are standard `.kdbx` files (KDBX 4). New vaults use AES-256 with Argon2id key derivation
  (64 MiB, 3 passes). Existing `.kdbx` files from other password managers open as they are,
  including older ones that use AES-KDF or Argon2d.
- Because the format is shared, you can keep the file in a synced folder and open it with other
  password managers that read `.kdbx` files on your desktop or phone.
- If another program saves the file while Key’s Gate has it open, Key’s Gate merges those changes
  in before it saves, so neither side's edits are lost.
- Edited entries keep their old values in the entry's history, and deleted entries go to the
  recycle bin first, the way other `.kdbx` apps expect.
- The vault is unlocked with a master password, a key file, or both. "Make New..." creates a random
  key file in the common XML key file format. Keep a copy of the key file apart from the vault.

Reading and writing the format is done with [kdbxweb](https://github.com/keeweb/kdbxweb) (MIT)
and Argon2 with [hash-wasm](https://github.com/Daninet/hash-wasm) (MIT). No code from other
password managers is used.

## Using it

- **Groups and entries**: each entry has a title, username, password, URL, notes and tags. Extra
  fields added by other apps are shown and can be copied.
- **Search** looks at titles, usernames, URLs, notes, tags and group names, never at passwords.
- **Generator**: length, upper case, lower case, digits, symbols, look-alike characters and any
  characters to leave out. Every chosen kind appears at least once.
- **Copying**: a copied password clears from the clipboard after 20 seconds (Options), unless you
  have copied something else since. Locking the vault and quitting the app clear it too.
- **Locking**: the vault locks after 10 minutes without using the computer, and when the computer
  locks or sleeps (Options). Tools > Lock Password Vault locks it at once.

## Sessions

On a session's Authentication page (SSH2 and FTP), pick an entry under "Password vault". When
the session connects, its username and password come from that entry. If the vault is locked,
Key’s Gate offers to unlock it first; if you skip, the session asks for its password as usual.
The session stores only the entry's ID, never the password.
