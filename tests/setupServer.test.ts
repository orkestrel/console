import { createRecorder, parseMatrix } from '@orkestrel/test'
import { Progress, Spinner } from '@src/core'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createRecordingSink } from './setup.js'
import {
	appendMatrixConflict,
	applyProgressEvent,
	applySpinnerEvent,
	arrangeProgressState,
	buildMatrixSubjects,
	CONSOLE_ERROR_BRAND_SOURCE,
	createOverloadProbe,
	createStreamTarget,
	createWriteProbe,
	dropMatrixRow,
	fileExists,
	readRepoFile,
	replaceMatrixOutcome,
	replaceMatrixToday,
	replaceMatrixWhy,
	runNodeScript,
	selectMatrixSurface,
	StreamFixture,
	WORKSPACE_ROOT,
} from './setupServer.js'

describe('WORKSPACE_ROOT', () => {
	it('names the real repository root, independent of readRepoFile and fileExists', () => {
		// A second route: read the manifest directly with node:fs rather than through readRepoFile or
		// fileExists, so the assertion cannot pass merely because those two helpers agree with
		// each other.
		const manifestText = readFileSync(join(WORKSPACE_ROOT, 'package.json'), 'utf8')
		const manifest: unknown = JSON.parse(manifestText)
		expect(manifest).toMatchObject({ name: '@orkestrel/console' })
	})
})

describe('readRepoFile', () => {
	it('reads a real repo-relative file, matching a direct node:fs read', () => {
		const expected = readFileSync(join(WORKSPACE_ROOT, 'package.json'), 'utf8')
		expect(readRepoFile('package.json')).toBe(expected)
	})

	it('throws for a path that does not exist, as node:fs itself would', () => {
		expect(() => readRepoFile('tests/does-not-exist-anywhere.txt')).toThrow(/ENOENT|no such file/)
	})
})

describe('fileExists', () => {
	it('reports true for a real file the repository ships', () => {
		expect(fileExists('package.json')).toBe(true)
	})

	it('reports false for a path that does not exist', () => {
		expect(fileExists('tests/does-not-exist-anywhere.txt')).toBe(false)
	})
})

describe('createStreamTarget', () => {
	it('defaults to a non-TTY target with no columns, and records every write', () => {
		const { target, writes } = createStreamTarget()
		expect(target.isTTY).toBe(false)
		expect('columns' in target).toBe(false)

		const accepted = target.write('first chunk')
		target.write('second chunk')

		expect(accepted).toBe(true)
		expect(writes.calls).toEqual([['first chunk'], ['second chunk']])
	})

	it('carries the requested isTTY and columns', () => {
		const { target } = createStreamTarget({ isTTY: true, columns: 80 })
		expect(target.isTTY).toBe(true)
		expect(target.columns).toBe(80)
	})
})

describe('createWriteProbe', () => {
	it('defaults to backpressure true and records each written string chunk', () => {
		const probe = createWriteProbe()
		const accepted = probe.write('plain chunk')
		expect(accepted).toBe(true)
		expect(probe.texts).toEqual(['plain chunk'])
	})

	it('decodes a Uint8Array chunk to its utf-8 text', () => {
		const probe = createWriteProbe()
		const bytes = new TextEncoder().encode('encoded chunk')
		probe.write(bytes)
		expect(probe.texts).toEqual(['encoded chunk'])
	})

	it('returns the configured backpressure value', () => {
		const probe = createWriteProbe(false)
		expect(probe.write('chunk')).toBe(false)
	})
})

describe('createOverloadProbe', () => {
	it('defaults to backpressure true, decodes chunks, and records no callback with none supplied', () => {
		const probe = createOverloadProbe()
		const accepted = probe.write('plain chunk')
		expect(accepted).toBe(true)
		expect(probe.texts).toEqual(['plain chunk'])
		expect(probe.encodings).toEqual([undefined])
		expect(probe.callbacks).toBe(0)
	})

	it('records a string encoding at the 2nd argument and invokes a 3rd-argument callback', () => {
		const probe = createOverloadProbe()
		const invoked = createRecorder()
		probe.write('chunk', 'utf8', invoked.handler)
		expect(probe.encodings).toEqual(['utf8'])
		expect(invoked.count).toBeGreaterThan(0)
		expect(probe.callbacks).toBe(1)
	})

	it('invokes a callback passed as the 2nd argument, recording no encoding', () => {
		const probe = createOverloadProbe()
		const invoked = createRecorder()
		probe.write('chunk', invoked.handler)
		expect(probe.encodings).toEqual([undefined])
		expect(invoked.count).toBeGreaterThan(0)
		expect(probe.callbacks).toBe(1)
	})

	it('returns the configured backpressure value', () => {
		const probe = createOverloadProbe(false)
		expect(probe.write('chunk')).toBe(false)
	})
})

describe('StreamFixture', () => {
	it('exposes mutable columns and isTTY while recording written lines', () => {
		const fixture = new StreamFixture()
		expect(fixture.columns).toBe(100)
		expect(fixture.isTTY).toBe(true)
		fixture.columns = 64
		fixture.isTTY = false
		expect(fixture.write('chunk')).toBe(true)
		expect(fixture.columns).toBe(64)
		expect(fixture.isTTY).toBe(false)
		expect(fixture.writes.calls).toStrictEqual([['chunk']])
	})
})

describe('runNodeScript', () => {
	it('executes a Node script in the requested directory and captures its status and output', () => {
		const scratch = mkdtempSync(join(tmpdir(), 'setup-server-'))
		try {
			const script = join(scratch, 'probe.mjs')
			writeFileSync(script, 'process.stdout.write("ready\\n")\n')
			const result = runNodeScript(script, scratch)
			expect(result.status).toBe(0)
			expect(result.output).toContain('ready')
			expect(CONSOLE_ERROR_BRAND_SOURCE).toContain('isConsoleError')
		} finally {
			rmSync(scratch, { force: true, recursive: true })
		}
	})
})

describe('matrix helpers', () => {
	const sampleMatrix = parseMatrix(
		'demo',
		[
			'# Demo',
			'',
			'Which rule applies?',
			'',
			'## Reading',
			'',
			'- One row per combination.',
			'',
			'## Axes',
			'',
			'| column  | part      | from             |',
			'| ------- | --------- | ---------------- |',
			'| surface | condition | alpha or beta    |',
			'| flag    | condition | true or false    |',
			'| result  | outcome   | ok or fail       |',
			'',
			'## Rules',
			'',
			'| id     | surface | flag  | result | why        | state | today |',
			'| ------ | ------- | ----- | ------ | ---------- | ----- | ----- |',
			'| demo-1 | alpha   | true  | ok     | Alpha ok.  | holds |       |',
			'| demo-2 | beta    | false | fail   | Beta fail. | holds |       |',
		].join('\n'),
	)

	it('filters rows to one surface via selectMatrixSurface', () => {
		const onlyAlpha = selectMatrixSurface(sampleMatrix, 'alpha')
		expect(onlyAlpha.rows.map((row) => row.id)).toStrictEqual(['demo-1'])
	})

	it('removes one row via dropMatrixRow without mutating the source', () => {
		const dropped = dropMatrixRow(sampleMatrix, 'demo-1')
		expect(dropped.rows.map((row) => row.id)).toStrictEqual(['demo-2'])
		expect(sampleMatrix.rows).toHaveLength(2)
	})

	it('replaces an existing or missing outcome via replaceMatrixOutcome', () => {
		const updated = replaceMatrixOutcome(sampleMatrix, 'demo-1', 'result', 'fail')
		expect(updated.rows[0]?.outcomes).toStrictEqual([{ key: 'result', value: 'fail' }])
		const added = replaceMatrixOutcome(sampleMatrix, 'demo-1', 'extra', 'yes')
		expect(added.rows[0]?.outcomes).toStrictEqual([
			{ key: 'result', value: 'ok' },
			{ key: 'extra', value: 'yes' },
		])
	})

	it('updates or clears the today field via replaceMatrixToday', () => {
		const withToday = replaceMatrixToday(sampleMatrix, 'demo-1', 'pending')
		expect(withToday.rows[0]?.today).toBe('pending')
		const cleared = replaceMatrixToday(withToday, 'demo-1', undefined)
		expect(cleared.rows[0]?.today).toBeUndefined()
	})

	it('updates row prose via replaceMatrixWhy', () => {
		const edited = replaceMatrixWhy(sampleMatrix, 'demo-2', 'Updated rationale.')
		expect(edited.rows[1]?.why).toBe('Updated rationale.')
	})

	it('appends a conflicting row via appendMatrixConflict and throws on missing source id', () => {
		const conflicted = appendMatrixConflict(sampleMatrix, 'demo-1', 'result', 'fail')
		expect(conflicted.rows).toHaveLength(3)
		expect(conflicted.rows[2]?.id).toBe('demo-3')
		expect(conflicted.rows[2]?.outcomes).toStrictEqual([{ key: 'result', value: 'fail' }])
		expect(() => appendMatrixConflict(sampleMatrix, 'demo-999', 'result', 'fail')).toThrow(
			/unknown matrix row/i,
		)
	})

	it('synthesizes one matching subject per row via buildMatrixSubjects', () => {
		expect(buildMatrixSubjects(sampleMatrix)).toStrictEqual([
			{ surface: 'alpha', flag: true },
			{ surface: 'beta', flag: false },
		])
	})
})

describe('state scenario helpers', () => {
	it('arranges and drives Progress transitions via arrangeProgressState and applyProgressEvent', () => {
		const active = new Progress({ total: 100, sink: createRecordingSink() })
		arrangeProgressState(active, 'active')
		applyProgressEvent(active, 'update', 40)
		expect(active.active).toBe(true)
		expect(active.current).toBe(40)
		applyProgressEvent(active, 'succeed')
		expect(active.active).toBe(false)
		expect(active.succeeded).toBe(true)

		const failed = new Progress({ total: 100, sink: createRecordingSink() })
		arrangeProgressState(failed, 'failed')
		expect(failed.active).toBe(false)
		expect(failed.succeeded).toBe(false)

		const succeeded = new Progress({ total: 100, sink: createRecordingSink() })
		arrangeProgressState(succeeded, 'succeeded')
		expect(succeeded.succeeded).toBe(true)

		const failing = new Progress({ total: 100, sink: createRecordingSink() })
		applyProgressEvent(failing, 'fail')
		expect(failing.active).toBe(false)
		expect(failing.succeeded).toBe(false)
	})

	it('drives Spinner events via applySpinnerEvent', () => {
		const spinner = new Spinner({ interval: 60_000, sink: createRecordingSink() })
		applySpinnerEvent(spinner, 'start')
		expect(spinner.active).toBe(true)
		applySpinnerEvent(spinner, 'update', 'working')
		expect(spinner.message).toBe('working')
		applySpinnerEvent(spinner, 'tick')
		applySpinnerEvent(spinner, 'succeed', 'done')
		expect(spinner.active).toBe(false)
		applySpinnerEvent(spinner, 'fail', 'err')
		applySpinnerEvent(spinner, 'stop')
		applySpinnerEvent(spinner, 'destroy')
		expect(spinner.active).toBe(false)
	})
})

// Mutation control (recorded, not left in place): case "reads a real repo-relative file, matching
// a direct node:fs read" was broken by appending an extra character to `expected` after the
// node:fs read, then the case failed at the `expect(readRepoFile('package.json')).toBe(expected)`
// line with a string mismatch. The edit was reverted before this file was saved.
