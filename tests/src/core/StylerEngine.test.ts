import type { Attribute, Color, Style } from '@src/core'
import { ContractError } from '@orkestrel/contract'
import {
	ANSIRenderer,
	BASE_COLORS,
	BRIGHT_COLORS,
	createStyler,
	DEFAULT_THEME,
	EMPTY_STYLE,
	FOREGROUND_CODES,
	strip,
	StylerEngine,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	createBaseStyler,
	createFailure,
	createRecordingRenderer,
	createThrowingAttributes,
	createThrowingStyle,
	createTokenRenderer,
	TogglingStyleFixture,
} from '../../setup.js'

// Styler — the fluent, immutable, callable styling surface. Each accessor returns a NEW
// styler's surface (copy-on-write), so chains compose either direction and a base styler
// is reusable. Calling the surface builds a Style and renders it through the injected
// renderer; `enabled: false` returns text verbatim. Tests assert on the style DATA and
// on the ANSI output (the default renderer), plus a recording renderer to prove the seam.

const ESC = '\x1b['
const RESET = '\x1b[0m'

// A renderer that records the exact (style, text) it was handed — proves the styler
// renders DATA through the injected seam rather than baking codes itself.

describe('Styler', () => {
	describe('rendering a single token', () => {
		it('applies a foreground color through the ANSI default', () => {
			const styler = createBaseStyler().surface
			expect(styler.red('x')).toBe(`${ESC}31mx${RESET}`)
		})

		it('applies an attribute', () => {
			const styler = createBaseStyler().surface
			expect(styler.bold('x')).toBe(`${ESC}1mx${RESET}`)
		})

		it('renders nothing for a base styler — the empty style passes text through', () => {
			const styler = createBaseStyler().surface
			expect(styler('plain')).toBe('plain')
			expect(styler.style).toEqual(EMPTY_STYLE)
		})
	})

	describe('composition', () => {
		it('chains color then attribute: styler.red.bold(text)', () => {
			const styler = createBaseStyler().surface
			expect(styler.red.bold('x')).toBe(`${ESC}1;31mx${RESET}`)
		})

		it('composes either direction — nesting equals chaining', () => {
			const styler = createBaseStyler().surface
			// styler.red(styler.bold(text)) nests two styled runs; styler.red.bold(text) is one.
			// Both render bold+red around the text — strip and assert that the content survives,
			// and that the chained form is the single combined sequence.
			expect(strip(styler.red(styler.bold('x')))).toBe('x')
			expect(styler.red.bold('x')).toBe(`${ESC}1;31mx${RESET}`)
		})

		it('builds the accumulated style DATA, in chain order', () => {
			const styler = createBaseStyler().surface
			expect(styler.red.bold.underline.style).toEqual({
				foreground: 'red',
				attributes: ['bold', 'underline'],
			})
		})

		it('supports background through the style model (programmatic render)', () => {
			const renderer = new ANSIRenderer()
			// The fluent surface exposes foreground + attributes; a background is part of the
			// DATA model and renders through the renderer directly.
			expect(renderer.render({ background: 'red', attributes: [] }, 'x')).toBe(`${ESC}41mx${RESET}`)
		})
	})

	describe('immutability — copy-on-write', () => {
		it('returns a fresh styler per accessor while leaving the base unchanged', () => {
			const root = createBaseStyler().surface
			const red = root.red
			const redBold = red.bold
			expect(root.style).toEqual(EMPTY_STYLE)
			expect(red.style).toEqual({ foreground: 'red', attributes: [] })
			expect(redBold.style).toEqual({ foreground: 'red', attributes: ['bold'] })
		})

		it('stays reusable as a base styler — two chains off it never interfere', () => {
			const root = createBaseStyler().surface
			expect(root.red('x')).toBe(`${ESC}31mx${RESET}`)
			expect(root.blue('x')).toBe(`${ESC}34mx${RESET}`)
			// Still neutral after both chains.
			expect(root('x')).toBe('x')
		})

		it('preserves the style array it carries forward without mutation', () => {
			const red = createBaseStyler().surface.red
			const redBold = red.bold
			// Adding bold produced a new attributes array — red still has none.
			expect(red.style.attributes).toEqual([])
			expect(redBold.style.attributes).toEqual(['bold'])
		})

		it('freezes every composed style object and its attributes array (never mutable in place)', () => {
			const root = createBaseStyler().surface
			expect(Object.isFrozen(root.style)).toBe(true)
			expect(Object.isFrozen(root.style.attributes)).toBe(true)
			const redBold = root.red.bold
			expect(Object.isFrozen(redBold.style)).toBe(true)
			expect(Object.isFrozen(redBold.style.attributes)).toBe(true)
		})

		it('yields a frozen initial style and attributes array from `createStyler()`', () => {
			const fresh = createStyler({ enabled: false })
			expect(Object.isFrozen(fresh.style)).toBe(true)
			expect(Object.isFrozen(fresh.style.attributes)).toBe(true)
		})
	})

	describe('precedence + idempotence', () => {
		it('prefers a later color of the same channel (last write)', () => {
			const styler = createBaseStyler().surface
			expect(styler.red.blue.style.foreground).toBe('blue')
			expect(styler.red.blue('x')).toBe(`${ESC}34mx${RESET}`)
		})

		it('treats a repeated attribute as idempotent — carried once', () => {
			const styler = createBaseStyler().surface
			expect(styler.bold.bold.style.attributes).toEqual(['bold'])
			expect(styler.bold.bold('x')).toBe(`${ESC}1mx${RESET}`)
		})

		it('applies last-write wins when mixing bright and base foregrounds', () => {
			const styler = createBaseStyler().surface
			expect(styler.red.bright.green.style.foreground).toBe('brightGreen')
			expect(styler.red.bright.green('x')).toBe(`${ESC}92mx${RESET}`)
			expect(styler.bright.green.red.style.foreground).toBe('red')
			expect(styler.bright.green.red('x')).toBe(`${ESC}31mx${RESET}`)
		})

		it('exposes all eight bright colors under `styler.bright` and chains attributes', () => {
			const styler = createBaseStyler().surface
			for (const color of BASE_COLORS) {
				const brightColor = BRIGHT_COLORS[color]
				const chain = styler.bright[color]
				expect(chain.style.foreground).toBe(brightColor)
				expect(chain('x')).toBe(`${ESC}${FOREGROUND_CODES[brightColor]}mx${RESET}`)
			}
			expect(styler.bright.cyan.bold('x')).toBe(`${ESC}1;96mx${RESET}`)
			expect(styler.bold.bright.magenta.style).toEqual({
				foreground: 'brightMagenta',
				attributes: ['bold'],
			})
			expect('brightRed' in styler).toBe(false)
		})

		it('keeps `styler.bright` immutable across divergent chains and respects `enabled: false`', () => {
			const root = createBaseStyler().surface
			const bright = root.bold.bright
			expect(bright.red('x')).toBe(`${ESC}1;91mx${RESET}`)
			expect(bright.blue('x')).toBe(`${ESC}1;94mx${RESET}`)
			expect(root.style).toEqual(EMPTY_STYLE)

			const plain = createStyler({ enabled: false })
			expect(plain.bright.red.bold('x')).toBe('x')
			expect(plain.bright.red.bold.style).toEqual({
				foreground: 'brightRed',
				attributes: ['bold'],
			})
		})
	})

	describe('enabled switch', () => {
		it('returns text verbatim for any chain when disabled', () => {
			const styler = new StylerEngine({ enabled: false }).surface
			expect(styler.red.bold('x')).toBe('x')
			expect(styler.green('hello')).toBe('hello')
			expect(styler.enabled).toBe(false)
		})

		it('still tracks the style DATA when disabled (only output is suppressed)', () => {
			const styler = new StylerEngine({ enabled: false }).surface
			expect(styler.red.bold.style).toEqual({ foreground: 'red', attributes: ['bold'] })
		})

		it('reports enabled true for an enabled styler', () => {
			expect(createBaseStyler().surface.enabled).toBe(true)
		})
	})

	describe('the renderer seam', () => {
		it('renders the accumulated DATA through the injected renderer, not baked codes', () => {
			const renderer = createRecordingRenderer()
			const styler = new StylerEngine({ renderer }).surface
			const out = styler.red.bold('x')
			// The recording renderer returns text unchanged but captured the exact style it got.
			expect(out).toBe('x')
			expect(renderer.calls).toEqual([{ foreground: 'red', attributes: ['bold'] }])
		})

		it('retargets output fully via a custom renderer (the %c-style seam)', () => {
			// Stand-in for the future browser renderer: a different target from the SAME DATA.
			const renderer = createTokenRenderer()
			const styler = new StylerEngine({ renderer }).surface
			expect(styler.red.bold('x')).toBe('[bold+red]x')
			expect(styler('plain')).toBe('plain')
		})
	})

	describe('render — styling by value', () => {
		it('renders a style with no accumulated style, exactly as the matching chain does', () => {
			const styler = createBaseStyler().surface
			expect(styler.render({ foreground: 'red', attributes: ['bold'] }, 'x')).toBe(
				`${ESC}1;31mx${RESET}`,
			)
			expect(styler.render({ foreground: 'red', attributes: ['bold'] }, 'x')).toBe(
				styler.red.bold('x'),
			)
		})

		it('merges the style OVER the accumulated one — both contributions render', () => {
			const styler = createBaseStyler().surface
			expect(styler.bold.render({ foreground: 'red', attributes: [] }, 'x')).toBe(
				`${ESC}1;31mx${RESET}`,
			)
		})

		it('prefers a color in the rendered style over the accumulated one (last write)', () => {
			const styler = createBaseStyler().surface
			expect(styler.red.render({ foreground: 'blue', attributes: [] }, 'x')).toBe(
				`${ESC}34mx${RESET}`,
			)
		})

		it('unions the attributes — accumulated first, and a repeat carried once', () => {
			const styler = createBaseStyler().surface
			expect(styler.bold.render({ attributes: ['bold', 'underline'] }, 'x')).toBe(
				`${ESC}1;4mx${RESET}`,
			)
		})

		it('renders a theme role — the level label in its themed color', () => {
			const styler = createBaseStyler().surface
			expect(styler.render(DEFAULT_THEME.levels.warn, 'WARN')).toBe(`${ESC}33mWARN${RESET}`)
			expect(styler.bold.render(DEFAULT_THEME.chrome, '|')).toBe(`${ESC}1;2m|${RESET}`)
		})

		it('passes the empty merged style and the empty string through unchanged', () => {
			const styler = createBaseStyler().surface
			expect(styler.render(EMPTY_STYLE, 'plain')).toBe('plain')
			expect(styler.render({ foreground: 'red', attributes: [] }, '')).toBe('')
		})

		it('returns text verbatim when disabled whatever style is handed in', () => {
			const styler = new StylerEngine({ enabled: false }).surface
			expect(styler.render({ foreground: 'red', attributes: ['bold'] }, 'x')).toBe('x')
			expect(styler.bold.render(DEFAULT_THEME.accent, 'x')).toBe('x')
		})

		it('hands the MERGED style, frozen, to the injected renderer', () => {
			const renderer = createRecordingRenderer()
			const styler = new StylerEngine({ renderer }).surface
			expect(styler.bold.render({ foreground: 'red', attributes: ['underline'] }, 'x')).toBe('x')
			expect(renderer.calls).toEqual([{ foreground: 'red', attributes: ['bold', 'underline'] }])
			const merged = renderer.calls[0]
			expect(merged !== undefined && Object.isFrozen(merged)).toBe(true)
			expect(merged !== undefined && Object.isFrozen(merged.attributes)).toBe(true)
		})

		it('leaves the accumulated style and the given style untouched', () => {
			const bold = createBaseStyler().surface.bold
			const overlay: Style = { foreground: 'red', attributes: ['underline'] }
			bold.render(overlay, 'x')
			expect(bold.style).toEqual({ attributes: ['bold'] })
			expect(overlay).toEqual({ foreground: 'red', attributes: ['underline'] })
		})

		it('is reachable from the public factory surface', () => {
			expect(createStyler().render({ foreground: 'green', attributes: [] }, 'ok')).toBe(
				`${ESC}32mok${RESET}`,
			)
		})
	})

	describe('chain reuse — a shared base, many independent chains', () => {
		it('fans out from a single base styler to many non-interfering chains', () => {
			const root = createBaseStyler().surface
			// Derive several deep, divergent chains off the ONE base; none leaks into another.
			const a = root.red.bold
			const b = root.blue.italic.underline
			const c = root.green
			expect(a.style).toEqual({ foreground: 'red', attributes: ['bold'] })
			expect(b.style).toEqual({ foreground: 'blue', attributes: ['italic', 'underline'] })
			expect(c.style).toEqual({ foreground: 'green', attributes: [] })
			// And the base remains the empty style after all that derivation.
			expect(root.style).toEqual(EMPTY_STYLE)
			expect(root('x')).toBe('x')
		})

		it('serves as a reusable base for further divergent chains mid-chain', () => {
			const red = createBaseStyler().surface.red
			const redBold = red.bold
			const redItalic = red.italic
			// The shared `red` node forks two ways without cross-contamination.
			expect(redBold.style.attributes).toEqual(['bold'])
			expect(redItalic.style.attributes).toEqual(['italic'])
			expect(red.style.attributes).toEqual([]) // the fork point is untouched
		})

		it('accumulates all attributes combined with a foreground in chain order', () => {
			const styler = createBaseStyler().surface
			const all = styler.bold.dim.italic.underline.inverse.strikethrough.red
			expect(all.style).toEqual({
				foreground: 'red',
				attributes: ['bold', 'dim', 'italic', 'underline', 'inverse', 'strikethrough'],
			})
			// Renders as one SGR run: all six attribute codes then the fg, single reset.
			expect(all('x')).toBe(`${ESC}1;2;3;4;7;9;31mx${RESET}`)
		})
	})

	describe('payload text — escapes, percent signs, newlines pass through untouched', () => {
		it('wraps a `%`-laden string verbatim (no printf interpretation — that is the sink/%c layer)', () => {
			const styler = createBaseStyler().surface
			const text = '100% done %s %d %c'
			expect(styler.red(text)).toBe(`${ESC}31m${text}${RESET}`)
			expect(strip(styler.red(text))).toBe(text)
		})

		it('wraps a multi-line string as one run — newlines are part of the payload', () => {
			const styler = createBaseStyler().surface
			const text = 'line one\nline two\n\tindented'
			// One open + the whole (newline-containing) text + one reset — the styler never splits lines.
			expect(styler.bold(text)).toBe(`${ESC}1m${text}${RESET}`)
		})

		it('returns text verbatim on the EMPTY (base) style when enabled — no stray codes', () => {
			const styler = createBaseStyler().surface
			// A base styler is enabled but carries the empty style, so its renderer passes text through.
			expect(styler('%d\n%s')).toBe('%d\n%s')
			expect(styler('')).toBe('')
		})

		it('renders empty for the empty string even on a fully-styled chain', () => {
			const styler = createBaseStyler().surface
			expect(styler.red.bold.underline('')).toBe('')
		})
	})

	describe('constructor door and containment', () => {
		it('isolates caller style mutations after construction', () => {
			const source: { foreground: Color; background: Color; attributes: Attribute[] } = {
				foreground: 'red',
				background: 'blue',
				attributes: ['bold'],
			}
			const engine = new StylerEngine({ style: source })
			source.foreground = 'green'
			source.background = 'yellow'
			source.attributes.push('underline')

			expect(engine.style).toEqual({
				foreground: 'red',
				background: 'blue',
				attributes: ['bold'],
			})
			expect(Object.isFrozen(engine.style)).toBe(true)
			expect(Object.isFrozen(engine.style.attributes)).toBe(true)
		})

		it('reads style getters once at construction even when getters toggle', () => {
			const fixture = new TogglingStyleFixture()
			const engine: unknown = Reflect.construct(StylerEngine, [{ style: fixture.style }])
			if (!(engine instanceof StylerEngine)) throw new Error('expected StylerEngine instance')
			expect(fixture.counts).toEqual({ foreground: 1, background: 1, attributes: 1 })
			expect(engine.style).toEqual({
				foreground: 'red',
				background: 'blue',
				attributes: ['bold'],
			})
			expect(Object.isFrozen(engine.style)).toBe(true)
			expect(Object.isFrozen(engine.style.attributes)).toBe(true)
		})

		it('refuses malformed options, unknown keys, and invalid styles with ContractError', () => {
			const invalidOptions: readonly unknown[] = [
				null,
				{ extra: true },
				{ [Symbol('extra')]: true },
				{ enabled: 'yes' },
				{ renderer: {} },
				{ style: 'bad' },
				{ style: { attributes: [], extra: 1 } },
				{ style: { attributes: [], [Symbol('extra')]: 1 } },
				{ style: { foreground: 'nope', attributes: [] } },
				{ style: { background: 'nope', attributes: [] } },
				{ style: { attributes: 'bold' } },
				{ style: { attributes: ['nope'] } },
				{ style: createThrowingStyle(new Error('boom')) },
				{ style: { attributes: createThrowingAttributes(new Error('attr boom')) } },
			]

			for (const candidate of invalidOptions) {
				expect(() => Reflect.construct(StylerEngine, [candidate])).toThrow(ContractError)
			}
			expect(() => Reflect.apply(createStyler, undefined, [{ extra: true }])).toThrow(ContractError)
		})

		it('keeps fluent chains canonical when WeakSet prototype methods are tampered with', () => {
			const proto = WeakSet.prototype
			const originalHas = proto.has
			const originalAdd = proto.add
			const originalDelete = proto.delete
			Reflect.set(proto, 'has', createFailure(new Error('tampered has')))
			Reflect.set(proto, 'add', createFailure(new Error('tampered add')))
			Reflect.set(proto, 'delete', createFailure(new Error('tampered delete')))
			try {
				const styler = new StylerEngine().surface
				expect(styler.red.bold('x')).toBe(`${ESC}1;31mx${RESET}`)
				expect(styler.bright.cyan.underline('y')).toBe(`${ESC}4;96my${RESET}`)
			} finally {
				Reflect.set(proto, 'has', originalHas)
				Reflect.set(proto, 'add', originalAdd)
				Reflect.set(proto, 'delete', originalDelete)
			}
		})

		it('pins StylerEngine prototype members', () => {
			expect(Object.getOwnPropertyDescriptor(StylerEngine.prototype, 'render')?.configurable).toBe(
				false,
			)
			expect(Object.getOwnPropertyDescriptor(StylerEngine.prototype, 'surface')?.configurable).toBe(
				false,
			)
		})
	})
})
