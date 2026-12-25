# Asset tracker on Catalyst by Zoho

A small app on Catalyst by Zoho that shows who has which laptop, camera or key. People check things out and bring them back, and the app keeps due dates, an overdue list, a history and a QR label for each asset.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

- **One asset, one person.** If 20 people press Check out at the same moment, one of them gets it.
- **A late click does no harm.** Return ends the loan that you were looking at, never the loan of the next person.
- **Retired means retired.** Nobody can check it out until a keeper brings it back into use.
- **Due dates are days in the time zone of your team**, wherever the server or the phone is.
- **A QR label for each asset.** Scan it with a phone to open the page of that asset.
- **CSV files** of all assets and of the whole history.

```
browser, or a scanned label             the function serves the page itself
   |  x-access-key: one key per person
   v
asset_api (functions/)                  Advanced I/O function, Node 24
   |  settings.json: team, time zone, types
   v
AssetPeople, AssetEvents                Data Store tables
```

There are two roles. A **member** sees all assets, checks things out for themselves and returns them. A **keeper** does that for anyone, adds, edits and retires assets, changes due dates, prints labels, sees the history and exports CSV files.

People sign in with an access key that you give them. That keeps the example small and lets you try all of it with curl. Read [From access keys to real sign-in](#from-access-keys-to-real-sign-in) before a team relies on it.

## Status

**Run live on 25 December 2026** in the Development environment of a Catalyst project in the India data centre, with made-up data. [RESULTS.md](RESULTS.md) has the numbers.

- 20 people check out one asset at once: one gets it, in every round. A return, a transfer or a retirement at the same moment never gave an asset two holders.
- The history of each asset: complete, and in the order in which things happened.
- Overdue days across clock changes in three time zones and to the millisecond. The app was given the time for this test.
- A list of more than 650 assets, also while assets were being changed.
- Missing, wrong, replaced and switched off keys, hostile names, and CSV files with names that look like formulas.

**Only tested on a local copy:** the page behind the key, with its search and dialogs, at desktop width in light mode and at phone width in dark mode. On the live address, only the page with the key form was looked at, and the API was tested with scripts. `npm test` runs 22 automated tests. They use the real function and the real `@zcatalyst` packages against a small fake of the Catalyst API (`dev/fake-catalyst.js`). One test draws the QR codes as pixels and reads them back.

**Not tested:** labels printed on paper or scanned with a phone, real phones, a screen reader, the CSV in Excel, other data centres and the Production environment.

## Quickest way

Give [PROMPT.md](PROMPT.md) to your coding agent.

## Try it without Catalyst

You need Node 22 or later.

```bash
npm run setup
npm test
npm run dev
```

`npm run dev` serves the app on `http://127.0.0.1:3000` with data in memory. It prints an admin key and the keys of three made-up people, two members and a keeper, and adds five assets.

## Set it up yourself

### 1. Tables

Create two tables in Data Store. Tick Is Unique when you create the column: it [cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

`AssetPeople`

| Column | Type | Settings |
|---|---|---|
| `person_id` | VarChar, 30 | **Is Unique**, mandatory |
| `person_name` | VarChar, 100 | |
| `person_role` | VarChar, 10 | `member` or `keeper` |
| `key_hash` | VarChar, 64 | **Is Unique**, mandatory |
| `person_state` | VarChar, 10 | `active` or `inactive` |

`AssetEvents`

| Column | Type | Settings |
|---|---|---|
| `event_key` | VarChar, 60 | **Is Unique**, mandatory. Asset and number, such as `laptop-01.3` |
| `asset_id` | VarChar, 40 | |
| `event_no` | BigInt | 1, 2, 3 for each asset |
| `row_token` | VarChar, 36 | tells the function which insert was its own |
| `row_state` | VarChar, 10 | `live` or `old` |
| `event_kind` | VarChar, 10 | `added`, `edited`, `out`, `returned`, `due`, `retired` or `restored` |
| `asset_status` | VarChar, 10 | `in`, `out` or `retired` |
| `asset_name` | VarChar, 100 | |
| `asset_type` | VarChar, 40 | |
| `serial_text` | VarChar, 100 | |
| `details_no` | BigInt | the `event_no` of the last change of name, type or serial number |
| `holder_id` | VarChar, 30 | |
| `loan_no` | BigInt | the `event_no` of the check-out |
| `out_ms` | BigInt | |
| `due_on` | VarChar, 10 | a day such as `2027-03-01` |
| `note_text` | Text | |
| `actor_id` | VarChar, 30 | who did it |
| `client_key` | VarChar, 36 | |
| `created_ms` | BigInt | |

By default, a table takes two unique VarChar columns, and `AssetPeople` uses both. Catalyst support can raise soft limits on request: support@zohocatalyst.com.

For both tables, open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) and clear every permission for `App User`. A new table can have Select switched on for that role.

### 2. Your team

Edit `functions/asset_api/settings.json`:

- `name`: shown on the page
- `zone`: an [IANA time zone](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones) such as `Asia/Kolkata`. It decides when a due day is over
- `maxLoanDays`: how far ahead a due date may be
- `types`: the kinds of assets

The function refuses to start if something in this file is wrong, and `npm test` reads the file too.

### 3. Admin key

```bash
npm run key
cp functions/asset_api/catalyst-config.example.json functions/asset_api/catalyst-config.json
```

Keep the admin key in a password manager. Put the hash into `catalyst-config.json` as `ADMIN_KEY_HASH`. The function never needs the key itself.

### 4. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
npm install -g zcatalyst-cli
catalyst login
npm run setup
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
catalyst deploy --only functions:asset_api
```

`init` may reformat `catalyst.json`. The content must stay the same. The app is at `https://YOUR_APP_DOMAIN/server/asset_api/`.

### 5. Check it

Do this before real people use the app, because the check leaves three retired test assets behind.

```bash
URL=https://YOUR_APP_DOMAIN/server/asset_api
ADMIN_KEY=the-key-from-step-3
ADMIN_KEY=$ADMIN_KEY npm run race -- $URL
```

It sends 20 check-outs of one asset at once, then returns against check-outs, then retirements against check-outs, and reads the history. It prints `OK` if one asset was never with two people and nothing retired was checked out. If too few requests got through to tell, it prints `NOT PROVEN`: run it again.

### 6. Add people

```bash
curl -H "x-admin-key: $ADMIN_KEY" -H 'Content-Type: application/json' $URL/api/admin/people \
  -d '{"id":"mia","name":"Mia Example","role":"keeper"}'
```

The answer has the person's access key. It is shown once, because only its hash is stored.

### 7. Print labels

Do this last, on the address that you will keep. A label holds the full address of the asset, such as `https://YOUR_APP_DOMAIN/server/asset_api/a/laptop-01`. If the address changes, for example when you move from development to production, old labels no longer work and you have to print new ones.

A label is 63 by 30 millimetres. Print at 100 percent, not "fit to page", and scan one before you print them all.

## API

All paths start with `/server/asset_api/api`. Send your key as `x-access-key`.

```bash
KEY=asset_...
curl -H "x-access-key: $KEY" $URL/api/assets

curl -H "x-access-key: $KEY" -H 'Content-Type: application/json' $URL/api/assets/laptop-01/out \
  -d "{\"key\":\"$(node -p 'crypto.randomUUID()')\",\"due\":\"2027-03-01\"}"
```

| Route | Who | Body | Result |
|---|---|---|---|
| `GET /me` | all | | your role, the time zone, today |
| `GET /assets` | all | | all assets, with holder, due date and days late |
| `GET /assets/ID` | all | | one asset. Keepers also get its history |
| `POST /assets/ID/out` | all | `key`, `due`, `note`, `person` | 200, or 409 `already_out` or `retired` |
| `POST /assets/ID/return` | holder, keeper | `key`, `loan`, `note` | 200, or 409 `other_loan` or `not_out` |
| `POST /assets` | keeper | `key`, `id`, `name`, `type`, `serial` | 201, or 409 `id_used` |
| `POST /assets/ID/due` | keeper | `key`, `loan`, `due` | 200 or 409 |
| `POST /assets/ID/edit` | keeper | `key`, `details`, `name`, `type`, `serial` | 200, or 409 `changed_elsewhere` |
| `POST /assets/ID/retire` | keeper | `key`, `note` | 200, or 409 `is_out` |
| `POST /assets/ID/restore` | keeper | `key` | 200 or 409 |
| `POST /labels` | keeper | `base`, the address of the app, and `ids` | QR codes as SVG |
| `GET /csv/assets`, `GET /csv/history` | keeper | | CSV file |

- `key` is a random UUID that you make for each change. If you get no answer, send the same request again with the same key and it counts once.
- `loan` and `details` are numbers that you got with the asset. They say which check-out and which details you were looking at.
- Members must give a `due` date. Keepers can leave it out, for a laptop that someone keeps for good.

These need `x-admin-key` instead:

| Route | Body |
|---|---|
| `GET /admin/people` | |
| `POST /admin/people` | `id`, `name`, `role` |
| `POST /admin/people/mia` | one or more of `name`, `role`, `active` (true or false), `"newKey":true` |

## How it stays right

**One numbered row for each change.** "Is it free? Then give it to me" lets two people through: both look, both see that it is free, both take it. The public docs and the SDK show no transactions for Data Store. What it does have is unique columns. So every change of an asset is a new row, and its `event_key` is the asset with the next number. If 20 requests all see that change 3 of `laptop-01` is the newest, all of them try to add `laptop-01.4`. One can. The others get `DUPLICATE_VALUE`, look again, and now see that someone has it.

**Every change uses the same numbers.** Check-out, return, new due date and retirement all need the next number of that asset. So a return and a check-out, or a retirement and a check-out, cannot both be decided on the same state.

**A return names its loan.** Tom returns a camera, and Emma checks it out. Then a keeper who still has the old page open presses Return. Without more information that would end Emma's loan. So the page sends the number of the check-out it was showing, and the answer is 409 `other_loan`.

**A due date is a day.** An asset is late when the due day is over in the time zone of the team. The function works out "today" there, and counts days on the calendar, so a day with 23 or 25 hours is still one day.

**History for free.** Each row holds the whole asset as it was after that change. The newest row is the asset. Older rows are marked `old`, so that the list does not have to read them. If that mark fails, nothing goes wrong: the higher number counts, and the next change repairs the mark.

The docs say a unique column will [eliminate duplicate values](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/). They do not describe inserts at the same instant, which is why there is a race check. A conditional UPDATE is not a lock. Use an insert into a unique column.

## From access keys to real sign-in

An access key is a password that you made for someone. Whoever has it is that person, and you have to hand it over safely and replace it when it leaks. For a real team, change this:

1. Set up [Catalyst Authentication](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/native-catalyst-authentication/hosted-authentication-type/introduction/) and leave public signup off.
2. In `AssetPeople`, delete the column `key_hash`, which is no longer needed, and put `user_id` (VarChar, 50, Is Unique) in its place, also in `UNIQUE_COLUMNS` in `lib/store.js`. Delete first, because by default a table takes two unique VarChar columns. Fill it with the Catalyst user ID of each person.
3. Replace `identify()` in `lib/people.js`. Ask Catalyst who is calling with `zcAuth.init(req, { scope: 'user' })` and `getCurrentUser()`, then look the person up by `user_id`. Never take an ID from the request.
4. Replace the key form on the page with a sign-in button.
5. The browser then sends the session by itself. The function accepts only `Content-Type: application/json` for changes, which a plain form on another site cannot send. Check what else your setup needs against cross-site requests.

[catalyst-expense-approvals](https://github.com/srinathpasupathi/catalyst-expense-approvals) has code for steps 3 and 4.

## Things that can catch you out

- **Old SDK versions on Node 20.** `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, `npm install @zcatalyst/auth` without a version quietly installs 0.0.4. The versions here are pinned; keep them pinned.
- **A forgotten Is Unique.** The function checks the three columns before its first write and refuses to save anything if one is not unique. The reason is in the function log.
- **A label is not a key.** Scanning opens the page, but you still need an access key to see anything. The label shows the name and ID of the asset to anyone who finds it.
- **Scanning opens a new tab.** The access key normally stays in `sessionStorage` until the tab is closed, so each scan would ask for it again. People can tick a box to keep the key on their device. Do not tick it on a shared computer.
- **The app trusts people.** It knows what they press, not where the camera is. A holder can press Return without bringing anything back.
- **No reminders.** Overdue assets are at the top of the page, but nobody gets an email. For that, add a Cron function that reads the live rows.
- **People who leave.** If you switch a person off, their assets stay with them in the list until a keeper returns them.
- **Do not edit or delete rows in `AssetEvents` by hand.** The app works everything out from them.
- **Asset IDs are for good.** An ID cannot be renamed or used a second time, because it is on the label and in the history.
- **ZCQL returns at most 300 rows by default.** The function reads several pages that overlap. If more than 50 assets change in the short time between two pages, one could be missing from the list until it is loaded again.
- **The list reads all assets at once.** That is fine for hundreds, or a few thousand. Above that, add search on the server.
- **CSV files open in spreadsheets.** A text that starts like a formula gets a `'` in front, so that it stays text.
- **`new Datastore(app)`, always with the app.** Always pass the app to the service class, so calls run with the scope you chose. A test checks it.
- **A deploy replaces the environment variables** with the ones in `catalyst-config.json`. Change them there, not only in the console.

## When not to use this

If you need bookings in advance, quantities of the same item, purchase prices, depreciation or repairs, use a finished product for asset management. For IT departments that is [ManageEngine AssetExplorer](https://www.manageengine.com/products/asset-explorer/), for example. Use this when you want a small list you can change, or a pattern for things that only one person can have at a time.

## Related examples

- [catalyst-expense-approvals](https://github.com/srinathpasupathi/catalyst-expense-approvals): submit, approve and reject expenses with an audit trail
- [catalyst-helpdesk](https://github.com/srinathpasupathi/catalyst-helpdesk): tickets, replies and internal notes
- [catalyst-job-applications](https://github.com/srinathpasupathi/catalyst-job-applications): publish open jobs and track applicants
- [catalyst-leave-requests](https://github.com/srinathpasupathi/catalyst-leave-requests): let people ask for days off and keep every balance right

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
