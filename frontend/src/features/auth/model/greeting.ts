const cairoHour = (value: Date) => Number(new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo',
  hour: '2-digit',
  hour12: false,
}).format(value))

export function personalizedGreeting(displayName: string, workspaceLabel: string, now = new Date()) {
  const salutation = cairoHour(now) < 12 ? 'صباح الخير' : 'مساء الخير'
  return {
    headline: `${salutation} يا ${displayName}`,
    workspace: `مساحة عمل ${workspaceLabel}`,
  }
}
