# Plan: chart customization

Status: all four phases are built (uncommitted, 2026-12-21).
chart editor (`/view/Visualize/<file>`), after a review of each against the current code.

Code involved:

- `public/js/p3/widget/viz/Recipes.js` — the chart settings ("spec"), their checking, and the
  data each chart draws. Pure functions, tested by `widget/tests/vizRecipes.test.js`.
- `public/js/p3/widget/viz/ChartView.js` — drawing, export, save.
- `public/js/p3/widget/viewer/Visualize.js` — the editor panel.
- `public/js/p3/resources/p3.css` — the chart styles (they must stay above the phone section;
  `phoneLayout.test.js` enforces it).

## What the review found

Five things in the current code shape the plan more than the items themselves do.

1. **The panel is already too long.** Chart type, columns, filters, options, title and colors
   are one scrolling column; Colors needs a scroll to reach. Twelve more controls cannot go in
   as they are. The panel needs collapsible sections first.
2. **Text size is hard-coded.** `ChartView.js` sets `font-size` in 14 places and uses the
   character width constant `CHAR_W` in 12 to work out margins. A text size setting needs these
   gathered into one object first, or margins will be wrong at any size but today's.
3. **Number formatting is one global function.** `fmt()` is called about 30 times with no
   notion of which axis it is formatting. A per-axis format has to be passed down to it.
4. **Chart notes are not in the picture.** "Filters keep 87 of 3,607 rows" and similar notes are
   HTML under the chart, so an exported SVG or PNG loses them.
5. **Sorting happens in `Recipes.js`, not in the drawing code.** That makes sort order cheap
   and testable: it is a new recipe option, and the editor draws recipe options automatically.

Two smaller points:

- Every draw function builds its own scales and calls `.nice()`. An axis range has to be applied
  in six places, and marks outside the range need clipping.
- Copilot's inline charts call the same `render()` at a fixed height in a narrow column. Figure
  size must not apply there.

## Where the settings live

All new settings go in the spec, so they travel in links, saved charts and Copilot's inline
charts. They are checked by `validateSpec` like columns, filters and colors: unknown keys are
dropped, numbers are forced into range, text is length-limited and only ever placed as text.
The spec stays at version 1, because every addition is optional and older links stay valid.

| Block | Holds | Items |
|---|---|---|
| `opts.sort` (per chart type) | `largest`, `smallest`, `file`, `name` | 3 |
| `axes.x`, `axes.y` | `title`, `min`, `max`, `format` | 1, 2, 4 |
| `text` | `subtitle`, `caption`, `size`, `nameLength` | 6, 8, 12 |
| `size` | `width`, `height`, `unit` (`px` or `mm`), `dpi` | 5 |
| `labels` | `values` (on/off), `top` (a count), `names` (a list) | 7 |
| `lines` | up to four `{axis, value, label}` | 9 |
| `marks` | `pointSize`, `opacity`, `lineWidth` | 10 |
| `legend` | `top`, `right`, `bottom`, `none` | 11 |

A number format is `{style, decimals, suffix}`: style is `auto`, `plain` or `scientific`;
decimals is 0 to 6; suffix is up to 8 characters.

## Phases

Each phase ends the same way: tests in `vizRecipes.test.js`, a check in the browser on the
public workshop files, and the full `npm test` run.

### Phase 0: groundwork (small)

- Collapsible sections in the panel: Data, Filter rows, Axes and text, Colors, Figure. The
  open state is kept while the page is open, not in the spec.
- One `theme` object in `ChartView.js` holding font sizes and the character width, with every
  hard-coded size reading from it. No visible change.
- `fmt(value, format)`: the format is optional, so existing calls behave as now.
- Fix the open formatting defect while here: very small numbers show as "10n" and "3.2p".
  Scientific notation instead.

### Phase 1: axes and text (items 1, 2, 3, 4, 8) (medium)

- **Axis titles (1).** `axes.x.title` and `axes.y.title` replace `model.xLabel` and
  `model.yLabel` when set. Empty text hides the title.
- **Axis range (2).** `min` and `max` per axis, each optional. Applied where each draw function
  builds its scale; marks are clipped to the plot area with an SVG clip path. A note says how
  many values fall outside the range, so a range never hides data silently. Not offered on
  category axes or the heatmap.
- **Sort order (3).** A `sort` option on ranked bars, stacked bars, box plots and heatmap rows.
  Ranked bars keep "largest first" as the default; the others keep file order.
- **Number format (4).** One format per numeric axis, also used for bar value labels and the
  hover box.
- **Subtitle and caption (8).** Drawn inside the SVG, under the title and under the plot. A
  tick box, "Include the notes in the picture", puts the chart notes in the caption area.

As built, phase 1 differs from the plan above in three ways: axis settings are dropped when the
chart type changes (the subtitle and caption are kept); an axis title is hidden with a tick box,
so an empty title field means "use the column name"; and "smallest first" on ranked bars keeps
the lowest names when some are left out, while every other order keeps the largest.

### Phase 2: figure output (items 5, 6) (medium)

- **Figure size (5).** Width and height in pixels or millimetres, with presets: "Fit the
  window" (today's behavior, the default), "One column (89 mm)", "Two columns (183 mm)". When a
  size is set the editor shows the chart at that size, so the screen matches the export.
- **PNG resolution.** 96, 150, 300 or 600 dpi, replacing the fixed 2x. SVG needs no setting.
- **Text size (6).** One setting, in points, scaling every text element through the theme
  object from phase 0. Journal presets set it to 7 pt.
- Inline Copilot charts ignore `size` and keep their column width.

### Phase 3: marks and annotations (items 7, 9, 10, 11, 12) (large)

- **Labels on points (7).** Scatter and volcano: label the top N points (volcano: the most
  significant; scatter: the furthest from the middle) and any names typed into a list. Labels
  that would overlap an earlier one are skipped, and a note says how many were. Bars: show or
  hide value labels.
- **Reference lines (9).** Up to four lines at chosen values, each with an optional label. The
  volcano cut-off lines stay as they are.
- **Marks (10).** Point size and opacity for scatter and volcano; line width for line charts.
- **Legend (11).** Top (default), right, bottom or hidden. Hiding it with more than one series
  shows a warning in the panel, because color then has no key.
- **Name length (12).** How many characters of a row or column name are shown before it is
  shortened. This also fixes the heatmap column names that run off the right edge.

As built, phases 2 and 3 differ from the plan in these ways:

- A figure height is met by drawing twice: the first drawing tells how much of the figure is not
  plot, the second fits the plot to what is left. Bars and heatmap rows share the height out.
- Text size scales the margins that depend on it, but not every spacing. It was checked at 5 pt
  and 12 pt on every chart type with nothing cut off, except heatmap column names.
- A heatmap names only every few columns when there is no room for all, and says so in a note.
  Slanted column names also get room on the right, which fixes the names that ran off the edge.
- A PNG has the right number of pixels for its size at the chosen dots per inch, but the file
  does not record that number, so some programs will still report 72 or 96.
- A reference line outside the axis range is not drawn, without a note.

## What stays fixed

Background, gridline styling and font family; tick intervals and tick marks; no second y-axis,
3D or pie charts.

## Risks

- **Text size and margins.** Margins are estimated from character counts, because SVG text
  cannot be measured before it is drawn. At unusual sizes labels may be cut or leave gaps.
  Phase 2 needs a browser check of every chart type at 5 pt and 12 pt.
- **Label overlap.** The skip-on-overlap rule is simple and will leave some hits unlabeled on a
  crowded volcano plot. Proper label placement is a larger piece of work and is not planned.
- **Small figures.** At 89 mm wide a heatmap of 40 columns or a 25-bar chart with long names
  does not fit well. The editor should say so, not shrink text below 5 pt.
- **Link length.** Specs are limited to 32,000 characters in a link. The new blocks are small,
  but a test should build the largest possible spec and round-trip it.
- **Copilot's chart links.** The tool that writes them lives in another repository. It keeps
  working, but will not set any of these until it is taught the new blocks.

## Not in this plan

Click and drag on the chart, the selected-rows table, heatmap clustering and reading `.gz`
files, from the earlier recommendations. Smarter first charts for known BV-BRC outputs.
