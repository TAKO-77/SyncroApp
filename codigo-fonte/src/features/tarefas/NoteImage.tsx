import { useEffect, useState } from 'react'
import { noteImageUrl } from '../../lib/noteImages'
import { useT } from '../../lib/i18n/useT'

/** Shows one image stored for a note, with loading and unavailable states. */
export function NoteImage({ file, workspaceId, alt, className = 'note-img' }: { file: string; workspaceId: string; alt: string; className?: string }) {
  const { t } = useT()
  const [state, setState] = useState<{ url?: string; failed?: boolean }>({})
  useEffect(() => {
    let active = true
    setState({})
    noteImageUrl(file, workspaceId).then(url => { if (active) setState({ url }) }, () => { if (active) setState({ failed: true }) })
    return () => { active = false }
  }, [file, workspaceId])
  if (state.url) return <img className={className} src={state.url} alt={alt} loading="lazy" />
  return <div className={`${className} note-img-empty`} role="img" aria-label={alt}>{state.failed ? t('tarefas.image.unavailable') : t('tarefas.image.uploading')}</div>
}
