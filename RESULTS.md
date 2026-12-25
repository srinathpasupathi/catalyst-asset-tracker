# Test results

What happened when this app ran on a live Catalyst project.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

These are observations from one day in one project, not guarantees.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development, shared with other tests |
| Data centre | India (`.in`) |
| Function | Advanced I/O, stack `node24` |
| Settings | `settings.json` from this repo, `Europe/London` |
| Tables | Columns as in the README, no permissions for `App User` |
| Data | Made up |

## One asset, one person

A second test function with the same `lib/` folder started 20 calls together with `Promise.all`. All of them went to the live Data Store. After each round, the rows of the asset were read back.

| Calls in one round | Rounds | Result in every round |
|---|---|---|
| 20 people check out | 4 | 1 got it, 19 were told that someone else has it |
| 10 returns, 10 check-outs, at the same moment | 4 | 1 return counted, 10 check-outs came too early |
| 10 returns, 10 check-outs with a random delay | 4 | 1 return counted, then 1 check-out |
| Transfer: 1 return, 19 people waiting, random delay | 4 | 1 return counted, then 1 of the 19 got it |

In the first two rows, all 20 calls overlapped. No round had two holders, a gap in the numbers or a return too many.

`npm run race` then sent 20 HTTP requests at a time to the deployed function. It ran three times, with three rounds each, and printed `OK` each time. The first lines of one run:

```text
Round 1: 20 check-outs at once: 1 worked, 14 refused, 5 stopped by a limit (429 or 503), 0 other
         returns against check-outs: returns 1 worked, 6 refused, 3 stopped by a limit (429 or 503), 0 other
                                     check-outs 0 worked, 7 refused, 3 stopped by a limit (429 or 503), 0 other
         retire against check-outs: retire 0 worked, 8 refused, 2 stopped by a limit (429 or 503), 0 other
                                    check-outs 1 worked, 5 refused, 4 stopped by a limit (429 or 503), 0 other
```

## What people see when 20 come at once

Some of 20 requests at once got a 429 from Catalyst before the function ran. The page tries again by itself. Its request code was run for 20 people at once:

| Test | 429 answers behind the scenes | What the people got |
|---|---|---|
| 20 check-outs of one asset, 5 rounds | 4 to 17 in a round | 1 got it, 19 read "Someone else has this asset". About 1.4 seconds until the last answer |
| 20 people open the list | 10 | All 20 got the complete list |

Nobody saw an error about a busy server in these rounds. With more people at once, someone could: the page then says that it is busy and asks to try again. How many calls may run at once is a soft limit that Catalyst support can raise on request: support@zohocatalyst.com.

## History

| Test | Result |
|---|---|
| One asset, 8 check-outs and 8 returns | 17 events, numbered 1 to 17, in the right order, times never going back |
| `ROWID` of the same rows | Not in the order of the events. The app sorts by its own number |
| Transfer from one person to another by a keeper | added, out, returned, out, with the right names |
| Late return by the first person after the transfer | 409 `other_loan`, the second person kept the asset |
| Same return sent again with the same key | Counted once |
| `updateRows` for `row_state` | After each round, only the newest row of the asset was `live` |

## Overdue

The test function gave the app a chosen time: the last millisecond of the due day, and one millisecond later.

| Due | Time zone | Day ends at (UTC) | Last millisecond | One later | A week later |
|---|---|---|---|---|---|
| 2027-03-28, 23 hours long | Europe/London | 2027-03-28 23:00 | 0 days late | 1 day late | 8 days late |
| 2027-10-31, 25 hours long | Europe/London | 2027-11-01 00:00 | 0 | 1 | 8 |
| 2027-03-14, 23 hours long | America/New_York | 2027-03-15 04:00 | 0 | 1 | 8 |
| 2027-01-10 | Asia/Kolkata | 2027-01-10 18:30 | 0 | 1 | 8 |

## More than 300 assets

With 677 live rows, `ORDER BY event_key` and `LIMIT 1,300`, `251,300` and `501,300` gave 300, 300 and 177 rows. The 50 rows that two pages share were the same in both, and all 677 rows were there.

While 12 assets were being edited, the complete list was read 29 times. It had 677 assets each time.

## Keys and roles

| Test | Result |
|---|---|
| Five addresses, each without a key, with a wrong, short or changed key and with the admin key | 25 times 401 |
| Admin address without a key, with a wrong key and with a keeper's key | Refused |
| Member adds, edits, retires, prints labels, exports or checks out for someone else | 403 |
| Key after it was replaced, key of a person who was switched off | 401 |

The answer with the list of people has no keys and no hashes.

## Hostile text, CSV and pages

13 names came back as they were sent, such as `<script>`, `=1+1`, quotes, SQL, emoji and Chinese text. The two exceptions are intended: a tab became a space, and a character that reverses the reading direction was removed.

`GET /api/csv/assets` and `GET /api/csv/history` answered with `Content-Type: text/csv;charset=utf-8` and `Content-Disposition: attachment; filename="assets-2026-12-25.csv"` (`asset-history-...` for the other). In both files, no cell started with a formula character.

`/server/asset_api/a/ID`, the address in a QR label, opened the page. The key form was checked there at 1280 and 375 pixels. The list, the overdue section, the search and the dialog of an asset were checked with the local copy (`npm run dev`) at both widths. Nothing scrolled sideways.

## Logs

A query was broken on purpose. The caller got a general 500 answer, and the log had the status and the text of the query error. The last 100 lines of the function log had no keys, names, asset IDs or notes in them.

## Changed because of the review

- Names made only of invisible characters are refused, and characters that reverse the reading direction are removed.
- Accents are saved with one spelling, so that search finds them.
- The fake Catalyst refuses a table with more than two unique VarChar columns, which is the default, and a test compares the tables in the README with it.
- The README says to delete `key_hash` before `user_id` becomes a unique column.

The refusal of invisible names came last. After it, the function was deployed again and the HTTP checks were repeated.
