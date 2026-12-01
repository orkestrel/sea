import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
	buildDistributionCases,
	createDistributionSuite,
	readDistributionOutput,
	runDistributionNode,
	writeDistributionFile,
} from './setupDistribution.js'

const RECOGNITION = `import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const require = createRequire(import.meta.url)
const copies = [
	await import('@orkestrel/sea'),
	require('@orkestrel/sea'),
	await import(pathToFileURL(process.argv[2]).href),
]
assert.equal(new Set(copies.map((entry) => entry.SEAError)).size, copies.length)
assert.equal(new Set(copies.map((entry) => entry.ShellError)).size, copies.length)
for (const owner of copies) {
	const error = new owner.SEAError('STATE', 'failure')
	class Derived extends owner.SEAError {
		name = 'Derived'
	}
	const child = new Derived('STATE', 'failure')
	const lookalike = Object.assign(new Error('failure'), { code: 'STATE' })
	const shell = new owner.ShellError('failure', Buffer.alloc(0), Buffer.alloc(0))
	class ShellDerived extends owner.ShellError {
		name = 'ShellDerived'
	}
	const shellChild = new ShellDerived('failure', Buffer.alloc(0), Buffer.alloc(0))
	const shellPlain = {}
	Object.defineProperty(shellPlain, Symbol.for('@orkestrel/sea.ShellError'), { value: shellPlain })
	const plain = {}
	Object.defineProperty(plain, Symbol.for('@orkestrel/sea.SEAError'), { value: plain })
	for (const reader of copies) {
		assert.equal(reader.isSEAError(error), true)
		assert.equal(reader.isSEAError(child), true)
		assert.equal(reader.isSEAError(lookalike), false)
		assert.equal(reader.isSEAError(new Proxy(error, {})), false)
		assert.equal(reader.isSEAError(plain), false)
		assert.equal(reader.isSEAError(shell), true)
		assert.equal(reader.isShellError(shell), true)
		assert.equal(reader.isShellError(shellChild), true)
		assert.equal(reader.isShellError(lookalike), false)
		assert.equal(reader.isShellError(new Proxy(shell, {})), false)
		assert.equal(reader.isShellError(shellPlain), false)
	}
}
`

const DISTRIBUTION_SUITE = createDistributionSuite()

describe('installed package consumer', () => {
	const cases = buildDistributionCases(DISTRIBUTION_SUITE).map((row) => [row.label, row] as const)

	beforeAll(() => DISTRIBUTION_SUITE.start())

	afterAll(() => DISTRIBUTION_SUITE.destroy())

	it.for(cases)('proves the package %s', async ([, row], context) => {
		const observation = await row.observe(context)
		expect(observation.actual).toStrictEqual(observation.expected)
	})

	it('publishes no browser face this proof cannot drive [requires the registry]', (context) => {
		const faces = DISTRIBUTION_SUITE.read(context).entries.filter((entry) => entry.browsable)
		expect(faces.map((entry) => entry.subpath)).toStrictEqual([])
	})

	it('recognizes branded sea errors across distinct installed copies [requires the registry]', (context) => {
		const stage = DISTRIBUTION_SUITE.read(context)
		const copy = join(stage.consumer, 'node_modules', '@orkestrel', 'sea-copy')
		cpSync(stage.installed, copy, { recursive: true })
		const driver = join(stage.consumer, 'sea-errors.mjs')
		writeDistributionFile(driver, RECOGNITION)
		const result = runDistributionNode(
			[driver, join(copy, 'dist/src/server/index.js')],
			stage.consumer,
		)
		expect(readDistributionOutput(result)).toBe('')
		expect(result.status).toBe(0)
	})
})
