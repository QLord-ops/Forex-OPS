import { useState } from 'react'

import { alertPermission, bannerDismissed, dismissBanner, requestAlertPermission, type AlertPermission } from '../lib/alerts'

export type PermissionPromptState = { show: boolean; enable: () => void; later: () => void }

/** «Включите уведомления…» until the dispatcher answers it: in the toast, on the dashboard in «Требует решения». */
export function usePermissionPrompt(): PermissionPromptState {
  const [permission, setPermission] = useState<AlertPermission>(alertPermission)
  const [banner, setBanner] = useState(() => !bannerDismissed())
  return {
    show: permission === 'default' && banner,
    enable: () => void requestAlertPermission().then(setPermission),
    later: () => { dismissBanner(); setBanner(false) }
  }
}
