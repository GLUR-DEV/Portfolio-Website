# Portfolio-Website

The source for **[glursolutions.com](https://glursolutions.com)**, my portfolio site: a dark, hand-written HTML/CSS/JS front end served by a Cloudflare Worker, with project content edited in a separate ASP.NET admin app and a spam-filtered contact form.

There is no framework and no build step. The `public/` folder is the site, and the Worker in `src/` is the only server code.

## What it does

- **Landing page** with an animated hero and floating code windows, a featured project and project cards with a skill filter, an About section with a short fact list, a contact form and an animated lava-lamp background drawn on `<canvas>`.
- **Motion that respects you.** The hero, project cards, skill pills and contact section each animate in once per page load, and every animation is switched off for visitors who prefer reduced motion. See [Motion and interaction](#motion-and-interaction).
- **One shared project page** (`projects.html?project=<slug>`) that shows whichever project the address names: the finished cover beside the title, a strip of key facts (role, timeframe, tools), a 3D map of the project's code, up to five highlights with before and after pictures, a timeline, a design-process slideshow, a link to the next project and two optional buttons: **Go to live site** and **See version history**.
- **Link previews per project.** The Worker writes each project's title, description and cover into the page's `<head>`, so shared links show that project.
- **3D code map** of the files, classes and links in a project, which visitors can turn, search and look inside. See [Code map](#code-map).
- **Slideshows** that move only when the visitor moves them, with arrows, stage buttons, arrow/Home/End keys, swipe and an enlarged (lightbox) view.
- **Contact form** that validates on the server, filters spam, saves every message to Cloudflare D1 and emails an alert.
- **Content from a database** without a live API: pages read JSON snapshots written by the admin app, so visitors never touch the database.
- **Accessible and responsive**: skip link, labelled landmarks, visible focus, `prefers-reduced-motion` handled in CSS and JS, decorative code windows hidden from assistive technology, and layouts that change at 1440px, 900px, 800px, 600px and 550px. Hover animations only run on devices that can really hover, so a tap on a phone never leaves one stuck on.

## How it fits together

```mermaid
flowchart LR
  V[Visitor] --> W[Cloudflare Worker]
  W -->|static files| P[public/]
  W -->|POST /api/contact| D[(D1 messages)]
  W -->|alert| E[Email]
  W -->|GET /api/technologies and /api/projects| B[(Azure Blob JSON snapshots)]
  W -->|/admin| A[ASP.NET admin app]
  A --> S[(Azure SQL)]
  A -->|publishes on every save| B
```

| Request | Handled by | Goes to |
| --- | --- | --- |
| `/admin`, `/admin/*` (any capitalisation) | `src/adminProxy.js` | The ASP.NET admin app on Azure |
| `POST /api/contact` | `handleContact` in `src/worker.js` | D1 database, then an email alert |
| `GET /api/technologies`, `/api/projects`, `/api/projects/<slug>` | `handleContent` in `src/worker.js` | The saved JSON in Azure Blob storage, cached at the edge |
| `GET /api/codemap/<slug>` | `handleContent` in `src/worker.js` | The project's code map in Azure Blob storage, cached at the edge |
| `GET /api/changelog/<slug>` and `/api/changelog/<slug>/<version>` | `handleChangelog` in `src/worker.js` | The project's changelog container in Azure Blob storage |
| `/projects`, `/projects.html` | `handleProjectPage` in `src/worker.js` | `public/projects.html`, with the project's link preview tags filled in |
| Any other `/api/*` | Worker | `404` |
| Everything else | Static assets | Files in `public/` |

`wrangler.toml` lists `/api/*`, the project page and the admin paths in `run_worker_first`, so only those requests wake the Worker. Everything else is served straight from `public/`.

The admin app lives in its own repository: [GlurSolutions-DB-ASP.NET-Web-App](https://github.com/GLUR-DEV/GlurSolutions-DB-ASP.NET-Web-App). It writes `technologies.json`, `projects.json` and one `project-<slug>.json` per published project to Blob storage on every save.

## Repository layout

```
public/                  The website (the only public folder)
  index.html             Landing page
  projects.html          Shared project page (loading shapes, filled by content.js)
  content.js             Fetches content from /api and builds the cards, pills and project page
  indexscript.js         Header, code windows, scroll-in animations, hero entrance, skill pills, nav highlight, skill filter, contact form, lava lamp
  projectsscript.js      Slideshows, highlight pictures, enlarged-picture view
  codemap.js             Code map: window, details, search, list view, full screen
  codemapscene.js        Code map: the 3D drawing, loaded only when it is needed
  codemap.css            Code map styles
  vendor/                Three.js 0.188.0 (MIT), used by the code map
  indexstyles.css        Design tokens, shared styles and all landing page motion
  projectsstyles.css     Project page styles
src/
  worker.js              /api/contact, content proxy, link previews and request routing
  filters.js             Email validation, DNS check and spam scoring
  email.js               Alert email
  adminProxy.js          Forwards /admin to the ASP.NET app
migrations/              D1 (SQLite) migrations for the messages table
wrangler.toml            Worker, assets, D1, email and variable configuration
```

## Front end

- **Load order.** Both pages load only `content.js` (with a `data-then` list). It fetches the content, rebuilds the pills, cards or project section, and only then loads `indexscript.js` and `projectsscript.js`, so filters, slideshows and animations attach to the real content.
- **Loading and failure.** Grey loading shapes show until the content arrives. If `/api` is slow (8 second timeout), down or not configured, they are replaced by a "could not load" message with a Retry button and the email address. With JavaScript off, a plain message shows instead. A picture whose file is missing shows a placeholder.
- **No injected markup.** Database text is added with `textContent` and `setAttribute`, never as HTML. Image addresses must be `https://` or a plain path on the site, and the two project button addresses must be `https://`.
- **Project addresses.** `projects.html?project=<slug>` shows one project. Old links such as `?project=one` map to `project-one`, and an unknown name shows "Project not found".
- **Version history.** A project whose saved content names a changelog container shows a **See version history** button that opens `changelog.html?project=<slug>`. That page asks the Worker (`/api/changelog/<slug>`) for the project's changelog files, one per version. Adding `&version=1.5.20` opens the page at that version.
- **Highlights and timeline.** A project whose highlights are published in the admin app shows **What changed and why** and **How it got here** in place of the improvements slideshow and the problems and fixes. Other projects keep the older layout. The first highlight is full width, the rest go two to a row in the admin app's order, and an odd one out takes the full row. A picture opens the whole screen, where the arrows swap Before and After. One that cannot load is removed, and the card still works as text. Timeline version numbers open the version history at that version.
- **Phones (600px and narrower)** show less at first: four lines of the description with **Read more**, two highlights with **Show 3 more highlights**, and the three newest timeline entries with **Show full timeline**. Before and After share one place, with buttons to switch between them. The Tools fact is left out because it repeats the technology tags. The CSS does the hiding, so wider screens always show everything (`projectsstyles.css`, section 10; the buttons are built in `content.js`).
- **Problems and fixes** (projects without highlights). Feedback and Improved notes with the same heading (ignoring capitals) are shown side by side as Problem and Fix. A note without a partner gets its own box, so matching the headings in the admin app pairs them up.
- **Next project.** Each project page ends with a card for the next project in the admin app's order, going back to the first after the last.
- **Images.** The header and footer logos (a smaller version on phones), the favicon and project screenshots are served from Azure Blob storage, not from this repository.
- **Project limit.** The first project in the admin app's order is the wide featured card. At most 5 projects show from 900px wide (3 below), even if more match. Each press of the **"See more"** button reveals 2 more. Changing the filter, or crossing 900px, starts again from the first set, and the status line says so (for example "Showing the first 3 of 5 projects").
- **Design.** Bricolage Grotesque for text and JetBrains Mono for labels and code. Tokens (colours, type, radii) are CSS variables at the top of `indexstyles.css`; the design uses one green accent and a sparing terracotta.

## Motion and interaction

All of this lives in `indexscript.js` and `indexstyles.css` (the file headers list each section). Everything is skipped for `prefers-reduced-motion` visitors, who see the final state straight away, and the page works with JavaScript off because things are only hidden before they animate in while JS is running.

- **Scroll-in entrances.** One helper (`inView`) switches an entrance on the first time an element is at least 20% visible. Project cards, skill pills, the contact section and the hero use it, staggered by order, and each plays once per page load.
- **Hero entrance.** The tagline, each line of the headline and summary, the two buttons and the social links rise in one after another in about 1.3s. The script measures where the headline and summary wrap at the current width and splits them into lines, re-splitting on resize or font load without replaying. The text itself is untouched, so screen readers still read it as one sentence.
- **Hero buttons and social links.** "View my work" turns pale and slides in a down arrow. "Get in touch" fills green from the left and an envelope tilts in. The GitHub and LinkedIn chips (hero, contact and footer) fill green on hover. All of them press down slightly on click. Hover versions only run where a pointer can hover (`@media (hover: hover)`); on touch screens a tap shows just the press-down. Keyboard focus triggers the same animations. Under 1440px the "Get in touch" outline is green so it stands out against the lava lamp.
- **Code windows.** Three decorative windows (C#, JavaScript, SQL), each with a title bar, file tab, language badge, line numbers and status bar.
  - **800px and wider:** they float in the right-hand column and out into the free space to its right, as far as the window edge allows without touching the hero text, header or Work heading. They spawn at slightly random spots on every load, can be dragged with mouse, pen or touch (kept inside the area), and are joined by glowing connector lines that sit underneath so they never cross the code. The entrance takes about 1.3s.
  - **Under 800px:** one C# window sits under the hero text with the same look, no dragging or connectors, and its code is typed out.
  - **Never scrolls sideways.** The window measures its own width (a container query on `.code-stack`) and scales its font to fit the longest line. When even the smallest comfortable size would not fit, window 1 swaps to a short 3-line snippet.
  - The windows are `aria-hidden` and dragging is pointer-only, because they hold nothing that is not also in the skill filter.
- **Project cards.** Each card shows its whole 16:10 cover, up to three skill tags (two on phones) and a "+2" style count for the rest. On hover it lifts and gains a soft green edge.
- **Skill pills.** They rise and fade in one after another. Hovering (with a mouse) opens a green dot and grows the pill slightly. A selected pill always shows the dot, and on touch screens the dot shows on selected pills only. Pills are a little smaller under 550px.
  - **"More".** The filter keeps to one row. If the pills don't fit, a "More" pill takes the place of the last one that does, and pressing it shows the rest below (it becomes "Less"). It re-measures on resize, rotation and font load. It is a plain button, not a filter. A selected pill that is hidden behind it still filters the projects.
  - **Filtering.** Selecting pills shows a card when any of the project's technologies matches a selected pill, not only the tags shown on the card. A selected technology that is not one of those takes one of the tag places while it stays selected. **Clear filter** unselects everything. A skill that no published project uses gets no pill.
- **Contact section.** The label, intro, links, form panel and each field play an entrance sequence when the section scrolls into view; at 900px and narrower the links move under the form and animate in last. While someone types, the panel gets a faint green edge, the active label turns green, the message label shows a live "0 / 5000" counter, and the send button lifts and slides in a paper plane, with a disabled state while sending.
- **Lava lamp.** Canvas metaballs. On screens wider than 1440px two canvases fill the empty page margins. At 1440px and narrower, where the margins are too small, one full-page canvas sits behind the content, dimmed and darkened so text and panels keep their contrast.

## Code map

Projects with published highlights show **How it fits together** above the highlights, once a code map has been published for them. Every dot is a source file, grouped by folder and coloured by language; every line is a link between two files.

- **Where it comes from.** The DevAssist extension's **Generate Code Map** command reads a repository's last commit, works out the links and the 3D positions, and publishes `<slug>.json` to the `codemaps` container. The Worker reads it from `CODEMAP_BASE`. `.devassist/codemap.json` holds the links DevAssist can't find by itself, such as pages that call the Worker.
- **Using it.** Drag to turn, right-drag to move, and use Ctrl (or ⌘) + scroll or the buttons to zoom; plain scrolling always moves the page. Clicking a file moves in on it, fans out up to 12 of its classes and functions, and opens its details with a link to that exact commit on GitHub. Search finds files, classes and functions, and the legend shows only the chosen languages.
- **Phones and tablets** have the same live map in the page. A sideways drag turns it, a pinch zooms, a tap opens a file, and an up or down swipe still scrolls the page. The full screen button gives it the whole screen, where a drag turns it in every direction.
- **List view** holds the same files and links as text. It works by keyboard and screen reader, and is used automatically when the browser has no WebGL.
- **Loading.** The map file loads with the page. Three.js (about 200 KB compressed) loads only when the map is near the screen, on phones as well. A grey shape keeps the map's place until its file arrives, so the highlights below do not move. Nothing is drawn while the map is off screen. Reduced motion turns off the entrance, the slow spin, the camera glide and the moving dots.
- **No map, or a failure.** A project without a map shows no section. If loading fails, the section shows a message with a Retry button and the rest of the page is not affected.
- **Updating Three.js.** Download `three.module.min.js` and `three.core.min.js` for one version from `https://cdn.jsdelivr.net/npm/three@<version>/build/`, and save the second as `three.core.js`, the name the first one looks for.

## Contact form

The form posts JSON to `/api/contact`. Without JavaScript it falls back to a `mailto:` link. In the browser, native validation runs first, then the form sends the message along with the hidden honeypot value and the time it took to fill in. A rejected message shows the server's reason in the status line, and any other failure points the visitor to the email address. The Worker runs these checks in order:

1. **Honeypot.** A filled hidden field gets a normal "ok" reply and nothing is saved.
2. **Basics.** Name and message are required (name up to 100 characters, message 10 to 5000).
3. **Email.** Format check, then throwaway-inbox and placeholder domains are rejected, then Cloudflare DNS-over-HTTPS (2 second timeout) confirms the domain exists and can take mail. A failed lookup never blocks a real visitor.
4. **Rate limit and duplicates.** At most 5 messages per hour per hashed IP, and an identical email and message within 24 hours is ignored. Only a salted one-way hash of the IP is stored, never the address itself.
5. **Scoring** (`src/filters.js`) adds points for links, spam and cold-outreach wording, odd text, odd names, missing mail servers and a form filled in too quickly.

| Score | Status | What happens |
| --- | --- | --- |
| 0 to 2 | `ok` | Saved, alert emailed |
| 3 to 5 | `review` | Saved, alert emailed with a `[Check]` subject and the reasons |
| 6 or more | `spam` | Saved quietly, no alert |

Nothing is ever thrown away, so false positives can be reviewed, and spammers get the same friendly reply as everyone else. Alerts are sent with Cloudflare's `send_email` binding, with the visitor set as `Reply-To`.

## Admin area

`/admin` is forwarded by `src/adminProxy.js` to the ASP.NET app. The proxy:

- sends a secret header (`X-Origin-Secret`) that the app requires, so the plain `azurewebsites.net` address shows nothing;
- passes the real visitor IP in `X-Client-Ip` and always overwrites any value the browser sent;
- redirects other capitalisations to lower-case `/admin` and rewrites redirects from the Azure address to the public site;
- sets `Cache-Control: no-store` and removes `Server` and `X-Powered-By`.

Cloudflare Access sits in front of `/admin` as a first sign-in layer, and the app has its own login. Access is configured in Cloudflare, not in this repository.

## Running it locally

You need Node.js and a Cloudflare account. Wrangler is run with `npx`, so there is no `package.json` or install step.

```bash
# Create the local D1 tables
npx wrangler d1 migrations apply glur-db --local

# Start the Worker and static site
npx wrangler dev
```

Content is read from the `SNAPSHOT_BASE` address in `wrangler.toml`, so the local site shows the published projects. To test `/admin`, add `ADMIN_ORIGIN_SECRET` to a `.dev.vars` file (it is git-ignored). If `EMAIL` or the alert addresses are not configured, the alert is skipped and the message is still saved.

## Configuration

Values live in `wrangler.toml`. Secrets are never committed.

| Name | Kind | Purpose |
| --- | --- | --- |
| `ASSETS` | Assets binding | Serves the `public/` folder |
| `DB` | D1 binding (`glur-db`) | Contact messages |
| `EMAIL` | Email binding | Sends alerts to one fixed address |
| `ALERT_TO`, `ALERT_FROM` | Variables | Alert addresses (the sender must be on a Cloudflare-verified domain) |
| `SNAPSHOT_BASE` | Variable | Blob container holding the JSON snapshots (needs public read, or the Worker must send a key) |
| `CODEMAP_BASE` | Variable | Blob container holding the code maps (needs the anonymous access level **Blob**) |
| `SNAPSHOT_SAS` | Secret | SAS token with List permission for the snapshots container, used to build the project list. Set with `npx wrangler secret put SNAPSHOT_SAS` |
| `API_ORIGIN` | Variable | Admin app address, used only to forward `/admin` |
| `ADMIN_ORIGIN_SECRET` | Secret | Must match the admin app's `Admin__OriginSecret`. Set with `npx wrangler secret put ADMIN_ORIGIN_SECRET` |
| `IP_SALT` | Secret (optional) | Salt for the hashed IP used by the rate limit |

## Database migrations

`migrations/` holds the D1 migrations for the `messages` table:

- `0001_create_messages.sql` creates the table.
- `0002_message_filtering.sql` adds `status`, `score`, `reasons`, `ip_hash` and `alerted`, plus an index for the rate limit.

Apply them to the live database with `npx wrangler d1 migrations apply glur-db --remote`.

## Deploying

Deploy the Worker and `public/` together with `npx wrangler deploy`. The Worker `name` in `wrangler.toml` must match the Worker in the Cloudflare dashboard.

After changing anything in `wrangler.toml`, redeploy so the new bindings and variables take effect. Content edits do not need a deploy: they go through the admin app and appear within about two minutes, once the edge and browser caches (60 seconds each) expire.

## Versions

Each release is a commit whose message starts with the version (for example `v1.5.20: ...`), with matching release notes on the GitHub Releases page.

## Content and caching

The Worker serves each snapshot from Cloudflare's edge cache for 60 seconds, then re-reads it from Blob storage (8 second timeout). If storage is unreachable, the last good copy, up to 24 hours old, is served instead. A missing file returns `404`, and a storage failure returns a short reason code (`storage-status-<code>`, `timeout` or `network`), never an internal message.
