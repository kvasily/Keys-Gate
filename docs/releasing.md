# Releasing

Actions > **Release** builds the installers on Windows, macOS and Linux. Tick **publish** to upload
them (and the extension files) to a draft GitHub release for the version in `package.json`;
publishing that draft makes the in-app updater offer it.

## Signing the Mac app

macOS only installs an update over an app signed with an Apple **Developer ID**, so until the Mac
build is signed, Mac users update by downloading the new version. The release workflow signs and
notarizes the Mac build by itself once the repository has these secrets (Settings > Secrets and
variables > Actions > New repository secret):

| Secret | What it is |
|--------|------------|
| `MAC_CERT_P12` | Your **Developer ID Application** and **Developer ID Installer** certificates with their private keys, exported together from Keychain Access as one `.p12` file, then base64-encoded: `base64 -i certs.p12 \| pbcopy` |
| `MAC_CERT_PASSWORD` | The password you gave the `.p12` when exporting it |
| `APPLE_ID` | The Apple ID email of your developer account |
| `APPLE_APP_SPECIFIC_PASSWORD` | An app-specific password from account.apple.com > Sign-In and Security |
| `APPLE_TEAM_ID` | Your 10-character Team ID (developer.apple.com > Account > Membership details) |

To get the certificates: developer.apple.com > Certificates, IDs & Profiles > **+**, choose
*Developer ID Application*, then again for *Developer ID Installer* (the `.pkg` installer is signed
with that one). Upload a certificate signing request made with Keychain Access > Certificate
Assistant > Request a Certificate From a Certificate Authority (saved to disk), download each
certificate and double-click it. Then in Keychain Access > My Certificates, select both and
File > Export Items as `.p12`.

The app is built with the hardened runtime and the exceptions in `build/entitlements.mac.plist`.
Pull request builds are never signed. A signed app checks its own signature at run time
(`updater.ts`): only then does Help > Check for Updates install updates on macOS. Mac users
download one signed version by hand; after that it updates itself.
