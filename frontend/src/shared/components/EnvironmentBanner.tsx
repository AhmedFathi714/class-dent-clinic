export function EnvironmentBanner() {
  const label = import.meta.env.VITE_ENVIRONMENT_LABEL?.trim()
  if (!label) return null

  return (
    <div className="relative z-50 bg-amber-300 px-4 py-2 text-center text-xs font-extrabold text-ink-950" role="status">
      {label}
    </div>
  )
}
