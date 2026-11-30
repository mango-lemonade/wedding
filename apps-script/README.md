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

## Registry

The registry page (`registry/index.html`, at `info.spencerandjenna.com/registry`) uses the
same script and password. Guests reserve a gift on the page, then buy it from the store and
ship it to you. Other guests see it as purchased right away, but never who bought it.

**One-time setup:**

1. **Shipping address.** In **Project Settings → Script Properties**, add `SHIP_ADDRESS`
   with the address gifts should go to, on one line. Use `|` for line breaks, e.g.
   `Spencer & Jenna | 123 Example St Apt 2 | Springfield, IL 62701`. Without any `|`,
   the street goes on the first line and the rest on the second. Guests only see it after
   entering the password and reserving a gift. Without it, the page asks them to email you.
2. **Cash funds (optional).** Also in Script Properties: `VENMO_USERNAME` (without the @)
   and/or `ZELLE` (the email or phone number your Zelle uses). Leave one out to hide it.
3. **Run `setup` again.** It creates a **Registry** tab with the right columns (on an existing
   one it only adds missing columns at the end) and a **Gifts** tab.
4. **Redeploy** (Manage deployments → Edit → New version → Deploy).

**Registry tab**, one row per gift or fund, in the order you want them shown:

| Column | What goes in it |
|---|---|
| `item_id` | Any short unique ID, e.g. `R01`. Never change or reuse it once guests have reserved the gift |
| `name` | e.g. `Le Creuset Dutch oven` |
| `store` | e.g. `Williams Sonoma` (shown on the card and on the "Buy it at…" button) |
| `link` | The exact product page (copy it from the browser's address bar), starting with `https://` |
| `price` | e.g. `420` or `$420` (optional) |
| `image` | A photo (optional, see below) |
| `wanted` | How many you'd like, e.g. `8` for plates. Blank means 1 |
| `notes` | Color, size, etc. (optional). Shown on the card and, under "Please choose", next to the shipping address |
| `type` | Blank for a gift, or `fund` for a cash fund (honeymoon, home…). Funds only use `item_id`, `name`, `image` and `notes`, and appear in their own "Cash funds" section |

Edits show up on the page right away, with no redeploy. To take a gift down, delete its row.

**Photos**, any of these in the `image` column:
- **An image address:** on the product page, right-click the photo → **Copy image address**,
  and paste it.
- **`=IMAGE("that address")`:** same thing, but the photo also shows in your Sheet.
- **A file in this repo**, e.g. `assets/registry/oven.jpg`. This is the most reliable, since
  stores sometimes change or block their image links.

If a photo can't load, the card shows the gift's first letter instead.

**Cash funds:** guests tap **Contribute**, pay by Venmo (the button opens Venmo with you and
the fund's name filled in) or Zelle, then fill in a short "let us know" form. That adds a row
to Gifts with status `Given` and the amount they typed (optional). The site never handles the
money, and other guests never see who gave or how much.

**Gifts tab** (written by the script): one row per reservation, with the guest's name,
optional email and note, so it doubles as your thank-you list. A guest who changes their mind
can release a gift from the page on the same device. The row then says `Released` and the
gift is available again. To release one yourself, change its `status` from `Claimed` to
`Released`.

**Try it** without the Sheet at `info.spencerandjenna.com/registry/?demo`.

## Privacy

The web app is public so guests don't have to sign in to Google, but every lookup and
submission must include the RSVP password, which the script checks against Script
Properties. With it, the script only answers "is there a household for this exact full
name?" (returning just that household's names) and "save this household's answers". It
never lists the guest list.
