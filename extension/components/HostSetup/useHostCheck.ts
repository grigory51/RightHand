import { useEffect, useState } from 'react'

export function useHostCheck(active: boolean, onCheck: (manual: boolean) => void) {
  const [watchUntil, setWatchUntil] = useState(0)
  useEffect(() => {
    if (!active) return
    function check() {
      if (!document.hidden) onCheck(false)
    }
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    let timer: number | undefined
    if (watchUntil > Date.now()) {
      timer = window.setInterval(() => {
        if (Date.now() >= watchUntil) setWatchUntil(0)
        else check()
      }, 3000)
    }
    return () => {
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
      window.clearInterval(timer)
    }
  }, [active, watchUntil, onCheck])
  return () => setWatchUntil(Date.now() + 120000)
}
