# Signed store builds: one-time setup and each release

The workflow `.github/workflows/mobile-release.yml` builds the signed store builds. It runs **only when you start it by hand on `main`**, and stops before building anything if a secret is missing. It never submits for review: you do that in App Store Connect / Play Console.

Do this after the mobile server changes are live in production (the apps depend on them) and after legal review.

## 1. Accounts (owner, paid)

| Store | Account | Cost | Notes |
|---|---|---|---|
| Apple | Apple Developer Program, **organization** (Sunfish Technologies LLC) | $99/year | Needs a D-U-N-S number (free, can take a week or more) |
| Google | Play Console, **organization** account | $25 once | Organization accounts skip the 12-tester / 14-day closed-testing rule for new personal accounts |

## 2. Apple setup (about 30 minutes)

1. **Certificates, Identifiers & Profiles → Identifiers → +** → App ID, Bundle ID **explicit** `com.atmwithnopin.app`, no extra capabilities.
2. **App Store Connect → Apps → +** → New App: platform iOS, name **ATM with No PIN**, language English (U.S.), bundle ID `com.atmwithnopin.app`, SKU `atmwithnopin-ios`, full access.
3. **App Store Connect → Users and Access → Integrations → App Store Connect API → Team Keys → +**: name `GitHub release`, access **App Manager**. Download the `.p8` once (it can't be downloaded again). Note the **Key ID** and the **Issuer ID**.
4. Your **Team ID**: Membership details page (10 characters).
5. GitHub → repository **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Value |
|---|---|
| `APPLE_TEAM_ID` | Team ID |
| `ASC_KEY_ID` | Key ID |
| `ASC_ISSUER_ID` | Issuer ID |
| `ASC_KEY_P8_BASE64` | `base64 -i AuthKey_XXXX.p8 \| pbcopy`, then paste |

Xcode's automatic signing creates the distribution certificate and provisioning profile on the runner with that key. Delete the `.p8` from your Downloads folder once it is stored in GitHub and in your password manager.

## 3. Google setup (about 20 minutes)

1. **Create the upload key** on your Mac (keep the file and both passwords in your password manager; losing it means a key reset through Play support):

   ```sh
   keytool -genkeypair -v -keystore atm-upload.jks -alias atm-upload \
     -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Sunfish Technologies LLC"
   ```

2. GitHub secrets:

| Secret | Value |
|---|---|
| `ANDROID_UPLOAD_KEYSTORE_BASE64` | `base64 -i atm-upload.jks \| pbcopy`, then paste |
| `ANDROID_UPLOAD_KEYSTORE_PASSWORD` | the keystore password |
| `ANDROID_UPLOAD_KEY_ALIAS` | `atm-upload` |
| `ANDROID_UPLOAD_KEY_PASSWORD` | the key password |

3. **Play Console → Create app**: name **ATM with No PIN**, app, free, accept the declarations. Play App Signing is on by default (Google holds the app-signing key; yours is only the upload key).

## 4. Each release

1. GitHub → **Actions → Mobile release (signed) → Run workflow** on `main`: platform `both`, version `1.0.0`, build number `1` (increase the build number on every upload, for example 2, 3, ...).
2. **iOS:** the build appears in App Store Connect → TestFlight after processing (10 to 30 minutes). Answer the export-compliance question (already declared: `ITSAppUsesNonExemptEncryption = false`). Add yourself as an internal tester and install with the TestFlight app.
3. **Android:** download the `atmwithnopin-android-…-aab` artifact from the run, then Play Console → **Testing → Internal testing → Create release** → upload the `.aab` → add testers (your Google account) → open the opt-in link on your phone.
4. Test on devices ([DEVICE-TESTING.md](DEVICE-TESTING.md)).
5. Fill in the store listing ([STORE-LISTING.md](STORE-LISTING.md)), privacy and data safety, age rating ([COMPLIANCE.md](COMPLIANCE.md)), create a review account, then **submit for review yourself**.

## Cost

The repository is public, so GitHub-hosted runners (including macOS) cost nothing. The only costs are the two store accounts.
