import { useCallback, useEffect, useState } from 'react'
import { useLocalStorage } from './useLocalStorage'

type RevealedCode = { uuid: string; code: string }

export const useCodePrivacy = () => {
  const [hideCodes] = useLocalStorage('hideCodes', false)
  const [revealed, setRevealed] = useState<RevealedCode | null>(null)
  const conceal = useCallback(() => setRevealed(null), [])

  useEffect(conceal, [conceal, hideCodes])

  useEffect(() => {
    if (!revealed) return
    const timeout = window.setTimeout(conceal, 10_000)
    window.addEventListener('blur', conceal)
    document.addEventListener('visibilitychange', conceal)
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener('blur', conceal)
      document.removeEventListener('visibilitychange', conceal)
    }
  }, [conceal, revealed])

  return {
    hideCodes,
    conceal,
    isRevealed: (uuid: string, code: string) => revealed?.uuid === uuid && revealed.code === code,
    toggleReveal: (uuid: string, code: string) =>
      setRevealed((current) =>
        current?.uuid === uuid && current.code === code ? null : { uuid, code },
      ),
  }
}
