import { supabase } from './supabase'
import { useAuth } from '../store/useAuth'
import { useStore } from '../store/useStore'
import { drawImage, isAcceptedImage } from './images'
import { tr } from './i18n/useT'

// Note images are private files: '<user id>/<file>' in the bucket 'note-images', and
// '<workspace id>/<file>' in 'shared-note-images' for shared workspaces.
// A note references one with a line '![imagem](imagem:<file>)'.

const MAX_SIDE = 1600
export const IMAGE_LINE = /^!\[([^\]\n]*)\]\(imagem:([a-z0-9-]+\.jpg)\)$/

export const imageMarkdown = (file: string) => `![imagem](imagem:${file})`

/** Where a group of images is stored. */
export interface ImagePlace { bucket: 'note-images' | 'shared-note-images'; folder: string }
export const sharedImages = (workspaceId: string): ImagePlace => ({ bucket: 'shared-note-images', folder: workspaceId })

const signedInUser = () => {
  const { user, offline } = useAuth.getState()
  if (!user || offline) throw new Error(tr().t('tarefas.image.offline'))
  return user.id
}
export const privateImages = (): ImagePlace => ({ bucket: 'note-images', folder: signedInUser() })

function placeOf(workspaceId: string): ImagePlace {
  const own = privateImages()
  return useStore.getState().data.workspaces.some(w => w.id === workspaceId && w.shared) ? sharedImages(workspaceId) : own
}
const pathIn = (place: ImagePlace, name: string) => `${place.folder}/${name}`

/** Scales the image down to at most MAX_SIDE pixels and re-encodes it as JPEG. */
async function compress(file: File): Promise<Blob> {
  const canvas = await drawImage(file, (width, height) => {
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height))
    return { width: Math.round(width * scale), height: Math.round(height * scale) }
  })
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  if (!blob) throw new Error()
  return blob
}

/** Uploads an image for a note of this workspace and returns the file name to reference in the note. */
export async function uploadNoteImage(file: File, workspaceId: string): Promise<string> {
  if (!isAcceptedImage(file, 15)) throw new Error(tr().t('tarefas.image.badType'))
  const place = placeOf(workspaceId)
  let blob: Blob
  try { blob = await compress(file) } catch { throw new Error(tr().t('tarefas.image.unreadable')) }
  const name = `${crypto.randomUUID()}.jpg`
  const { error } = await supabase.storage.from(place.bucket).upload(pathIn(place, name), blob, { contentType: 'image/jpeg', cacheControl: '31536000' })
  if (error) throw new Error(tr().t('tarefas.image.uploadFailed'))
  cache.set(pathIn(place, name), Promise.resolve(URL.createObjectURL(blob)))
  return name
}

const cache = new Map<string, Promise<string>>()

/** Downloads a note image once per session and returns a local object URL for it. */
export async function noteImageUrl(name: string, workspaceId: string): Promise<string> {
  const place = placeOf(workspaceId), path = pathIn(place, name)
  const cached = cache.get(path)
  if (cached) return cached
  const request = (async () => {
    const { data, error } = await supabase.storage.from(place.bucket).download(path)
    if (error || !data) throw new Error()
    return URL.createObjectURL(data)
  })()
  // Forget failures so the image is retried once the connection returns.
  request.catch(() => cache.delete(path))
  cache.set(path, request)
  return request
}

const REFERENCE = /imagem:([a-z0-9-]+\.jpg)/g
const PAGE = 1000

/** The image files mentioned in these texts. */
export function imagesIn(texts: Iterable<string>): Set<string> {
  const names = new Set<string>()
  for (const text of texts) for (const m of text.matchAll(REFERENCE)) names.add(m[1])
  return names
}

async function listImages(place: ImagePlace) {
  const files: { name: string; created: number }[] = []
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabase.storage.from(place.bucket).list(place.folder, { limit: PAGE, offset })
    if (error) throw error
    files.push(...data.filter(f => f.created_at).map(f => ({ name: f.name, created: new Date(f.created_at!).getTime() })))
    if (data.length < PAGE) return files
  }
}

async function removeImages(place: ImagePlace, names: string[]) {
  for (let i = 0; i < names.length; i += 100) {
    const batch = names.slice(i, i + 100)
    const { error } = await supabase.storage.from(place.bucket).remove(batch.map(name => pathIn(place, name)))
    if (error) throw error
    batch.forEach(name => cache.delete(pathIn(place, name)))
  }
}

export const removeAllImages = async (place: ImagePlace) => removeImages(place, (await listImages(place)).map(f => f.name))

/** Copies the images missing in `to`; `only` limits them to these files. Throws when one can't be copied. */
export async function copyImages(from: ImagePlace, to: ImagePlace, only?: Set<string>) {
  if (only && !only.size) return
  const source = (await listImages(from)).filter(f => !only || only.has(f.name))
  if (!source.length) return
  const there = new Set((await listImages(to)).map(f => f.name)), missing = source.filter(f => !there.has(f.name))
  for (let i = 0; i < missing.length; i += 5) {
    const results = await Promise.all(missing.slice(i, i + 5).map(({ name }) =>
      supabase.storage.from(from.bucket).copy(pathIn(from, name), pathIn(to, name), { destinationBucket: to.bucket })))
    for (const { error } of results) if (error) throw error
  }
}

// A file uploaded on another device may not have its note synced yet; leave recent files alone.
const MIN_AGE_MS = 60 * 60 * 1000
// Other people's devices can be offline for days with a note that is still to be uploaded.
const SHARED_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000

async function removeUnused(place: ImagePlace, referenced: Set<string>, minAge: number) {
  const cutoff = Date.now() - minAge
  await removeImages(place, (await listImages(place)).filter(f => !referenced.has(f.name) && f.created < cutoff).map(f => f.name))
}

/** The note texts in use on the server; `workspaceId` for those of a shared workspace. */
async function serverNotes(workspaceId?: string): Promise<string[]> {
  const texts: string[] = []
  for (let from = 0; ; from += PAGE) {
    const query = workspaceId ? supabase.from('shared_notes').select('text').eq('workspace_id', workspaceId) : supabase.from('workspace_notes').select('text')
    const { data, error } = await query.eq('deleted', false).order('id').range(from, from + PAGE - 1)
    if (error) throw error
    texts.push(...data.map(n => String(n.text ?? '')))
    if (data.length < PAGE) return texts
  }
}

/** Copies to a workspace the images its notes use that are still only among the owner's private ones. */
export const completeSharedImages = async (workspaceId: string) =>
  copyImages(privateImages(), sharedImages(workspaceId), imagesIn(await serverNotes(workspaceId)))

/**
 * Deletes the note images that no note refers to any more: this user's, and those of the shared
 * workspaces they own. A file is kept if it appears in a note on the server, in the local data or in
 * the undo history, so undoing a deletion still works.
 */
export async function cleanUpNoteImages(): Promise<void> {
  const { user, offline } = useAuth.getState()
  if (!user || offline) return
  const { data, history } = useStore.getState(), shared = data.workspaces.filter(w => w.shared), sharedIds = new Set(shared.map(w => w.id))
  // Notes shared since then have their own copies.
  const local = data.notes.filter(n => !sharedIds.has(n.workspaceId)).map(n => n.text)
  const own = imagesIn([...local, ...history, ...await serverNotes()])
  // Read after the private notes, so a note shared meanwhile is in one of the two. An image added while its
  // workspace was being shared may only exist here: it is copied before anything is deleted.
  const { data: owned, error } = await supabase.from('shared_workspaces').select('id').eq('owner_id', user.id).eq('status', 'active')
  if (error) throw error
  for (const w of owned) await completeSharedImages(w.id)
  await removeUnused(privateImages(), own, MIN_AGE_MS)
  for (const w of owned) {
    const here = data.notes.filter(n => n.workspaceId === w.id).map(n => n.text)
    await removeUnused(sharedImages(w.id), imagesIn([...here, ...await serverNotes(w.id)]), SHARED_MIN_AGE_MS)
  }
}
