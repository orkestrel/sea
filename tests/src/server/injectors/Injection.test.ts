import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { captureError } from '@orkestrel/test'
import { Injection, isSEAError } from '@src/server'
import {
	buildElfFixture,
	buildMachoFixture,
	createInjectorOptions,
	findElfNotes,
	findMachoSection,
	parseMachoSegments,
	withTestDir,
} from '../../../setupServer.js'

describe('Injection', () => {
	describe('format', () => {
		it('reads the format from the executable and injects an ELF note', async () => {
			await withTestDir({}, async (scratch) => {
				const executable = join(scratch.path, 'test')
				const blob = join(scratch.path, 'blob.bin')
				writeFileSync(executable, buildElfFixture())
				scratch.write('blob.bin', 'elf payload')

				new Injection(createInjectorOptions({ executable, blob })).execute()

				expect(findElfNotes(readFileSync(executable), 'NODE_SEA')).toHaveLength(1)
			})
		})

		it('refuses a file shorter than four bytes at construction with code FORMAT', async () => {
			await withTestDir({}, async (scratch) => {
				const executable = join(scratch.path, 'short.exe')
				const blob = join(scratch.path, 'blob.bin')
				writeFileSync(executable, Buffer.from('MZ', 'utf-8'))
				scratch.write('blob.bin', 'blob')

				const error = captureError(() => {
					Reflect.construct(Injection, [createInjectorOptions({ executable, blob })])
				})

				expect(isSEAError(error) && error.code === 'FORMAT').toBe(true)
			})
		})

		it('refuses unknown magic bytes at construction with code FORMAT', async () => {
			await withTestDir({}, async (scratch) => {
				const executable = join(scratch.path, 'unknown.bin')
				const blob = join(scratch.path, 'blob.bin')
				writeFileSync(executable, Buffer.from([1, 2, 3, 4]))
				scratch.write('blob.bin', 'blob')

				const error = captureError(() => {
					Reflect.construct(Injection, [createInjectorOptions({ executable, blob })])
				})

				expect(isSEAError(error) && error.code === 'FORMAT').toBe(true)
			})
		})
	})

	describe('overwrite', () => {
		it('replaces an existing resource by default', async () => {
			await withTestDir({}, async (scratch) => {
				const executable = join(scratch.path, 'test')
				const blob = join(scratch.path, 'blob.bin')
				writeFileSync(executable, buildElfFixture())
				scratch.write('blob.bin', 'first payload')
				new Injection(createInjectorOptions({ executable, blob })).execute()

				scratch.write('blob.bin', 'second payload')
				new Injection(createInjectorOptions({ executable, blob })).execute()

				expect(findElfNotes(readFileSync(executable), 'NODE_SEA')).toHaveLength(1)
			})
		})

		it('refuses a second injection with code INJECT when overwrite is false', async () => {
			await withTestDir({}, async (scratch) => {
				const executable = join(scratch.path, 'test')
				const blob = join(scratch.path, 'blob.bin')
				writeFileSync(executable, buildElfFixture())
				scratch.write('blob.bin', 'first payload')
				new Injection(createInjectorOptions({ executable, blob })).execute()

				const error = captureError(() => {
					new Injection(createInjectorOptions({ executable, blob, overwrite: false })).execute()
				})

				expect(isSEAError(error) && error.code === 'INJECT').toBe(true)
			})
		})
	})

	describe('macho segment', () => {
		it('defaults the Mach-O segment to NODE_SEA', async () => {
			await withTestDir({}, async (scratch) => {
				const executable = join(scratch.path, 'test')
				const blob = join(scratch.path, 'blob.bin')
				writeFileSync(executable, buildMachoFixture())
				scratch.write('blob.bin', 'macho payload')

				new Injection(createInjectorOptions({ executable, blob })).execute()

				const result = readFileSync(executable)
				expect(findMachoSection(result, 'NODE_SEA', '__NODE_SEA_BLOB')).toBeDefined()
			})
		})

		it('uses the configured Mach-O segment name', async () => {
			await withTestDir({}, async (scratch) => {
				const executable = join(scratch.path, 'test')
				const blob = join(scratch.path, 'blob.bin')
				writeFileSync(executable, buildMachoFixture())
				scratch.write('blob.bin', 'macho payload')

				new Injection(
					createInjectorOptions({ executable, blob, macho: { segment: 'CUSTOM_SEA' } }),
				).execute()

				const names = parseMachoSegments(readFileSync(executable)).map((segment) => segment.name)
				expect(names).toContain('CUSTOM_SEA')
				expect(names).not.toContain('NODE_SEA')
			})
		})
	})

	describe('options', () => {
		it.each([
			['a missing executable', { resource: 'NODE_SEA_BLOB', blob: 'blob.bin' }],
			['a missing resource', { executable: 'app', blob: 'blob.bin' }],
			['a missing blob', { executable: 'app', resource: 'NODE_SEA_BLOB' }],
			['a non-string fuse', { executable: 'app', resource: 'R', blob: 'b', fuse: 1 }],
			['a non-boolean overwrite', { executable: 'app', resource: 'R', blob: 'b', overwrite: 'no' }],
			['a non-object macho group', { executable: 'app', resource: 'R', blob: 'b', macho: 'seg' }],
			[
				'a non-string macho segment',
				{ executable: 'app', resource: 'R', blob: 'b', macho: { segment: 3 } },
			],
		])('refuses %s with code STATE', (_label, options) => {
			const error = captureError(() => {
				Reflect.construct(Injection, [options])
			})

			expect(isSEAError(error) && error.code === 'STATE').toBe(true)
		})
	})
})
