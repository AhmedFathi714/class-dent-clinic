import { X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Button } from '../../../shared/components/ui/Button'
import { Input } from '../../../shared/components/ui/Input'
import type { AccountReferenceData } from '../../auth/api/authApi'
import type { CreateEmployeeInput } from '../model/types'

export function EmployeeFormDialog({ reference, busy, onClose, onSubmit }: { reference: AccountReferenceData; busy: boolean; onClose: () => void; onSubmit: (input: CreateEmployeeInput) => void }) {
  const [form, setForm] = useState<CreateEmployeeInput>({ fullName: '', phone: '', dateOfBirth: '', hireDate: '', jobTitle: '', department: '', workBranchIds: [], email: '', username: '', roleIds: [], accessBranchIds: [] })
  const toggle = (field: 'workBranchIds' | 'roleIds' | 'accessBranchIds', id: string) => setForm((current) => ({ ...current, [field]: current[field].includes(id) ? current[field].filter((value) => value !== id) : [...current[field], id] }))
  const submit = (event: FormEvent) => { event.preventDefault(); if (form.workBranchIds.length && form.roleIds.length && form.accessBranchIds.length) onSubmit(form) }
  return <div className="fixed inset-0 z-40 grid place-items-center bg-ink-950/50 p-0 sm:p-5"><section role="dialog" aria-modal="true" className="max-h-screen w-full max-w-3xl overflow-y-auto bg-cream-50 p-5 shadow-2xl sm:max-h-[92vh] sm:rounded-2xl sm:p-6"><header className="mb-6 flex items-center justify-between"><div><h2 className="text-xl font-bold">إضافة موظف</h2><p className="mt-1 text-sm text-ink-500">سيصل للموظف رابط لاختيار كلمة المرور.</p></div><button aria-label="إغلاق" onClick={onClose}><X /></button></header><form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
    <Input label="الاسم الكامل" required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /><Input label="رقم الهاتف" dir="ltr" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
    <Input label="تاريخ الميلاد" type="date" value={form.dateOfBirth} onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })} /><Input label="تاريخ التعيين" type="date" value={form.hireDate} onChange={(e) => setForm({ ...form, hireDate: e.target.value })} />
    <Input label="المسمى الوظيفي" value={form.jobTitle} onChange={(e) => setForm({ ...form, jobTitle: e.target.value })} /><Input label="القسم" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} />
    <Input label="البريد الإلكتروني" required type="email" dir="ltr" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /><Input label="اسم المستخدم" required dir="ltr" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
    <Choice title="فروع العمل" options={reference.branches} selected={form.workBranchIds} onToggle={(id) => toggle('workBranchIds', id)} /><Choice title="فروع الدخول للنظام" options={reference.branches} selected={form.accessBranchIds} onToggle={(id) => toggle('accessBranchIds', id)} />
    <div className="sm:col-span-2"><Choice title="الأدوار" options={reference.roles.map((r) => ({ id: r.id, name: r.name || r.code }))} selected={form.roleIds} onToggle={(id) => toggle('roleIds', id)} /></div>
    <footer className="flex justify-end gap-2 border-t border-black/10 pt-4 sm:col-span-2"><Button variant="ghost" onClick={onClose}>إلغاء</Button><Button type="submit" disabled={busy || !form.workBranchIds.length || !form.accessBranchIds.length || !form.roleIds.length}>{busy ? 'جاري الإضافة…' : 'إضافة وإرسال الدعوة'}</Button></footer>
  </form></section></div>
}
function Choice({ title, options, selected, onToggle }: { title: string; options: Array<{ id: string; name: string }>; selected: string[]; onToggle: (id: string) => void }) { return <fieldset><legend className="text-sm font-medium text-ink-700">{title}</legend><div className="mt-2 flex flex-wrap gap-2">{options.map((option) => <label key={option.id} className="flex items-center gap-2 rounded-xl border border-black/10 bg-white px-3 py-2 text-xs"><input type="checkbox" checked={selected.includes(option.id)} onChange={() => onToggle(option.id)} />{option.name}</label>)}</div></fieldset> }
