# Trestl design system

Trestl is a fast project tool for small technical teams and the coding agents that work
with them. The interface is dense, quiet and keyboard-first. This document describes the
system as implemented in `src/styles/` and the component sheets. When this document and
the code disagree, the code is the reference and this document should be corrected.

## Principles

1. **Content first.** At most 84px of chrome above content: one 44px header and at most
   one 40px toolbar.
2. **One row grammar.** Every list uses the same row: leading glyph, optional mono key,
   title, then right-aligned metadata. Same heights, type, hover and focus.
3. **Ink does the work; rust signals.** Text, icons and primary buttons use ink
   (`--text`). The rust accent is reserved for the Trestl mark, the keyboard-focus ring,
   the current-row beam, unread and needs-attention markers, and links inside prose.
4. **Hairlines, not boxes.** Lists and tables are full-bleed inside the panel and separated
   by 1px hairlines. Cards are only for objects that are picked up or picked: board cards,
   canvas thumbnails, theme tiles, dialogs.
5. **Quiet copy.** No taglines and no permanent help paragraphs; hints go in `title`
   tooltips, placeholders or the shortcuts dialog. Sentence case. No uppercase or
   letter-spaced labels.
6. **Keyboard visible.** Where a shortcut exists it is shown as a `<kbd>` in the tooltip,
   menu row or button.
7. **Motion answers actions.** 120ms colour transitions on hover and press; popovers and
   menus 140ms opacity and 4px translate; sheets 200ms slide. Nothing animates on page
   load. `prefers-reduced-motion` turns animation off.

Conventions that follow from these:

- Dates read "21 Dec" (`en-GB`, day then short month), with the year only when it is not
  the current year. Times of day appear only where the hour matters.
- Metadata sits in separate, aligned columns or spans with spacing, not joined with
  middle dots. Columns that vary per row (dates, follow-ups) get a fixed width so the
  glyphs next to them line up.
- At 760px and below, interactive controls are at least 32px high (`--control-lg`); a
  smaller visual glyph, such as a 20px check circle, gets a larger invisible hit area.

## Tokens

All tokens are custom properties in `src/styles/tokens.css`, on `:root` (light) and
`:root[data-theme='dark']`. Components never hard-code interface colours. The theme library
(`src/lib/themes/themes.css`) remaps the same tokens for non-default palettes.

### Colour

| Token                                  | Light                                        | Dark                                            | Use                                                                     |
| -------------------------------------- | -------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------- |
| `--frame`                              | `#f1f2f4`                                    | `#0e0f11`                                       | Window background behind the sidebar and panel                          |
| `--bg`                                 | `#ffffff`                                    | `#15161a`                                       | Panel, dialogs, popovers, cards                                         |
| `--surface`                            | `#f6f7f8`                                    | `#1a1c20`                                       | Subtle fill: group headers, board lanes, code                           |
| `--surface-hover`                      | `#eeeff2`                                    | `#212329`                                       | Hover fill for rows, ghost buttons, nav items                           |
| `--surface-active`                     | `#e5e7eb`                                    | `#292c33`                                       | Pressed, selected navigation, segmented track                           |
| `--border`                             | `#e6e8eb`                                    | `#23262b`                                       | Hairlines                                                               |
| `--border-strong`                      | `#d5d8dd`                                    | `#31353c`                                       | Control outlines                                                        |
| `--text`                               | `#16181d`                                    | `#e8eaed`                                       | Primary ink                                                             |
| `--text-2`                             | `#454a54`                                    | `#b3b8c1`                                       | Secondary text, icons in controls                                       |
| `--muted`                              | `#6a707c`                                    | `#878d98`                                       | Metadata and labels                                                     |
| `--faint`                              | `#9aa0aa`                                    | `#5a606b`                                       | Placeholders, disabled, decorative icons                                |
| `--accent`                             | `#c2502c`                                    | `#e8805a`                                       | Focus ring, current-row beam, unread dot                                |
| `--accent-text`                        | `#ad4320`                                    | `#f0926e`                                       | Rust as text (links in prose)                                           |
| `--accent-soft`                        | `#fbeee8`                                    | `#33201a`                                       | Bulk-selected rows, attention count background                          |
| `--primary-bg` / `--primary-fg`        | `--text` / `#ffffff`                         | `#c9cdd4` / `#15161a`                           | Primary button; dark is a dimmed off-white, not a white block           |
| `--primary-hover` / `--primary-shadow` | 86% mix to `--bg` / top highlight + 1px drop | `#dadde2` / top highlight, 1px inset ring, drop | Primary hover and finish                                                |
| `--tag-1` … `--tag-8`                  | oklch L≈0.6                                  | oklch L≈0.76                                    | Tag dot colours, picked by `tagColor(name)`; no rust or red hue         |
| `--tag-border`                         | `--text` at 14%                              | `--text` at 14%                                 | Tag and item-chip hairline, visible in both themes                      |
| `--danger` / `--danger-soft`           | `#cc3b35` / `#fdecea`                        | `#f0746c` / `#3a1d1b`                           | Destructive, overdue                                                    |
| `--danger-fg`                          | `#ffffff`                                    | `#15161a`                                       | Text on a solid `--danger` fill (`.button.danger.solid`)                |
| `--success`                            | `#2e8b57`                                    | `#4cc38a`                                       | Done                                                                    |
| `--warning`                            | `#b9771b`                                    | `#e0a44a`                                       | At risk                                                                 |
| `--info`                               | `#3d6fd1`                                    | `#7aa2f7`                                       | Informational                                                           |
| `--status-*`                           | see file                                     | see file                                        | Status glyph colours (backlog, todo, progress, review, done, cancelled) |
| `--scrim`                              | `rgb(16 18 23 / 0.28)`                       | `rgb(0 0 0 / 0.5)`                              | Behind dialogs; no blur                                                 |
| `--focus-ring`                         | accent at 22%                                | accent at 22%                                   | 3px ring around focused inputs                                          |

Legacy names (`--surface-alt`, `--hover`, `--accent-foreground`, `--accent-hover`,
`--brand`, `--shadow`, `--radius`, `--text-body`) remain as aliases. `--brand` is
`#c45532`, the colour of the mark.

### Elevation, radius, sizes and motion

| Token                                                                      | Value                                                                               |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `--shadow-xs`                                                              | `0 1px 2px` at 5% (buttons, cards at rest)                                          |
| `--shadow-pop`                                                             | 1px ring plus two soft drops (menus, popovers, pickers); `--shadow` aliases it      |
| `--shadow-dialog`                                                          | 1px ring plus a large drop (dialogs, command palette, item sheet)                   |
| `--radius-xs` / `--radius` / `--radius-md` / `--radius-lg`                 | 4 / 6 / 8 / 12px                                                                    |
| `--control-sm` / `--control` / `--control-lg`                              | 24 / 28 / 32px                                                                      |
| `--row` / `--row-nav` / `--row-menu`                                       | 36 / 30 / 30px                                                                      |
| `--header-height` / `--toolbar-height` / `--sidebar-width` / `--panel-gap` | 44 / 40 / 244 / 8px                                                                 |
| `--page-pad` / `--page-top` / `--page-bottom`                              | 32 / 32 / 48px (16 / 20 / 40px at 760px and below): document page insets            |
| `--page-max` / `--page-max-mid` / `--page-max-wide`                        | 880 / 1100 / 1280px: content width of a centred column page                         |
| `--row-bleed`                                                              | 12px (16px on phones): how far column rows overhang the column for their hover fill |
| `--row-pad` / `--row-slot` / `--row-glyph` / `--row-text`                  | 16 (8 on phones) / 16 / pad + slot / glyph + 24px: list page edges                  |
| `--ease-out` (alias `--ease`)                                              | `cubic-bezier(0.23, 1, 0.32, 1)`                                                    |
| `--dur-1` / `--dur-2` / `--dur-3` / `--dur-4`                              | 100 / 150 / 200 / 260ms: press and exits, menus, dialogs, sheets                    |

Dark mode replaces the shadow ring with `rgb(255 255 255 / 0.08)` and doubles the drop
alpha. Spacing follows a 4px grid. Avatars and status glyphs are round; nothing else uses
other radii than the four above.

### Type

Family `--font-sans` (`Inter Variable`, system fallbacks) with
`font-feature-settings: 'calt', 'cv05', 'cv08', 'ss03'`. `--font-mono` is used only for
work item keys, code and Git references. Counts, dates and table numbers use
`tabular-nums`. The macOS desktop build keeps its system font override in `src/desktop.css`.

| Token        | Size / line | Weight            | Use                                  |
| ------------ | ----------- | ----------------- | ------------------------------------ |
| `--text-xs`  | 11 / 16px   | 500               | kbd, counts, column headers          |
| `--text-sm`  | 12 / 16px   | 400–500           | Metadata, labels, tags               |
| `--text-ui`  | 13 / 20px   | 400, 500 emphasis | Default UI text, row titles          |
| `--text-md`  | 14 / 22px   | 400               | Reading text: descriptions, comments |
| `--text-lg`  | 15 / 22px   | 600               | Section and dialog titles            |
| `--text-xl`  | 18 / 26px   | 600               | Page titles inside content           |
| `--text-2xl` | 22 / 30px   | 600               | Item title, project name on Overview |

Letter spacing is -0.003em at 13px, -0.01em at 15–18px and -0.018em at 22px. Nothing in
the app chrome is larger than 22px.

## Shell

`body` is `--frame`. The sidebar (244px) sits directly on the frame. The panel is the only
raised surface: `--bg`, 1px `--border`, `--radius-lg`, `--shadow-xs`, an 8px margin, and it
scrolls internally through `.page-scroll` while the 44px header stays fixed.

- **Sidebar**, top to bottom: header row (the Trestl lockup at its compact size, a 30×24 mark
  and 21px wordmark, linking to Home, with search and compose buttons; the row is as tall as
  the panel header so the two share a centre line), then the installation name as a quiet
  12px line; global navigation (Home, Inbox, My work, Notifications, Projects, People);
  the Project block (project picker button, project sections, subprojects, saved views);
  Favorites; and the footer with the account menu and, for administrators, a gear button
  for Administration. Only the project block and favorites scroll. Active navigation is a
  `--surface-active` fill with `--text` at weight 500; no accent colour.
- **Header** (44px): sidebar toggle, breadcrumb (ancestors, project, section), favorite
  and project menu, an optional layout segmented control, then page actions and the
  notification bell at the right.
- **Zen mode** hides the sidebar and gives the panel an 8px margin on all sides.
- **At 760px and below** the panel is full-bleed and the sidebar is a slide-in drawer.
- **macOS desktop** (`[data-desktop='macos']`) keeps traffic lights over the sidebar and
  the header as a drag region.

## Primitives

Defined in `src/styles/primitives.css`; React helpers live in `src/components/ui.tsx`.

| Primitive         | Class or component                                                         | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Button            | `.button` (`.primary`, `.ghost`, `.danger`, `.danger.solid`, `.sm`, `.lg`) | 28px, radius 6, 13px/500; primary is ink with a faint top highlight (`--primary-shadow`); ghost with `aria-pressed="true"` shows the pressed fill. A `<kbd>` inside a button is unboxed: 11px, inherits colour at 55%, slightly tracked                                                                                                                                                                                                                                                                      |
| Icon button       | `.icon-button` (`.sm`, `.bordered`)                                        | 28px square, `--muted` icon                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Text field        | `.input`, `.select`, `.field`                                              | 32px, `--border-strong`; focus border `--accent` plus `--focus-ring`                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Checkbox          | native `input[type=checkbox]`                                              | Drawn with `appearance: none`, 16px, checked uses `--primary-bg`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Segmented control | `.segmented`, `<Segmented>`                                                | `--surface-active` track, `--bg` thumb for the selected button                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Select            | `<Select>` (`select.css`)                                                  | Ghost trigger by default, bordered inside `.field` or with `className="select"`; `className="toolbar"` is the toolbar look (28px like a ghost button, optional leading `icon` and `prefix` such as "Group", the value, an always-visible `--faint` chevron, ghost hover and open fill); `className="pill"` is the 26px composer chip (`pill icon-only` while it holds the default value); `placeholder` shows a quieter label while the value is `''`; top-layer popover                                     |
| Date field        | `<DateField>` (`date-field.css`)                                           | Button plus popover calendar; ISO `yyyy-mm-dd` in and out                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Menu and popover  | `.popover`, `.menu-item`, `.menu-separator`                                | `--radius-md`, `--shadow-pop`, 30px rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Dialog            | `<Modal>`, `.modal-panel`                                                  | `--radius-lg`, `--shadow-dialog`, 48px header, 20px body, enters with 140ms fade and scale                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Tag               | `<Tag name size onRemove>`, `<TagList tags max>`, `<TagDot name>`          | Hairline pill (`--tag-border`, transparent), 20px (`sm`, rows and cards) or 22px (`md`, rail and dialogs), 12px/500 `--text-2`, 7px dot from `tagColor(name)`, padding 6px dot side / 8px. Removable tags fade a 14px remove button in over the right edge on hover or focus. `TagList` shows at most 2 then a dotless "+N" pill (tooltip lists the rest) and collapses tags into it before the row title truncates. Type and Private chips (`.item-chip`) share the hairline and type at 22px with radius 6 |
| kbd               | `kbd`                                                                      | 18px, `--surface`, 11px/500 `--muted` as a chip in menus, tooltips and the palette; unboxed inside `.button` and `.modal-footer-note`                                                                                                                                                                                                                                                                                                                                                                        |
| Editor frame      | `.item-composer` (description, comment)                                    | 1px `--border-strong`, radius 8, focus on the frame; text 14px like the rendered description; action row inside the bottom edge, 8px inset and gap: attach left, Cancel (ghost) and the primary with its unboxed shortcut right, 28px                                                                                                                                                                                                                                                                        |
| Avatar            | `<Avatar>`                                                                 | Round, per-user tint                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Status glyph      | `<StatusIcon>`                                                             | 14px SVG family coloured from `--status-*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Priority glyph    | `<PriorityIcon>`                                                           | Three bars in ink; urgent is a rust square with "!"                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Progress          | `.progress-track`                                                          | 4px, `--text-2` fill, `--success` at 100%                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Toast             | `.toast`                                                                   | `--bg` card with `--shadow-pop`, bottom right; a status icon for success and error                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Empty state       | `.empty-state`, `<EmptyState>`                                             | Left-aligned 13px text and at most one button                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Focus-visible on any other element is a 2px `--accent` outline with a 1px offset.

## Page kinds

There are exactly two kinds of page, and a page is entirely one or the other at every window size,
from 390px to 3440px wide. There are no hybrids: a page never centres its content while a line,
band or toolbar of the same page still runs the full panel width.

- **Work views** (the work list, Inbox, My work, saved views, the board, the Gantt and the
  Canvases grid) are full-bleed: the 40px toolbar sits flush under the header with a full-width
  bottom line, and rows and their hairlines run edge to edge.
- **Every other page is a centred column, and everything that belongs to the page is inside it**
  (Home, Projects, Weekly review, Notifications, People, project Overview, Resources, Roadmap,
  Administration and Account settings, the full-page item). Toolbar, column headers, rows,
  hairlines, hover fills, the focus beam and empty states all live within the column's width;
  nothing of the page touches the panel's edges except the panel header. The shared class is
  `.page-column` (`shell.css`): at most `--page-width` of content (`--page-max`, `--page-max-mid`
  with `.is-mid`, or `--page-max-wide` with `.is-wide`) plus `--page-pad` on each side, centred with
  auto margins, `--page-top` above the first row and `--page-bottom` below the last. A panel
  narrower than that is filled with `--page-pad` insets, so these pages have the same insets as Home
  at every size and never turn full-bleed on small windows.

Inside a column:

- **Toolbar.** A column page's toolbar is the column's first row (`.column-toolbar`), not the
  panel's 40px toolbar: 28px controls level with the column top, then a hairline only as wide as
  the column. Ghost buttons at either end overhang by their padding so their label sits on the
  column edge.
- **Rows** follow Home: the list bleeds `--row-bleed` (12px, 16px on phones) past the column on
  both sides, so a row's rounded hover fill and its 2px focus beam have room, while the first glyph
  or icon tile starts exactly on the column's left edge and the hairlines between rows are inset by
  `--row-bleed`, as wide as the column. A hairline steps aside around a hovered or focused row.

Per page:

- Projects: a `--page-max-wide` column (`.page-column.is-wide`): a quiet toolbar row (the project
  count, "Include archived" on the right when it applies), the column header row, then the rows.
  The right 32px of every row is kept for the edit action, which appears on hover without moving
  the Status, Progress, Target and Owner columns.
- Weekly review: a `--page-max-mid` column (1100px, `.page-column.is-mid`) for long update text:
  the search, health filter and summary row, then project sections separated by column-wide
  hairlines.
- Notifications: a `--page-max` column: the Unread/All switch and "Mark all as read" in one row,
  then the rows (the unread dot hangs in the row bleed so avatars align whether or not a row is
  unread); the empty state sits in the column.
- Overview: main column up to 880px, 48px gap, 300px rail (`.page-column.is-wide`).
- Settings: the 208px section list and the content column (up to 720px) centred together; on
  phones the section tabs are the column's first row, with a column-wide hairline.
- Roadmap: toolbar (actions on the right, hairline as wide as the column), heading, milestones,
  the three priority columns and the deferred strip are one column within `--page-max-wide`.
  Presentation mode keeps the whole window and print is unchanged.
- Full-page item: the 720px reading column and the 300px properties rail as one block; the spare
  width's right half moves the rail in, so the left half still scrolls the conversation. The
  toolbar (Back, type, actions) is the block's first row, from the text's left edge to the rail's
  right edge, and the rail has no full-height divider.
- Home: see the Home rail below.
- People: a `--page-max` column; the year's heatmap cells grow from 10px to 13px with the column
  (container units) so the full year fills it.

Dialogs, the command palette and popovers are centred or anchored on their own; the item sheet is a
right-hand sheet of at most 980px at any window width.

### Home rail

When Home's panel is at least 1240px wide (a container query on `.home-page`), a secondary rail
sits beside the work list: main column up to `--page-max`, a 48px gap and a 340px rail, centred as
one block within `--page-max-wide`. Below that there is no rail and Home is one centred column. The
rail is quieter than the main column: `--text-ui`/600 section titles, `--muted` counts, no cards or
boxes, a hairline between sections, and fixed grid columns so nothing in it moves the main column
as data loads. Top to bottom:

1. **Your activity**: the signed-in person's `ActivityHeatmap` in its compact form (`compact`):
   the most recent 26 weeks of the current year (10px cells, 2px gaps), no year picker, the total
   for those weeks, the same per-day levels, labels and arrow-key navigation as the full view, and
   a "View all" link to the person's page under People.
2. **Coming up**: up to five of the person's open items with a due date, soonest and overdue first
   (`upcomingItems` in `src/lib/model.ts`), in the Overview rail's compact row style
   (`UpcomingItems.tsx`). Clicking a row opens the item.

People is about other people as well as yourself: one centred column with the person picker and
the full-year heatmap. The project Overview keeps its full heatmap in the main column.

## Row grammar

```
| 16 | slot 16 | glyph 16 | 8 | KEY (mono 12, 64px column) | title 13/450, truncates | tags | flex | priority | avatar 20 | date 12 | actions on hover | 16 |
```

- Leading edge: every full-bleed list starts at `--row-pad` (16px, 8px on phones) and
  reserves a 16px disclosure slot (`--row-slot`: the subtask or group chevron, the unread
  dot, or empty), so leading glyphs line up at `--row-glyph` (32px) on every screen and
  the key or title column starts at `--row-text`. Group headers put their chevron in the
  slot; column labels start over their column.
- **Page insets.** Document pages (see Page kinds) keep at least `--page-pad` between their content
  and the panel edge and start their first heading `--page-top` below the header or toolbar. List
  pages (work list, Inbox, Notifications, Gantt, Projects) start their toolbar and rows at
  `--row-pad`; an empty state replacing a list starts 24px below the toolbar.
- **Selecting.** In the work list's select mode the checkbox takes a 24px gutter before the row
  edge and the whole list (column labels, group headers, rows) moves by that gutter, so glyphs
  keep one column.
- Lists inside a document column (Home rows, item subtasks, relationships, resources) bleed their
  hover fill 8–12px past the column with a 6px radius; their glyphs and the hairlines between
  rows stay on the column edges, and hairlines step aside around a hovered row. Hover actions
  float over the trailing metadata instead of reserving width in every row.
- Every 40px toolbar starts at `--row-pad`. A ghost button or borderless search that comes
  first takes a -9px inline margin (1px border plus 8px padding) so its icon or label,
  not its hover box, sits on that edge.

- Height `--row` (36px), full-bleed, a 1px `--border` hairline below each row except the
  last in a group, no vertical rules.
- Hover `--surface`. Keyboard focus or the current row (J/K): `--surface-hover` with a 2px
  `--accent` beam on the left edge. Bulk-selected: `--accent-soft`.
- Group header: 32px, `--surface`, sticky under the toolbar, with disclosure, glyph, name
  13px/500 and count. Column labels appear once, in a 28px header row at the top of the
  list.
- Overdue dates use `--danger`; due today uses `--text` at weight 500.
- Row actions appear on hover or focus only.

The same grammar is used, with adjusted heights, by the command palette (34px rows), the
project picker (30px rows), Home (40px), Projects (44px), settings lists and the Gantt
left pane.

## Patterns

- **Command palette** (`CommandPalette.tsx`): 640px dialog at 14vh. A 48px search row,
  results grouped under quiet 11.5px labels (the open work item's actions, Commands,
  Projects, Work items), rows with an icon or status glyph, mono key, title and trailing
  kbd chips or project key, and a 32px footer with navigation hints. The active row
  follows both keyboard and pointer.
- **Project picker** (`ProjectNavigation.tsx`, `navigation.css`): the palette's language
  at popover size: 344px wide, 36px search row, 30px rows, section labels, footer actions.
- **Settings** (`Settings.tsx`, `settings.css`): a 208px section navigation beside a content
  column of at most 720px, centred together in the panel. Each page has a `--text-xl` title, then sections with a
  `--text-lg` title. Settings are rows with the label and description on the left and the
  control on the right, separated by hairlines. Lists (people, tokens, connections) follow
  the row grammar. Destructive icon actions stay hidden until the row is hovered or
  focused and ask for confirmation inline before acting.
- **Appearance** (`AppearanceSettings.tsx`, `appearance.css`): colour scheme tiles and
  theme tiles with light and dark previews. A selected tile has a 2px `--text` outline.
- **Sign-in, setup, loading and CLI approval** (`Auth.tsx`, `CliLoginApproval.tsx`,
  `auth.css`): a 360px column on `--frame` with the mark and wordmark, a `--text-xl`
  title, 36px fields and a full-width 36px primary button. No card around the form. The column
  is optically centred: the free space splits 38:62 above and below it in any window height
  (on phones it starts near the top).
- **Zero and empty values** recede: a zero count is `--faint` (Home tabs, segmented counts with
  `.count-badge.is-zero`), unset properties show a `--faint` placeholder ("No parent", "No
  milestone"), unset filters read `--muted`, and a milestone with no items shows no "0/0".
- **Shortcuts dialog** (`ShortcutHelp.tsx`, `shortcuts.css`): a search row and a
  two-column list of shortcuts grouped under quiet titles, with kbd chips per key.

## File map

| File                        | Contents                                                                                                                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/styles/tokens.css`     | All tokens, light and dark                                                                                                                                                                                                                                                           |
| `src/styles/base.css`       | Reset, element defaults, focus, selection, scrollbars, reduced motion                                                                                                                                                                                                                |
| `src/styles/primitives.css` | Shared primitives listed above                                                                                                                                                                                                                                                       |
| `src/styles/shell.css`      | Frame, sidebar, panel, header, page kinds (`.page-column`, `.column-toolbar`), zen mode, mobile drawer, presentation and print                                                                                                                                                       |
| `src/lib/themes/themes.css` | Token mapping for the theme library's palettes                                                                                                                                                                                                                                       |
| `src/desktop.css`           | macOS desktop adjustments                                                                                                                                                                                                                                                            |
| `src/components/*.css`      | One sheet per area: `worklist`, `board`, `item`, `gantt`, `home`, `projects`, `project-updates`, `roadmap`, `canvases`, `notifications`, `people`, `settings`, `appearance`, `auth`, `command-palette`, `navigation`, `shortcuts`, `select`, `date-field` and smaller feature sheets |

`src/main.tsx` imports the global sheets in this order: tokens, base, primitives, shell,
themes, desktop. Area sheets are imported by their components and build on the primitives
instead of redefining them.
