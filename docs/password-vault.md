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
the session connects, its password comes from that entry, and so does its username when the
session has none (a username typed in the session wins). If the vault is locked, Key’s Gate
offers to unlock it first; if you skip, the session asks for its password as usual. The session
stores only the entry's ID, never the password.

Fixing a wrong entry without opening the vault:

- **Username**: change it in the session. When it no longer matches the entry, the Authentication
  page offers "Also change the username in the vault entry" (ticked). The entry's title is
  changed too when it names the old user (`olduser@host`).
- **Password**: when the server turns the entry's password down, the "Wrong password" prompt has
  "Update the vault entry … with this password" ticked, so the password you type next is saved
  into the same entry. On a first password prompt it is there unticked.

The old values stay in the entry's history.

## From any password field

Fields that ask for a password or passphrase have vault buttons next to them:

- **Generate & Save** (where you choose a new secret: PGP and SSH key passphrases, session,
  proxy and saved-login passwords, the master password and the tab lock password) makes a strong
  random value, saves it as an entry in the vault's "Key’s Gate" group and fills the field (and
  its "confirm" field).
- **Save to Vault** saves the password you typed in the field as a new entry. The title,
  username and address are filled in from where the field is (for a sign-in prompt: the
  session, user, server and port, such as "admin@10.0.0.5" and `ssh://10.0.0.5:22`), and the
  notes say where it is used; you can change the title and username before saving.
- **From Vault** fills the field from an entry you pick, with a search box.

If the vault is locked, the buttons unlock it right there; if you have none yet, they offer to
make one. Picking or generating a password on a session's Authentication page makes the session
use that vault entry rather than keeping its own copy.

Entries saved for a key are linked to it (an extra field named "KeysGate Link" holds
`ssh-key:<path>` or `pgp:<fingerprint>`). While the vault is unlocked, a linked key unlocks by
itself: SSH logins with an encrypted key, adding the key to the SSH agent, and signing or
decrypting with a PGP key don't ask for the passphrase. Picking an entry with From Vault in an
unlock prompt links it too, so it fills itself the next time. Passwords saved or picked at a
sign-in prompt are linked to that server and user (`login:ssh://admin@10.0.0.5:22`), so the
prompt fills itself on the next connection.
