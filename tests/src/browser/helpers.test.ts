import { expectAligned } from '../../setupBrowser.js'
import {
	ansiToConsole,
	ATTRIBUTE_CSS,
	COLOR_HEX,
	escapePercent,
	scanParameters,
} from '@src/browser'
import {
	ATTRIBUTE_CODES,
	ATTRIBUTES,
	BACKGROUND_CODES,
	COLORS,
	CSI,
	ESC,
	FOREGROUND_CODES,
	RESET,
	createStyler,
} from '@src/core'
import { describe, expect, it } from 'vitest'

// The pure browser-console translation (`src/browser/console/helpers.ts`), exercised in real
// headless Chromium. `ansiToConsole` parses the SGR runs a real `@src/core` styler emits and
// re-emits them as a `%c` format string + parallel CSS array; its scan glue (apply / serialize /
// flush) lives as local closures inside it, so the runs through `ansiToConsole` ARE its coverage.
// The standalone `escapePercent` / `scanParameters` utilities are exercised directly. We drive the
// translation with GENUINE ANSI from `createStyler()` (not hand-built escapes), so the test verifies
// the real terminal→browser contract. No console spying here — these are pure functions; the sink's
// console routing is covered in factories.test.ts.

// The load-bearing invariant of the whole translation (the C-f spread `console.log(format,
// ...styles)`): the REAL `%c` count in `format` equals `styles.length`. A literal `%` is doubled
// to `%%`, so a real directive is a `%c` whose `%` is NOT part of an even run of preceding `%`s —
// counting `%c` after collapsing `%%` to nothing isolates the inserted directives from escaped
// literals. Asserting this for every adversarial input is the spine of the suite, so it is one
// inline helper every edge case routes through.

describe('ansiToConsole', () => {
	it('yields { format: text, styles: [] } for a plain (no-ANSI) string', () => {
		expect(ansiToConsole('plain text')).toEqual({ format: 'plain text', styles: [] })
	})

	it('yields { format: "", styles: [] } for the empty string', () => {
		expect(ansiToConsole('')).toEqual({ format: '', styles: [] })
	})

	it('escapes literal % to %% so it is not read as a console directive', () => {
		expect(ansiToConsole('50% done')).toEqual({ format: '50%% done', styles: [] })
		expect(ansiToConsole('%s and %d')).toEqual({ format: '%%s and %%d', styles: [] })
	})

	it('translates a single styled run from a real styler into one %c segment + its CSS', () => {
		const styler = createStyler()
		const { format, styles } = ansiToConsole(styler.red('alert'))
		expect(format).toBe('%calert')
		expect(styles).toEqual([`color:${COLOR_HEX.red}`])
	})

	it('composes attributes + foreground in stable order (attributes, then color)', () => {
		const styler = createStyler()
		const { format, styles } = ansiToConsole(styler.red.bold('x'))
		expect(format).toBe('%cx')
		expect(styles).toEqual([`font-weight:bold;color:${COLOR_HEX.red}`])
	})

	it('maps a background color to a background:<hex> declaration', () => {
		// SGR background blue = 44; the styler has no bg accessor, so build the run from codes.
		const { format, styles } = ansiToConsole('\x1b[44mbg\x1b[0m')
		expect(format).toBe('%cbg')
		expect(styles).toEqual([`background:${COLOR_HEX.blue}`])
	})

	it('resets the accumulated style on \\x1b[0m so a following run is unstyled', () => {
		const { format, styles } = ansiToConsole('\x1b[31mred\x1b[0mplain')
		// 'red' styled, then 'plain' after the reset gets a %c with empty CSS.
		expect(format).toBe('%cred%cplain')
		expect(styles).toEqual([`color:${COLOR_HEX.red}`, ''])
	})

	it('keeps format %c count exactly equal to styles.length', () => {
		const styler = createStyler()
		const text = `lead ${styler.green('a')} mid ${styler.blue.underline('b')} tail`
		const { format, styles } = ansiToConsole(text)
		const directives = format.split('%c').length - 1
		expect(directives).toBe(styles.length)
	})

	it('escapes % inside a styled run too', () => {
		const styler = createStyler()
		const { format, styles } = ansiToConsole(styler.red('99%'))
		expect(format).toBe('%c99%%')
		expect(styles).toEqual([`color:${COLOR_HEX.red}`])
	})

	it('replaces the earlier color of the same channel within a run', () => {
		// red (31) then blue (34) before any text → blue wins; one run.
		const { format, styles } = ansiToConsole('\x1b[31m\x1b[34mtext\x1b[0m')
		expect(format).toBe('%ctext')
		expect(styles).toEqual([`color:${COLOR_HEX.blue}`])
	})

	it('is total — never throws on adversarial / unterminated escapes', () => {
		expect(() => ansiToConsole('\x1b[')).not.toThrow()
		expect(() => ansiToConsole('\x1b[999m?')).not.toThrow()
		expect(() => ansiToConsole('\x1b')).not.toThrow()
		// A lone ESC with no SGR is treated as literal text (no SGR match).
		expect(ansiToConsole('a\x1bb')).toEqual({ format: 'a\x1bb', styles: [] })
	})

	it('ignores an unrecognized SGR code (for example, a 256-color extension) without styling', () => {
		// 38;5;200 is an extended-color sequence this layer does not map → no declarations.
		const { format, styles } = ansiToConsole('\x1b[38;5;200mext\x1b[0m')
		expect(format).toBe('%cext')
		expect(styles).toEqual([''])
	})

	it('round-trips a multi-run real-styler string deterministically', () => {
		const styler = createStyler()
		const text = styler.yellow('warn') + ' ' + styler.cyan.bold('info')
		const first = ansiToConsole(text)
		const second = ansiToConsole(text)
		expect(first).toEqual(second)
		// Three runs: the yellow 'warn', the unstyled ' ' between the resets (empty CSS), and the
		// bold-cyan 'info' — the space is its own %c segment because it sits after the first reset.
		expect(first.styles).toEqual([
			`color:${COLOR_HEX.yellow}`,
			'',
			`font-weight:bold;color:${COLOR_HEX.cyan}`,
		])
	})
})

// The %c-count === styles.length invariant under ADVERSARIAL input — the spine of the whole
// translation. Every case drives `ansiToConsole` with a hostile string and asserts, through
// `expectAligned`, that the real `%c` count matches `styles.length` AND that the call never threw
// (totality). These are the cases that would break the `console.log(format, ...styles)` spread if
// the empty-run-drop / escape / unknown-code handling regressed.
describe('ansiToConsole — adversarial %c/styles alignment', () => {
	it('drops empty runs between consecutive SGRs (no text between → no %c)', () => {
		// Three style changes with NO visible text until 'hi' — only ONE %c is emitted.
		const {
			output: { format, styles },
			directives,
		} = expectAligned(`${CSI}31m${CSI}1m${CSI}4mhi${RESET}`)
		expect(directives).toBe(styles.length)
		expect(format).toBe('%chi')
		// red fg + bold + underline accumulated onto the single visible run; attributes serialize in
		// INSERTION order (bold added before underline), then the foreground.
		expect(styles).toEqual([`font-weight:bold;text-decoration:underline;color:${COLOR_HEX.red}`])
	})

	it('emits no extra %c for a trailing SGR with no text after it', () => {
		// 'done' then a dangling reset (nothing follows) — the trailing run is empty, so dropped.
		const {
			output: { format, styles },
			directives,
		} = expectAligned(`${CSI}32mdone${RESET}`)
		expect(directives).toBe(styles.length)
		expect(format).toBe('%cdone')
		expect(styles).toEqual([`color:${COLOR_HEX.green}`])
	})

	it('never emits a phantom empty %c for a leading SGR before any text', () => {
		const {
			output: { format, styles },
			directives,
		} = expectAligned(`${CSI}33mtail`)
		expect(directives).toBe(styles.length)
		expect(format).toBe('%ctail')
		expect(styles).toEqual([`color:${COLOR_HEX.yellow}`])
	})

	it('yields zero %c and no styles for a string containing only SGR sequences', () => {
		const { output: result, directives } = expectAligned(`${CSI}31m${CSI}1m${RESET}${CSI}4m`)
		expect(directives).toBe(result.styles.length)
		expect(result.format).toBe('')
		expect(result.styles).toEqual([])
	})

	it('ignores an unknown SGR code while keeping the run aligned (empty CSS run)', () => {
		// 99 maps to no color/attribute → ignored; the run still emits a %c with empty CSS.
		const {
			output: { format, styles },
			directives,
		} = expectAligned(`${CSI}99mhuh${RESET}`)
		expect(directives).toBe(styles.length)
		expect(format).toBe('%chuh')
		expect(styles).toEqual([''])
	})

	it('leaves an unterminated escape (ESC[ with no final) as literal text, no %c', () => {
		const { output: result, directives } = expectAligned(`${ESC}[`)
		expect(directives).toBe(result.styles.length)
		expect(result.format).toBe(`${ESC}[`)
		expect(result.styles).toEqual([])
	})

	it('treats a non-SGR CSI final (ESC[99Z, cursor-style) as literal text', () => {
		// SGR_PATTERN requires an `m` terminator; `Z` is not in [0-9;], so no match at all.
		const { output: result, directives } = expectAligned(`a${ESC}[99Zb`)
		expect(directives).toBe(result.styles.length)
		expect(result.format).toBe(`a${ESC}[99Zb`)
		expect(result.styles).toEqual([])
	})

	it('treats a bare ESC with no bracket as literal text', () => {
		const { output: result, directives } = expectAligned(`x${ESC}y`)
		expect(directives).toBe(result.styles.length)
		expect(result.format).toBe(`x${ESC}y`)
		expect(result.styles).toEqual([])
	})

	it('doubles every literal % in a %-laden styled run — only the inserted %c is real', () => {
		// Every literal % must double; the count helper proves exactly one real directive.
		const {
			output: { format, styles },
			directives,
		} = expectAligned(`${CSI}31m%d %s 50% %%${RESET}`)
		expect(directives).toBe(styles.length)
		expect(format).toBe('%c%%d %%s 50%% %%%%')
		expect(styles).toEqual([`color:${COLOR_HEX.red}`])
	})

	it('keeps whitespace verbatim in one %c for a newline/tab-laden styled run', () => {
		const {
			output: { format, styles },
			directives,
		} = expectAligned(`${CSI}34mline1\n\tline2\r\n${RESET}`)
		expect(directives).toBe(styles.length)
		expect(format).toBe('%cline1\n\tline2\r\n')
		expect(styles).toEqual([`color:${COLOR_HEX.blue}`])
	})

	it('preserves emoji / CJK / surrogate-pair text in a styled run exactly', () => {
		const text = '🎉日本語𝕏'
		const {
			output: { format, styles },
			directives,
		} = expectAligned(`${CSI}35m${text}${RESET}`)
		expect(directives).toBe(styles.length)
		expect(format).toBe(`%c${text}`)
		expect(styles).toEqual([`color:${COLOR_HEX.magenta}`])
	})

	it('keeps every %c aligned with its CSS for a deeply-styled string (many runs)', () => {
		const styler = createStyler()
		const parts = Array.from({ length: 50 }, (_, index) => {
			const color = COLORS[index % COLORS.length]
			if (color === undefined) throw new Error('Expected the color palette to be non-empty')
			return styler.render({ foreground: color, attributes: [] }, `r${index}`)
		})
		const {
			output: { format, styles },
			directives,
		} = expectAligned(parts.join(''))
		expect(directives).toBe(styles.length)
		// 50 styled runs, each with text → 50 %c, 50 styles (the in-between resets emit no run).
		expect(styles.length).toBe(50)
		expect(format.match(/%c/g)?.length).toBe(50)
	})

	it('returns promptly and stays aligned for a huge input (no quadratic blowup)', () => {
		// A long alternating styled/plain string — proves the linear scan handles size. Each chunk is
		// `\x1b[31mx\x1b[0m` + 'y'*20: the styled 'x' is one %c, the plain 'y' run after the reset is a
		// second %c (empty CSS), so a 5000-chunk input yields 10000 aligned style entries.
		const styler = createStyler()
		const chunk = styler.red('x') + 'y'.repeat(20)
		const text = chunk.repeat(5000)
		const started = performance.now()
		const { output: result, directives } = expectAligned(text)
		expect(directives).toBe(result.styles.length)
		const elapsed = performance.now() - started
		expect(result.styles.length).toBe(10000)
		// Generous ceiling — a linear scan finishes in well under a second even in Chromium.
		expect(elapsed).toBeLessThan(2000)
	})

	it('short-circuits the empty string to { format: "", styles: [] }', () => {
		const { output: result, directives } = expectAligned('')
		expect(directives).toBe(result.styles.length)
		expect(result).toEqual({ format: '', styles: [] })
	})

	it('short-circuits a no-SGR string (escaped text, no styles)', () => {
		const { output: result, directives } = expectAligned('plain 100% text')
		expect(directives).toBe(result.styles.length)
		expect(result).toEqual({ format: 'plain 100%% text', styles: [] })
	})

	it('splits a mid-run reset into a styled then an unstyled %c, both aligned', () => {
		const {
			output: { format, styles },
			directives,
		} = expectAligned(`${CSI}31mred${RESET}plain${CSI}32mgreen${RESET}`)
		expect(directives).toBe(styles.length)
		expect(format).toBe('%cred%cplain%cgreen')
		expect(styles).toEqual([`color:${COLOR_HEX.red}`, '', `color:${COLOR_HEX.green}`])
	})

	it('counts an empty field within a parameter list as a reset mid-sequence', () => {
		// `31;;1` → [31, 0, 1]: red set, then reset clears it, then bold → only bold survives.
		const {
			output: { format, styles },
			directives,
		} = expectAligned(`${CSI}31;;1mx${RESET}`)
		expect(directives).toBe(styles.length)
		expect(format).toBe('%cx')
		expect(styles).toEqual(['font-weight:bold'])
	})
})

// The SGR → CSS derivation, asserted EXHAUSTIVELY across both color axes and every attribute. Each
// color/attribute is driven through a real SGR sequence built from core's code constants, then the
// emitted CSS is checked against the named palette or attribute table.
describe('ansiToConsole — SGR → CSS derivation', () => {
	it('maps all 16 foreground colors to color:<hex> (fg uses `color:`)', () => {
		for (const color of COLORS) {
			const code = FOREGROUND_CODES[color]
			const { styles } = ansiToConsole(`${CSI}${code}mx${RESET}`)
			expect(styles).toEqual([`color:${COLOR_HEX[color]}`])
		}
	})

	it('maps all 16 background colors to background:<hex> (bg uses `background:`)', () => {
		for (const color of COLORS) {
			const code = BACKGROUND_CODES[color]
			const { styles } = ansiToConsole(`${CSI}${code}mx${RESET}`)
			expect(styles).toEqual([`background:${COLOR_HEX[color]}`])
		}
	})

	it('maps all 6 text attributes to their CSS declaration', () => {
		const expected: Readonly<Record<string, string>> = {
			bold: 'font-weight:bold',
			dim: 'opacity:0.6',
			italic: 'font-style:italic',
			underline: 'text-decoration:underline',
			inverse: 'filter:invert(100%)',
			strikethrough: 'text-decoration:line-through',
		}
		for (const attribute of ATTRIBUTES) {
			const code = ATTRIBUTE_CODES[attribute]
			const { styles } = ansiToConsole(`${CSI}${code}mx${RESET}`)
			expect(styles).toEqual([expected[attribute]])
		}
	})

	it('composes a fg, bg, and attribute in stable order (attributes, fg, bg)', () => {
		const { styles } = ansiToConsole(
			`${CSI}${ATTRIBUTE_CODES.bold}m${CSI}${FOREGROUND_CODES.red}m${CSI}${BACKGROUND_CODES.blue}mx${RESET}`,
		)
		expect(styles).toEqual([`font-weight:bold;color:${COLOR_HEX.red};background:${COLOR_HEX.blue}`])
	})

	it('clears every channel back to empty CSS on reset (text before AND after the reset)', () => {
		// 'styled' carries fg+bg+bold; after the reset, 'after' is an unstyled %c (empty CSS).
		const cleared = ansiToConsole(`${CSI}31m${CSI}44m${CSI}1mstyled${RESET}after`)
		expect(cleared.styles).toEqual([
			`font-weight:bold;color:${COLOR_HEX.red};background:${COLOR_HEX.blue}`,
			'',
		])
	})

	it('drops a styled run with no text before its terminating reset (empty run dropped)', () => {
		// fg+bg+bold accumulate but no text carries them before the reset clears → only 'after' emits.
		const { styles } = ansiToConsole(`${CSI}31m${CSI}44m${CSI}1m${RESET}after`)
		expect(styles).toEqual([''])
	})

	it('treats a bare ESC[m as spec-equivalent to a reset', () => {
		const bare = ansiToConsole(`${CSI}31mred${CSI}mplain`)
		expect(bare.styles).toEqual([`color:${COLOR_HEX.red}`, ''])
	})

	it('adds a repeated attribute only once (idempotent within a run)', () => {
		const { styles } = ansiToConsole(`${CSI}1m${CSI}1mx${RESET}`)
		expect(styles).toEqual(['font-weight:bold'])
	})

	it('replaces an earlier background of the same channel with a later one', () => {
		const { styles } = ansiToConsole(`${CSI}41m${CSI}44mx${RESET}`)
		expect(styles).toEqual([`background:${COLOR_HEX.blue}`])
	})

	it('overrides named colors and attributes partially without changing other entries', () => {
		const text =
			`${CSI}${ATTRIBUTE_CODES.bold}m${CSI}${FOREGROUND_CODES.red}mred${RESET}` +
			`${CSI}${ATTRIBUTE_CODES.underline}m${CSI}${BACKGROUND_CODES.red}mback${RESET}` +
			`${CSI}${ATTRIBUTE_CODES.dim}m${CSI}${FOREGROUND_CODES.blue}mblue${RESET}`
		const result = ansiToConsole(text, {
			color: { red: 'rgb(12 34 56)' },
			attribute: { bold: 'font-weight:900' },
		})
		expect(result.styles).toEqual([
			'font-weight:900;color:rgb(12 34 56)',
			`text-decoration:underline;background:rgb(12 34 56)`,
			`${ATTRIBUTE_CSS[ATTRIBUTE_CODES.dim]};color:${COLOR_HEX.blue}`,
		])
		const directives = result.format.replace(/%%/g, '').split('%c').length - 1
		expect(directives).toBe(result.styles.length)
	})

	it('keeps default output byte-identical when the palette is omitted or empty', () => {
		const text = `${CSI}1m${CSI}31mred 50%${RESET}${CSI}44mblue${RESET}`
		expect(ansiToConsole(text, {})).toEqual(ansiToConsole(text))
		expect(ansiToConsole(text)).toEqual({
			format: '%cred 50%%%cblue',
			styles: ['font-weight:bold;color:#cd0000', 'background:#0000ee'],
		})
	})
})

describe('escapePercent', () => {
	it('doubles every literal %', () => {
		expect(escapePercent('100%')).toBe('100%%')
		expect(escapePercent('a%b%c')).toBe('a%%b%%c')
	})

	it('leaves a %-free string unchanged', () => {
		expect(escapePercent('clean')).toBe('clean')
	})

	it('leaves the empty string unchanged', () => {
		expect(escapePercent('')).toBe('')
	})

	it('doubles an already-doubled %% to %%%% (no special-casing of pairs)', () => {
		// It is a pure per-% doubling, NOT a "skip already-escaped" pass.
		expect(escapePercent('%%')).toBe('%%%%')
	})

	it('doubles a run of consecutive % individually', () => {
		expect(escapePercent('%%%')).toBe('%%%%%%')
	})

	it('escapes a console format token like %c / %s so it is inert', () => {
		expect(escapePercent('%c%s%d')).toBe('%%c%%s%%d')
	})
})

describe('scanParameters', () => {
	it('splits a ;-separated list into numbers', () => {
		expect(scanParameters('1;31')).toEqual([1, 31])
	})

	it('treats an empty parameter list (bare ESC[m) as a reset [0]', () => {
		expect(scanParameters('')).toEqual([0])
	})

	it('treats an empty field within a list as a 0 reset', () => {
		expect(scanParameters('1;;4')).toEqual([1, 0, 4])
	})

	it('parses a single zero as [0] (an explicit reset code)', () => {
		expect(scanParameters('0')).toEqual([0])
	})

	it('parses a trailing empty field as a 0 reset', () => {
		expect(scanParameters('1;')).toEqual([1, 0])
	})

	it('parses a leading empty field as a 0 reset', () => {
		expect(scanParameters(';1')).toEqual([0, 1])
	})

	it('yields NaN for a non-numeric field (which the scanner then ignores)', () => {
		// The SGR scanner never feeds non-digits here (its capture is [0-9;]*), but the parser is
		// total: a stray non-number coerces to NaN, which downstream maps to no CSS → ignored.
		const parsed = scanParameters('1;zz;4')
		expect(parsed[0]).toBe(1)
		expect(Number.isNaN(parsed[1])).toBe(true)
		expect(parsed[2]).toBe(4)
	})

	it('parses multi-digit codes (for example, bright background 107)', () => {
		expect(scanParameters('107')).toEqual([107])
	})

	it('parses an extended-color triplet verbatim (38;5;200)', () => {
		expect(scanParameters('38;5;200')).toEqual([38, 5, 200])
	})
})
