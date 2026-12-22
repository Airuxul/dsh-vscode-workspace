// A translated dock changes its viewport position without notifying ResizeObserver.
// Sample only during the dock's own slide, including a transition already in progress.
export function followAnchor(anchor: HTMLElement, host: HTMLElement, mount: () => void) {
  const dock = anchor.closest<HTMLElement>('[data-dockkit-host]')
  const events = new AbortController()
  const { signal } = events
  let frame: number | undefined
  let moving = false
  let mounted = false

  function place() {
    const { left, top, width, height } = anchor.getBoundingClientRect()
    const hidden = width <= 0 || height <= 0
    if (host.hidden !== hidden) host.hidden = hidden
    if (hidden) return
    const transform = `translate3d(${left}px, ${top}px, 0px)`
    if (host.style.transform !== transform) host.style.transform = transform
    if (host.style.width !== `${width}px`) host.style.width = `${width}px`
    if (host.style.height !== `${height}px`) host.style.height = `${height}px`
  }

  function schedule() {
    if (frame === undefined && !signal.aborted) frame = requestAnimationFrame(update)
  }

  function update() {
    frame = undefined
    place()
    if (moving) return schedule()
    if (!mounted && !host.hidden) {
      mounted = true
      mount()
    }
  }

  function transition(event: TransitionEvent) {
    if (event.target !== dock || event.propertyName !== 'transform') return
    moving = event.type === 'transitionrun'
    schedule()
  }

  dock?.addEventListener('transitionrun', transition, { signal })
  dock?.addEventListener('transitioncancel', transition, { signal })
  dock?.addEventListener('transitionend', transition, { signal })
  const resize = new ResizeObserver(schedule)
  resize.observe(anchor)
  window.addEventListener('resize', schedule, { signal })
  if (dock?.dataset.dockkitHost === 'float') {
    window.addEventListener(
      'pointermove',
      (event) => {
        if (event.buttons) schedule()
      },
      { signal },
    )
  }
  place()
  moving =
    dock
      ?.getAnimations()
      .some(
        (animation) =>
          'transitionProperty' in animation &&
          animation.transitionProperty === 'transform' &&
          animation.playState === 'running',
      ) ?? false
  schedule()
  return () => {
    events.abort()
    resize.disconnect()
    if (frame !== undefined) cancelAnimationFrame(frame)
    host.hidden = true
  }
}
