import type {
	Attribute,
	BrightStylerInterface,
	Color,
	RendererInterface,
	Style,
	StylerEngineInterface,
	StylerEngineOptions,
	StylerInterface,
} from './types.js'
import {
	attempt,
	defaultOption,
	INTRINSICS,
	isArray,
	isBoolean,
	isFunction,
	isObject,
	isRecord,
	isString,
	lazyOption,
	optionalOption,
	optionFaultToError,
	pinMembers,
	resolveOptionFields,
} from '@orkestrel/contract'
import {
	ATTRIBUTE_CODES,
	ATTRIBUTES,
	BASE_COLORS,
	BRIGHT_COLORS,
	EMPTY_STYLE,
	FOREGROUND_CODES,
} from './constants.js'
import { ConsoleError } from './errors.js'
import { ANSIRenderer } from './renderers/ANSIRenderer.js'

/**
 * Builds the fluent, composable styling surface — the consumer-facing API over the style
 * engine. It builds a {@link Style} (style as data) and renders it through an injected
 * {@link RendererInterface} (the ANSI default, or a browser `%c` renderer). Each
 * color / attribute accessor is immutable copy-on-write: it returns a new styler's
 * surface with the token added, so `styler.red.bold('hi')` composes without mutating,
 * and a base styler is freely reusable.
 *
 * @remarks
 * - **Callable surface.** A `StylerEngine` is not itself callable; its {@link surface} getter
 *   returns the {@link StylerInterface} — a render function carrying the chainable
 *   accessors. The accessors are installed as lazy getters (`Object.defineProperties`),
 *   so a chain materializes only the stylers it actually walks — never the full tree —
 *   and the recursion terminates. The factory returns that surface; this class is the
 *   engine behind it.
 * - **Immutable.** `#foreground` and `#attribute` return a fresh `StylerEngine` (the style is
 *   rebuilt, never mutated). A later color of the same channel wins (last write); a
 *   repeated attribute is idempotent (de-duplicated, order preserved).
 * - **Styling by value.** `render(style, text)` merges a {@link Style} over the accumulated
 *   one and renders that — the same precedence a chain applies, reached with data instead of
 *   accessor names. It is how a {@link Theme} role is drawn.
 * - **`enabled` switch.** When `false`, the render function returns text verbatim — no
 *   renderer call, no escape codes (for a non-TTY / `NO_COLOR` / piped output).
 * - **Event-free** — a pure styling primitive, like `Scheduler`.
 *
 * @example
 * ```ts
 * import { StylerEngine } from '@orkestrel/console'
 *
 * const engine = new StylerEngine()
 * engine.surface.red.bold('error') // '\x1b[1;31merror\x1b[0m'
 * ```
 */
export class StylerEngine implements StylerEngineInterface {
	static readonly #apply = INTRINSICS.reflect.apply
	static readonly #weakSet = WeakSet
	static readonly #weakSetAdd = WeakSet.prototype.add
	static readonly #weakSetHas = WeakSet.prototype.has
	static readonly #weakSetDelete = WeakSet.prototype.delete
	static readonly #internal = new StylerEngine.#weakSet<StylerEngineOptions>()
	static readonly #fields = INTRINSICS.freeze({
		renderer: lazyOption(StylerEngine.#isRenderer, () => new ANSIRenderer()),
		enabled: defaultOption(isBoolean, true),
		style: optionalOption(isRecord),
	})

	readonly #renderer: RendererInterface
	readonly #enabled: boolean
	readonly #style: Style

	constructor(options?: StylerEngineOptions) {
		if (options === undefined) {
			this.#renderer = new ANSIRenderer()
			this.#enabled = true
			this.#style = EMPTY_STYLE
			return
		}
		if (
			isObject(options) &&
			StylerEngine.#apply(StylerEngine.#weakSetHas, StylerEngine.#internal, [options])
		) {
			StylerEngine.#apply(StylerEngine.#weakSetDelete, StylerEngine.#internal, [options])
			this.#renderer = options.renderer ?? new ANSIRenderer()
			this.#enabled = options.enabled ?? true
			this.#style = options.style ?? EMPTY_STYLE
			return
		}
		const resolved = resolveOptionFields(options, StylerEngine.#fields, { door: 'StylerEngine' })
		this.#renderer = resolved.renderer
		this.#enabled = resolved.enabled
		this.#style =
			resolved.style === undefined || INTRINSICS.same(resolved.style, EMPTY_STYLE)
				? EMPTY_STYLE
				: StylerEngine.#ownStyle(resolved.style)
	}

	/** Holds the accumulated style data — the empty style on a base styler. */
	get style(): Style {
		return this.#style
	}

	/** Reports whether styling is applied; when the `false` flag is set, the surface returns text unchanged. */
	get enabled(): boolean {
		return this.#enabled
	}

	/**
	 * Constructs a fresh fluent {@link StylerInterface} value carrying lazy color and attribute
	 * getters on each read (surface identity is not cached across reads).
	 *
	 * @remarks
	 * The accessors are defined as getters (not eagerly-merged values), so accessing one
	 * builds exactly one child styler — the tree is never fully materialized and the
	 * construction terminates. The assembled function is then narrowed to
	 * {@link StylerInterface} through {@link #isSurface} (a real structural check), so no
	 * type assertion is used — narrow, never assert.
	 */
	get surface(): StylerInterface {
		const callable = this.#render.bind(this)
		const descriptors: PropertyDescriptorMap = {
			style: { value: this.#style, enumerable: true },
			enabled: { value: this.#enabled, enumerable: true },
			render: { value: this.render.bind(this), enumerable: true },
			bright: { get: this.#brightSurface.bind(this), enumerable: true },
		}
		for (const color of BASE_COLORS) {
			descriptors[color] = {
				get: this.#foregroundSurface.bind(this, color),
				enumerable: true,
			}
		}
		for (const attribute of ATTRIBUTES) {
			descriptors[attribute] = {
				get: this.#attributeSurface.bind(this, attribute),
				enumerable: true,
			}
		}
		const surface = Object.defineProperties(callable, descriptors)
		if (this.#isSurface(surface)) return surface
		// Unreachable: the preceding descriptors install every accessor the guard checks for.
		throw new ConsoleError('INVARIANT', 'console: styler surface construction is incomplete')
	}

	/**
	 * Renders the `text` string in the `style` value merged over the accumulated style — the
	 * by-value door beside the accessor chain, and how a {@link Theme} role is applied.
	 *
	 * @param style - The style to overlay; its colors win over the accumulated ones and its
	 *   attributes join them (de-duplicated, the accumulated ones first)
	 * @param text - The text to wrap
	 * @returns The rendered text — verbatim when the `enabled` switch is set to the `false` value,
	 *   and when the merged style or the `text` string is empty
	 *
	 * @example
	 * ```ts
	 * import { DEFAULT_THEME, StylerEngine } from '@orkestrel/console'
	 *
	 * const engine = new StylerEngine()
	 * engine.render(DEFAULT_THEME.levels.warn, 'WARN') // yellow
	 * ```
	 */
	render(style: Style, text: string): string {
		return this.#enabled ? this.#renderer.render(this.#merge(style), text) : text
	}

	// Render through the configured target, or pass text through when styling is disabled.
	#render(text: string): string {
		return this.#enabled ? this.#renderer.render(this.#style, text) : text
	}

	// Overlay `style` on the accumulated style: a set color of either channel wins (last
	// write, as in a chain), and the attribute sets union — accumulated order first, the
	// overlay's new ones appended, each carried once. Frozen, like every style this engine
	// builds; the caller's value is read, never touched.
	#merge(style: Style): Style {
		const attributes: Attribute[] = [...this.#style.attributes]
		for (const attribute of style.attributes) {
			if (!attributes.includes(attribute)) attributes.push(attribute)
		}
		return Object.freeze({
			...this.#style,
			...style,
			attributes: Object.freeze(attributes),
		})
	}

	// Build the lazy bright-color sub-surface grouped under `styler.bright`.
	#brightSurface(): BrightStylerInterface {
		const descriptors: PropertyDescriptorMap = {}
		for (const color of BASE_COLORS) {
			descriptors[color] = {
				get: this.#foregroundSurface.bind(this, BRIGHT_COLORS[color]),
				enumerable: true,
			}
		}
		const bright = Object.defineProperties({}, descriptors)
		if (this.#isBrightSurface(bright)) return bright
		// Unreachable: the preceding descriptors install every bright-color getter the guard checks for.
		throw new ConsoleError('INVARIANT', 'console: bright styler surface construction is incomplete')
	}

	// Resolve one lazy foreground accessor to the next immutable styler surface.
	#foregroundSurface(color: Color): StylerInterface {
		return this.#foreground(color).surface
	}

	// Resolve one lazy attribute accessor to the next immutable styler surface.
	#attributeSurface(attribute: Attribute): StylerInterface {
		return this.#attribute(attribute).surface
	}

	// Structurally confirm an assembled value is a usable styler surface — callable, with
	// the data members and color/attribute accessors present. A genuine
	// runtime narrowing, not a cast: it lets `surface` return `StylerInterface`
	// without `as`/`!`.
	#isSurface(value: ((text: string) => string) & object): value is StylerInterface {
		return (
			isFunction(value) &&
			'style' in value &&
			'enabled' in value &&
			'render' in value &&
			'bright' in value &&
			BASE_COLORS.every((color) => color in value) &&
			ATTRIBUTES.every((attribute) => attribute in value)
		)
	}

	// Structurally confirm an assembled bright sub-surface exposes every base color getter.
	#isBrightSurface(value: object): value is BrightStylerInterface {
		return BASE_COLORS.every((color) => color in value)
	}

	// A new styler with `color` as the foreground — last write wins (replaces any prior
	// foreground); background and attributes carried forward unchanged.
	#foreground(color: Color): StylerEngine {
		const next: StylerEngineOptions = {
			renderer: this.#renderer,
			enabled: this.#enabled,
			style: INTRINSICS.freeze({ ...this.#style, foreground: color }),
		}
		StylerEngine.#apply(StylerEngine.#weakSetAdd, StylerEngine.#internal, [next])
		return new StylerEngine(next)
	}

	// A new styler with `attribute` added to the set — de-duplicated and order-stable, so
	// a repeated attribute is idempotent.
	#attribute(attribute: Attribute): StylerEngine {
		if (this.#style.attributes.includes(attribute)) return this
		const next: StylerEngineOptions = {
			renderer: this.#renderer,
			enabled: this.#enabled,
			style: INTRINSICS.freeze({
				...this.#style,
				attributes: INTRINSICS.freeze([...this.#style.attributes, attribute]),
			}),
		}
		StylerEngine.#apply(StylerEngine.#weakSetAdd, StylerEngine.#internal, [next])
		return new StylerEngine(next)
	}

	static #isRenderer(value: unknown): value is RendererInterface {
		if (!isObject(value)) return false
		const read = attempt(() => INTRINSICS.reflect.read(value, 'render'))
		return read.success && isFunction(read.value)
	}

	static #isColor(value: unknown): value is Color {
		return isString(value) && (value === 'default' || INTRINSICS.own(FOREGROUND_CODES, value))
	}

	static #isAttribute(value: unknown): value is Attribute {
		return isString(value) && INTRINSICS.own(ATTRIBUTE_CODES, value)
	}

	static #ownStyle(value: Record<string, unknown>): Style {
		const keys = attempt(() => INTRINSICS.reflect.members(value))
		if (!keys.success) {
			throw optionFaultToError(
				{ reason: 'read', path: ['style'], key: 'style', cause: keys.error },
				'StylerEngine',
			)
		}
		for (const key of keys.value) {
			if (
				typeof key !== 'string' ||
				(key !== 'foreground' && key !== 'background' && key !== 'attributes')
			) {
				throw optionFaultToError(
					{ reason: 'invalid', path: ['style'], key: 'style', received: value },
					'StylerEngine',
				)
			}
		}
		const captured = attempt(() => ({ ...value }))
		if (!captured.success) {
			throw optionFaultToError(
				{ reason: 'read', path: ['style'], key: 'style', cause: captured.error },
				'StylerEngine',
			)
		}
		const snapshot = captured.value
		const foreground = snapshot.foreground
		if (foreground !== undefined && !StylerEngine.#isColor(foreground)) {
			throw optionFaultToError(
				{ reason: 'invalid', path: ['style'], key: 'style', received: value },
				'StylerEngine',
			)
		}
		const background = snapshot.background
		if (background !== undefined && !StylerEngine.#isColor(background)) {
			throw optionFaultToError(
				{ reason: 'invalid', path: ['style'], key: 'style', received: value },
				'StylerEngine',
			)
		}
		const rawAttributes = snapshot.attributes
		if (!isArray(rawAttributes)) {
			throw optionFaultToError(
				{ reason: 'invalid', path: ['style'], key: 'style', received: value },
				'StylerEngine',
			)
		}
		const copied = attempt(() => [...rawAttributes])
		if (!copied.success) {
			throw optionFaultToError(
				{ reason: 'read', path: ['style'], key: 'style', cause: copied.error },
				'StylerEngine',
			)
		}
		const attributes: Attribute[] = []
		for (const entry of copied.value) {
			if (!StylerEngine.#isAttribute(entry)) {
				throw optionFaultToError(
					{ reason: 'invalid', path: ['style'], key: 'style', received: value },
					'StylerEngine',
				)
			}
			attributes.push(entry)
		}
		return INTRINSICS.freeze({
			...(foreground === undefined ? {} : { foreground }),
			...(background === undefined ? {} : { background }),
			attributes: INTRINSICS.freeze(attributes),
		})
	}

	static {
		pinMembers(StylerEngine.prototype, 'StylerEngine')
	}
}
