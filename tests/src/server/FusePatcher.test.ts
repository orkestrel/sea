import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { captureError } from '@orkestrel/test'
import { FusePatcher, isSEAError } from '@src/server'
import { buildSEAFuseFixture, withTestDir } from '../../setupServer.js'

describe('FusePatcher', () => {
	describe('execute', () => {
		it('flips an unset fuse from :0 to :1', () => {
			return withTestDir({}, (scratch) => {
				const path = join(scratch.path, 'app.exe')
				writeFileSync(path, buildSEAFuseFixture('MY_FUSE', ':0'))

				new FusePatcher({ executable: path, fuse: 'MY_FUSE' }).execute()

				expect(scratch.read('app.exe')?.includes('MY_FUSE:1')).toBe(true)
			})
		})

		it('is a no-op when the fuse is already flipped to :1', () => {
			return withTestDir({}, (scratch) => {
				const path = join(scratch.path, 'app.exe')
				const buffer = buildSEAFuseFixture('MY_FUSE', ':1')
				writeFileSync(path, buffer)

				new FusePatcher({ executable: path, fuse: 'MY_FUSE' }).execute()

				expect(Buffer.compare(readFileSync(path), buffer)).toBe(0)
			})
		})

		it('is idempotent when executed twice', () => {
			return withTestDir({}, (scratch) => {
				const path = join(scratch.path, 'app.exe')
				writeFileSync(path, buildSEAFuseFixture('MY_FUSE', ':0'))
				const patcher = new FusePatcher({ executable: path, fuse: 'MY_FUSE' })

				patcher.execute()
				patcher.execute()

				expect(scratch.read('app.exe')?.includes('MY_FUSE:1')).toBe(true)
			})
		})

		it('restarts its search offset when a later execute finds the fuse near the start', () => {
			return withTestDir({}, (scratch) => {
				const path = join(scratch.path, 'app.exe')
				// Place the fuse past the first 64 MB search chunk, so the first execute ends with a nonzero offset.
				writeFileSync(
					path,
					Buffer.concat([
						Buffer.alloc(64 * 1024 * 1024 + 8),
						Buffer.from('MY_FUSE', 'utf-8'),
						Buffer.from(':0', 'utf-8'),
					]),
				)
				const patcher = new FusePatcher({ executable: path, fuse: 'MY_FUSE' })
				patcher.execute()
				expect(readFileSync(path).includes('MY_FUSE:1')).toBe(true)

				// A short file whose fuse sits at the start is missed when the spent offset is kept.
				writeFileSync(path, buildSEAFuseFixture('MY_FUSE', ':0'))
				patcher.execute()

				expect(scratch.read('app.exe')?.includes('MY_FUSE:1')).toBe(true)
			})
		})

		it('throws SEAError code FUSE for an unexpected sentinel value', () => {
			return withTestDir({}, (scratch) => {
				const path = join(scratch.path, 'app.exe')
				writeFileSync(path, buildSEAFuseFixture('MY_FUSE', ':X'))

				const error = captureError(() => {
					new FusePatcher({ executable: path, fuse: 'MY_FUSE' }).execute()
				})

				expect(isSEAError(error) && error.code === 'FUSE').toBe(true)
			})
		})

		it('throws SEAError code FUSE when the sentinel is not found', () => {
			return withTestDir({}, (scratch) => {
				const path = join(scratch.path, 'app.exe')
				writeFileSync(path, Buffer.from('no fuse token here at all'))

				const error = captureError(() => {
					new FusePatcher({ executable: path, fuse: 'MY_FUSE' }).execute()
				})

				expect(isSEAError(error) && error.code === 'FUSE').toBe(true)
			})
		})

		it('throws SEAError code FUSE when the value after the fuse cannot be read', () => {
			return withTestDir({}, (scratch) => {
				const path = join(scratch.path, 'app.exe')
				writeFileSync(path, Buffer.from('MY_FUSE:'))

				const error = captureError(() => {
					new FusePatcher({ executable: path, fuse: 'MY_FUSE' }).execute()
				})

				expect(isSEAError(error) && error.code === 'FUSE').toBe(true)
			})
		})
	})

	describe('options', () => {
		it.each([
			['a missing executable', { fuse: 'MY_FUSE' }],
			['a missing fuse', { executable: 'app.exe' }],
			['a non-string fuse', { executable: 'app.exe', fuse: 7 }],
		])('refuses %s with code STATE', (_label, options) => {
			const error = captureError(() => {
				Reflect.construct(FusePatcher, [options])
			})

			expect(isSEAError(error) && error.code === 'STATE').toBe(true)
		})
	})
})
