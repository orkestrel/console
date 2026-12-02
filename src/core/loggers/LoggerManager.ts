import type {
	LoggerInterface,
	LoggerManagerInterface,
	LoggerManagerOptions,
	LoggerOptions,
} from '../types.js'
import { isArray } from '@orkestrel/contract'
import { Logger } from './Logger.js'

/**
 * Implements an event-free registry of named {@link Logger}s plus a convenience fan-out — the
 * manager over the logging layer (a registry, never observable itself; each {@link Logger}
 * owns its own `emitter`).
 *
 * @remarks
 * - **Registry.** Loggers live in an insertion-ordered `Map` keyed by `name`.
 *   `register(name, options?)` mints a {@link Logger} named `name` — the manager's default
 *   `level` / `sink` / `styler` / `theme` / `format` / `limit` / `silent` flow in unless
 *   `options` overrides them
 *   (`name` is always the registry key, so any `options.name` is ignored) — stores it (a
 *   re-`register` of the same name overwrites, last write wins), and returns it. `count` is
 *   the map size, `logger(name)` looks one up, `loggers()` lists them in insertion order.
 * - **Removal.** `remove()` clears all, `remove(name)` drops one (`true` if present),
 *   `remove(names)` drops a batch (`true` only when every name was present; an empty list
 *   succeeds vacuously). Every listed name is attempted whatever the result.
 *   (Removal does not `destroy` the returned loggers — a caller still holding one keeps using
 *   it; the manager stops tracking it.)
 * - **Fan-out.** `debug` / `info` / `warn` / `error(message, context?)` forward the one call to
 *   every registered logger in insertion order; each gates / emits / writes per its own `level`
 *   and `sink`. A formatter throw is a programmer error and propagates, stopping the remaining
 *   loggers for that call. A fan-out over an empty registry is a no-op.
 * - **Event-free.** No emitter, no events — the manager is a pure registry; observability is
 *   per-{@link Logger}.
 *
 * @example
 * ```ts
 * const manager = new LoggerManager({ level: 'warn' })
 * manager.register('http') // inherits the `warn` default
 * manager.register('db', { level: 'debug' }) // overrides to `debug`
 * manager.warn('slow', { ms: 900 }) // fans out to both loggers
 * manager.count // 2
 * ```
 */
export class LoggerManager implements LoggerManagerInterface {
	readonly #loggers = new Map<string, LoggerInterface>()
	// The defaults flowed into every logger `register` mints (a per-register override wins).
	readonly #level: LoggerManagerOptions['level']
	readonly #sink: LoggerManagerOptions['sink']
	readonly #styler: LoggerManagerOptions['styler']
	readonly #theme: LoggerManagerOptions['theme']
	readonly #format: LoggerManagerOptions['format']
	readonly #limit: LoggerManagerOptions['limit']
	readonly #silent: LoggerManagerOptions['silent']

	constructor(options?: LoggerManagerOptions) {
		this.#level = options?.level
		this.#sink = options?.sink
		this.#styler = options?.styler
		this.#theme = options?.theme
		this.#format = options?.format
		this.#limit = options?.limit
		this.#silent = options?.silent
	}

	get count(): number {
		return this.#loggers.size
	}

	register(name: string, options?: LoggerOptions): LoggerInterface {
		// The manager's defaults flow in first; the per-register `options` override them; `name`
		// is forced last so it always keys the registry (an `options.name` can't desync the key).
		const logger = new Logger({
			...(this.#level !== undefined ? { level: this.#level } : {}),
			...(this.#sink !== undefined ? { sink: this.#sink } : {}),
			...(this.#styler !== undefined ? { styler: this.#styler } : {}),
			...(this.#theme !== undefined ? { theme: this.#theme } : {}),
			...(this.#format !== undefined ? { format: this.#format } : {}),
			...(this.#limit !== undefined ? { limit: this.#limit } : {}),
			...(this.#silent !== undefined ? { silent: this.#silent } : {}),
			...options,
			name,
		})
		this.#loggers.set(name, logger)
		return logger
	}

	logger(name: string): LoggerInterface | undefined {
		return this.#loggers.get(name)
	}

	loggers(): readonly LoggerInterface[] {
		return [...this.#loggers.values()]
	}

	debug(message: string, context?: Record<string, unknown>): void {
		for (const logger of this.#loggers.values()) logger.debug(message, context)
	}

	info(message: string, context?: Record<string, unknown>): void {
		for (const logger of this.#loggers.values()) logger.info(message, context)
	}

	warn(message: string, context?: Record<string, unknown>): void {
		for (const logger of this.#loggers.values()) logger.warn(message, context)
	}

	error(message: string, context?: Record<string, unknown>): void {
		for (const logger of this.#loggers.values()) logger.error(message, context)
	}

	// all / one / batch under one verb — the array overload declared first by the project
	// convention (a `name` is a string, never an array, so the two never overlap).
	remove(names: readonly string[]): boolean
	remove(name: string): boolean
	remove(): void
	remove(names?: string | readonly string[]): void | boolean {
		if (names === undefined) {
			this.#loggers.clear()
			return
		}
		if (isArray(names)) {
			// Every name is attempted, and the batch succeeds only when every one was present — an
			// empty list has no failing member, so it succeeds vacuously.
			return Iterator.from(names).reduce(
				(removed, name) => this.#loggers.delete(name) && removed,
				true,
			)
		}
		return this.#loggers.delete(names)
	}
}
