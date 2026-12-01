// The artifact a consumer installs, measured rather than described. This workspace
// is packed and installed into a throwaway consumer, and every following claim is read
// off that installed tree: the exports map it publishes, the declarations it ships,
// and the module objects a real runtime hands a consumer. Nothing here names this
// package, one of its exports, or how many there are, so the proof stays true as
// the published surface moves.

import { executeNodeScript } from '@orkestrel/test/server'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
	buildDistributionCases,
	checkDistributionBrowser,
	createDistributionSuite,
} from './setupDistribution.js'
import { CONSOLE_ERROR_BRAND_SOURCE } from './setupServer.js'

const DISTRIBUTION_SUITE = createDistributionSuite()

describe('installed package consumer', () => {
	const cases = buildDistributionCases(DISTRIBUTION_SUITE).map((row) => [row.label, row] as const)

	beforeAll(() => DISTRIBUTION_SUITE.start())

	afterAll(() => DISTRIBUTION_SUITE.destroy())

	it.for(cases)('proves the package %s', async ([, row], context) => {
		const observation = await row.observe(context)
		expect(observation.actual).toStrictEqual(observation.expected)
	})

	it('publishes what it declares to a real browser [requires a browser]', async (context) => {
		expect(await checkDistributionBrowser(DISTRIBUTION_SUITE.read(context), context)).toStrictEqual(
			[],
		)
	})

	it('recognizes branded errors across packed copies and refuses imitations [requires the registry]', (context) => {
		const stage = DISTRIBUTION_SUITE.read(context)
		const script = join(stage.consumer, 'errors.mjs')
		writeFileSync(script, CONSOLE_ERROR_BRAND_SOURCE)
		const result = executeNodeScript(script, { directory: stage.consumer })
		expect(result.output).toBe('')
		expect(result.status).toBe(0)
	})
})
