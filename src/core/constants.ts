import type {
	Alignment,
	Attribute,
	BorderFrame,
	BorderStyle,
	BrightStylerInterface,
	CaptureLevel,
	Color,
	LogLevel,
	Style,
	StatusLevel,
	Theme,
} from './types.js'

// The SGR (Select Graphic Rendition) code data the ANSI renderer maps style data
// through, plus the reset terminator and the ANSI-strip pattern. UPPER_SNAKE,
// `Object.freeze`d, every member exported. These are the standard SGR
// numbers (ECMA-48) — a fixed external spec, so the literals are the source of truth.
// `default` carries no code (it leaves the target's own ink) and so is absent from the
// color maps — the renderer emits a code only for a present, non-`default` color.

/**
 * Maps each {@link Color} to its SGR foreground parameter — the 8 base colors at 30–37 and their
 * bright variants at 90–97. `default` is intentionally absent (it emits no code).
 */
export const FOREGROUND_CODES: Readonly<Record<Exclude<Color, 'default'>, number>> = Object.freeze({
	black: 30,
	red: 31,
	green: 32,
	yellow: 33,
	blue: 34,
	magenta: 35,
	cyan: 36,
	white: 37,
	brightBlack: 90,
	brightRed: 91,
	brightGreen: 92,
	brightYellow: 93,
	brightBlue: 94,
	brightMagenta: 95,
	brightCyan: 96,
	brightWhite: 97,
})

/**
 * Maps each {@link Color} to its SGR background parameter — the 8 base colors at 40–47 and their
 * bright variants at 100–107. `default` is intentionally absent (it emits no code).
 */
export const BACKGROUND_CODES: Readonly<Record<Exclude<Color, 'default'>, number>> = Object.freeze({
	black: 40,
	red: 41,
	green: 42,
	yellow: 43,
	blue: 44,
	magenta: 45,
	cyan: 46,
	white: 47,
	brightBlack: 100,
	brightRed: 101,
	brightGreen: 102,
	brightYellow: 103,
	brightBlue: 104,
	brightMagenta: 105,
	brightCyan: 106,
	brightWhite: 107,
})

/**
 * Maps each {@link Attribute} to its SGR "on" parameter — `bold` 1, `dim` 2, `italic` 3,
 * `underline` 4, `inverse` 7, `strikethrough` 9. The renderer composes several by
 * joining their codes with `;` in one SGR sequence.
 */
export const ATTRIBUTE_CODES: Readonly<Record<Attribute, number>> = Object.freeze({
	bold: 1,
	dim: 2,
	italic: 3,
	underline: 4,
	inverse: 7,
	strikethrough: 9,
})

/**
 * Holds the empty {@link Style} — no foreground, no background, no attributes — frozen. The
 * neutral starting point a base styler builds from, and what a renderer passes through
 * unchanged (it carries no codes). Deeply frozen, so it is safe to share as the base.
 */
export const EMPTY_STYLE: Style = Object.freeze({ attributes: Object.freeze([]) })

/**
 * Lists the eight base terminal color names, frozen — the top-level color getters on
 * {@link StylerInterface} and the key set on {@link BrightStylerInterface}.
 */
export const BASE_COLORS: ReadonlyArray<keyof BrightStylerInterface> = Object.freeze([
	'black',
	'red',
	'green',
	'yellow',
	'blue',
	'magenta',
	'cyan',
	'white',
])

/**
 * Maps each base color key on {@link BrightStylerInterface} to its bright {@link Color} name,
 * frozen — the lookup table behind {@link StylerInterface.bright}.
 */
export const BRIGHT_COLORS: Readonly<
	Record<keyof BrightStylerInterface, Exclude<Color, 'default'>>
> = Object.freeze({
	black: 'brightBlack',
	red: 'brightRed',
	green: 'brightGreen',
	yellow: 'brightYellow',
	blue: 'brightBlue',
	magenta: 'brightMagenta',
	cyan: 'brightCyan',
	white: 'brightWhite',
})

/**
 * Lists every named {@link Color} except `default`, frozen — the source of truth for the full
 * 16-color axis across both renderers and stylers.
 */
export const COLORS: ReadonlyArray<Exclude<Color, 'default'>> = Object.freeze([
	'black',
	'red',
	'green',
	'yellow',
	'blue',
	'magenta',
	'cyan',
	'white',
	'brightBlack',
	'brightRed',
	'brightGreen',
	'brightYellow',
	'brightBlue',
	'brightMagenta',
	'brightCyan',
	'brightWhite',
])

/**
 * Lists every {@link Attribute}, frozen — the attributes the styler exposes as chainable
 * accessors. The source of truth for the attribute axis.
 */
export const ATTRIBUTES: readonly Attribute[] = Object.freeze([
	'bold',
	'dim',
	'italic',
	'underline',
	'inverse',
	'strikethrough',
])

/** Holds the SGR RESET parameter (0) — terminates a styled run, clearing all colors and attributes. */
export const RESET_CODE = 0

/**
 * Holds the escape control character (`U+001B`) that begins every ANSI escape sequence. Built
 * with `String.fromCharCode` so no raw control character appears in source.
 */
export const ESC = String.fromCharCode(27)

/** Holds the bell control character (`U+0007`) that can terminate an OSC sequence. */
export const BEL = String.fromCharCode(7)

/** Holds the Control Sequence Introducer (`ESC[`) that opens every SGR sequence. */
export const CSI = `${ESC}[`

/** Holds the full SGR reset sequence (`ESC[0m`) appended after a styled run. */
export const RESET = `${CSI}${RESET_CODE}m`

/**
 * Matches any ANSI/VT escape sequence — CSI (SGR color/style plus cursor/erase/scroll,
 * including colon-parameterized SGR), OSC / DCS / PM / APC / SOS string sequences
 * (titles, hyperlinks, device strings), the `nF` charset-select family, and the
 * two-byte `Fp` / `Fe` / `Fs` sequences (for example `ESC 7`, `ESC D`, `ESC c` RIS). Global, so
 * `strip` removes every occurrence.
 *
 * @remarks
 * A global `RegExp` carries a mutable `lastIndex`; a scan must build a fresh `RegExp`
 * from this one's `source` + `flags` rather than reuse this instance's `lastIndex`. This
 * is the canonical definition, not a shared scanner. The alternation is ordered so the
 * CSI / string-family arms (which can start with a byte a later single-byte arm would
 * also match) win first; every arm uses disjoint, non-nested character classes, so the
 * match is linear in input length — no catastrophic backtracking (ReDoS-safe) even on a
 * malformed run of digits inside an unterminated CSI. Built from `String.fromCharCode`
 * so no control-character literal appears in a regex source (the codebase idiom).
 */
export const ANSI_PATTERN = new RegExp(
	`${ESC}(?:` +
		`\\[[0-?]*[ -/]*[@-~]` +
		`|\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)` +
		`|[P^_X][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)` +
		`|[ -/]+[0-~]` +
		`|[0-?]` +
		`|[@-OQ-WYZ\\\\]` +
		`|[\`-~]` +
		`)`,
	'g',
)

/**
 * Matches every C0 control character except `\t` / `\n` / `\r` (which are meaningful
 * whitespace), plus DEL (`0x7F`) — the non-printing bytes {@link
 * import('./helpers.js').stripControls} removes. Global, ASCII-only source (no raw
 * control-character literal), so a scan builds a fresh `RegExp` the same way as
 * {@link ANSI_PATTERN} to avoid a mutated `lastIndex`.
 *
 * @remarks
 * Deliberately separate from {@link ANSI_PATTERN}: `strip()` must stay pure ANSI-escape
 * removal (width / alignment computations depend on it leaving raw C0 bytes alone), while
 * C0-stripping is an additional, orthogonal pass a non-TTY output sink applies on top.
 */
export const CONTROL_PATTERN = new RegExp(
	`[${String.fromCharCode(0)}-${String.fromCharCode(8)}${String.fromCharCode(11)}${String.fromCharCode(12)}${String.fromCharCode(14)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
	'g',
)

// Structured-logging constants — the severity order the level gate compares through, the
// default colors a level renders in (styling is orthogonal to level — a level → color map,
// not a level), and the default bounded-retention cap. UPPER_SNAKE, `Object.freeze`d, every
// member exported.

/**
 * Maps each {@link LogLevel} to its numeric severity — the ascending order the level gate compares
 * through (`debug` 0 < `info` 1 < `warn` 2 < `error` 3). A record is kept when its level's
 * severity is at or above the logger's threshold. The source of truth for level ordering.
 */
export const LEVEL_SEVERITY: Readonly<Record<LogLevel, number>> = Object.freeze({
	debug: 0,
	info: 1,
	warn: 2,
	error: 3,
})

/**
 * Maps each {@link LogLevel} to its default label {@link Color} — the level's visual treatment, which
 * is a styling choice orthogonal to the level itself (never a separate pseudo-level). The
 * logger colors the level label through its styler with these; swapping a color never
 * changes leveling. `debug` is cyan, `info` blue, `warn` yellow, `error` red.
 *
 * @remarks
 * Excludes `default` so each value indexes a real styler accessor (the styler exposes a
 * getter per non-`default` {@link Color}) — a level always renders in a concrete color.
 */
export const LEVEL_COLORS: Readonly<Record<LogLevel, Exclude<Color, 'default'>>> = Object.freeze({
	debug: 'cyan',
	info: 'blue',
	warn: 'yellow',
	error: 'red',
})

/**
 * Sets the default bounded-retention cap for a {@link import('./types.js').LoggerInterface} —
 * `1000`, so at most that many recent records are kept and retention is always bounded.
 *
 * @remarks
 * The oldest record is dropped after the cap is reached; a consumer overrides the cap through
 * `options.limit`.
 */
export const DEFAULT_LOG_LIMIT = 1000

/** Sets the default {@link LogLevel} threshold a logger gates at when none is supplied — `info`. */
export const DEFAULT_LOG_LEVEL: LogLevel = 'info'

/**
 * Lists every {@link LogLevel}, in ascending severity order — the levels a logger exposes as
 * methods and the manager fans out to. The source of truth for the level axis (drives
 * exhaustive tests); aligned with {@link LEVEL_SEVERITY}.
 */
export const LOG_LEVELS: readonly LogLevel[] = Object.freeze(['debug', 'info', 'warn', 'error'])

// Narrative-rendering constants — the box-drawing junction sets the renderers frame with, the
// status icons + colors a `Reporter.status` outcome shows, the tree connectors, and the default
// widths / paddings / glyphs. UPPER_SNAKE, deeply `Object.freeze`d data, every member exported.
// The box-drawing glyphs are the standard Unicode set (U+2500 block) — a fixed
// external spec, so the literals are the source of truth.

/**
 * Holds the complete {@link BorderFrame} junction set for each {@link BorderStyle} — the standard
 * Unicode box-drawing glyphs at each line weight, deeply frozen.
 *
 * @remarks
 * The renderers ({@link import('./helpers.js').renderBox} /
 * {@link import('./helpers.js').renderTable}) look the style up here, so no glyph literal lives in
 * a renderer.
 *
 * `round` shares `single`'s edges and tees — only its corners differ (the rounded `╭╮╰╯`).
 */
export const BORDER_FRAMES: Readonly<Record<BorderStyle, BorderFrame>> = Object.freeze({
	single: Object.freeze({
		horizontal: '─',
		vertical: '│',
		top: Object.freeze({ left: '┌', right: '┐', tee: '┬' }),
		bottom: Object.freeze({ left: '└', right: '┘', tee: '┴' }),
		middle: Object.freeze({ left: '├', right: '┤', cross: '┼' }),
	}),
	double: Object.freeze({
		horizontal: '═',
		vertical: '║',
		top: Object.freeze({ left: '╔', right: '╗', tee: '╦' }),
		bottom: Object.freeze({ left: '╚', right: '╝', tee: '╩' }),
		middle: Object.freeze({ left: '╠', right: '╣', cross: '╬' }),
	}),
	round: Object.freeze({
		horizontal: '─',
		vertical: '│',
		top: Object.freeze({ left: '╭', right: '╮', tee: '┬' }),
		bottom: Object.freeze({ left: '╰', right: '╯', tee: '┴' }),
		middle: Object.freeze({ left: '├', right: '┤', cross: '┼' }),
	}),
	heavy: Object.freeze({
		horizontal: '━',
		vertical: '┃',
		top: Object.freeze({ left: '┏', right: '┓', tee: '┳' }),
		bottom: Object.freeze({ left: '┗', right: '┛', tee: '┻' }),
		middle: Object.freeze({ left: '┣', right: '┫', cross: '╋' }),
	}),
})

/**
 * Maps each {@link StatusLevel} to its icon glyph — the leading mark a {@link
 * import('./types.js').ReporterInterface.status} outcome line shows: `success` ✔, `error` ✖,
 * `warn` ⚠, `info` ℹ. The narrative-outcome counterpart to a log level's label; frozen.
 */
export const STATUS_ICONS: Readonly<Record<StatusLevel, string>> = Object.freeze({
	success: '✔',
	error: '✖',
	warn: '⚠',
	info: 'ℹ',
})

/**
 * Maps each {@link StatusLevel} to its {@link Color} — the icon + message color a `status` line renders
 * in (`success` green, `error` red, `warn` yellow, `info` blue). The visual treatment of a
 * narrative outcome, colored through the reporter's styler; orthogonal to leveling, like
 * {@link LEVEL_COLORS}. Excludes `default` so each value indexes a real styler accessor.
 */
export const STATUS_COLORS: Readonly<Record<StatusLevel, Exclude<Color, 'default'>>> =
	Object.freeze({
		success: 'green',
		error: 'red',
		warn: 'yellow',
		info: 'blue',
	})

/**
 * Lists every {@link StatusLevel}, frozen — the outcomes a `status` line supports (drives exhaustive
 * tests). The source of truth for the status axis; aligned with {@link STATUS_ICONS} /
 * {@link STATUS_COLORS}.
 */
export const STATUS_LEVELS: readonly StatusLevel[] = Object.freeze([
	'success',
	'error',
	'warn',
	'info',
])

/**
 * Sets the default visible column width for the width-aware renderers — the separator rule and a
 * {@link import('./helpers.js').renderBox} with no explicit `width`, and the reporter's
 * `section` rule. A sane terminal default (80 columns); a caller overrides it per-call or through
 * {@link import('./types.js').ReporterOptions.width}.
 */
export const DEFAULT_WIDTH = 80

/** Sets the default horizontal padding inside a box's edges ({@link import('./helpers.js').renderBox}) — one cell. */
export const DEFAULT_PADDING = 1

/** Sets the default {@link BorderStyle} the box / table renderers frame with when none is given — `single`. */
export const DEFAULT_BORDER: BorderStyle = 'single'

/** Sets the default cell {@link Alignment} a {@link import('./types.js').TableColumn} uses when none is given — `left`. */
export const DEFAULT_ALIGN: Alignment = 'left'

/** Holds the default fill character {@link import('./helpers.js').renderSeparator} draws its rule with — `─`. */
export const SEPARATOR_FILL = '─'

/**
 * Holds the single padding cell on each side of a separator's embedded title (` title `) — keeps the
 * title from butting against the rule. One space.
 */
export const SEPARATOR_TITLE_GAP = ' '

/**
 * Sets the millisecond threshold at or above which {@link import('./helpers.js').formatDuration}
 * (and so `Reporter.timing`) switches from a `…ms` rendering to a `…s` (seconds, 2 d.p.) rendering
 * — `1000`, exactly one second.
 */
export const SECOND_MS = 1000

// Console-interception constants — the default set of `console.*` methods a Capture patches, the
// default bounded-buffer cap, and the CaptureLevel → LogLevel projection the optional sink forward
// routes through. UPPER_SNAKE, `Object.freeze`d, every member exported. The five level
// names are the universal `console.*` method names — a fixed external surface, so the literals are
// the source of truth.

/**
 * Lists every {@link CaptureLevel}, frozen — the `console.*` methods a {@link
 * import('./types.js').CaptureInterface} intercepts by default (and the source of truth for the
 * capture-level axis; drives exhaustive tests). The universal console methods: `log`, `info`,
 * `warn`, `error`, `debug`.
 */
export const CAPTURE_LEVELS: readonly CaptureLevel[] = Object.freeze([
	'log',
	'info',
	'warn',
	'error',
	'debug',
])

/**
 * Sets the default bounded-buffer cap for a {@link import('./types.js').CaptureInterface} — `1000`,
 * so at most that many recent {@link CapturedMessage}s are retained per buffer (the total buffer
 * and each by-level bucket; oldest dropped first) and retention is always bounded.
 *
 * @remarks
 * A long-running capture can never grow without bound (the same retention precedent as
 * {@link DEFAULT_LOG_LIMIT}); a consumer overrides the cap through `options.limit`.
 */
export const DEFAULT_CAPTURE_LIMIT = 1000

/**
 * Maps each {@link CaptureLevel} to its {@link LogLevel} for the optional sink forward — the projection the
 * Capture routes through when writing an intercepted call to a {@link
 * import('./types.js').SinkInterface}. `sink.write(text, CAPTURE_LEVEL_MAP[level])` is the call
 * this map backs. `warn` /
 * `error` / `debug` / `info` map to their matching {@link LogLevel}; `log` maps to `info` (a plain
 * console log is informational — the default stream), so a stream-aware sink routes `warn` / `error`
 * captures to the right stream. The source of truth for the capture-to-log projection.
 */
export const CAPTURE_LEVEL_MAP: Readonly<Record<CaptureLevel, LogLevel>> = Object.freeze({
	log: 'info',
	info: 'info',
	warn: 'warn',
	error: 'error',
	debug: 'debug',
})

// Live-animation constants — the spinner's glyph frame set + default timer period, and the
// determinate bar's fill / empty glyphs + default track width. UPPER_SNAKE, `Object.freeze`d, every
// member exported. The braille spinner frames + the block bar glyphs are the standard
// Unicode sets (the braille-patterns block U+2800 / the block-elements `█` U+2588 / `░` U+2591) — a
// fixed external glyph spec, so the literals are the source of truth. There is one frame set and
// one bar glyph pair; a caller overrides either through options rather than declaring a second.

/**
 * Holds the default spinner frame cycle a {@link import('./types.js').SpinnerInterface} advances
 * through — the braille-pattern glyphs (`⠋⠙⠹…`, the U+2800 block) that read as a smoothly rotating
 * dot.
 *
 * @remarks
 * The cycle is the universal terminal-spinner convention. Frozen; a consumer swaps the whole
 * cycle through `options.frames`.
 *
 * Braille glyphs are single visible cells, so every frame occupies one column — the spinner glyph
 * never shifts the message beside it as it advances. The source of truth for the default frame axis.
 */
export const SPINNER_FRAMES: readonly string[] = Object.freeze([
	'⠋',
	'⠙',
	'⠹',
	'⠸',
	'⠼',
	'⠴',
	'⠦',
	'⠧',
	'⠇',
	'⠏',
])

/**
 * Sets the default timer period between a {@link import('./types.js').SpinnerInterface}'s frames —
 * the `setInterval` interval `start()` arms, `80` ms (≈12.5 frames/second).
 *
 * @remarks
 * That is the conventional spinner cadence: fast enough to read as motion, slow enough not to
 * thrash a terminal. A consumer overrides it through `options.interval`.
 */
export const DEFAULT_SPINNER_INTERVAL = 80

/**
 * Holds the default filled-cell glyph {@link import('./helpers.js').renderBar} draws the completed
 * run of a progress bar with — the full block `█` (U+2588). A single visible cell; a consumer
 * overrides it through {@link import('./types.js').BarOptions.fill}.
 */
export const BAR_FILL = '█'

/**
 * Holds the default empty-cell glyph {@link import('./helpers.js').renderBar} draws the remaining
 * run of a progress bar with — the light-shade block `░` (U+2591). A single visible cell; a
 * consumer overrides it through {@link import('./types.js').BarOptions.empty}.
 */
export const BAR_EMPTY = '░'

/**
 * Sets the default visible cell count of a progress-bar track — the glyph run
 * {@link import('./helpers.js').renderBar} fills, and the width a
 * {@link import('./types.js').ProgressInterface} sizes its bar to. `30` cells.
 *
 * @remarks
 * Thirty cells is a compact, terminal-friendly default; a consumer overrides it through
 * `options.width`. It is distinct from {@link DEFAULT_WIDTH} (the renderers' 80-column line
 * width) — a bar track is one inline element, not a full-width rule.
 */
export const DEFAULT_BAR_WIDTH = 30

// The default theme — the semantic style vocabulary every entity speaks unless a consumer
// supplies its own. Assembled from the preceding constants (`LEVEL_COLORS` / `STATUS_ICONS` /
// `STATUS_COLORS`), never restating them: a level's color, a status's icon + color each keep
// one source, and the theme is the shape that binds them to a role. UPPER_SNAKE, deeply
// `Object.freeze`d data.

/**
 * Holds the default {@link Theme} — every role bound to its default {@link Style}, assembled from
 * {@link LEVEL_COLORS}, {@link STATUS_ICONS}, and {@link STATUS_COLORS} and deeply frozen.
 *
 * @remarks
 * It is the base {@link import('./factories.js').createTheme} merges over, and the theme every
 * entity uses when none is supplied.
 *
 * @remarks
 * - `levels` — each {@link LogLevel} label in its {@link LEVEL_COLORS} color, no attributes.
 * - `statuses` — each {@link StatusLevel}'s {@link STATUS_ICONS} glyph in its
 *   {@link STATUS_COLORS} color.
 * - `accent` — `cyan`: the spinner glyph, the progress fill, a step prefix.
 * - `chrome` — `dim`: separators, box / table / tree frames, and a log line's timestamp /
 *   name / context surround. A color-free attribute, so chrome recedes on any background.
 */
export const DEFAULT_THEME: Theme = Object.freeze({
	levels: Object.freeze({
		debug: Object.freeze({ foreground: LEVEL_COLORS.debug, attributes: EMPTY_STYLE.attributes }),
		info: Object.freeze({ foreground: LEVEL_COLORS.info, attributes: EMPTY_STYLE.attributes }),
		warn: Object.freeze({ foreground: LEVEL_COLORS.warn, attributes: EMPTY_STYLE.attributes }),
		error: Object.freeze({ foreground: LEVEL_COLORS.error, attributes: EMPTY_STYLE.attributes }),
	}),
	statuses: Object.freeze({
		success: Object.freeze({
			icon: STATUS_ICONS.success,
			style: Object.freeze({
				foreground: STATUS_COLORS.success,
				attributes: EMPTY_STYLE.attributes,
			}),
		}),
		error: Object.freeze({
			icon: STATUS_ICONS.error,
			style: Object.freeze({ foreground: STATUS_COLORS.error, attributes: EMPTY_STYLE.attributes }),
		}),
		warn: Object.freeze({
			icon: STATUS_ICONS.warn,
			style: Object.freeze({ foreground: STATUS_COLORS.warn, attributes: EMPTY_STYLE.attributes }),
		}),
		info: Object.freeze({
			icon: STATUS_ICONS.info,
			style: Object.freeze({ foreground: STATUS_COLORS.info, attributes: EMPTY_STYLE.attributes }),
		}),
	}),
	accent: Object.freeze({ foreground: 'cyan', attributes: EMPTY_STYLE.attributes }),
	chrome: Object.freeze({ attributes: Object.freeze<readonly Attribute[]>(['dim']) }),
})
