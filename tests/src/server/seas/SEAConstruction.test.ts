import type { SEACompressionManifest, SEAEventMap, SEAProgress } from '@src/server'
import { describe, expect, it } from 'vitest'
import { captureError } from '@orkestrel/test'
import { createEmitter } from '@orkestrel/emitter'
import { isSEAError, SEAConstruction } from '@src/server'
import { createSEAOptions, withTestDir } from '../../../setupServer.js'

describe('SEAConstruction', () => {
	describe('compress', () => {
		it('emits compress with undefined and returns undefined when no compression is configured', () => {
			const emitter = createEmitter<SEAEventMap>()
			const seen: Array<SEACompressionManifest | undefined> = []
			emitter.on('compress', (manifest) => {
				seen.push(manifest)
			})
			const construction = new SEAConstruction(createSEAOptions(), { emitter })

			expect(construction.compress('.')).toBeUndefined()
			expect(seen).toEqual([undefined])
		})

		it('derives the manifest total from the compressed assets', async () => {
			await withTestDir({ 'assets/a.html': '<p>aaaa</p>'.repeat(20) }, (scratch) => {
				const emitter = createEmitter<SEAEventMap>()
				const construction = new SEAConstruction(
					createSEAOptions({ compression: { paths: ['assets'] } }),
					{ emitter },
				)

				const manifest = construction.compress(scratch.path)

				const original = manifest?.assets.reduce((sum, asset) => sum + asset.size.original, 0)
				const compressed = manifest?.assets.reduce((sum, asset) => sum + asset.size.compressed, 0)
				expect(manifest?.total.original).toBe(original)
				expect(manifest?.total.compressed).toBe(compressed)
				expect(manifest?.total.original).toBeGreaterThan(0)
			})
		})

		it('reports the same totals when called twice', async () => {
			await withTestDir(
				{ 'assets/a.html': '<p>aaaa</p>'.repeat(20), 'assets/b.html': '<p>bbbb</p>'.repeat(30) },
				(scratch) => {
					const emitter = createEmitter<SEAEventMap>()
					const progress: SEAProgress[] = []
					emitter.on('progress', (event) => {
						progress.push(event)
					})
					const construction = new SEAConstruction(
						createSEAOptions({ compression: { paths: ['assets'] } }),
						{ emitter },
					)

					const first = construction.compress(scratch.path)
					const firstProgress = progress.splice(0)
					const second = construction.compress(scratch.path)
					const secondProgress = progress.splice(0)

					expect(second?.total).toEqual(first?.total)
					expect(firstProgress.map((event) => [event.current, event.total])).toEqual([
						[1, 2],
						[2, 2],
					])
					expect(secondProgress.map((event) => [event.current, event.total])).toEqual([
						[1, 2],
						[2, 2],
					])
				},
			)
		})

		it('reports continuous progress across multiple directories', async () => {
			await withTestDir(
				{
					'a/one.html': '<p>aaaa</p>'.repeat(20),
					'a/two.html': '<p>bbbb</p>'.repeat(20),
					'b/three.html': '<p>cccc</p>'.repeat(20),
				},
				(scratch) => {
					const emitter = createEmitter<SEAEventMap>()
					const progress: SEAProgress[] = []
					emitter.on('progress', (event) => {
						progress.push(event)
					})
					const construction = new SEAConstruction(
						createSEAOptions({ compression: { paths: ['a', 'b'] } }),
						{ emitter },
					)

					construction.compress(scratch.path)

					expect(progress.map((event) => [event.current, event.total])).toEqual([
						[1, 3],
						[2, 3],
						[3, 3],
					])
				},
			)
		})

		it('throws SEAError code ABORT between directories without emitting compress', async () => {
			await withTestDir(
				{
					'a/one.html': '<p>aaaa</p>'.repeat(20),
					'b/two.html': '<p>bbbb</p>'.repeat(20),
				},
				(scratch) => {
					const controller = new AbortController()
					const emitter = createEmitter<SEAEventMap>()
					const compressed: Array<SEACompressionManifest | undefined> = []
					emitter.on('progress', () => {
						controller.abort()
					})
					emitter.on('compress', (manifest) => {
						compressed.push(manifest)
					})
					const construction = new SEAConstruction(
						createSEAOptions({ compression: { paths: ['a', 'b'] }, signal: controller.signal }),
						{ emitter },
					)

					const error = captureError(() => construction.compress(scratch.path))

					expect(isSEAError(error) && error.code === 'ABORT').toBe(true)
					expect(compressed).toEqual([])
				},
			)
		})

		it('throws SEAError code ABORT when the build signal has already fired', async () => {
			await withTestDir({ 'assets/a.html': '<p>a</p>' }, (scratch) => {
				const controller = new AbortController()
				controller.abort()
				const construction = new SEAConstruction(
					createSEAOptions({ compression: { paths: ['assets'] }, signal: controller.signal }),
					{ emitter: createEmitter<SEAEventMap>() },
				)

				const error = captureError(() => construction.compress(scratch.path))

				expect(isSEAError(error) && error.code === 'ABORT').toBe(true)
			})
		})
	})

	describe('options', () => {
		it.each([
			['a missing emitter', {}],
			['a non-object emitter', { emitter: 3 }],
			['an emitter without emit', { emitter: {} }],
		])('refuses %s with code STATE', (_label, collaborators) => {
			const error = captureError(() => {
				Reflect.construct(SEAConstruction, [createSEAOptions(), collaborators])
			})

			expect(isSEAError(error) && error.code === 'STATE').toBe(true)
		})
	})
})
