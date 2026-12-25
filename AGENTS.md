# For coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Asset tracker on Catalyst by Zoho. One Advanced I/O function that also serves the page, two Data Store tables.

## Layout

- `functions/asset_api/settings.json`: team name, time zone, longest loan, types
- `functions/asset_api/lib/assets.js`: use cases. `change()` is the only way to add a row
- `functions/asset_api/lib/days.js`: days in the time zone of the team, no I/O
- `functions/asset_api/lib/labels.js`: QR codes, no I/O
- `functions/asset_api/lib/csv.js`: CSV cells that are safe in a spreadsheet
- `functions/asset_api/lib/people.js`: access keys, admin key, list of people
- `functions/asset_api/lib/store.js`: the only file with Catalyst SDK calls
- `functions/asset_api/lib/app.js`: routes, body parsing, error answers
- `functions/asset_api/page/`: the page, put into one HTML answer by `lib/page.js`
- `dev/`: fake Catalyst API, local server, key maker, race check. Never deployed

## Commands

- `npm run setup`: install the function and the QR reader for the tests
- `npm test`: 22 tests
- `npm run dev`: local app with made-up people on `http://127.0.0.1:3000`
- `npm run key`: a new admin key and its hash
- `ADMIN_KEY=... npm run race -- URL`: adds test assets to a deployment and retires them. Ask the user first
- `catalyst deploy --only functions:asset_api`: ask the user first

## Catalyst facts this code relies on

- Use `@zcatalyst/auth` 1.0.1 and `@zcatalyst/datastore` 1.0.0, exact versions, Node 22 or later, stack `node24`. On Node 20 an unpinned install silently gives 0.0.x.
- Do not add `zcatalyst-sdk-node` or Web SDK v4. They have been [deprecated since 1 October 2026](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/).
- Pass `scope` to every `zcAuth.init`, and the app to every service class: `new Datastore(app)`. Always pass the app to the service class, so calls run with the scope you chose.
- `executeZCQLQuery` is a method of `Datastore` and returns rows wrapped as `{ TableName: { ... } }`. Numbers come back as text.
- Failed calls reject with a plain object `{ statusCode, code, message }`, not an `Error`. Log these fields only. An SDK error can hold request headers.
- The SDK repeats a request after a connection error, so an insert can report a duplicate of itself. Compare `row_token`.
- A missing table and a missing row both give `INVALID_ID`. Do not read it as "not found".
- A conditional UPDATE is not a lock. Use an insert into a unique column.
- ZCQL `=` ignores upper and lower case, unique columns do not. IDs are lower case only for that reason.
- `LIMIT offset,count` counts from 1 and gives at most 300 rows by default. A WHERE has at most five conditions by default. ROWID order is not insertion order.
- By default, a table takes two unique VarChar columns (support can raise this on request). `AssetPeople` uses both.
- ZCQL has no bind parameters here. Only checked values may go into a query, see `store.js`.

## Do not change

- `AssetEvents.event_key` must stay unique, and must stay asset ID and number. All changes of an asset must use the same numbers.
- The checks inside the `decide` functions must run again after a lost race. Do not move them out of `change()`.
- A return and a new due date without `loan`, and an edit without `details`, must stay impossible.
- In `change()`, look for the client key after reading the asset, not before or beside it.
- Compare `event_no` as a number. As text, "10" sorts before "9".
- Rows are never deleted. The only update is `row_state`, from `live` to `old`.
- "Today" always comes from `settings.zone`, never from the server or the browser.
- Text from people goes into the page with `textContent`. QR codes are shown as `img`.
- CSV cells go through `csvCell()`.
- Do not claim a live test in README.md or RESULTS.md unless it ran on a live project.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
