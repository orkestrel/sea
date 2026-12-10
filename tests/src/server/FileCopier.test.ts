import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { captureError } from '@orkestrel/test'
import { FileCopier, isSEAError } from '@src/server'
import { withTestDir } from '../../setupServer.js'

describe('FileCopier', () => {
	describe('execute', () => {
		it('copies a range from a nonzero start', async () => {
			await withTestDir({}, (scratch) => {
				const sourcePath = join(scratch.path, 'source.bin')
				const targetPath = join(scratch.path, 'target.bin')
				writeFileSync(sourcePath, Buffer.from('0123456789abcdefghij', 'utf-8'))
				writeFileSync(targetPath, Buffer.alloc(0))

				const source = openSync(sourcePath, 'r')
				const target = openSync(targetPath, 'w')
				try {
					new FileCopier({ source, target, start: 5, length: 6 }).execute()
				} finally {
					closeSync(source)
					closeSync(target)
				}

				expect(scratch.read('target.bin')).toBe('56789a')
			})
		})

		it('copies a partial length shorter than the source', async () => {
			await withTestDir({}, (scratch) => {
				const sourcePath = join(scratch.path, 'source.bin')
				const targetPath = join(scratch.path, 'target.bin')
				writeFileSync(sourcePath, Buffer.from('the quick brown fox', 'utf-8'))
				writeFileSync(targetPath, Buffer.alloc(0))

				const source = openSync(sourcePath, 'r')
				const target = openSync(targetPath, 'w')
				try {
					new FileCopier({ source, target, start: 0, length: 3 }).execute()
				} finally {
					closeSync(source)
					closeSync(target)
				}

				expect(scratch.read('target.bin')).toBe('the')
			})
		})

		it('is a no-op when length is 0', async () => {
			await withTestDir({}, (scratch) => {
				const sourcePath = join(scratch.path, 'source.bin')
				const targetPath = join(scratch.path, 'target.bin')
				writeFileSync(sourcePath, Buffer.from('anything', 'utf-8'))
				writeFileSync(targetPath, Buffer.alloc(0))

				const source = openSync(sourcePath, 'r')
				const target = openSync(targetPath, 'w')
				try {
					new FileCopier({ source, target, start: 2, length: 0 }).execute()
				} finally {
					closeSync(source)
					closeSync(target)
				}

				expect(readFileSync(targetPath).length).toBe(0)
			})
		})

		it('spans multiple chunks when the range exceeds chunk size', async () => {
			await withTestDir({}, (scratch) => {
				const sourcePath = join(scratch.path, 'source.bin')
				const targetPath = join(scratch.path, 'target.bin')
				const content = Buffer.from('abcdefghijklmnopqrstuvwxyz', 'utf-8')
				writeFileSync(sourcePath, content)
				writeFileSync(targetPath, Buffer.alloc(0))

				const source = openSync(sourcePath, 'r')
				const target = openSync(targetPath, 'w')
				try {
					// chunk 4 forces the read and write loop to iterate over the 13-byte range from offset 3
					new FileCopier({ source, target, start: 3, length: 13, chunk: 4 }).execute()
				} finally {
					closeSync(source)
					closeSync(target)
				}

				expect(scratch.read('target.bin')).toBe(content.subarray(3, 16).toString('utf-8'))
			})
		})

		it('restarts its cursor and remaining count on each execute', async () => {
			await withTestDir({}, (scratch) => {
				const sourcePath = join(scratch.path, 'source.bin')
				const targetPath = join(scratch.path, 'target.bin')
				writeFileSync(sourcePath, Buffer.from('0123456789abcdefghij', 'utf-8'))
				writeFileSync(targetPath, Buffer.alloc(0))

				const source = openSync(sourcePath, 'r')
				const target = openSync(targetPath, 'w')
				try {
					const copier = new FileCopier({ source, target, start: 5, length: 6, chunk: 4 })
					copier.execute()
					copier.execute()
				} finally {
					closeSync(source)
					closeSync(target)
				}

				// A second run that kept the spent cursor would copy nothing and leave `56789a` once.
				expect(scratch.read('target.bin')).toBe('56789a56789a')
			})
		})

		it('throws SEAError code OUTPUT when the source ends before length bytes are copied', async () => {
			await withTestDir({}, (scratch) => {
				const sourcePath = join(scratch.path, 'source.bin')
				const targetPath = join(scratch.path, 'target.bin')
				writeFileSync(sourcePath, Buffer.from('short', 'utf-8'))
				writeFileSync(targetPath, Buffer.alloc(0))

				const source = openSync(sourcePath, 'r')
				const target = openSync(targetPath, 'w')
				try {
					const error = captureError(() => {
						new FileCopier({ source, target, start: 0, length: 50, chunk: 4 }).execute()
					})

					expect(isSEAError(error) && error.code === 'OUTPUT').toBe(true)
				} finally {
					closeSync(source)
					closeSync(target)
				}
			})
		})
	})

	describe('options', () => {
		it.each([
			['a missing source', { target: 1, start: 0, length: 1 }],
			['a missing target', { source: 1, start: 0, length: 1 }],
			['a non-number start', { source: 1, target: 2, start: '0', length: 1 }],
			['a non-number length', { source: 1, target: 2, start: 0, length: '1' }],
			['a zero chunk', { source: 1, target: 2, start: 0, length: 1, chunk: 0 }],
			['a fractional chunk', { source: 1, target: 2, start: 0, length: 1, chunk: 2.5 }],
		])('refuses %s with code STATE', (_label, options) => {
			const error = captureError(() => {
				Reflect.construct(FileCopier, [options])
			})

			expect(isSEAError(error) && error.code === 'STATE').toBe(true)
		})
	})
})
