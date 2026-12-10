import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { captureError } from '@orkestrel/test'
import { FileAppender, isSEAError } from '@src/server'
import { withTestDir } from '../../setupServer.js'

describe('FileAppender', () => {
	describe('execute', () => {
		it('appends the whole source to the target', async () => {
			await withTestDir({ 'target.bin': 'head-', 'source.bin': 'tail' }, (scratch) => {
				new FileAppender({
					target: join(scratch.path, 'target.bin'),
					source: join(scratch.path, 'source.bin'),
				}).execute()

				expect(scratch.read('target.bin')).toBe('head-tail')
			})
		})

		it('appends every chunk when the source is larger than one chunk', async () => {
			await withTestDir({ 'target.bin': '', 'source.bin': 'abcdefghij' }, (scratch) => {
				new FileAppender({
					target: join(scratch.path, 'target.bin'),
					source: join(scratch.path, 'source.bin'),
					chunk: 3,
				}).execute()

				expect(scratch.read('target.bin')).toBe('abcdefghij')
			})
		})

		it('appends nothing for an empty source', async () => {
			await withTestDir({ 'target.bin': 'kept', 'source.bin': '' }, (scratch) => {
				new FileAppender({
					target: join(scratch.path, 'target.bin'),
					source: join(scratch.path, 'source.bin'),
				}).execute()

				expect(scratch.read('target.bin')).toBe('kept')
			})
		})

		it('creates the target when it does not exist', async () => {
			await withTestDir({ 'source.bin': 'fresh' }, (scratch) => {
				new FileAppender({
					target: join(scratch.path, 'created.bin'),
					source: join(scratch.path, 'source.bin'),
				}).execute()

				expect(scratch.read('created.bin')).toBe('fresh')
			})
		})

		it('restarts from byte zero when executed twice', async () => {
			await withTestDir({ 'target.bin': '', 'source.bin': 'abc' }, (scratch) => {
				const appender = new FileAppender({
					target: join(scratch.path, 'target.bin'),
					source: join(scratch.path, 'source.bin'),
					chunk: 2,
				})
				appender.execute()
				appender.execute()

				expect(scratch.read('target.bin')).toBe('abcabc')
			})
		})
	})

	describe('options', () => {
		it.each([
			['a missing target', { source: 'source.bin' }],
			['a missing source', { target: 'target.bin' }],
			['a non-string target', { target: 1, source: 'source.bin' }],
			['a zero chunk', { target: 'target.bin', source: 'source.bin', chunk: 0 }],
			['a fractional chunk', { target: 'target.bin', source: 'source.bin', chunk: 1.5 }],
			['a negative chunk', { target: 'target.bin', source: 'source.bin', chunk: -4 }],
		])('refuses %s with code STATE', (_label, options) => {
			const error = captureError(() => {
				Reflect.construct(FileAppender, [options])
			})

			expect(isSEAError(error) && error.code === 'STATE').toBe(true)
		})
	})
})
