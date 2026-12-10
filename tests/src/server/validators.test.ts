import { describe, expect, it } from 'vitest'
import { isChunkSize, isExecutableFormat } from '@src/server'

describe('validators', () => {
	describe('isChunkSize', () => {
		it.each([
			[4194304, true],
			[1, true],
			[0, false],
			[-1, false],
			[1.5, false],
			[Number.NaN, false],
			[Number.POSITIVE_INFINITY, false],
		])('classifies %j as %s', (value, expected) => {
			expect(isChunkSize(value)).toBe(expected)
		})

		it('rejects every non-number value', () => {
			for (const value of ['4', undefined, null, {}, [4], true]) {
				expect(isChunkSize(value)).toBe(false)
			}
		})
	})

	describe('isExecutableFormat', () => {
		it.each([
			['pe', true],
			['elf', true],
			['macho', true],
			['coff', false],
			['PE', false],
			['', false],
		])('classifies %j as %s', (value, expected) => {
			expect(isExecutableFormat(value)).toBe(expected)
		})

		it('rejects every non-string value', () => {
			for (const value of [undefined, null, 0, {}, ['pe']]) {
				expect(isExecutableFormat(value)).toBe(false)
			}
		})
	})
})
