import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { confirmAction } from '../lib/confirmAction'

let activeDirtyScopes = 0

export function hasUnsavedChanges(): boolean {
  return activeDirtyScopes > 0
}

export function useUnsavedChanges(dirty: boolean) {
  const navigate = useNavigate()

  useEffect(() => {
    if (!dirty) return
    activeDirtyScopes += 1
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!dirty) return
      event.preventDefault()
      event.returnValue = ''
    }

    async function interceptLink(event: MouseEvent) {
      if (!dirty || event.defaultPrevented || event.button !== 0) return
      const target = event.target as Element | null
      const anchor = target?.closest<HTMLAnchorElement>('a[href]')
      if (!anchor || anchor.target === '_blank' || anchor.origin !== window.location.origin) return
      const destination = `${anchor.pathname}${anchor.search}${anchor.hash}`
      if (destination === `${window.location.pathname}${window.location.search}${window.location.hash}`) return
      event.preventDefault()
      event.stopPropagation()
      const leave = await confirmAction({
        title: 'لديك تعديلات غير محفوظة',
        description: 'إذا غادرت الصفحة الآن ستفقد البيانات التي لم يتم حفظها.',
        confirmLabel: 'مغادرة بدون حفظ',
        tone: 'danger',
      })
      if (leave) navigate(destination)
    }

    window.addEventListener('beforeunload', beforeUnload)
    document.addEventListener('click', interceptLink, true)
    return () => {
      activeDirtyScopes -= 1
      window.removeEventListener('beforeunload', beforeUnload)
      document.removeEventListener('click', interceptLink, true)
    }
  }, [dirty, navigate])
}
