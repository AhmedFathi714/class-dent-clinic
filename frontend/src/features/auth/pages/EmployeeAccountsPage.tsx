import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { KeyRound, Laptop, Mail, ShieldCheck, UserPlus, UsersRound } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { useUnsavedChanges } from '../../../shared/hooks/useUnsavedChanges'
import { confirmAction, showActionError } from '../../../shared/lib/confirmAction'
import { authApi, type AccountReferenceData, type ActiveSession, type ManagedUser } from '../api/authApi'
import { useAuth } from '../hooks/useAuth'

const statusLabels: Record<ManagedUser['status'], string> = {
  INVITED: 'بانتظار التفعيل', ACTIVE: 'نشط', LOCKED: 'مقفل', DISABLED: 'معطّل',
}

function SelectionEditor({ user, reference, token, onUpdated }: { user: ManagedUser; reference: AccountReferenceData; token: string; onUpdated: () => Promise<void> }) {
  const [roles, setRoles] = useState(user.roles.map((role) => role.id))
  const [branches, setBranches] = useState(user.branches.map((branch) => branch.id))
  const rolesDirty = JSON.stringify([...roles].sort()) !== JSON.stringify(user.roles.map((role) => role.id).sort())
  const branchesDirty = JSON.stringify([...branches].sort()) !== JSON.stringify(user.branches.map((branch) => branch.id).sort())

  function toggle(values: string[], value: string, setValues: (next: string[]) => void) {
    setValues(values.includes(value) ? values.filter((item) => item !== value) : [...values, value])
  }

  async function saveRoles() {
    if (!await confirmAction({ title: 'تغيير أدوار الموظف؟', description: 'ستتغير صلاحيات هذا الموظف فورًا وفق الأدوار الجديدة.', confirmLabel: 'حفظ الأدوار', tone: 'danger' })) return
    try { await authApi.setUserRoles(token, user.id, roles); await onUpdated() } catch { await showActionError('تعذر تغيير الأدوار. لا يمكن إزالة دور آخر Owner نشط.') }
  }

  async function saveBranches() {
    if (!await confirmAction({ title: 'تغيير الفروع المتاحة؟', description: 'سيتمكن الموظف من الوصول إلى الفروع المحددة فقط.', confirmLabel: 'حفظ الفروع' })) return
    try { await authApi.setUserBranches(token, user.id, branches); await onUpdated() } catch { await showActionError('تعذر تحديث صلاحية الوصول للفروع.') }
  }

  return <div className="mt-4 grid gap-4 border-t border-black/[0.06] pt-4 lg:grid-cols-2">
    <fieldset><legend className="text-xs font-bold text-ink-700">الأدوار</legend><div className="mt-2 flex flex-wrap gap-2">{reference.roles.map((role) => <label key={role.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-black/[0.08] bg-white px-3 py-2 text-xs"><input type="checkbox" checked={roles.includes(role.id)} onChange={() => toggle(roles, role.id, setRoles)} />{role.name || role.code}</label>)}</div><Button size="sm" className="mt-3" disabled={!rolesDirty || roles.length === 0} onClick={() => void saveRoles()}>حفظ الأدوار</Button></fieldset>
    <fieldset><legend className="text-xs font-bold text-ink-700">الفروع</legend><div className="mt-2 flex flex-wrap gap-2">{reference.branches.map((branch) => <label key={branch.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-black/[0.08] bg-white px-3 py-2 text-xs"><input type="checkbox" checked={branches.includes(branch.id)} onChange={() => toggle(branches, branch.id, setBranches)} />{branch.name}</label>)}</div><Button size="sm" className="mt-3" disabled={!branchesDirty || branches.length === 0} onClick={() => void saveBranches()}>حفظ الفروع</Button></fieldset>
  </div>
}

function lastActiveLabel(value: string) {
  const elapsedMinutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60_000))
  if (elapsedMinutes < 2) return 'الآن'
  if (elapsedMinutes < 60) return `منذ ${elapsedMinutes} دقيقة`
  const hours = Math.round(elapsedMinutes / 60)
  if (hours < 24) return hours === 2 ? 'منذ ساعتين' : `منذ ${hours} ساعات`
  const days = Math.round(hours / 24)
  return days === 1 ? 'منذ يوم' : `منذ ${days} أيام`
}

function SessionManager({ user, token }: { user: ManagedUser; token: string }) {
  const [open, setOpen] = useState(false)
  const [sessions, setSessions] = useState<ActiveSession[]>([])
  const [loading, setLoading] = useState(false)

  async function loadSessions() {
    setLoading(true)
    try { setSessions(await authApi.listActiveSessions(token, user.id)) }
    catch { await showActionError('تعذر تحميل الجلسات النشطة لهذا الموظف.') }
    finally { setLoading(false) }
  }

  async function toggle() {
    const next = !open
    setOpen(next)
    if (next) await loadSessions()
  }

  async function terminate(session: ActiveSession) {
    const confirmed = await confirmAction({
      title: 'إنهاء هذه الجلسة؟',
      description: `سيتم تسجيل خروج ${user.name} من ${session.device} — ${session.browser} فقط.`,
      confirmLabel: 'إنهاء الجلسة',
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      await authApi.terminateSession(token, user.id, session.id)
      await loadSessions()
    } catch { await showActionError('تعذر إنهاء هذه الجلسة. ربما انتهت بالفعل.') }
  }

  return <div className="mt-4 border-t border-black/[0.06] pt-4">
    <Button size="sm" variant="ghost" icon={<Laptop className="size-4" />} onClick={() => void toggle()}>
      {open ? 'إخفاء الجلسات النشطة' : 'عرض الجلسات النشطة'}
    </Button>
    {open && <div className="mt-3 rounded-xl border border-black/[0.07] bg-white/60 p-3">
      <p className="text-xs font-bold text-ink-700">الجلسات النشطة</p>
      {loading ? <p className="mt-3 text-xs text-ink-500">جاري التحميل…</p>
        : sessions.length === 0 ? <p className="mt-3 text-xs text-ink-500">لا توجد جلسات نشطة.</p>
          : <div className="mt-2 divide-y divide-black/[0.06]">{sessions.map((session) => <div key={session.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1 last:pb-1"><div><p className="text-sm font-semibold text-ink-950">{session.device} — {session.browser}</p><p className="mt-1 text-xs text-ink-500">آخر نشاط: {lastActiveLabel(session.lastActiveAt)}</p></div><Button size="sm" variant="secondary" className="text-danger" onClick={() => void terminate(session)}>إنهاء الجلسة</Button></div>)}</div>}
    </div>}
  </div>
}

export function EmployeeAccountsPage() {
  const { accessToken } = useAuth()
  const [users, setUsers] = useState<ManagedUser[]>([])
  const [reference, setReference] = useState<AccountReferenceData>({ roles: [], branches: [] })
  const [loading, setLoading] = useState(true)
  const [form, setForm] = useState({ displayName: '', username: '', email: '', roleIds: [] as string[], branchIds: [] as string[] })
  const dirty = Boolean(form.displayName || form.username || form.email || form.roleIds.length || form.branchIds.length)
  useUnsavedChanges(dirty)

  const load = useCallback(async () => {
    if (!accessToken) return
    const [nextUsers, nextReference] = await Promise.all([authApi.listUsers(accessToken), authApi.accountReferenceData(accessToken)])
    setUsers(nextUsers); setReference(nextReference); setLoading(false)
  }, [accessToken])
  useEffect(() => { void load().catch(() => setLoading(false)) }, [load])

  const counts = useMemo(() => ({ active: users.filter((user) => user.status === 'ACTIVE').length, invited: users.filter((user) => user.status === 'INVITED').length }), [users])

  function toggleField(field: 'roleIds' | 'branchIds', id: string) {
    setForm((current) => ({ ...current, [field]: current[field].includes(id) ? current[field].filter((value) => value !== id) : [...current[field], id] }))
  }

  async function createUser(event: FormEvent) {
    event.preventDefault()
    if (!accessToken || !form.roleIds.length || !form.branchIds.length) return
    if (!await confirmAction({ title: 'إنشاء الحساب وإرسال الدعوة؟', description: 'سيتم إنشاء حساب بحالة مدعو وإرسال رابط آمن للموظف ليختار كلمة مروره بنفسه.', confirmLabel: 'إنشاء وإرسال الدعوة' })) return
    try {
      await authApi.createUser(accessToken, form)
      setForm({ displayName: '', username: '', email: '', roleIds: [], branchIds: [] })
      await load()
    } catch { await showActionError('تعذر إنشاء الحساب أو إرسال الدعوة. راجع البيانات وإعداد البريد التجريبي.') }
  }

  async function accountAction(user: ManagedUser, action: 'status' | 'invite' | 'reset') {
    if (!accessToken) return
    const enabling = user.status === 'DISABLED'
    const copy = action === 'status'
      ? { title: enabling ? 'إعادة تفعيل الحساب؟' : 'تعطيل الحساب؟', description: enabling ? 'سيستعيد الموظف إمكانية تسجيل الدخول وفق أدواره وفروعه.' : 'سيُمنع الموظف من الدخول وتُلغى كل جلساته الحالية.', confirmLabel: enabling ? 'إعادة التفعيل' : 'تعطيل الحساب' }
      : action === 'invite'
        ? { title: 'إعادة إرسال الدعوة؟', description: 'سيتم إبطال رابط الدعوة السابق وإرسال رابط جديد للموظف.', confirmLabel: 'إرسال دعوة جديدة' }
        : { title: 'إرسال إعادة تعيين كلمة المرور؟', description: 'سيصل للموظف رابط مؤقت يستخدم مرة واحدة. لن تعرف الإدارة كلمة مروره الجديدة.', confirmLabel: 'إرسال رابط إعادة الضبط' }
    if (!await confirmAction({ ...copy, tone: action === 'status' && !enabling ? 'danger' : 'warning' })) return
    try {
      if (action === 'status') await authApi.setUserStatus(accessToken, user.id, enabling)
      if (action === 'invite') await authApi.resendInvitation(accessToken, user.id)
      if (action === 'reset') await authApi.adminRequestPasswordReset(accessToken, user.id)
      await load()
    } catch { await showActionError('تعذر تنفيذ الإجراء. قد يكون الحساب هو آخر Owner نشط أو إعداد البريد غير مكتمل.') }
  }

  return <div className="page-container space-y-6">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-sm font-semibold text-gold-500">الهوية والوصول</p><h1 className="mt-1 text-2xl font-bold text-ink-950">حسابات الموظفين</h1><p className="mt-2 text-sm text-ink-500">إنشاء الحسابات وإدارة الأدوار والفروع بدون معرفة كلمات مرور الموظفين.</p></div><div className="flex gap-2 text-xs"><span className="rounded-full bg-success/10 px-3 py-1.5 font-semibold text-success">{counts.active} نشط</span><span className="rounded-full bg-gold-400/15 px-3 py-1.5 font-semibold text-gold-500">{counts.invited} دعوة معلقة</span></div></header>
    <Card className="p-5 sm:p-6"><div className="flex items-center gap-3"><span className="grid size-10 place-items-center rounded-xl bg-ink-950 text-gold-400"><UserPlus className="size-5" /></span><div><h2 className="font-bold text-ink-950">موظف جديد</h2><p className="mt-1 text-xs text-ink-500">الموظف يختار كلمة مروره من رابط الدعوة.</p></div></div><form onSubmit={createUser} className="mt-5 grid gap-4 lg:grid-cols-3"><label className="text-xs font-semibold text-ink-700">الاسم<input required value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} className="focus-ring mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3 text-sm" /></label><label className="text-xs font-semibold text-ink-700">اسم المستخدم<input required dir="ltr" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} className="focus-ring mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3 text-left text-sm" /></label><label className="text-xs font-semibold text-ink-700">البريد الإلكتروني<input required type="email" dir="ltr" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="focus-ring mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3 text-left text-sm" /></label><fieldset className="lg:col-span-3"><legend className="text-xs font-semibold text-ink-700">الدور</legend><div className="mt-2 flex flex-wrap gap-2">{reference.roles.map((role) => <label key={role.id} className="flex items-center gap-2 rounded-lg border border-black/[0.08] bg-white px-3 py-2 text-xs"><input type="checkbox" checked={form.roleIds.includes(role.id)} onChange={() => toggleField('roleIds', role.id)} />{role.name || role.code}</label>)}</div></fieldset><fieldset className="lg:col-span-3"><legend className="text-xs font-semibold text-ink-700">الفروع المتاحة</legend><div className="mt-2 flex flex-wrap gap-2">{reference.branches.map((branch) => <label key={branch.id} className="flex items-center gap-2 rounded-lg border border-black/[0.08] bg-white px-3 py-2 text-xs"><input type="checkbox" checked={form.branchIds.includes(branch.id)} onChange={() => toggleField('branchIds', branch.id)} />{branch.name}</label>)}</div></fieldset><div className="lg:col-span-3"><Button type="submit" icon={<Mail className="size-4" />} disabled={!form.roleIds.length || !form.branchIds.length}>إنشاء الحساب وإرسال الدعوة</Button></div></form></Card>
    <section><div className="mb-3 flex items-center gap-2"><UsersRound className="size-5 text-gold-500" /><h2 className="font-bold text-ink-950">الفريق</h2></div>{loading ? <Card className="p-8 text-center text-sm text-ink-500">جاري تحميل الحسابات…</Card> : <div className="space-y-3">{users.map((user) => <Card key={user.id} className="p-5"><div className="flex flex-wrap items-start justify-between gap-4"><div><div className="flex items-center gap-2"><h3 className="font-bold text-ink-950">{user.name}</h3><span className="rounded-full bg-ink-950/[0.05] px-2.5 py-1 text-[10px] font-semibold text-ink-600">{statusLabels[user.status]}</span></div><p dir="ltr" className="mt-1 text-right text-xs text-ink-500">{user.email} · @{user.username}</p><p className="mt-2 text-xs text-ink-500">{user.roles.map((role) => role.code).join('، ')} · {user.branches.map((branch) => branch.name).join('، ')}</p></div><div className="flex flex-wrap gap-2">{user.status === 'INVITED' && <Button size="sm" variant="secondary" onClick={() => void accountAction(user, 'invite')}>إعادة الدعوة</Button>}{['ACTIVE', 'LOCKED'].includes(user.status) && <Button size="sm" variant="secondary" icon={<KeyRound className="size-3.5" />} onClick={() => void accountAction(user, 'reset')}>إعادة ضبط كلمة المرور</Button>}<Button size="sm" variant="secondary" className={user.status === 'DISABLED' ? 'text-success' : 'text-danger'} onClick={() => void accountAction(user, 'status')}>{user.status === 'DISABLED' ? 'إعادة التفعيل' : 'تعطيل'}</Button></div></div><SelectionEditor user={user} reference={reference} token={accessToken ?? ''} onUpdated={load} /><SessionManager user={user} token={accessToken ?? ''} /></Card>)}</div>}</section>
    <div className="flex items-center gap-2 rounded-xl border border-gold-400/20 bg-gold-400/[0.06] px-4 py-3 text-xs text-ink-600"><ShieldCheck className="size-4 text-gold-500" />كل تغيير في الحساب أو الأدوار أو الفروع يُسجل في سجل الأمان.</div>
  </div>
}
