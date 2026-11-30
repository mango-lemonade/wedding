# RSVP backend setup

The RSVP page (`rsvp/index.html`) saves replies to a Google Sheet through the small
Apps Script in `Code.gs`. The guest list itself lives only in the Sheet — never put it in
this repo, which is public.

## One-time setup (about 10 minutes)

1. **Prepare the Sheet.** Use the Google Sheet with the guest list (ideally owned by the
   shared wedding account). Rename the guest list tab to **`Guests`**. Its first row must
   have these column names (order doesn't matter; extra columns are fine):

   | Column | What goes in it |
   |---|---|
   | `household_id` | Same ID for everyone who RSVPs together, e.g. `H01` |
   | `household_name` | Shown at the top of their form, e.g. `Felicia & Marc Lewinstein` |
   | `first_name`, `last_name` | Guests find themselves by typing first + last name |
   | `aliases` | Other first names they might type, comma-separated (e.g. `Daniel`) |
   | `family_dinner` | `TRUE` shows the Friday family dinner question to that household |
   | `friends_bbq` *(optional)* | `TRUE` shows the Sunday friends barbecue question. Without this column, every household with `family_dinner` = `FALSE` gets it |
   | `invite_status` | Only `SENT` households can RSVP (`WAITLIST` can't) |

2. **Add the script.** In the Sheet: **Extensions → Apps Script**. Delete the sample code,
   paste in everything from `Code.gs`, and click **Save**.

3. **Set the RSVP password.** In the Apps Script editor: **Project Settings** (gear icon) →
   **Script Properties** → **Add script property**. Property: `RSVP_PASSWORD`, value: the
   same password as the Wix site. It lives only here — never in this repo. Guests type it
   once per device; capitals don't matter.

4. **Run setup.** In the toolbar's function menu pick **`setup`**, then **Run**.
   Google asks for permission: choose your account → **Advanced** → **Go to (project name)
   (unsafe)** → **Allow**. (The warning appears because the script is yours, not a
   published app.) This creates the **Responses**, **Log** and **Text list** tabs (or adds
   any new columns to them) and stops with an error if the password property is missing.

5. **Deploy it.** **Deploy → New deployment** → gear icon → **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone** (not "Anyone with a Google account" — guests shouldn't need to sign in)

   Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

6. **Connect the page.** Paste that URL into `RSVP_ENDPOINT` near the bottom of
   `rsvp/index.html` (or send it to Claude), then commit and push. Until it's set, the
   page shows "RSVPs open soon".

## Day to day

- **Responses tab:** one row per guest with their latest answers. If a household
  RSVPs again, their old rows are replaced. Every submission ever made is also kept in **Log**
  (without the password). Lodging and `emails` (comma-separated, repeated on each guest row
  of the household) are only filled in when someone in the party is coming.
- **Family dinner and friends barbecue:** `family_dinner` and `friends_bbq` are Yes/No for
  each guest who's coming, and blank for guests who aren't, or whose household wasn't asked.
- **Texts:** guests who check "Text us weekend-of updates" (it starts unchecked, and only
  shows when someone is coming) add up to 4 mobile numbers. They're saved in `phones` as
  `+18315551234` (comma-separated, like `emails`). A blank `phones` cell means the household
  didn't opt in. The **Text list** tab is rebuilt after every RSVP with each opted-in number
  once, ready to paste into a texting service or your phone. Don't edit it by hand; your
  changes would be overwritten.
- **Changing the password:** edit `RSVP_PASSWORD` in Script Properties — no redeploy needed.
  Guests who saved the old one are asked for the new one.
- **Editing the guest list:** change the Guests tab any time — no redeploy needed.
  To let a waitlisted household RSVP, change their `invite_status` to `SENT`.
- **Deadline:** `DEADLINE` and `DEADLINE_LABEL` at the top of the script (currently
  `'2027-04-18'` / `'Sunday, April 18, 2027'`). RSVPs close at the end of that day,
  Pacific time, and the page shows "Please reply by …".
- **Changing the script later:** after saving, go to **Deploy → Manage deployments →
  ✏️ Edit → Version: New version → Deploy**. This keeps the same URL. (Creating a *new
  deployment* instead would give a new URL and the page would stop working.)
- **Testing:** add a fake household to Guests (e.g. `H99`, `Test Guest`, `SENT`), RSVP as
  them, then delete that row and its rows in Responses. You can also try the page without
  the Sheet at `info.spencerandjenna.com/rsvp/?demo` — nothing is saved in demo mode and any
  password works there.
- **Lodging options** are listed in both `Code.gs` (`LODGING_OPTIONS`) and
  `rsvp/index.html` — change them together, script first.

## Privacy

The web app is public so guests don't have to sign in to Google, but every lookup and
submission must include the RSVP password, which the script checks against Script
Properties. With it, the script only answers "is there a household for this exact full
name?" (returning just that household's names) and "save this household's answers". It
never lists the guest list.
