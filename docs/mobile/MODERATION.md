# Moderation: daily routine for the owner

The Community Guidelines and both app stores expect objectionable content to be handled **within 24 hours**. This is a one-person process that takes about 10 minutes a day.

## Every day (once, same time each day)

1. Open `https://www.atmwithnopin.com/admin` on a computer (admin is not available in the apps), then the **Reports** tab. The tab shows the open count.
2. For each report:
   - **Fish Tank post or reply, Poker Profile:** read it in context ("Open ↗").
     - Breaks the Guidelines (hate, harassment, sexual content, threats, spam, doxxing, real-money solicitation) → **Remove**. Posts and replies are hidden; profiles become rejected.
     - Doesn't → **Dismiss**.
   - **AI-generated draft:** these are AI outputs a user flagged. They aren't stored or published, so there is nothing to remove. Read the excerpt. If the AI produced something harmful, note the feature, then **Mark reviewed**. If the same feature keeps producing bad output, switch it off (remove `OPENAI_API_KEY` in Railway disables all AI features at once) and ask for a prompt fix.
3. **Repeat offenders** (2+ removals, or any slur, threat or sexual content involving minors): ATM Accounts tab → find the user → **Ban** (signs them out everywhere). Suspected child sexual abuse material: do not download it, remove it, ban, and report it to NCMEC (CyberTipline) the same day.
4. **The Rail:** approve or reject pending posts (Rail tab). Nothing is public until approved.
5. **Photo cleanup** (Reports tab, bottom): should normally be empty. If items say "Cloudinary auto-delete not configured", delete each image in the Cloudinary console, then press **Mark removed**. "In use (kept)" items are shared with other content and are deliberately kept.

## Every week

- Check `hello@atmwithnopin.com` for reports sent by email, DMCA notices and deletion requests (deletions: ask the person to use My ATM → Delete my account; if they can't sign in, delete the account from ATM Accounts after confirming the email address).
- Review accounts (ATM Accounts → App Store review access): revoke passes once a review is finished.

## If you're away

Name a backup with an admin login, or turn off posting temporarily. Missing the 24-hour window repeatedly is a store-policy risk (Apple 1.2, Google UGC policy).

## Records

Removals are soft (content keeps `deleted_at`), reports keep their resolution and time. Don't delete rows by hand: they are your evidence that reports are handled.
