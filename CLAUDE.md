# Genvyd client portal (clients.genvyd.com)

Client review portal for Genvyd. Separate from the marketing site (`genvyd-website`) on purpose.

## How it fits together

- `src/worker.ts`: Cloudflare Worker. Verifies the Cloudflare Access JWT on every
  `/api/*` and `/media/*` request (RS256 against the team certs, checks aud, iss, exp),
  then authorizes by email against the `members` table. `ADMIN_EMAILS` see everything.
- Files live on a Synology DS920+ (DSM 7.2) in the `GenvydClients` share. `synology/`
  holds the Container Manager project: nginx (read, folder creation, uploads) with `autoindex_format json`,
  plus cloudflared. The tunnel hostname (`MEDIA_ORIGIN`) is behind an Access service
  token, so only the Worker can read it. The Worker proxies media with Range support.
- `public/`: plain HTML, CSS, JS. No build step. Hash routing.
- `migrations/`: D1 schema. `npm run deploy` applies migrations then deploys.
  0002 campaigns, 0003 item_tags, 0004 notify_state, 0005 files/views/email_alerts, 0006 members.welcomed_at, 0007 hidden, 0008 copy_items/copy_campaigns, 0009 rebuilds item_status to allow the 'rejected' (No) status, 0010 copy_items.ad_path/source + copy_imports, 0011 file_ids/file_renames + comments.parent_id, 0012 copy_items.card, 0013 campaign_summaries + campaign_events (append only), 0014 campaign_summaries.covered, 0015 results_views, 0016 invoices + portal_settings, 0017 invoices.stripe_* + stripe_state, 0018 files.held/released_at/released_by, 0019 to 0028 Workhouse. All keep existing data.

## Roles

- Admin (`ADMIN_EMAILS`): everything, plus create folders, upload, rename files, tag ads, create/edit/delete
  campaigns, resolve comments, manage clients and logins.
- Client (members): view, play, download; favorite (the `likes` table, shown as Favorite),
  approve or request changes, comment, and add or remove any ad (approved or not) in
  campaigns Genvyd created for them. They see tags but cannot change them. No writes to
  the Synology, no creating campaigns.

## Studio dashboard

Admin home (`#/`) is `viewDashboard()`: counts for new client activity since the last
visit (per browser, `gv-last-seen`), changes requested, unanswered client comments (with
Mark done) and approved work (filter by client; sort by Most favorited / In most
campaigns). Data from `GET /api/admin/dashboard` plus `/api/admin/overview`. Clients
never see it (403, and their home goes straight to their projects).

The dashboard opens with **Changes to make** (`renderChanges()` in viewDashboard): one row per
ad, sizes and versions folded by `groupAds()`, newest request first, with a preview, client,
folder, who asked and when, every comment on any size written out (timecodes, replies, done ones
dimmed), and Open the ad / "↑ Upload vN" (opens the ad page, where admin uploads the new
version) / Reply. Copy lines with changes requested are rows too (link to Ad review). Data:
`changeComments`, `changeSiblings` (files in those clients) and `copyChanges` from
`/api/admin/dashboard`. An ad whose folder already has a newer version (same `adInfo()` key,
higher version) moves to "Sent back to the client, waiting on them" and stops counting; files no
longer in the `files` table (renamed or deleted in Finder) are skipped. The count on the stat,
the heading and the client cards is ads, not files. A request with no comment gets "↩ Ask what to change", which posts a
Genvyd comment on the ad; the client sees it on the ad and under "Messages from Genvyd" on her
home page (`todo` returns Genvyd's replies and Genvyd's own top-level comments).

Top bar (`setupNav()` / `markNav()`): the logo always goes home (on the dashboard it
refreshes and scrolls to top, since the hash does not change). Admin also gets Dashboard, a
Clients menu that jumps into any client, and Admin, with the current one highlighted. The
dashboard opens with client cards showing what each is waiting on (new, change requests,
comments, approved) plus quick links to Projects, Campaigns, Ad copy and Favorites.

## Client home: Waiting on you

The top of a client's Projects page (`todoPanel()` in app.js, data from `GET /api/c/:slug/todo`)
shows what is waiting on them across every project: ads still Awaiting review (from the `files`
table plus status, hidden, views, likes and comment counts in one batch; folded by `groupAds()`, so
a v2 shows once and an older approved version does not count), new ones first, 8 tiles on a
computer and 4 on a phone with "See all N". Links to Ad review for final ads (`finalAdGroups()`
on the `Final ads/` files) and pending ad copy, a note about ads with changes requested, and the
last 3 replies from Genvyd to their comments (21 days). Admin sees the same box as "Waiting on
<client>". Files that are hidden, copy files and `_`/`.`/`@`/`#` paths are left out.

## Email digest

Cron every 15 min (`scheduled()` in worker.ts, `runDigest`): emails client activity
(approved, changes, comment, campaign_add, like; admin actions excluded) since the last
emailed `activity.id` (stored in `notify_state`, migration 0004) via Resend
(`RESEND_API_KEY` secret, `NOTIFY_TO`, `NOTIFY_FROM`). First run only initializes, so
old history is never sent. A failed send does not advance the pointer. Comment text is
HTML-escaped. Admin page has Send test email (`POST /api/admin/notify-test`).

## Hold new work until Genvyd sends it

Migration 0018: `files.held`, `released_at`, `released_by`. `registerFiles()` stores new files (after a
client's baseline scan) as held while `portal_settings` key `hold` is on (default on; toggle "Hold new
files until I send them" on the dashboard, `POST /api/admin/hold` {on}). Held files are invisible to
clients everywhere: `listDir()` drops them from items, folder counts, previews and NEW counts and hides a
folder whose only files are held; `itemsChunk()` (favorites, campaigns, dashboard lists) and `todo` leave
them out; `itemDetail()` and `/media/*` answer 404 to clients (`heldPaths()`). Admin sees them with a
NOT SENT YET pill (`heldPill()`), a held count on folder cards, a "N ads not sent to the client yet / Send
all" banner in every `mediaBrowser()` list, "📤 Send to client" in Select mode, "✓ Looks good, send to
client" on the ad page (every size, version, caption version and carousel card), and the dashboard's
**Check before sending** (`heldAdminList()`, `GET /api/admin/held`) per client with Send all.
`POST /api/c/:slug/release` {paths, hold?} (admin only) sends (held 0, released_at now) or takes back
(held 1). `runClientAlerts` only emails files with held 0 and waits 10 minutes from `released_at`, so
the new-work email goes out only after Send. A held new version does not count as "Sent back to the
client" on the dashboard until it is sent.

## New work: badges and client alerts

Migration 0005: `files` (every file seen, `notified`), `views` (who opened what),
`members.email_alerts`. Folder listings register files and prune vanished direct
children; opening an ad posts `/view`. Tiles show NEW, folder cards show "N new",
browser has a New to you / Viewed filter and Mark all viewed. Uploads and imports count
as viewed for the uploader. Cron `runClientAlerts` scans client folders on a small
budget (free plan: about 50 fetches and 50 D1 queries per run), first full scan is a
baseline (no email), waits 10 min after the last new file, then emails each client's
logins with alerts on (from `CLIENT_NOTIFY_FROM`, needs a Resend-verified domain; empty
= off, and pending files are cleared so turning it on starts fresh). Clients can switch
it off on their projects page.

## Welcome email

`welcomeEmail()` / `sendWelcome()` in worker.ts. Adding a new login (`POST /api/admin/members`)
sends it automatically when client email is on (`CLIENT_NOTIFY_FROM` + `RESEND_API_KEY`),
reply-to is CLIENT_REPLY_TO (anthony@genvyd.com; new-work alerts use it too), and stamps `members.welcomed_at` (migration 0006). Admin page:
Send/Resend welcome, Copy invite (`GET /api/admin/welcome-text`, for pasting into his own
email while client email is off), and Preview welcome email (sent to NOTIFY_TO via
NOTIFY_FROM, which is `Genvyd <alerts@notify.genvyd.com>` on the Resend-verified subdomain). Steps reference Cloudflare Access's
"Send me a code" one-time PIN screen.

## Browsing

`mediaBrowser()` in app.js powers folders, Favorites and campaign pages: Videos / Photos /
Other sections, status and tag filters, a sort menu, and a Fit / Fill preview switch
(Fit = whole image, black bars, default; Fill = cropped). Choices remembered per browser.
Always render pages through `show()`, which drops null/false so they never print as text.

Project folders render as `projectCard()`: up to 3 previews, file count, NEW badge and an
Open button (from the `files` table in `listDir`, no extra Synology calls). When a folder
also has loose files, sections read "FOLDERS · TAP TO OPEN" and "ALSO IN THIS FOLDER".

Tiles (`tile()`): videos show their length (from metadata), play in place via the
play button (one at a time, with sound and native controls; counts as viewed), and every
tile has an Open button top right for the full page. The ad page has a big "Back to
<folder>" button; the router remembers list scroll positions and restores them on return.

Saving a file never navigates (that stranded the home screen app): `saveFile()` fetches it,
then uses the share sheet on phones (Photos, Files, Messages) or a blob download on computers.

Every list (folders, Favorites, campaigns, the dashboard's approved list) has "Download all N"
in its toolbar: everything currently shown after filters, all sizes of each ad, newest
versions. `saveMany()` fetches the files in the browser; phones get the share sheet with all
files (Save N Items to Photos), computers get one zip built by the small stored-zip writer
in app.js (`makeZip`, CRC32, no compression). Nothing zips on the Worker (CPU limits).

**Select mode** (toolbar "☑ Select" in every `mediaBrowser()` list): taps tick ads instead of opening
them (`pickable()`), and a sticky bar (`.sel-bar`, `paintBar()`) acts on all ticked ads: Approve, Request
changes, No, Awaiting review, Favorite (`/like` with `liked: true`, so it never un-favorites), + Campaign
(one client at a time), Trash, Download; in the Trash view Restore, Download and admin Delete for good.
Each ad covers every size, version and carousel card, one request per ad with a running count, and
stops at the first error. Clients get the same bar (no Delete). It is `selectKit()` in app.js, shared with
the "Waiting on you" box (`todoPanel()`), which shows all its ads while selecting and recounts after each action.

Every tile has a "..." button (`openTileMenu()`): add to or take out of any campaign (admin
can name a new campaign right there, it is created and the ad added), Favorite, Approve,
Open, Download. All of it covers every size of the ad. Popover on desktop, bottom sheet on phones.

Sizes and versions of one ad: files in the same folder whose names differ only by an aspect
ratio (9x16, 4x5, 1x1, 16:9), words like feed/stories, or a version mark (v2, rev 3, or the
"(2)" freeName adds) fold into one tile (`groupAds()` in app.js). The tile shows the newest
version with size chips and "v3 · 3 versions"; the ad page has size and version switchers and
an older-version notice. Admin "New version" on the ad page uploads "<name> vN.ext" with
`versionOf`, and the server copies tags and moves campaign picks to it (status and comments
start fresh). Files that clash (same size and version) are left apart. Approve, Favorite and
campaign picks send `also` (the other sizes) so the server applies them to every size,
logging activity once. Comments and tags stay per file. Previous/Next skip sibling sizes.

Captions on / off: a file name with "captions", "captioned", "subtitles" (on) or "no captions",
"without captions", "uncaptioned", "captions off" (off) is the same ad (`capOf()`, `CAP_OFF_RE` checked
before `CAP_ON_RE`; never "cap", which is a hat). `adName()`/`adInfo()` return `cap`, `clashes()` counts it,
`groupAds()` shows "Captions on" on the tile with a "Captions on / off" chip, `_captions` and
`_approvePaths` (both versions, all sizes), and the ad page has a "Captions on | Captions off" switch
(`fam.captions` from `adFamily()`, which keeps the size; the size switcher keeps the caption choice).
Approve, Favorite, campaigns and Trash cover both; comments stay per file. Rename keeps the caption words
(`nameParts().capLit`); the server's `adKeyOf()` ignores them so one copy file covers both. Tile names wrap to two
lines (`.tile-name` line clamp), and a captions pair's tile shows `capTitle()` (no caption words, no extension).

## Carousels

One ad made of several cards: files in the same folder named "<Ad name> card 1", "card 2"...
("slide 1" also works), each card optionally in several sizes and versions ("... card 2 4x5 v2.png").
`foldCarousels()` (called at the end of `groupAds()`, `CARD_RE`) folds two or more cards into one
entry: `_carousel` [{ n, path, item }] in card order, `_title` (name without card/size/extension),
`_paths` (every file) and `_approvePaths` (newest file of every size of every card). Tiles show a
"Carousel · N cards" chip and small card previews along the bottom of the picture (tap one to
open that card). The ad page shows "CAROUSEL · CARD 2 OF 5" and a strip of every card under the
preview (green or amber underline for approved or changes requested). Approve, Favorite, campaign
picks and Trash cover the whole carousel (`also` is capped at 60 paths in `alsoPaths()`); comments
stay on each card. `copyKey()` ignores the card number, so "<Ad name>.copy.txt" covers every card.
Rename's "All versions and sizes" works per card, not across the carousel.
Final ads carousel previews are named "<Ad name> card 2 - <Placement>.png": `finalAdGroups()` strips
the card number, keeps the newest version per placement and card, labels each shot
"Instagram Feed · card 2" and shows a "Carousel · N cards" chip.

## Rename (admin)

"Rename (admin)" in the tile "..." menu and Rename on the ad page open `openRename()` in
app.js: current name, new name with the extension locked, a choice of "All versions and sizes"
(the whole stack from `adInfo()`; each file keeps its size, placement words and version via
`stackName()`) or "Just this file", and matching thumbnails ("<video name> thumbnail ...",
`thumbsOf()`) renamed along with a video. Names already taken in the folder block the save;
`renameWarnings()` warns per `_Claude feed/file-naming-rules.md` (stops stacking, joins
another ad, size or version dropped, "final"/"edit" words, "1080p" as a size, size+version clash).

`POST /api/c/:slug/rename` takes `{ renames: [{ path, name }] }` (old `{ path, name }` still
works). All or nothing: HEAD checks every source and target, MOVEs one by one and MOVEs back
any already done if one fails, then one D1 batch moves every row in `RENAME_TABLES`
(item_status, likes, comments and replies, item_tags, activity, files, views, hidden) plus
campaign_items (added_at kept, so campaign order holds) and typed-in copy; if that batch fails
the files are moved back. Afterwards it counts rows left under the old names (`leftBehind`,
should be empty) and rewrites the Claude feed. Each file logs an admin activity row
"Renamed X to Y" (never emailed; `files.notified` moves with the file, so no new-work alert).

Stable IDs (migration 0011): `file_ids` gives every file a permanent id (filled from `files`
and `item_status`, kept up to date by `registerFiles()`); a rename moves the id to the new
path and records `file_renames(old_path -> file_id)`. `GET /api/c/:slug/where?path=` returns
where an old path lives now, and `viewItem()` redirects old links through it. The other tables
stay keyed by path (decided with Anthony): an id cannot survive a Finder rename anyway, so
renames should go through the portal.

## Video comments and timecodes

On a video's ad page the comment box has "Add the video time (0:07) to my comment", **off by default**
(most notes are about the whole ad). Ticking it pauses the video and the label reads "Attached to 0:07
in the video"; posting sends `timecode` (seconds) only when ticked, and the box resets to off after each
post. A collapsed "How to point to a moment in the video" (`.tc-help`) explains it in three steps. Posted
comments show the time as a chip that jumps the video there; the dashboard, digest and Claude feed show it.

## Comment replies

`comments.parent_id` (migration 0011). Admin "↩ Reply" on a comment (ad page and dashboard)
posts `{ path, body, parentId, resolve? }`; "Reply + mark done" also resolves the comment.
Replies always attach to the first comment of the thread, have no timecode, and are deleted
with it. Clients see replies under the comment, labelled "Genvyd" (`genvyd` flag from
`itemDetail()`), and cannot reply. The dashboard lists open comments with their replies; the
Claude feed nests them as "Reply from Genvyd" and marks answered comments "OPEN (Genvyd replied)".

## Hide and delete

Anyone on a client can Hide an ad ("..." menu or the ad page): a row in `hidden` (migration
0007), shared by the whole client, covering every size and version (`also`). Hidden ads drop
out of every list, folder previews and the dashboard; "Hidden (N)" in the toolbar shows them
with Unhide. Hides go in the email digest. Admin only: Delete a hidden ad (`POST
/api/c/:slug/delete`, refuses anything not hidden) MOVEs the file to
`_Deleted files/<client folder>/<subfolders>/` on the Synology (Worker-built destination,
`freeName`, never erased) and removes its D1 rows. Anthony empties that folder in Finder.

## No and Trash

Ads have a fourth status, `rejected`, shown as "No, not using": a No button next to Approve /
Request changes on the ad page, the "..." menu and Final ads. It is loud on purpose: solid red
pill, red outline, dimmed preview, a big NO stamp and a struck-through name on tiles, and a red
banner on the ad page with "Move to trash". Ad copy keeps its three statuses (copy_items CHECK
unchanged). In the UI, Hide is called **Trash** ("Move to trash", "Trash (N)", "Restore");
the code and the `hidden` table keep their names. Admin "Delete for good" is the old Delete.

Admin comment tools (dashboard and ad page): "Mark done" and "Mark done + move to trash".
The second (`noAndTrash()` in app.js) resolves the comment, marks the whole ad No and trashes
it, finding every size and version through `groupAds()` on the folder listing. The digest
reports "Said no", the Claude feed has a "Said no, do not use" section per client.

## Ad copy

Copy (taglines, headlines, primary text, CTAs, captions) belongs to an ad: `copy_items.ad_path`
(migration 0010). It shows under the preview on the ad page (`renderCopy()` in `viewItem`,
cards from `copyCard()`), and as a short "AD COPY" block under each tile (`tileCopy()`, data
from `copy` in the folder listing). `copyKey()` matches copy to every size and version of an
ad, the same way `groupAds()` folds them, so copy carries over to v2, v3. Routes:
`/api/c/:slug/copy[/:id/(status|edit|hide|comments|campaign|delete)]`; POST takes `adPath`.
Clients Approve / Request changes / comment / Hide and put copy in campaigns; only admin adds,
edits and deletes (hidden only). Edit keeps earlier wordings in `history`, bumps `version`,
resets to Awaiting review. Comments use path `copy:<id>`. A link to an ad path that is not a
file (a copy file's name without extension) opens the matching ad.

On the **Ad review** tab each final ad card shows its copy right under the screenshots
(`copyFor()` in `viewCopy`, with "+ Add copy" for admin, saving `adPath` "Final ads/<Ad name>").
A final ad takes copy whose `copyKey()` matches its folder and name, or failing that any copy
with the same ad name (so one copy file next to the video ad covers its screenshots too). In
`Final ads/`, `copyKey()` ignores the " - <Placement>" part. What is not shown under an ad is
listed below as "Other ad copy".

Carousel copy (migration 0012, `copy_items.card`): in a copy file, a line "Card 2" (or "## Card 2",
"Slide 2") starts that card's section and "Shared" / "All cards" ends it. Headline, Description
and Link lines get the card number; Primary text and Button (cta) always belong to the whole ad.
Kinds now include `description` and `link`. On Ad review each card's lines show as compact
`copyLine()`s under that card's first screenshot (`copyFor()` returns `{ el, perCard }`), and the
whole-ad lines below; the ad page shows the current card's lines plus the whole-ad ones. Admin
"+ Add copy" has a Card picker for carousels. Metadata lines such as "Placement shown: ..." are
ignored (`COPY_META`). The import signature is prefixed "r2|" so every copy file is read again
once with this reader; lines that already existed keep their approvals and get their card.

Copy files (how Claude and Muse import copy): save `<ad name>.copy.txt` (or `.copy.md`) in the
same folder as the ad. The name is the ad's name with or without size, version and extension
("Ponytail cap motion ad.copy.txt" covers the 9x16 and 4x5 and every version; in `Final ads/`
it is "<Ad name>.copy.txt", e.g. "Golf Polo.copy.txt", no placement). One option per
labelled line: `Headline:`, `Primary text:`, `Tagline:`, `CTA:`, `Caption:`, `Other:`; lines
without a label continue the line above (long primary text, hashtags); `Note:` adds a note to
the line above; `# headings` are ignored. `syncCopyFiles()` reads new or changed files when the
folder is opened (4 per listing) and on the 15 minute scan (2 per run); `copy_imports` keeps
size|mtime so unchanged files are not read again. `importCopyFile()`: unchanged lines keep
their approvals; a rewritten line replaces the one it rewrites (changes requested first),
keeping history and going back to Awaiting review; removed lines go unless approved or
commented. Copy files never show as files and never trigger NEW alerts. The Claude feed lists
each line with "For ad" and "From copy file" Mac paths.

## Ad review: final ads

The Ad copy tab is labelled **Ad review** (route still `#/c/:slug/copy`). Above the copy it
shows **Final ads**: screenshots of each finished ad as it will look on Facebook and
Instagram, which Muse takes from Meta Ads Manager's preview (`synology/MUSE_FINAL_ADS.md`).
They are plain files on the Synology in `<client folder>/Final ads/` (plus one level of
subfolders, shown as sections, max 12), named `<Ad name> - <Placement>.png`, versions as
`<Ad name> v2 - <Placement>.png`. `finalAdGroups()` in app.js groups by ad name, shows the
newest version's placements side by side (swipe on phones), and Approve / Request changes
post to the normal `/status` with `also`, so every placement shares one status and the
dashboard, digest and Claude feed pick them up as ordinary files. Request changes opens
the first placement's ad page for the comment. Admin gets Add screenshots (creates the
folder if needed, uploads there) and Open folder. No D1 changes.

## Campaign summaries and approval

Brief for writing them: `synology/CAMPAIGN_SUMMARY.md`. A file "<Campaign>.summary.md" anywhere in a
client folder (optional front matter: `ads` list, `budget`, `start`, `end`) is not a file tile: `listDir()`
and `scanClients()` record it in `campaign_summaries` (`noteSummaries()`) and it shows as `summaryCard()`
pinned at the top of its folder (and of Ad review when it is in Final ads, where final ads listed in the summary are
not shown again in Final ads and their copy is claimed so it is not repeated under Other ad copy), with the Markdown rendered by
`renderMarkdown()` (DOM only, no HTML from the file, no regex lookbehind so older iPhones parse app.js),
the listed ads as thumbnails with their `.copy.txt` text (`adKeyOf()` on the server), and a two-step
approval: tick `AGREE_TEXT` + typed name enables "Approve campaign", then the "Final confirmation" dialog
with `CONFIRM_TEXT` (both texts live in worker.ts and are sent to the page). "Request changes" posts a
comment too. The client home shows `campaignBanner()` (amber until approved, green "APPROVED by ...").

Server: `loadSummary()` reads the file (SHA-256), resolves the ads, finds copy files (hashed when `full`)
and builds `sig` from the summary hash plus each listed file's path, size and mtime. `campaign_events`
(kinds approved / changes / reset) is append only: triggers refuse UPDATE and DELETE, restore only
INSERT OR IGNOREs it (`APPEND_ONLY`). An approval stores email, typed name, UTC and Phoenix time, IP
(CF-Connecting-IP), user agent, summary hash, `files_json`, the frozen text and the agreement text, and
is refused if the page's `sig` is out of date (409), an ad is missing, or the user is admin (Genvyd never
signs for a client). `summaryStatus()` turns an approval whose `sig` no longer matches into a recorded
reset ("Changed since approval, needs re-approval", with what changed); it runs on the card, on the
client home list (`/summaries`) and for 3 campaigns per 15 minute run (`checkApprovals()`). After a
change request, a changed file shows as "Needs approval" again (no event). Admin gets Approval history
and "Download record" (`/summary/record`, a PDF from `src/pdf.ts`, written by hand, no library).
`covered` (saved on every read) lists every file of the listed ads (all placements, sizes, versions, by
`adKeyOf()`) and their copy files: the client home `todo` leaves those out (the banner points to the card),
and approving the campaign also sets them all to approved (item_status and the copy lines from those copy
files, no separate activity rows). Digest kinds `campaign_approved` / `campaign_changes`. Routes: `GET /api/c/:slug/summaries`,
`GET /summary?path=`, `POST /summary/approve` {path, name, agreed, confirmed, sig}, `POST /summary/changes`
{path, comment}, `GET /summary/record?path=&id=` (admin).

## Results (campaign analytics)

Brief for writing them: `synology/RESULTS_FILES.md`. Claude writes "<Campaign>.analytics.json" in
`<client folder>/Results/` (the portal only reads; admin's first visit to the tab MKCOLs the folder). The
`Results` folder is hidden from the client root listing, and analytics files are never registered as
files (no NEW alerts). `loadResults()` reads every file (24 max, 2 MB each, bad files listed for admin
only) and `enrichResults()` cleans every value (non-numbers become null, shown "n/a") and adds the
ratings once for every view: `rateMetric()` against `benchmarks` (defaults in `DEFAULT_BENCH`), "early"
(gray) under $10 spend or 500 impressions, `overall` = worst of click rate and cost per click, Leading /
Underperforming badges, pace (within 15% of even spend), day X of Y, early-days banner (under 3 days or
500 impressions). Routes: `GET /api/c/:slug/results`, `POST /results/view` {file} (client visits only,
`results_views`, migration 0015), `GET /results/report?file=&tz=` (one-page color PDF from
`resultsReportPdf()` on `PdfCanvas` in src/pdf.ts), `GET /api/admin/results` (every client).

Pages (app.js): Results tab (`viewResults()`: current campaign cards, "Past campaigns"; a single
current campaign opens directly), campaign page (`viewResultsDetail()`: header, `budgetBar()`, note from
Genvyd, early banner, 8 tiles that show their explanation on tap, legend, `dailyChart()` SVG with tap/hover
tooltip and "By ad" when ads have `daily`, `leaderboard()` sortable cards, `moneyWent()`, Meta vs Shopify,
`resultsComments()` on the file path). Client home `resultsHome()` card per Active campaign; admin
dashboard `resultsAdminList()` sortable by spend or end date. Identity colors per ad by file order
(`ID_COLORS`); traffic-light hues are the dark-mode ones (--rt-*) since the portal is dark; the PDF uses
the light ones with darker text shades for AA contrast. Comments and links on an analytics path open the
results page (`viewItem()` redirect, `itemLink()`); the feed lists them under "Campaign results" with
"Results viewed" lines.

## Invoices

Brief: `synology/INVOICE_FILES.md`. PDFs in `<client folder>/Invoices/` (admin's first visit MKCOLs it).
The folder is hidden from the root listing, `listDir()` refuses it (404, so its files are never registered
as new work) and `scanClients()` skips it. `parseInvoiceName()` reads number, `$amount`, `due YYYY-MM-DD`
and `issued YYYY-MM-DD` from the file name; the `invoices` table (migration 0016, keyed client_slug + path)
holds overrides typed in with Edit details, `pay_link`, status open / paid / void, paid_on / paid_method /
paid_note, and first_viewed (clients only, on View or Download). `invoiceView()` merges them and works out
`state` (overdue / due_soon within 7 days / due / paid / void, by Phoenix date) and the card fee
(`cardFeeCents()`: gross-up for Stripe's percent + fixed fee so Genvyd nets the invoice amount, capped
at `feeCapPct`, default 3%). Studio-wide `portal_settings` key `pay`: payableTo, address, note, cardFee,
feePct, feeFixedCents, feeCapPct (admin "Payment details" box on any Invoices tab).
Routes: `GET /api/c/:slug/invoices`, `POST /invoices/view` {file}, admin `POST /invoices/edit`
{file, number, amount, issued, due, description, payLink (https)}, `POST /invoices/status`
{file, status, paidOn, method, note}, `GET|POST /api/admin/invoice-settings`, `GET /api/admin/invoices`.
UI: Invoices tab (`viewInvoices()`, `invoiceCard()`, `payOptions()`: check first with "No fee", card
with the fee shown before the button), client home banners (`invoicesHome()`, red when overdue),
dashboard list (`invoicesAdminList()`, overdue first, unpaid total). Feed: "Invoices" section per client.
Renaming a PDF in Finder detaches its D1 row (paid status follows the file name).

Stripe (migration 0017): with the `STRIPE_SECRET_KEY` Cloudflare secret set (restricted key: Checkout
Sessions write, Webhook Endpoints write), admin presses **Connect Stripe** in Payment details once:
`connectStripe()` makes the webhook endpoint `<PORTAL_URL>/api/stripe/webhook` through the API and keeps
its signing secret in `stripe_state` (key `hook`; deliberately not in `BACKUP_TABLES`, so backups never
carry it and a restore never wipes it). Switching the key between test and live needs Connect again
(`stripeStatus()` compares modes). Clients' "Pay by card" / "Pay from my bank" post
`/api/c/:slug/invoices/checkout` {file, how}; `invoiceCheckout()` expires any open earlier session,
makes a Checkout Session (invoice line plus a separate "Card service fee" line for cards,
`us_bank_account` for bank, metadata client_slug + path) and the page goes to its url; success_url
`/?paid=card|bank#/c/:slug/invoices` shows a thank-you banner. `/api/stripe/webhook` is handled before
`authenticate()` and needs a Cloudflare Access **Bypass** application for that path; `verifyStripe()`
checks the HMAC signature (5 minute window). completed + paid, or async_payment_succeeded, marks the
invoice paid once (`invoice_paid` activity, in the digest); completed + unpaid (bank) sets
`stripe_status` 'processing' (state "Payment on its way", no home banner); async_payment_failed sets
'failed' (`invoice_failed` in the digest). Bank transfer is offered only when `pay.bankPay` is on.
`STRIPE_API_BASE` points at a mock Stripe for local tests and is ignored when TEAM_DOMAIN is set.

## Claude feed

`writeFeed()` writes `_Claude feed/client-feedback.md` (and `.json`) on the Synology: per
client, changes requested with every comment and timecode, unanswered comments, approved ads
with campaigns, campaigns, hidden ads, last 7 days of client activity, each file with its Mac
path (`/Volumes/GenvydClients/<folder>/<path>`) and portal link. Cron `7,37 * * * *`, only
when a signature (activity id, comment counts, hidden, campaign picks) changed; Admin >
Claude feed > Update now forces it. It also has a "Campaign approvals" section per client, and
`_Claude feed/approvals-log.md` gets one line per approval (rebuilt from the append-only records).
These three files are the only ones the portal overwrites.
A Claude chat linked to the Mac reads them ("check the client feedback") and can open files.

## Backups

Portal data: `writeBackup()` exports every D1 table to JSON on the Synology in
`_Portal backups/` (cron `17 10 * * *` = 3:17 AM Phoenix, plus Admin > Backups > Back up now).
Admin can Download or Restore any backup; restore saves a "before-restore" copy first, then
replaces all tables in one batch (rows sent as JSON through `json_each`, so it stays a few
statements). The folder is hidden from the client folder picker. Cloudflare D1 Time Travel
(7 days on the free plan, wrangler only) is the second net. Files on the Synology are
protected by Snapshot Replication and Hyper Backup per `synology/BACKUP_SETUP.md`.

## The Workhouse (/workhouse)

A private story room for Anthony and the people he makes shows with: shows, episodes (board, pitch, script,
shots), ideas, files, characters, prompts, to-dos, chat, and a drawing pad. Same hostname, so the same
Cloudflare Access login, but separate in every other way: `src/workhouse.ts`, `public/workhouse/`, tables
`work_*` (migration 0019), its own member list (`work_members`; ADMIN_EMAILS join by themselves, only admin
adds or removes people), and one Synology folder, `_Workhouse/` (left out of the client folder picker). Members get
no client access and clients get no Workhouse access. worker.ts only hands `/api/work/*` to `workhouse()`
after `authenticate()`, and calls `workBackup()` (nightly) and `workDigest()` (15 minute cron, opt in).

- Everything is a row in `work_docs` with a `kind` and JSON `data`. `path`, `parts`, `size`, `mime`, `thumb` are
  set by the server only (`LOCKED`). Saves are per field with the old value sent along (`base`); a clash on
  the same field is a 409 and the page asks which to keep. Old wording of `KEEP` fields goes to `work_versions`.
- Files up to 3 GB: `upload/start`, `part/:id?n=` (80 MB pieces, since Cloudflare refuses bodies over 100 MB),
  `upload/finish`. Links from Higgsfield (`importFile()`: `save_cut`, `save_from_higgsfield`, `finish_take`) over 80 MB come in the same pieces with Range
  requests (`bringPieces()`, up to 1 GB because of the 50 requests a visit limit). A file in pieces is stored as `<name>.parts/part-NN` and `media()` joins them, with Range.
  Bigger files: copy into `_Workhouse/Drop big files here` in Finder. Only types in `TYPES` open in the browser.
- `put()` and `mkdirs()` are its only writes to the Synology, always under `_Workhouse/`, never overwriting (except the two feedback files).
  Trash only hides; nothing is erased.
- The page (`public/workhouse/work.js`) has one layout for everyone (`body.one`): a bar at the top with Home, Ideas, Episodes, Cast and More,
  and the same five along the bottom of a phone (`head()`). The show pill in the bar picks the show the menu points at (`myShow()`, kept per
  browser in `wh-show`; "all" = every show) and visiting a show or episode switches it. Routes: `#home`, `#pick` (Ideas), `#more`,
  `#show-<id>/<episodes|characters|files|ideas|prompts|about>` (`show-all` = every show; no second row of tabs any more, Files, Prompts and
  About are reached from More), `#episode-<id>` (the episode) and `#episode-<id>/<script|shots|wire|files>` (the tools for changing things by
  hand, each a page of its own), `#character-<id>`, plus `#chat`, `#todo`, `#know`, `#people`. Old links (`#ideas`, `#files`, `#together`,
  `/talk`, `/watch`) still open. New things take their show and episode from the page you are on (`ctx()`). Shots and files open in a window
  you can page through (`pager()`); the browser Back button closes windows (`history.state.dlg`; navigate with `go()`,
  never by setting `location.hash` from inside a window). Uploads run in the corner (`#tray`) while you keep working. Clips Claude saved have no small picture, so the page makes one for up to three at a time after a sync (`fillThumbs()`, `POST thumb/:id`, only when there is none).
  `draw()` rebuilds the page and reuses pictures already on screen. Search everything: `/` or Cmd+K (`finder()`).
- Home (`pages.home`) is built around what needs this person: `need` is a ranked list (a plan waiting for their OK, test clips to watch, a
  stuck shot, a cut they have not answered, ideas to pick, to-dos). The first is the one big card with one button, the rest are rows under
  "When you have a minute", then "In the works" (`sixBar()`, `whereLine()`). Chat, to-dos, Good to know, files, other shows, notes to each
  other and What's new are on More (`pages.more`). Lists fold their filters and sorting into "Filter and sort" (`listTools()`).
- The episode page (`episodePage()`): the five steps as pills (`sixPills()`, `SIXP`, `SIXAT`; `data.stage` is only used for Done now), what to watch
  (the finished video, else the newest rough cut in `roughStage()` with the storyboard right under it, else the storyboard played in order by `boardStage()` / `playThrough()`, else the pitch), `panel()` with the one button that moves it on, rows into the tools, and Notes
  (the episode's comments and to-dos together). `okSheet()`, `limitSheet()` and `fixSheet()` are the only places credits get approved. The first page names the test and its price (`canTest()`, "Test 3 shots first"), the counter counts test clips in a test, and the clips that are in show in the panel (`sofar()`, `madeClips()`). When what is left of the limit is less than the next clip costs (`nextCost()`), the panel says "The limit is used up" with one button, Raise the limit; `limitSheet()` sends the same `only` again with a new cap, so a test stays a test. After Stop, a test that was begun can be finished (`testOpen()`).
- Storyboard (`storyboard()`, route tab still `shots`): `boardDrag()` is pointer based so it works with a finger (hold,
  then move). Drag shots to reorder, pictures from the tray onto a frame (sets `file`) or between frames (new shot), shots
  into Set aside (`data.aside`, left out of `shots()`). The tray (`picTray()`) shows this episode's pictures; "Pictures from" picks the characters, another episode or everything. `change()` keeps an Undo stack for the open episode. Order is
  `data.ord`, a number between its neighbours (`slot()`). `playThrough()` plays it like a rough cut using `secs`.
  Episode `data.shape` is `wide` or `tall`.
- Script (`scriptPage()`): scenes made of lines. Each line is its own doc (kind `line`, `data.t` = scene / say / do /
  pause, `who` = character id, `by` = name, `how`, `secs`, `ord`), so two people can type at once. A scene is a `scene`
  line plus everything until the next one. `POST /api/work/bulk` {episode_id, add, set, trash, back} saves many at once
  (json_each, few statements). Old `data.script` text is sorted by `sortScript()` on first open and never changed after
  (`data.split`). `parseScript()` / `toText()` go to and from plain text; `scriptOf(e)` is the script as text. Shots point at
  a scene (`data.scene`) and a line (`data.say`), so captions (`capOf()`) follow the script. `fresh` / `made` hold lines typed
  here that the server may not have yet. `tableRead()` uses the browser's voices.
- Every list tab (episodes, characters, files, ideas, prompts) uses `listTools()`: search, kind buttons, filter pickers
  (favorites by person, stage, episode, added by...), and sorting (`SORTS`, remembered per tab). Favorites are the hearts (`work_votes`).
  Episodes have a kind, `data.type` = episode / intro / short (`ekind()` guesses from the title when it is not set).
- Versions (`stackOf()`): files in the same episode named "X", "X v2", "X v3" fold into one tile showing the newest, like the portal.
  "New version" uploads "<name> vN" and sets `data.stack` (id of the first one) and `data.ver`; `data.solo` keeps a file out. Likes and
  comments stay on each version; a like on any version counts for the favorites filter. `newest()` folds a list, `playerFor()` has the switch.
- Adding files: `upload(preset, files?)` is the one Upload box (side menu, Episodes, Files, episode Files, the + menu, files dropped or
  pasted anywhere). It guesses the kind (`kindOf()`: name, then length, over 60 s = finished episode), makes an episode for a finished
  video, and offers "New version of..." when the name matches (`squash()`). With `preset.then` (a shot's picture) it skips the box.
- Notes to each other: the paper plane (`tell()`) on an episode, character, file or video sends one person a note about it. A note is a
  doc of kind `note` (`data.to`, `text`, `about`, `seen`), made and marked seen only through `POST /api/work/note[/:id/seen]`; `state`, the
  download and every doc route hide it from everyone but the two people. It waits in `noteBar()` (big on Home, one line on other pages,
  count in the tab title) until opened or "Got it"; the sender sees "Seen" in `noteLog()`. Optional email through Resend.
- Approvals: `verdict()` on each video and file, `POST doc/:id/verdict` {v: yes / no / "", why, timecode}. One answer per person in `data.yes` /
  `data.no` (emails, server only). "Needs changes" needs words, saved as a comment. A new version starts fresh.
- Claude and the Synology (`workTick()`: every 15 minutes, and at most once a minute while someone has the page open):
  `workInbox()` brings in what is in `_Workhouse/From Claude/`: a file plus "<name>.json" { id, file, size (exact bytes), thumb (jpg), show_id,
  episode_id, data, docs? }, written last; read for 2 days, safe to see twice, files stay where they are. `workFeed()` rewrites
  `_Workhouse/For Claude/feedback.md` (approvals, open comments, chat, to-dos, ideas, episodes, recent changes) and `workhouse.json` when
  `work_rev` changed. Notes between two people are left out.
- No rough cartoon step any more: the steps are Script, Storyboard, Your OK, Clips, Final cut (`engineAt()` keeps its old numbers 0, 1, 3, 4, 5, 6; 2 is never
  returned). `next_step` hands out no wireframe job, an OK needs only shots, the crew page hides the rough cartoon maker (`gone`), and taking a character out ends after the
  storyboard. `planSig()` leaves the wireframe out; `samePlan()` still takes the old fingerprint, so an OK given before holds. Nothing is deleted: an old one opens from
  the episode's menu ("Old rough cartoon", `#episode-<id>/wire`) and `save_wireframe` / `wireframe_guide` still work when a person asks for one by name.
- Wireframes (old; `wirePage()`): plain text in `data.wire` (older versions kept) played as a rough cartoon in an iframe
  with `sandbox="allow-scripts"` only. The player (`kit.js`, `frame.html`) and `guide.md` live on the Synology in `_Workhouse/Kit/`, served by
  `/api/work/kit/<name>`; only admin can write them (`POST kit`, or a starter pack with `kit: { name: text }`; `set: [{ id, set }]` fills
  empty fields on things already here). Never commit them. The page does not redraw while a wireframe plays (`wirePlaying()`).
- Connect your Claude (`src/connect.ts`, migration 0021): `CONNECT_HOST` (connect.genvyd.com) is a second address on this Worker, NOT behind
  Cloudflare Access. `route()` hands it to `connect()` first, so it can only answer `/mcp`, `/.well-known/*`, `/register`, `/token` and signed
  `/file/` links, and never touches a client table. Sign-in: Claude (OAuth, PKCE) sends the person to `clients.genvyd.com/workhouse/connect/`,
  behind Access, where they press Allow (`connectPage()`, `/api/work/connect/*`). `appFor()` is the only list of places a code may go: Claude's web callback, Grok's (`https://grok.com/connectors-oauth-exchange-code/`, with or without the last slash, the address grok.com registers custom connectors with), and a program on the person's own computer. Exact addresses only. The grant keeps the app's name, and the log says "(with Grok)" or "(with Claude)". Codes work
  once, for 5 minutes; access tokens 1 hour; refresh tokens change on every use and an old one shuts the connection. Only hashes are stored
  (`work_codes`, `work_grants`, `work_keys`), never in backups. Every call checks `work_members` again. Tools read everything a member sees except
  notes between two people, and add work in the person's name ("with Claude" in the log); there is no delete tool, and replacing a script
  moves old lines to the trash. Turn it all off by emptying `CONNECT_HOST`. Tests on this computer need a config without `routes`, or
  wrangler reports every request as clients.genvyd.com.
- `askClaude()` opens claude.ai with a request typed in and `startBtn()` is the same as one button; the answer comes back through the
  connector. (Signing in with a Claude plan inside this site is not allowed by Anthropic, so there is no built-in Claude chat.)
  `work_members.view` and `focus` (migration 0022) are left from the old simple view: the page no longer reads them, the connector's
  overview still shows `focus`.
- No doubles: `POST doc/:id/claim` {on} marks a shot "I'm making this" (`data.maker`, `makerAt`, server only) in one conditional UPDATE, 409 if
  someone else has it, and runs out after two days (`CLAIM_FOR`). The connector has `claim_shot`, `save_from_higgsfield` (copies a result link
  with its prompt onto the shot) and refuses a second episode with the same name unless `anyway`. `look_guide` reads `_Workhouse/Kit/look.md`, the
  shared look, settings and prices. Skills to share are zips in the same folder (`KIT_SKILLS`), and as `skill-<name>.md` for the connector's `team_skills`, which a member's own Claude reads and saves. None of these files go in this repo.
- Comments can be edited by their author (`comment/:id/edit`, `edited_at`, migration 0020).
- Good to know (`#know`, pages `#guide-<id>`): research, rules and how-tos, one doc of kind `guide` each (`data.title`, `sum`, `topic`, `ord`, `text`).
  Pages group by `topic` in `ord` order. `text` is light Markdown drawn by `prose()` as DOM nodes only (headings, lists, tables, `>` boxes, bold, https
  links; never HTML); tables stack on phones. Edit is a switch on the page (`editing`), older wording is kept. In the menu, on Home and on Together in
  the simple view. The connector reads them with `good_to_know` and writes with `save_page`. The pages themselves are data: never commit them.
- Pick episodes (`#pick`, `pickPage()`): a concept is an `idea` with `data.concept` plus `lesson`, `text` (the plot), `funny`, `join`, `cast`, `ord`. Each person
  answers Keep, Tweak (needs words, saved as a comment) or Toss through `POST doc/:id/pick` {v, why}; answers sit in `data.keep/tweak/toss` (server only) and
  `v: "again"` clears them for a new vote. Concepts stay out of the Ideas tab. The feed file and the connector's `get_ideas` show the picks and reasons, and
  `save_concept` adds one or, with `idea_id`, reworks one. The concepts themselves are data: never commit them.
- Engine (`src/engine.ts`, `panel()` and `okSheet()` on the page, migration 0023 `work_takes`): takes an episode from script to finished cut in six steps. The person's own Claude
  does the work through the connector: `next_step` names the one next job (or who it waits for), `start_episode` turns a concept into an episode, `start_take` /
  `finish_take` wrap every paid clip, `save_cut` saves the result. Money rules: only the page can approve (`POST doc/:id/run` {v: go / stop, cap, only?}, `data.run`, server
  only), it covers that person's own credits, the cap is checked inside the INSERT, and `planSig()` (wireframe plus shots, not prompts) makes an approval lapse when
  the plan changes. Three bad tries at a shot and it asks a person; a new OK gives fresh tries. The clip tool is just words and a price (`data.clips`, `data.rate`).
  `data.element` on a character is its Higgsfield element id, good only in the account that made it.
  Test first: `only` (1 to 6 shot ids, `run.only`) approves just those shots and the pictures of their places (`covered()`); `start_take` refuses anything else,
  and when they have their clips `next_step` waits for a person, who watches them and approves the rest with a new limit (the cap is for the whole episode, so
  what the test used counts). The page picks three shots (`testPicks()`: the one who talks most up close, two together, one more face) and the person can change them.
  One agent per job: every `next_step` job starts with "AGENT FOR THIS JOB" and a short brief (`ROLES`: script writer, storyboard artist, wireframe maker, set painter,
  clip maker, editor) to hand to a fresh agent, and the script, the place picture and every clip go to a separate checker (`CHECKER`) that did not make them.
  `nextStep()` also notes which agent has it on the person's open job (`touch()`), so the page can say "The script writer is on it".
  Picture first: every shot gets a start picture before its clip (`FRAME_COST`, a take keyed `frame:<shot id>`, `start_take` with `frame: true`; the picture is the shot's
  `file` until the clip replaces it). The picture maker and a checker get the look right where a mistake costs 2 credits, then the clip maker brings that picture to life.
  `start_take` refuses a clip for a shot with no picture. What the checker threw out on other shots is passed along ("Learned on this episode").
  Parts: `run.kind = "part"` with `only` is an OK for some of the shots (any number). The page picks them with a slider over the finished length (`okSheet()`, mode `part`:
  everything not made yet up to a time). When they are in, `next_step` waits for a person.
  Sections: the page splits an episode into blocks of about 30 seconds (60 on long ones, `sectionsOf()`), shown under the panel (`sectionsBox()`): watch (`watchPart()` plays
  the clips in order), Looks good, Needs changes (`askPart()`). `POST doc/:id/part` {shots, v: yes / no / "", why, name} (`markShots()`) keeps the answer on each shot, server
  only: `okFile` (the clip that was approved, so a new clip needs a new look), or `redoWhy` / `redoBy` / `redoAt`. A change is only written down: a shot with `redoWhy` is
  covered only by an OK given after it was asked (`covered()`), so a remake always has its own yes with a price (`fixSheet()`, panel "CHANGES ASKED"). The cut is not held
  back for approvals; when changed clips are newer than the cut, `next_step` asks for the cut again as a new version (`cutBehind()` on the page).
  On the episode: "Clips made" (`clipsBox()`) lists every shot that has its clip, in story order, above the preview pictures, with the same answers. Every section of the
  episode page (story, characters, clips, previews, sections, notes) folds down to its heading (`foldable()`, kept per device in `wh-fold-<key>`, for every episode).
  One clip at a time: the test clips in the panel are `clipCards()` (tap to watch that clip, Looks good, Needs changes), and the shot window has the same answers
  (`clipAnswer()`). `askClip()` asks about that exact shot, with what it is about (`what`: voice / look / move, kept as `redoWhat`, server only). When it says voice, the
  voices made before the ask are not used again (`voiceFor()`): the voice actor makes new ones with the note, and the price of the change counts them.
  Thrown out clips are kept (engine.ts `saveTry()`, `keepPart()`; page `triesBox()`, `keepSheet()`, `lookWaits()`): `finish_take` bad with `url` (and `good_until`) saves the clip as a file
  with `rejected`, `tryOf` (the shot) and `goodUntil`, and the connector's `save_try` brings back one made before this. The shot then waits for a person (`tossed()` in `next_step`,
  `start_take` refuses a new try; `data.autoRetry` on the episode turns the wait off): the panel says LOOK AT THIS FIRST before any talk of the limit, and "Tries that were not kept" lists
  every one. `POST doc/:shotId/try` {url, good_until} is `save_try` from the page. `POST doc/:shotId/cut` (never `keep`, which is the edit clash route for every doc): {v: whole, file} uses the clip as it is (free; the file gets `overruled`, and later clip jobs are told not to throw a clip out for that), {v: again}
  sets `retryAt` (fresh tries), and {file, frame, until, secs, what, lines} keeps the first `until` seconds: the shot gets `cutAt` and `wholeSecs`, and a new shot right after it
  (`tailOf`) is only the ending, starting on the frame the page grabbed from the video (`frameNow()`). An ending of a thrown out clip goes on inside the OK that was given (`run.sig` is
  signed again, a test's `only` gets the new shot).
  Cut and make nothing new: {v: trim, file, until, to?, lines, mid} keeps the first `until` seconds (`cutAt`), drops the start (`cutFrom` on the shot itself) or cuts a part out of the
  middle (`cutAt` plus a `restOf` shot). Free, the dropped lines are kept in `lineWas`, and {v: undo} brings it all back. Buttons: "Keep this part, cut off the rest" in `keepSheet()`
  and "Cut this part out, make nothing new" in `spotSheet()`.
  One part of a clip that is on the shot (`spotSheet()`, from "Only one part is wrong: pick it" in `askClip()`): the same route with `to`, `endFrame` and `mid` (lines said in the part).
  A part in the middle makes three shots: the first seconds (`cutAt`), the new part (`tailOf`, `endPic`) and the same clip from `to` on (`cutFrom`, `restOf`); a part at the start
  changes the shot itself (`startOf`, `endPic`, `voiceFrom`) and adds the rest. At least 4 seconds. It is a change a person asked for, so the new part carries `redoWhy` and waits for its
  own OK with a price (`fixSheet()`). {v: undo} puts the clip back together while the new part is not made (the pieces go to the trash). The clip job hands over the kept clip and the
  seconds so the maker can extend or edit that clip when the model can (Muse Video 2.0 `video_extend` / `video_edit`), and the cut job says which seconds of each clip to use. Players
  stop at `cutAt` and start at `cutFrom` (`fromAt()`). All of these fields are server only.
  Fill the picture (engine.ts `FILL`, `EMPTY`): the storyboard, preview, start picture and place jobs carry the framing rules (characters big, wides short, a front, a middle and
  a back, long walks split into shorter closer shots), the picture jobs let those rules win over a shot's own very wide framing, and the checker throws out an empty start picture
  while it costs 2 credits. Craft only: never put a show's places or characters in it.
  A rough cut of what is made so far: `POST doc/:id/rough` {v: go / ""} (`roughAskBy`, `roughAskAt`, server only; page `roughBtn()`, `roughRow()` in Clips made, `roughPanel()`
  when a part or test is in). `next_step` then hands the editor a free job to join the clips that exist, and `save_cut` with `rough: true` saves it as a file of type `rough`
  (never a finished cut, refused when nobody asked). Music: `POST doc/:id/music` {v: ask / "" / use / none, note, secs, n, file} (`askMusic()`; `musicAsk`, `musicAskSecs`,
  `musicAskN`, `musicAskBy`, `musicAskAt`, `musicFile`, `musicWas`, `musicAt`, server only). The page (`musicBox()`, `musicSheet()`, `musicAskWords()`) opens a Claude chat that
  says the price first; each take is saved with the connector's `save_music` (a file with `musicTry`, refused when nobody asked) and only a person's "Use this music" makes it the
  episode's `musicFile`. Both cut jobs lay it under the voices, about 20 dB down, and a finished cut older than `musicAt` is joined again.
  When a part or a test is in, `next_step` hands the rough cut job by itself before it waits (`roughDue`; `data.noRough` on the episode, a normal save from the episode menu,
  turns that off), so `save_cut` with `rough` is allowed on an approved episode too. The approve sheet names who talks in those shots with no voice sample (`noVoiceLine()`), and
  Home points at a thrown out clip that waits for a look. Scoreboard (`scoreBox()` on the crew page, folds like the episode sections): from `work_takes` alone, how many of each
  kind were right first time, tries for each one finished, credits thrown out, clips by length, and how often a person used a clip the checker threw out (`overruled`, kept parts).
  A step reads "Ready to run by itself" at 8 or more with 85 in 100 right first time. It decides nothing by itself: it tells a person which stop they can take away.
  Finished look: `POST doc/:id/rough` {v: polish, note, back} (`askPolish()`; `polishAskBy`, `polishAskAt`, `polishNote`, `polishBack`, server only; page `polishSheet()`, "Make it look finished, free")
  asks for the clips made so far as a finished video. `next_step` hands a free job: the checker goes over every clip (`REVIEW`: what may be taken out, what stays, never cut into a line), the editor cuts
  and joins with theme, music and even voices, a checker looks once more. `save_cut` with `polish: true` (refused when nobody asked) saves a file of type `rough` with `polish`, `cuts` [{shot, n, file, from,
  to, why}] and `flags` [{shot, at, why}] (`cutNotes()`), shown under the video by `cutsBox()`. A piece put back is kept in `polishBack` for as long as the shot has the same clip. The real final cut gets
  the same review and lists, and putting a piece back there makes `behind` / `cutBehind()` true, so it is joined again. Clips a person said are good (`overruled`) are never cut.
  Length: `data.mins` on an episode is how long the person wants the story, in minutes (`lengthSheet()` on the page: a short, one part, a full episode, or any number; the
  connector's `start_episode`, `save_episode` and `save_concept` take `minutes`). The script, storyboard and wireframe jobs carry it, and the page says so when the storyboard
  misses it by more than 15%. Long takes: shots run 4 to 30 seconds, talking scenes as steady shots. Setups: shots with the same `data.setup` in the same place share one start
  picture (`setupOf()`, `setupPic()`; the picture's file carries `setup`), so `next_step` hands the second shot the same picture for free and the estimates count one picture
  per setup (`framesLeft()`). A change a person asked for always gets a picture of its own. Theme: the editor's job starts with the show's theme when there is one
  (`themeOf()`: a file saved as an intro, or the finished video of an intro episode in that show), so it is made once.
- The crew (`#crew`, `crewPage()`; migration 0025 `work_turns`): the agents of the engine as cards (`CREW` on the page, `ROLES` in engine.ts), who is working now, and what
  each one made. `work_turns` is a diary only: `takeTurn()` writes a row when `next_step` hands out a job or `start_take` starts a try, `endTurn()` closes it when the work is
  saved (`save_script`, `save_shots`, `save_wireframe`, `save_cut`, `finish_take`, which also writes the checker's own line with the reason). Nothing reads it to decide anything
  and a failed write never stops a job. `own` says who really did it, as Claude reports with `done_by` / `checked_by`: 2 the saved agent (`SAVED` names: script-writer,
  storyboard-artist, wireframe-maker, set-painter, picture-maker, clip-maker, editor, checker; agent files with locked tools, kept in a person's Claude, not in this repo),
  1 another fresh agent, 0 the helper itself. A character plays an agent when its `data.agent` is the role key (`castSheet()`; only the picture changes). "How an episode got
  made" plays the diary back (`crewStory()`; the page does not redraw while it plays, `crewPlaying`). `crewNow()` shows who has it on the episode panel.
- New characters (engine.ts `strangers()`, `markLook()`, `startCharTake()`; page `castBox()`): a name that talks in the script or stands in a shot's `cast` and has no character
  page gets one from the character designer (`ROLES.cast`, saved agent character-designer) before the storyboard, through `save_character` with `episode_id` (sets `newIn`, server
  only, and points that script's lines at the new page). `save_episode` `skip_names` (`data.notCast`) sets a name aside. Once a plan was ever approved, no such job is slipped in.
  After the OK the designer makes one picture each first (a take keyed `char:<id>`, 2 credits, in the estimate), and no shot with them is handed out until a person approves the
  look on the episode (`POST doc/:id/look` {v: yes / no, why}; `lookBy`, `lookAt`, `lookWhy`, `lookAskBy`, `lookAskAt`, `lookPicAt` are server only). Shots without them go on.
  A change asked for means a new picture inside the same limit. After the yes, the designer saves them as a Higgsfield element (`save_character` with `character_id` and
  `element`, or `none`; `elementBy` is whose Higgsfield it is in) and picture and clip jobs reference it. Characters people made themselves are never held back.
  Every episode page has "Characters in this episode" (`castBox()`, `castIn()`): everyone who talks in the script or stands in a shot, with what Claude will use for each
  (a Higgsfield element in whose account, their picture, or nothing), names with no page first (Add a page, Not a character = `data.notCast`). On an approved episode a person can
  ask for the designer there (`POST doc/:id/cast` {v: go / ""}; `castAskBy`, `castAskAt` are server only): only then does `next_step` hand out the pages job on an approved plan,
  and the pictures stay inside the limit that is already approved. "A and B" in a script or cast name counts as two people.
  Make them now (page `makeCast()`, `castAllAsk()`, `firstNewAsk()`, `redoLookAsk()`; engine.ts `saveNewLook()`): "Have Claude make them all" (and "Make them now" once asked, and the
  link in "Create character" on a name's card) opens a sheet with the names and the model picker, posts `cast` {v: go} and opens a Claude chat that writes the pages
  (`save_character` with `episode_id`) and makes ONE picture each, saved with `save_character` (`character_id`, `new_look`, `prompt`, `model`). For a new character whose look
  nobody approved yet, `saveNewLook()` takes that picture as the cover (`lookPicAt`) when a person asked on the episode (`castAskAt`) or asked for a change (`lookWhy`), and it
  waits for Looks good like one made by a take; no take is written, so a free model does not touch the limit and a paid one is agreed in the chat. Never name the crew's
  `castSheet()` (who plays an agent) for anything else.
  A page in the trash: `state` sends `gone` (trashed character pages by id, name and other names only). A name in an episode that matches one shows "Their page is in the trash"
  with Bring the page back (`goneChar()`; a script line whose `who` points at a trashed page counts by its `by` name), and `next_step` waits for a person instead of making a second page.
  `GET trash` lists everything else before script lines.
  Where a character is used: `usedIn()` on the page lists the episodes a character talks or stands in. The character page shows them ("In episodes"), and moving a
  character to the trash names them first. Out of one episode only: "Remove from this episode" in the menu on a character's card (`outSheet()`: who takes their part, how much
  changes, a note) posts `POST doc/:id/recast` {v: go / "", out, to, toName, how: light / deep, note} (`askRecast()`; `data.recast` is server only, refused once there is a finished
  video). `next_step` then hands out, before anything else and for no credits, the script again, then the storyboard, then the rough cartoon (`recast.step`, moved on by
  `recastStep()` when `save_script` / `save_shots` with `replace` and `save_wireframe` are saved). `save_shots` with `replace` keeps the picture, voices and clip of a shot that
  comes back word for word. The character itself and every other episode are untouched.
  Other names: `data.aka` on a character ("Also called", commas) counts wherever a name is matched (`isChar()` in engine.ts, `isNamed()` on the page): script lines, a shot's `cast`,
  the new-character check. Elements for each person: a Higgsfield element only works in the account that made it, so `data.els` is a map of email to element id and `data.elsNo`
  marks who could not make one (both server only, written by `save_character` with `character_id` and `element`; `elOf()`; the old `element` / `elementBy` still read). In step 5,
  before anything is drawn, `next_step` hands the designer one free job listing everyone in the shots still to make who has a picture and no element in this person's Higgsfield.
  Voices first: `data.voiceFile` on a character is its approved voice sample (an audio file), `voiceSay` the words a voice prompt starts with, `quiet` = never talks (sounds go in at
  the edit). A shot whose line has a speaker with a sample (`speakers()`, names in front of the lines) gets its voices made before its clip: a take keyed `voice:<shot id>`
  (`start_take` with `voice: true`, `VOICE_COST` in the estimates, saved as an audio file and as the shot's `data.voice`), by the voice actor (`ROLES.voice`, saved agent voice-actor,
  no checker because nobody can hear). The clip job then passes that audio and no voice words. The step pills on the episode page are links now, with Characters among them (`sixPills()`).
  Several at once: `next_step` hands out up to `LANES` jobs together ("DO THESE N JOBS AT THE SAME TIME", one agent each; `data.lanes` on an episode, 1 to 6, 1 = one after
  the other): place pictures, and for each shot its start picture and its voices side by side, then its clip. Shots that share a framing wait for the first one's picture.
  `handOut()` writes one diary line per job, and a try starting never closes the others (only a new handout sweeps what was left open).
  Preview pictures (`previewOf()`, `savePreview()`, `markPreview()`; page `previewBox()`): after the wireframe and before the OK, `next_step` hands out one free picture for each
  framing (the connector's `save_preview`; `not_free` sets `previewsNo` to that person and none are made for them, `failed` sets `previewSkip`). The file carries `previewFor`, the
  shots `preview`. A person answers on the episode (`POST doc/:shotId/preview` {v: yes / no / "", why}; `previewOk`, `previewOkAt`, `previewWhy`, `previewAskBy` are server only):
  yes makes it the start picture of every shot with that framing (so that picture is not paid for), no leaves words that the picture maker's job carries. `data.noPreviews` turns them off.
  The offer is also on the storyboard page (`previewCall()`), and the button is one tap (`previewBtn()`). Higgsfield gives its free pictures in the Claude chat app and not to
  a background helper (Claude Code), so the button always opens a Claude chat with `previewAsk()` typed in, never the Start task. On the way it asks where a plan was
  approved (`v: go`), or clears an earlier `previewsNo` (`v: again`), so one failed try from a helper never blocks the chat.
  Redo with changes: "Redo all with changes" on the storyboard and the episode (`redoSheet()`) posts `POST doc/:id/previews` {v: redo, note, keepOk} (`redoPreviews()`): the note is kept as
  `previewNote` (server only) and goes into every preview job and every paid start picture job from then on, the shots lose their `preview` (a note left on one picture moves to
  `previewFix` and rides along), and the old files keep existing with `previewWas` in place of `previewFor`. `only: <shot id>` redoes one framing from its own note ("Redo it now, free").
  On an approved plan none are made by themselves. A person can ask on the episode (`POST doc/:id/previews` {v: go / ""}; `previewsAskBy`, `previewsAskAt` are server only): then
  `next_step` hands out previews for the shots with no picture or clip first, and a shot whose preview nobody answered yet is not handed out for anything paid (`waitsLook()`).
  When that holds up what was approved, the wait names the shots, and the episode page shows just those previews at the top with both answers and "They all
  look right" (`previewNeed()`, cards from `prevCard()`; a test only counts its own shots). A shot with only a preview shows it when opened (`openShot()`).
  Spend (`#spend`, `spendPage()`): adds up `work_takes` as credits and dollars by day, episode, kind and person, plus the helpers' minutes from `work_turns`. Dollars need no typing: a credit costs
  the person's Higgsfield plan price divided by its credits (`PLANS` on the page, list prices; `priceOf()`: a typed price in `credit_usd` wins, then the plan, then Plus as a
  marked guess). The plan and the credits left come from the person's Claude, which passes `higgsfield_plan` / `higgsfield_credits` on `next_step` (`notePlan()`,
  `work_members.hf_plan`, `hf_left`, `hf_at`, migration 0027), or from a tap on the Spend page (`POST me/plan` {plan, yearly}, `hf_yearly`; `POST me/price` {usd} for another price).
  The Workhouse cannot see Claude's tokens and says so.
  The crew page is the floor: a head with who is working now, one station for each helper (several at once show "x3"), what is happening now, fresh work, and the diary. Crew is in the menu.
  The checker's bar (`BAR`): bad only for what a viewer would notice; small background things are notes, passed on through `finish_take` `why` on a good try.
- Start here (`src/start.ts`, migration 0024): a button runs the person's own Claude in the background. Each person saves one task in their Claude account
  with an API trigger and puts its Fire URL and token in People and settings (`startBox()`). `POST start/go` writes the request to `work_jobs`, then calls that URL;
  the task reads it back with the connector's `next_request` and says how it goes with `report` (`jobBar()` shows it). The token is AES-GCM encrypted with a key made
  from `MEDIA_CLIENT_SECRET`, never sent to the page, never in backups, and can only start that one task. Once it is on, "Test it, no credits" runs a job that only reports back. One job per person at a time; no word for 30 minutes means it
  went quiet. Stop also stops the spending on that episode. This is the only allowed way to use a Claude plan from here: never ask for a Claude login or key.
- Places: each `data.place` in the shots (none = "the main place") gets one picture first, inside the same spending limit (a take with `place`).
- `work_rev` goes up on every change; open pages poll `state?rev=` every 12 seconds.
- Light reads (migration 0028; D1's free plan counts every row read): triggers stamp `work_docs.rev` = `work_rev` + 1 on every insert and update, so no
  write can forget it. A page loads everything once, then asks `state?rev=<its rev>&d=1` and gets only docs with a higher `rev` (`delta: true`, `docs`,
  `out` = ids that left: trashed, or a note that is not theirs) and merges them in `sync()`. Episodes touched by a changed shot come whole, so `run.stale`
  is right (`markStale()` on that episode's own docs). More than 400 changed docs or 12 episodes answers `again: true` and the page loads everything;
  it also does so every 30 minutes. After its own click a page asks from one step back, so comments, hearts and takes are fresh. `load()` in engine.ts
  and the connector's episode reads use the index `work_docs_ep (episode_id, deleted)`. `workFeed()` reads only what it prints (it used to read every
  table whole) and, on page polls, writes at most every 10 minutes (`<!-- at T -->` in its first line); the 15 minute run always writes.
  Never add a query on `work_docs` that cannot use `work_docs_live`, `work_docs_ep`, `work_docs_rev` or the id.
- A page left open keeps the old work.js: `siteCheck()` looks at the ETag of `/workhouse/work.js` every 4 minutes and when the page comes to the front,
  and shows one bar, "The Workhouse was updated", with Reload (`.newbar`). It never reloads by itself.
- How a story is written (engine.ts `STORY`, `SCRIPT_CHECK`; connect.ts `save_script`): the script job carries the method (a story card, then the story
  in 8 lines: Once upon a time / Every day / But one day / Because of that x3 / Until finally / And ever since then, every link caused by what the lead
  did, three tries, the lead fixes it, show the right thing longer than the wrong one, say the lesson once). The show's own story guide in Good to know
  wins on beats and rules. The checker gets the script alone and retells it in 8 lines; an "and then" is a fail. `save_script` refuses a script that starts
  or starts over (`replace`) without `spine` (7 to 10 lines with those starters) and `lesson`; they are kept as `data.spine` (older wording kept) and
  `data.lesson`, shown by `storyBox()` on the episode and at the top of `get_episode`, and the storyboard job says every shot serves one of the lines.
  Adding scenes to a script that exists needs neither. The method is craft only: never put a show's stories or characters in it.
- One character's look (engine.ts `charLook()`, `saveNewLook()`, `lockLine()`; page `lookBox()`, `lookSheet()`, `lockTag()`): `POST doc/:id/charlook`
  {v: ask / "" / use / again / keep / lock / unlock, note}. Ask saves the words (`fixAsk`, `fixAskBy`, `fixAskAt`) and the page opens a Claude chat
  (`lookAsk()`; free pictures only work in a chat) that makes ONE picture from the main picture and saves it with `save_character` (`character_id`,
  `new_look`, `prompt`, `model`); refused when nobody asked or the look is locked. It waits as `lookNew` (+ `lookNewPrompt`, `lookNewBy`, `lookNewAt`)
  next to the old one: Use the new one (cover and prompt change together, `lookWas` keeps the old cover id, the old words go to `work_versions`, and
  `els` / `elsNo` / `element` / `elementBy` are cleared so each person's Claude saves the Higgsfield element again from the new picture), Try again
  (new words) or Keep the old one. Lock (`lockBy`, `lockAt`, `lockPic`; needs a main picture and no new look waiting): `save()` refuses a change to
  `prompt` or `cover` (409, `locked: true`), no change can be asked or saved, `get_character` and every picture job say LOCKED LOOK, and the lock tag
  shows on the page, the cast list and the episode. Elements can still be saved for a locked character. All of these fields are server only. Nothing is
  ever deleted: every tried picture stays in the character's Pictures.
  A picture of your own: "Pick another picture" / "Pick the main picture" / "Add a picture" in `lookBox()` and "Change the main picture" in the menu
  (`ownPic()`: upload, draw or pick through `chooseFile()`) post `charlook` {v: own, file}. "Remove this picture" (`removePic()`) posts `charlook`
  {v: nopic} (cover off, same clean-up, refused while locked), moves the file to the trash and, when other pictures are left, opens the chooser. It becomes the cover at once, with the same clean-up as Use the new one, and a loose
  picture joins the character. Four angles (`anglesBox()`, `sheetAsk()`, engine.ts `saveSheet()`): `data.sheet` on a character is the id of one wide
  picture with the front, three-quarter, side and back. A person sets it on the page (a normal save, refused while locked), or a Claude chat makes it
  from the main picture and saves it with `save_character` (`character_id`, `sheet`, `prompt`, `model`). `get_character`, every picture job and the
  Higgsfield element job (main picture first, the four angles second) pass it along. A new main picture clears it, since it shows the old look.
  New character and the model (`newCharSheet()`, `PIC_MODELS`, `modelPick()`, `modelWords()`): every way to start a character (the Cast list, the +
  menu, "Create character" on an episode) opens one sheet: name, who they are, how they look, and where the first picture comes from. "Claude draws it"
  makes the page with an id from the browser, posts `charlook` ask and opens a Claude chat (`firstAsk()`); `saveNewLook()` makes a first picture the
  cover at once when there is none (the words a person typed are kept). "I have my own" opens `ownPic()`. The same picker is in Change the look and in
  the four angles sheet, remembered per job on the device (`wh-model-new` / `-change` / `-angles`). A free model is told `use_unlim true` and that the
  price must be 0 credits; a paid one, or one typed in by name, must say the price and wait for a yes. Prices in `PIC_MODELS` are a snapshot with its
  date on the page: check Higgsfield (`models_explore`, `estimate_image_cost`) before changing the list.
  A voice from the page (engine.ts `charVoice()`, `saveNewVoice()`; page `voiceSheet()`, `voiceLine()`): "Have Claude make a voice" posts
  `POST doc/:id/charvoice` {v: ask, note, line, n (1 to 3)} (`voiceAsk`, `voiceAskLine`, `voiceAskN`, `voiceAskBy`, `voiceAskAt`, server only) and opens
  a Claude chat (`voiceAskWords()`); `get_character` carries the ask and tells Claude to say the price and wait for a yes. Each take is saved with
  `save_character` (`character_id`, `new_voice`, `voice_words`, `prompt`, `model`): an audio file with `voiceTry` on the character, refused when nobody
  asked. Takes made since the ask show in the voice box with players; only a person's "Use this voice" (`v: use`, file) makes one the `voiceFile`
  (`voiceWas` keeps the old id, `voiceSay` comes from the take's `voiceWords`), so Claude never replaces an approved voice. The sample is the shared
  voice: every person's Claude makes that character's lines from the same recording, and nothing is saved as a voice in anyone's Higgsfield.
- This repo is public: never commit scripts, characters, pictures or people's emails here. Content is loaded
  with a starter pack file (`{ app: "workhouse-starter", docs, files, covers }`), safe to load twice.

## Rules

- Fail closed. Never let `DEV_EMAIL` apply when `TEAM_DOMAIN` is set.
- Paths: anything starting with `.`, `@` or `#` is hidden and rejected (`@eaDir` etc).
- The portal's only writes to the Synology are creating folders (MKCOL), adding new
  files up to 100 MB (PUT, never overwriting; `freeName` picks "x (2).ext") and renaming
  files in place (MOVE, same folder, Destination built by the Worker, `Overwrite: F`,
  original extension kept, several at once all or nothing; see Rename), plus admin Delete, which MOVEs a hidden file into `_Deleted files/`. Admin only. A rename moves every D1 row keyed by the old
  path (status, likes, comments, tags, activity, campaign picks) to the new path.
  nginx allows GET, HEAD, PUT, MKCOL and MOVE; DELETE is disabled there.
  Every Synology write goes through `nasWrite()` in worker.ts, which refuses non-admin
  sessions with 403. The router refuses any verb other than GET/HEAD/POST/DELETE (DELETE is
  only used for D1 rows like comments), and /media/* is GET/HEAD only. Clients are view-only on files.
  Admin "Import from links" (`POST /api/c/:slug/import`) streams a file from an allowed host
  (`IMPORT_HOSTS`, default Higgsfield's CDN d8j0ntlcm91z4.cloudfront.net, https only, no
  redirects followed) onto the Synology via `nasWrite` PUT, creating folders, never
  overwriting, optional tags. Same 100 MB cap.
  Larger uploads (chunked, via a helper container) are a planned later step.
- No em-dashes anywhere. Plain language; clients are small business owners.
- Visual tokens match genvyd.com (`src/index.css` there). Accent is #ff2a2a.

## Local dev

`.dev.vars` with DEV_EMAIL, MEDIA_ORIGIN (a local file server that returns nginx-style
JSON listings), MEDIA_CLIENT_ID/SECRET. Then `npm run db:local && npm run dev`.
