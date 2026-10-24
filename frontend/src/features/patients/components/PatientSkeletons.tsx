export function PatientListSkeleton() {
  return <div aria-label="جاري تحميل المرضى" className="overflow-hidden rounded-2xl border border-black/[0.055] bg-cream-50">{Array.from({ length: 5 }, (_, index) => <div key={index} className="flex animate-pulse items-center gap-4 border-b border-black/[0.05] p-5 last:border-0"><div className="h-12 w-12 rounded-xl bg-black/[0.06]" /><div className="flex-1"><div className="h-4 w-40 rounded bg-black/[0.07]" /><div className="mt-3 h-3 w-28 rounded bg-black/[0.05]" /></div><div className="hidden h-4 w-28 rounded bg-black/[0.05] sm:block" /></div>)}</div>
}

export function PatientProfileSkeleton() {
  return <div aria-label="جاري تحميل ملف المريض" className="page-container animate-pulse"><div className="h-7 w-56 rounded bg-black/[0.08]" /><div className="mt-4 h-4 w-32 rounded bg-black/[0.05]" /><div className="mt-8 h-14 rounded-2xl bg-black/[0.05]" /><div className="mt-5 grid gap-4 sm:grid-cols-2"><div className="h-48 rounded-2xl bg-black/[0.05]" /><div className="h-48 rounded-2xl bg-black/[0.05]" /></div></div>
}
