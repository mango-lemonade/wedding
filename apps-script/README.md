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
   | `invite_status` | Only `SENT` households can RSVP (`WAITLIST` can't) |

2. **Add the script.** In the Sheet: **Extensions → Apps Script**. Delete the sample code,
   paste in everything from `Code.gs`, and click **Save**.

3. **Run setup once.** In the toolbar's function menu pick **`setup`**, then **Run**.
   Google asks for permission: choose your account → **Advanced** → **Go to (project name)
   (unsafe)** → **Allow**. (The warning appears because the script is yours, not a
   published app.) This creates the **Responses** and **Log** tabs.

4. **Deploy it.** **Deploy → New deployment** → gear icon → **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone** (not "Anyone with a Google account" — guests shouldn't need to sign in)

   Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

5. **Connect the page.** Paste that URL into `RSVP_ENDPOINT` near the bottom of
   `rsvp/index.html` (or send it to Claude), then commit and push. Until it's set, the
   page shows "RSVPs open soon".

## Day to day

- **Responses tab:** one row per guest with their latest answers. If a household
  RSVPs again, their old rows are replaced. Every submission ever made is also kept in **Log**.
- **Editing the guest list:** change the Guests tab any time — no redeploy needed.
  To let a waitlisted household RSVP, change their `invite_status` to `SENT`.
- **Deadline:** set `DEADLINE` (e.g. `'2027-04-01'`) and `DEADLINE_LABEL`
  (e.g. `'April 1, 2027'`) at the top of the script. RSVPs close at the end of that day,
  Pacific time, and the page shows "Please reply by …".
- **Changing the script later:** after saving, go to **Deploy → Manage deployments →
  ✏️ Edit → Version: New version → Deploy**. This keeps the same URL. (Creating a *new
  deployment* instead would give a new URL and the page would stop working.)
- **Testing:** add a fake household to Guests (e.g. `H99`, `Test Guest`, `SENT`), RSVP as
  them, then delete that row and its rows in Responses. You can also try the page without
  the Sheet at `info.spencerandjenna.com/rsvp/?demo` — nothing is saved in demo mode.

## Privacy

The web app is public so guests don't have to sign in, but it only answers two
questions: "is there a household for this exact full name?" (returning just that
household's names) and "save this household's answers". It never lists the guest list.
