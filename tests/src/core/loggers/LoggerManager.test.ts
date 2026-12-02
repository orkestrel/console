import { createStyler, createTheme, formatRecord, LoggerManager, strip } from '@src/core'
import { describe, expect, it } from 'vitest'
import { createRecorder } from '@orkestrel/test'
import { createRecordingSink, createTestManager } from '../../../setup.js'

// LoggerManager — the event-free registry of named loggers + a convenience fan-out. It
// mints + stores loggers keyed by name (its defaults flowing in unless overridden), looks
// them up, removes them (all / one / a batch under one verb), and broadcasts a one-off log
// to every logger.
// It carries NO emitter — observability is per-logger. Tests use a recording sink + a plain
// styler so every logger's output is captured deterministically.

// A manager whose loggers share one recording sink + a disabled styler — so a fan-out's
// writes are all visible in one place and lines are plain text.

describe('LoggerManager', () => {
	describe('registry — mint, store, look up, count', () => {
		it('mints, stores, and counts a named logger via `register`', () => {
			const { manager } = createTestManager()
			const logger = manager.register('http')
			expect(logger.name).toBe('http')
			expect(manager.count).toBe(1)
			expect(manager.logger('http')).toBe(logger)
		})

		it('returns undefined from `logger(name)` for an unknown name (lenient lookup)', () => {
			const { manager } = createTestManager()
			expect(manager.logger('missing')).toBeUndefined()
		})

		it('lists registered loggers in insertion order via `loggers()`', () => {
			const { manager } = createTestManager()
			manager.register('a')
			manager.register('b')
			manager.register('c')
			expect(manager.loggers().map((logger) => logger.name)).toEqual(['a', 'b', 'c'])
		})

		it('overwrites an existing entry when re-registering the same name (last write wins)', () => {
			const { manager } = createTestManager()
			const first = manager.register('dup')
			const second = manager.register('dup')
			expect(manager.count).toBe(1)
			expect(manager.logger('dup')).toBe(second)
			expect(manager.logger('dup')).not.toBe(first)
		})

		it('flows manager defaults into each logger unless overridden', () => {
			const { manager } = createTestManager('warn')
			const inherited = manager.register('inherits')
			const overridden = manager.register('overrides', { level: 'debug' })
			expect(inherited.level).toBe('warn')
			expect(overridden.level).toBe('debug')
		})

		it('flows theme and format defaults while a register override wins', () => {
			const sink = createRecordingSink()
			const manager = new LoggerManager({
				level: 'debug',
				sink,
				styler: createStyler(),
				theme: createTheme({ levels: { warn: createStyler().bright.magenta.style } }),
				format: () => 'manager format',
			})
			manager.register('formatted').warn('x')
			manager.register('themed', { format: formatRecord }).warn('y')
			expect(sink.calls[0]?.[0]).toBe('manager format')
			const themed = sink.calls[1]?.[0] ?? ''
			expect(themed).toContain('\x1b[95mWARN\x1b[0m')
			expect(strip(themed)).toMatch(/ WARN \[themed\] y$/)
		})

		it('prefers the registry key over an options.name (no key desync)', () => {
			const { manager } = createTestManager()
			const logger = manager.register('canonical', { name: 'other' })
			expect(logger.name).toBe('canonical')
			expect(manager.logger('canonical')).toBe(logger)
			expect(manager.logger('other')).toBeUndefined()
		})
	})

	describe('fan-out', () => {
		it('propagates a formatter throw and leaves later loggers untouched for that call', () => {
			const sink = createRecordingSink()
			const manager = new LoggerManager({ level: 'debug', sink })
			const error = new Error('format failed')
			const first = manager.register('first', {
				format: () => {
					throw error
				},
			})
			const entries = createRecorder()
			const second = manager.register('second', {
				on: {
					entry: entries.handler,
				},
			})
			expect(() => manager.info('halt')).toThrow(error)
			expect(first.entries().map((record) => record.message)).toEqual(['halt'])
			expect(second.entries()).toHaveLength(0)
			expect(entries.count).toBe(0)
			expect(sink.calls).toHaveLength(0)
		})

		it('forwards a log to every registered logger', () => {
			const { manager } = createTestManager()
			const a = manager.register('a')
			const b = manager.register('b')
			manager.info('shared', { n: 1 })
			expect(a.entries().map((record) => record.message)).toEqual(['shared'])
			expect(b.entries().map((record) => record.message)).toEqual(['shared'])
			expect(a.entries()[0]?.context).toEqual({ n: 1 })
		})

		it('gates by each logger level during a fan-out', () => {
			const { manager } = createTestManager('warn')
			const quiet = manager.register('quiet') // inherits warn
			const loud = manager.register('loud', { level: 'debug' })
			manager.info('mid')
			// `info` < warn ⇒ dropped by quiet, kept by loud.
			expect(quiet.entries()).toHaveLength(0)
			expect(loud.entries().map((record) => record.message)).toEqual(['mid'])
		})

		it('forwards all four fan-out verbs to the loggers', () => {
			const { manager } = createTestManager()
			const logger = manager.register('a')
			manager.debug('d')
			manager.info('i')
			manager.warn('w')
			manager.error('e')
			expect(logger.entries().map((record) => record.level)).toEqual([
				'debug',
				'info',
				'warn',
				'error',
			])
		})

		it('treats a fan-out over an empty registry as a no-op', () => {
			const { manager } = createTestManager()
			expect(() => manager.info('nobody')).not.toThrow()
			expect(manager.count).toBe(0)
		})
	})

	describe('removal — all, one, or a batch under one verb', () => {
		it('drops one logger and returns whether it was present via `remove(name)`', () => {
			const { manager } = createTestManager()
			manager.register('a')
			manager.register('b')
			expect(manager.remove('a')).toBe(true)
			expect(manager.remove('a')).toBe(false)
			expect(manager.count).toBe(1)
			expect(manager.logger('a')).toBeUndefined()
		})

		it('drops a batch and returns true when any was removed via `remove(names[])`', () => {
			const { manager } = createTestManager()
			manager.register('a')
			manager.register('b')
			manager.register('c')
			expect(manager.remove(['a', 'b'])).toBe(true)
			expect(manager.count).toBe(1)
			expect(manager.loggers().map((logger) => logger.name)).toEqual(['c'])
			expect(manager.remove(['x', 'y'])).toBe(false)
		})

		it('clears all loggers and returns void via `remove()`', () => {
			const { manager } = createTestManager()
			manager.register('a')
			manager.register('b')
			expect(manager.remove()).toBeUndefined()
			expect(manager.count).toBe(0)
		})

		it('empties the registry via `remove()` with no argument', () => {
			const { manager } = createTestManager()
			manager.register('a')
			manager.remove()
			expect(manager.count).toBe(0)
			expect(manager.loggers()).toHaveLength(0)
		})
	})

	describe('overwrite + removal interplay', () => {
		it('overwrites on re-register so fan-out reaches only the new logger, not the old', () => {
			const { manager } = createTestManager()
			const first = manager.register('dup')
			const second = manager.register('dup') // overwrites
			manager.info('broadcast')
			// Only the surviving (second) logger received the fan-out; the replaced one did not.
			expect(second.entries().map((record) => record.message)).toEqual(['broadcast'])
			expect(first.entries()).toHaveLength(0)
		})

		it('leaves the others registered and reachable by fan-out after removing one name', () => {
			const { manager } = createTestManager()
			const a = manager.register('a')
			const b = manager.register('b')
			manager.remove('a')
			manager.warn('after removal')
			// 'a' was dropped from the registry — fan-out skips it; 'b' still receives.
			expect(a.entries()).toHaveLength(0)
			expect(b.entries().map((record) => record.message)).toEqual(['after removal'])
		})

		it('leaves the returned logger working after `remove(name)` (a held reference keeps working)', () => {
			const { manager } = createTestManager()
			const logger = manager.register('a')
			manager.remove('a')
			// The manager stops tracking it, but the logger object itself is untouched.
			expect(() => logger.info('still alive')).not.toThrow()
			expect(logger.entries().map((record) => record.message)).toEqual(['still alive'])
			expect(logger.emitter.destroyed).toBe(false)
		})

		it('removes nothing and returns true for an empty list via `remove([])`', () => {
			const { manager } = createTestManager()
			manager.register('a')
			expect(manager.remove([])).toBe(true)
			expect(manager.count).toBe(1)
		})

		it('returns false when any name was absent while removing present ones via `remove([names])`', () => {
			const { manager } = createTestManager()
			manager.register('a')
			expect(manager.remove(['a', 'absent'])).toBe(false) // one absent ⇒ the batch did not succeed
			expect(manager.count).toBe(0) // every present name was still removed
		})
	})

	describe('event-free', () => {
		it('exposes no emitter — observability is per-logger', () => {
			const { manager } = createTestManager()
			expect('emitter' in manager).toBe(false)
		})
	})
})
