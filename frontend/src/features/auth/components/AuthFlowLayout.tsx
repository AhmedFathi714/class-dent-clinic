import type { ReactNode } from 'react'
import { BrandMark } from '../../../shared/components/BrandMark'

export function AuthFlowLayout({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-cream-100 px-5 py-10" dir="rtl">
      <section className="w-full max-w-md rounded-[24px] border border-black/[0.07] bg-cream-50 p-6 shadow-soft sm:p-9">
        <BrandMark light={false} />
        <h1 className="mt-9 text-2xl font-bold text-ink-950">{title}</h1>
        <p className="mt-2 text-sm leading-7 text-ink-500">{description}</p>
        <div className="mt-7">{children}</div>
      </section>
    </main>
  )
}
