import {
	appendMatrixConflict,
	buildMatrixSubjects,
	collectMatrixOwed,
	dropMatrixRow,
	renderMatrixFindings,
	replaceMatrixOutcome,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import {
	appendRawSEAMatrixRow,
	appendRawSigningMatrixRow,
	collectSigningCases,
	readSEAMatrix,
	readSigningMatrix,
	SEA_OPERATIONS,
	SEA_SPOKEN_RULES,
	SEA_STATES,
	SIGNING_DIGESTS,
	SIGNING_PASSWORDS,
	SIGNING_SOURCES,
	SIGNING_SPOKEN_RULES,
	SIGNING_TIMESTAMPS,
} from './setupServer.js'

const SEA_MATRIX = readSEAMatrix()
const SIGNING_MATRIX = readSigningMatrix()

describe('sea lifecycle transition matrix proofs', () => {
	it('passes structural validation and has zero conflicts across ruled and today', () => {
		const findings = scanMatrix(SEA_MATRIX)

		expect(SEA_MATRIX.findings).toEqual([])
		expect(SEA_MATRIX.rows).toHaveLength(5)
		expect(renderMatrixFindings(findings)).toBe('')
		expect(findings).toEqual([])
		expect(collectMatrixOwed([SEA_MATRIX])).toEqual([])
	})

	it('proves state-event completeness, determinism, reachability, terminal immutability, and zero sinks', () => {
		const ruled = scanMatrixTransitions(SEA_MATRIX, {
			states: [...SEA_STATES],
			events: [...SEA_OPERATIONS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'ruled',
		})
		const today = scanMatrixTransitions(SEA_MATRIX, {
			states: [...SEA_STATES],
			events: [...SEA_OPERATIONS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(renderMatrixFindings(ruled)).toBe('')
		expect(renderMatrixFindings(today)).toBe('')
		expect(ruled).toEqual([])
		expect(today).toEqual([])
	})

	it('covers every declared SEA state and event in condition columns', () => {
		const missingStates = scanMatrixUnlisted(SEA_MATRIX, 'from', [...SEA_STATES])
		const missingEvents = scanMatrixUnlisted(SEA_MATRIX, 'event', [...SEA_OPERATIONS])

		expect(renderMatrixFindings(missingStates)).toBe('')
		expect(renderMatrixFindings(missingEvents)).toBe('')
		expect(missingStates).toEqual([])
		expect(missingEvents).toEqual([])
	})

	it('grounds every SEA rationale sentence in matching condition checks', () => {
		const findings = scanMatrixSpoken(SEA_MATRIX, SEA_SPOKEN_RULES)

		expect(renderMatrixFindings(findings)).toBe('')
		expect(findings).toEqual([])
	})
})

describe('signing multi-axis decision matrix proofs', () => {
	it('passes structural validation and covers every declared signing catalog value', () => {
		const findings = scanMatrix(SIGNING_MATRIX)

		expect(SIGNING_MATRIX.findings).toEqual([])
		expect(SIGNING_MATRIX.rows).toHaveLength(9)
		expect(renderMatrixFindings(findings)).toBe('')
		expect(findings).toEqual([])
		expect(collectMatrixOwed([SIGNING_MATRIX])).toEqual([])
		expect(scanMatrixUnlisted(SIGNING_MATRIX, 'source', [...SIGNING_SOURCES])).toEqual([])
		expect(scanMatrixUnlisted(SIGNING_MATRIX, 'password', [...SIGNING_PASSWORDS])).toEqual([])
		expect(scanMatrixUnlisted(SIGNING_MATRIX, 'timestamp', [...SIGNING_TIMESTAMPS])).toEqual([])
		expect(scanMatrixUnlisted(SIGNING_MATRIX, 'digest', [...SIGNING_DIGESTS])).toEqual([])
		expect(scanMatrixSpoken(SIGNING_MATRIX, SIGNING_SPOKEN_RULES)).toEqual([])
	})

	it('reaches every signing rule row and verifies all 192 buildSignCommand cases', () => {
		const subjects = buildMatrixSubjects({
			source: SIGNING_SOURCES,
			password: SIGNING_PASSWORDS,
			timestamp: SIGNING_TIMESTAMPS,
			digest: SIGNING_DIGESTS,
		})
		const cases = collectSigningCases()

		expect(cases).toHaveLength(192)
		expect(renderMatrixFindings(scanMatrixIdle(SIGNING_MATRIX, subjects, 'today'))).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(SIGNING_MATRIX, subjects, 'verdict', 'today')),
		).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(SIGNING_MATRIX, subjects, 'authFlag', 'today')),
		).toBe('')
		expect(
			renderMatrixFindings(scanMatrixSilent(SIGNING_MATRIX, subjects, 'timeFlag', 'today')),
		).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(SIGNING_MATRIX, cases, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(SIGNING_MATRIX, cases, 'ruled'))).toBe('')
	})
})

describe('sea and signing matrix planted negative controls', () => {
	it('catches a dropped transition row through scanMatrixTransitions', () => {
		const mutated = dropMatrixRow(SEA_MATRIX, 'sea-1')
		const findings = scanMatrixTransitions(mutated, {
			states: [...SEA_STATES],
			events: [...SEA_OPERATIONS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(findings.some((finding) => finding.detail.includes('missing transition cell'))).toBe(
			true,
		)
	})

	it('catches a planted outcome conflict through scanMatrix and scanMatrixTransitions', () => {
		const mutated = appendMatrixConflict(SEA_MATRIX, 'sea-1', 'to', 'error', 'sea-999')
		const staticFindings = scanMatrix(mutated)
		const transitionFindings = scanMatrixTransitions(mutated, {
			states: [...SEA_STATES],
			events: [...SEA_OPERATIONS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(staticFindings.some((finding) => finding.rule === 'conflict')).toBe(true)
		expect(
			transitionFindings.some((finding) => finding.detail.includes('conflicting transitions')),
		).toBe(true)
	})

	it('catches an unreachable state through scanMatrixTransitions', () => {
		const mutated = appendRawSEAMatrixRow(
			'| sea-999 | orphan | executeValid | orphan | built | Orphaned state loop. | holds | |',
		)
		const findings = scanMatrixTransitions(mutated, {
			states: [...SEA_STATES, 'orphan'],
			events: [...SEA_OPERATIONS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(
			findings.some((finding) => finding.detail.includes('state is unreachable from initial')),
		).toBe(true)
	})

	it('catches a terminal-state exit through scanMatrixTransitions', () => {
		const mutated = replaceMatrixOutcome(SEA_MATRIX, 'sea-5', 'to', 'idle')
		const findings = scanMatrixTransitions(mutated, {
			states: [...SEA_STATES],
			events: [...SEA_OPERATIONS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(
			findings.some((finding) => finding.detail.includes('terminal state transitions to idle')),
		).toBe(true)
	})

	it('catches a non-terminal sink state through scanMatrixTransitions', () => {
		const withSink = appendRawSEAMatrixRow(
			`| sea-4 | idle | destroy | sink | destroyed | Enters sink state. | holds | |\n| sea-6 | done | destroy | destroyed | destroyed | Enters destroyed from done. | holds | |\n| sea-7 | error | destroy | destroyed | destroyed | Enters destroyed from error. | holds | |\n| sea-8 | destroyed | destroy | destroyed | destroyed | Remains destroyed. | holds | |\n| sea-9 | sink | ${SEA_OPERATIONS.join(' \\| ')} | sink | destroyed | Loops inside sink state. | holds | |`,
			['sea-4'],
		)
		const findings = scanMatrixTransitions(withSink, {
			states: [...SEA_STATES, 'sink'],
			events: [...SEA_OPERATIONS],
			initial: ['idle'],
			terminal: ['destroyed'],
			time: 'today',
		})

		expect(
			findings.some(
				(finding) =>
					finding.id === 'sink' &&
					finding.detail.includes('reachable non-terminal state has no outgoing exit'),
			),
		).toBe(true)
	})

	it('catches a dropped signing row and ungrounded signing rationale', () => {
		const dropped = dropMatrixRow(SIGNING_MATRIX, 'signing-1')
		const caseFindings = scanMatrixCases(dropped, collectSigningCases(), 'today')
		const mutated = appendRawSigningMatrixRow(
			'| signing-999 | | | | | rejectedSource | omitted | omitted | When digest is bad, signing refuses. | holds | |',
		)
		const spokenFindings = scanMatrixSpoken(mutated, SIGNING_SPOKEN_RULES)

		expect(caseFindings.some((finding) => finding.rule === 'outcome')).toBe(true)
		expect(
			spokenFindings.some(
				(finding) => finding.id === 'signing-999' && finding.rule === 'condition',
			),
		).toBe(true)
	})

	it('catches an unlisted catalog value through scanMatrixUnlisted', () => {
		const findings = scanMatrixUnlisted(SEA_MATRIX, 'event', [...SEA_OPERATIONS, 'sign'])

		expect(findings).toEqual([{ id: 'sign', rule: 'column', detail: 'no row names it as a event' }])
	})
})
