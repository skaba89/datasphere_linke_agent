export interface InboxNotification {
  id: string
  type: string
  title: string
  message: string
  link: string | null
  read: boolean
  createdAt: string
}

// Schedule the next poll only after the previous request has settled.
export function watchInbox(
  onData: (items: InboxNotification[], count: number) => void,
  onExpired: () => void
) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  async function poll() {
    try {
      const res = await fetch('/api/notifications', {
        cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (res.status === 401 || res.status === 403) {
        onExpired()
        return
      }
      if (res.ok) {
        const payload = await res.json()
        if (!controller.signal.aborted && payload.success && Array.isArray(payload.data)) {
          onData(payload.data, payload.unreadCount ?? 0)
        }
      }
    } catch {
      // A transient network failure should not start a second polling loop.
    }
    if (!controller.signal.aborted) timer = setTimeout(poll, 30000)
  }
  void poll()
  return () => {
    controller.abort()
    clearTimeout(timer)
  }
}
