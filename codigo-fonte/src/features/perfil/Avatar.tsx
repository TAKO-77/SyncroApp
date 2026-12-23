import { useStore } from '../../store/useStore'
import { useT } from '../../lib/i18n/useT'

/** The profile photo, or the first letter of the name without one. `person` is for another account on this device. `alt` names it; without `alt` it is decorative. */
export function Avatar({ className, alt, person }: { className?: string; alt?: string; person?: { name?: string; photo?: string } }) {
  const own = useStore(s => s.data)
  const { photo, name } = person ?? own
  const { t } = useT()
  if (photo) return <img className={className} src={photo} alt={alt ?? ''} />
  const initial = (name?.trim()[0] || '?').toUpperCase()
  return alt ? <span className={`${className ?? ''} profile-placeholder`} role="img" aria-label={t('perfil.noPhoto')}>{initial}</span> : <span aria-hidden="true">{initial}</span>
}
