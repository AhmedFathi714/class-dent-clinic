import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, BriefcaseBusiness, KeyRound, Laptop, ShieldCheck, Stethoscope, UserRound } from 'lucide-react'
import { useNavigate, useParams } from 'react-router-dom'
import { Badge } from '../../../shared/components/ui/Badge'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { Input } from '../../../shared/components/ui/Input'
import { confirmAction, showActionError } from '../../../shared/lib/confirmAction'
import { doctorAvailabilityConflictMessage } from '../../../shared/lib/doctorAvailabilityConflict'
import { showSuccess } from '../../../shared/lib/notifications'
import { AuthApiError, authApi, type AccountReferenceData, type ActiveSession, type ManagedUser } from '../../auth/api/authApi'
import { useAuth } from '../../auth/hooks/useAuth'
import { doctorApi, employeeApi, TeamApiError } from '../api/teamApi'
import { calculateAge } from '../model/teamPresentation'
import { TemporaryCredentialDialog } from '../components/TemporaryCredentialDialog'
import type { Employee } from '../model/types'

export function TeamProfilePage() {
  const { employeeId = '' } = useParams(); const navigate = useNavigate(); const client = useQueryClient(); const { accessToken, can, currentUser } = useAuth(); const [editing, setEditing] = useState(false)
  const employee = useQuery({ queryKey: ['employee', employeeId], queryFn: () => employeeApi.get(accessToken!, employeeId), enabled: Boolean(accessToken && employeeId) })
  const doctor = useQuery({ queryKey: ['doctor-by-employee', employeeId], queryFn: () => doctorApi.listForEmployee(accessToken!, employeeId), enabled: Boolean(accessToken && employeeId && can('doctors.view')) })
  const reference = useQuery({ queryKey: ['account-reference'], queryFn: () => authApi.accountReferenceData(accessToken!), enabled: Boolean(accessToken && can('users.manage')) })
  const scopedReference = reference.data && { ...reference.data, branches: reference.data.branches.filter(branch => currentUser?.branches.some(allowed => allowed.id === branch.id)) }
  const refresh = async () => { await Promise.all([client.invalidateQueries({ queryKey: ['employee', employeeId] }), client.invalidateQueries({ queryKey: ['employees'] }), client.invalidateQueries({ queryKey: ['doctor-by-employee', employeeId] })]) }
  if (employee.isLoading) return <div className="page-container"><Card className="p-10 text-center text-sm text-ink-500">جاري تحميل ملف الموظف…</Card></div>
  if (!employee.data) return <div className="page-container"><Card className="p-10 text-center text-danger">تعذر تحميل ملف الموظف.</Card></div>
  const item = employee.data; const doctorProfile = doctor.data?.[0]
  return <div className="page-container space-y-6"><button onClick={() => navigate('/team')} className="flex items-center gap-2 text-sm font-semibold text-ink-600"><ArrowRight className="size-4" />العودة للفريق</button><header className="flex flex-wrap items-end justify-between gap-4"><div><h1 className="text-2xl font-bold">{item.fullName}</h1><p className="mt-2 text-sm text-ink-500">{item.jobTitle || item.department || 'ملف موظف'}</p></div><div className="flex flex-wrap gap-2"><Badge tone={item.employmentStatus === 'ACTIVE' ? 'success' : 'danger'}>{item.employmentStatus === 'ACTIVE' ? 'موظف نشط' : 'موظف غير نشط'}</Badge>{can('employees.update') && <Button variant="secondary" onClick={() => setEditing(!editing)}>{editing ? 'إلغاء التعديل' : 'تعديل الملف'}</Button>}</div></header>
    {editing && <EmployeeEdit employee={item} reference={scopedReference} onSaved={async () => { setEditing(false); await refresh() }} />}
    <div className="grid gap-5 xl:grid-cols-2"><Section icon={<UserRound />} title="المعلومات الشخصية"><Details items={[["الاسم الكامل", item.fullName], ["تاريخ الميلاد", date(item.dateOfBirth)], ["العمر", calculateAge(item.dateOfBirth) === null ? '—' : `${calculateAge(item.dateOfBirth)} سنة`], ["الهاتف", item.phone || '—']]} /></Section><Section icon={<BriefcaseBusiness />} title="بيانات العمل"><Details items={[["المسمى الوظيفي", item.jobTitle || '—'], ["القسم", item.department || '—'], ["تاريخ التعيين", date(item.hireDate)], ["فروع العمل", item.workBranches.map((b) => b.name).join('، ') || '—']]} /></Section></div>
    {item.account && <AccountSection employee={item} reference={scopedReference} onUpdated={refresh} />}
    {doctorProfile ? <DoctorSection doctor={doctorProfile} onUpdated={refresh} /> : can('doctors.manage') ? <DoctorActivationAction employee={item} onUpdated={refresh} /> : null}
    <div className="flex flex-wrap gap-2">{item.employmentStatus === 'ACTIVE' && can('employees.deactivate') ? <Button className="bg-danger hover:bg-danger/90" onClick={() => void employmentAction(false)}>تعطيل الموظف</Button> : item.employmentStatus === 'INACTIVE' && can('employees.reactivate') ? <Button onClick={() => void employmentAction(true)}>إعادة تفعيل الموظف</Button> : null}</div>
  </div>

  async function employmentAction(active: boolean) { const ok = await confirmAction({ title: active ? 'إعادة تفعيل الموظف؟' : 'تعطيل الموظف؟', description: active ? 'لن يتم تفعيل حساب النظام تلقائيًا.' : 'سيتم تعطيل حساب النظام وإلغاء جلساته الحالية.', confirmLabel: active ? 'إعادة التفعيل' : 'تعطيل الموظف', tone: active ? 'warning' : 'danger' }); if (!ok) return; try { if (active) await employeeApi.reactivate(accessToken!, employeeId); else await employeeApi.deactivate(accessToken!, employeeId); await refresh(); await showSuccess('تم تحديث حالة الموظف') } catch (error) { await showActionError(doctorAvailabilityConflictMessage(error) ?? (error instanceof TeamApiError && error.code === 'EMPLOYEE_LAST_OWNER_PROTECTED' ? 'لا يمكن تعطيل آخر مالك نشط للنظام.' : 'تعذر تحديث حالة الموظف.')) } }
}

function EmployeeEdit({ employee, reference, onSaved }: { employee: Employee; reference?: AccountReferenceData; onSaved: () => Promise<void> }) { const { accessToken } = useAuth(); const [form, setForm] = useState({ fullName: employee.fullName, phone: employee.phone ?? '', dateOfBirth: employee.dateOfBirth ?? '', hireDate: employee.hireDate ?? '', jobTitle: employee.jobTitle ?? '', department: employee.department ?? '', workBranchIds: employee.workBranches.map((b) => b.id) }); const [message, setMessage] = useState(''); const mutation = useMutation({ mutationFn: () => employeeApi.update(accessToken!, employee.id, { ...form, expectedVersion: employee.version }), onSuccess: async () => { await showSuccess('تم حفظ بيانات الموظف'); await onSaved() }, onError: (error) => setMessage(error instanceof TeamApiError && error.code === 'EMPLOYEE_VERSION_CONFLICT' ? 'تم تعديل بيانات الموظف من مستخدم آخر. حدّث الصفحة وحاول مرة أخرى.' : 'تعذر حفظ التغييرات.') }); return <Card className="p-5"><form onSubmit={(e: FormEvent) => { e.preventDefault(); mutation.mutate() }} className="grid gap-4 sm:grid-cols-2"><Input label="الاسم" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /><Input label="الهاتف" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /><Input label="تاريخ الميلاد" type="date" value={form.dateOfBirth} onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })} /><Input label="تاريخ التعيين" type="date" value={form.hireDate} onChange={(e) => setForm({ ...form, hireDate: e.target.value })} /><Input label="المسمى الوظيفي" value={form.jobTitle} onChange={(e) => setForm({ ...form, jobTitle: e.target.value })} /><Input label="القسم" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} />{reference && <div className="sm:col-span-2"><Selection title="فروع العمل" options={reference.branches} selected={form.workBranchIds} setSelected={(workBranchIds) => setForm({ ...form, workBranchIds })} /></div>}{message && <p role="alert" className="text-sm text-danger sm:col-span-2">{message}</p>}<div className="sm:col-span-2"><Button type="submit" disabled={mutation.isPending || !form.workBranchIds.length}>حفظ التغييرات</Button></div></form></Card> }

function AccountSection({ employee, reference, onUpdated }: { employee: Employee; reference?: AccountReferenceData; onUpdated: () => Promise<void> }) {
  const { accessToken, can } = useAuth()
  const account = employee.account!
  const [temporaryOpen, setTemporaryOpen] = useState(false)
  const [roles, setRoles] = useState(account.roles.map((role) => role.id))
  const [branches, setBranches] = useState(account.branches.map((branch) => branch.id))
  useEffect(() => {
    setRoles(account.roles.map((role) => role.id))
    setBranches(account.branches.map((branch) => branch.id))
  }, [account])
  const manualRecoveryAvailable = reference?.emailDeliveryMode === 'MANUAL_ONLY' && ['ACTIVE', 'LOCKED'].includes(account.status)
  const canIssueTemporaryCredential = employee.employmentStatus === 'ACTIVE' && account.status !== 'DISABLED'
    && (account.status === 'INVITED' || Boolean(account.mustChangePassword) || manualRecoveryAvailable)

  const action = async (kind: 'status' | 'invite' | 'reset') => {
    const copy = kind === 'status'
      ? {
          title: account.status === 'DISABLED' ? 'تفعيل حساب النظام؟' : 'تعطيل حساب النظام؟',
          description: account.status === 'DISABLED' ? 'سيتمكن الموظف من تسجيل الدخول من جديد.' : 'سيتم إلغاء الجلسات الحالية ولن يتمكن الموظف من تسجيل الدخول.',
          confirmLabel: account.status === 'DISABLED' ? 'تفعيل الحساب' : 'تعطيل الحساب',
          tone: account.status === 'DISABLED' ? 'warning' as const : 'danger' as const,
        }
      : kind === 'reset'
        ? { title: 'إرسال رابط إعادة تعيين كلمة المرور؟', description: 'سيصل للموظف رابط آمن لاختيار كلمة مرور جديدة.', confirmLabel: 'إرسال الرابط', tone: 'warning' as const }
        : { title: 'إعادة إرسال الدعوة؟', description: `تأكدت من ملكية الموظف للبريد ${account.email} وصحة العنوان. سيتم إلغاء الدعوة السابقة وإرسال رابط جديد لهذا العنوان.`, confirmLabel: 'إرسال الدعوة', tone: 'warning' as const }
    if (!await confirmAction(copy)) return
    try {
      if (kind === 'status') await authApi.setUserStatus(accessToken!, account.id, account.status === 'DISABLED')
      if (kind === 'invite') await authApi.resendInvitation(accessToken!, account.id)
      if (kind === 'reset') await authApi.adminRequestPasswordReset(accessToken!, account.id)
      await onUpdated()
      await showSuccess('تم تنفيذ الإجراء')
    } catch {
      await showActionError('تعذر تنفيذ الإجراء على الحساب.')
    }
  }

  return <Section icon={<ShieldCheck />} title="حساب النظام">
    <Details items={[["اسم المستخدم", account.username], ["البريد الإلكتروني", account.email || 'غير مطلوب للهوية الداخلية'], ["حالة الحساب", account.status], ["الأدوار", account.roles.map((role) => role.code).join('، ')], ["فروع الدخول", account.branches.map((branch) => branch.name).join('، ')]]} />
    <p className="mt-4 text-sm font-semibold">{account.mustChangePassword ? 'في انتظار تغيير كلمة المرور المؤقتة' : account.status === 'INVITED' ? 'لم يبدأ استخدام الحساب بعد' : 'لا يوجد تغيير إلزامي لكلمة المرور'}</p>
    {temporaryOpen && <TemporaryCredentialDialog account={account} onClose={() => setTemporaryOpen(false)} onUpdated={onUpdated} />}
    {can('users.manage') && <div className="mt-5 space-y-4 border-t border-black/10 pt-4">
      {(account.status === 'INVITED' || (account.status === 'ACTIVE' && account.mustChangePassword)) && <InvitedIdentityCorrection account={account} accessToken={accessToken!} emailDeliveryMode={reference?.emailDeliveryMode} onUpdated={onUpdated} />}
      <div className="flex flex-wrap gap-2">
        {canIssueTemporaryCredential && <Button size="sm" variant="secondary" onClick={() => setTemporaryOpen(true)}>{account.mustChangePassword ? 'إعادة إصدار كلمة مرور مؤقتة' : manualRecoveryAvailable ? 'إصدار كلمة مرور مؤقتة جديدة' : 'إصدار كلمة مرور مؤقتة'}</Button>}
        {reference?.emailDeliveryMode === 'SMTP' && account.status === 'INVITED' && account.canResendInvitation === true && <Button size="sm" variant="secondary" onClick={() => void action('invite')}>إعادة إرسال الدعوة</Button>}
        {reference?.emailDeliveryMode === 'SMTP' && !account.mustChangePassword && ['ACTIVE', 'LOCKED'].includes(account.status) && <Button size="sm" variant="secondary" icon={<KeyRound className="size-4" />} onClick={() => void action('reset')}>إعادة تعيين كلمة المرور</Button>}
        <Button size="sm" variant="secondary" onClick={() => void action('status')}>{account.status === 'DISABLED' ? 'تفعيل حساب النظام' : 'تعطيل حساب النظام'}</Button>
      </div>
      {reference && <>
        <Selection title="الأدوار" options={reference.roles.map((role) => ({ id: role.id, name: role.name }))} selected={roles} setSelected={setRoles} />
        <Button size="sm" disabled={!roles.length} onClick={() => void saveAccountAccess('الأدوار', () => authApi.setUserRoles(accessToken!, account.id, roles), onUpdated)}>حفظ الأدوار</Button>
        <Selection title="فروع الدخول للنظام" options={reference.branches} selected={branches} setSelected={setBranches} />
        <Button size="sm" disabled={!branches.length} onClick={() => void saveAccountAccess('فروع الدخول', () => authApi.setUserBranches(accessToken!, account.id, branches), onUpdated)}>حفظ فروع الدخول</Button>
      </>}
      <SessionManager user={account} token={accessToken!} />
    </div>}
  </Section>
}

function InvitedIdentityCorrection({ account, accessToken, emailDeliveryMode, onUpdated }: { account: ManagedUser; accessToken: string; emailDeliveryMode?: AccountReferenceData['emailDeliveryMode']; onUpdated: () => Promise<void> }) {
  const [form, setForm] = useState({ email: account.email ?? '', username: account.username })
  const [message, setMessage] = useState('')
  useEffect(() => setForm({ email: account.email ?? '', username: account.username }), [account.email, account.username])
  const mutation = useMutation({
    mutationFn: () => authApi.correctInvitedIdentity(accessToken, account.id, emailDeliveryMode === 'SMTP' ? form : { username: form.username }),
    onSuccess: async () => {
      setMessage('')
      await onUpdated()
      await showSuccess('تم حفظ تصحيح بيانات الحساب بدون إرسال بريد')
    },
    onError: async (error) => {
      setMessage(error instanceof AuthApiError && error.code === 'AUTH_USER_EXISTS'
        ? 'البريد الإلكتروني أو اسم المستخدم مستخدم بالفعل في حساب آخر.'
        : 'تعذر تصحيح بيانات الحساب. راجع القيم وحاول مرة أخرى.')
    },
  })

  return <form className="rounded-xl border border-amber-300/60 bg-amber-50/70 p-4" onSubmit={(event: FormEvent) => { event.preventDefault(); mutation.mutate() }}>
    <h3 className="text-sm font-bold text-ink-950">تصحيح بيانات الحساب قبل التفعيل</h3>
    <p className="mt-1 text-xs leading-5 text-ink-600">حفظ البيانات بدون إرسال بريد أو تغيير كلمة المرور المؤقتة. عند تغيير البريد تُلغى روابط البريد القديمة. للحسابات التي بدأت بدعوة، إرسال دعوة جديدة إجراء منفصل بعد التحقق من العنوان.</p>
    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      {emailDeliveryMode === 'SMTP' && <Input id="invited-account-email" label="البريد الإلكتروني المصحح" type="email" autoComplete="off" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />}
      <Input id="invited-account-username" label="اسم المستخدم المصحح" autoComplete="off" required value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} />
    </div>
    {message && <p className="mt-3 text-sm font-semibold text-danger" role="alert">{message}</p>}
    <Button className="mt-4" size="sm" type="submit" disabled={mutation.isPending || (form.email === (account.email ?? '') && form.username === account.username)}>
      {mutation.isPending ? 'جاري الحفظ…' : 'حفظ التصحيح'}
    </Button>
  </form>
}

function DoctorActivationAction({ employee, onUpdated }: { employee: Employee; onUpdated: () => Promise<void> }) { const { accessToken } = useAuth(); const [specialty, setSpecialty] = useState(''); const activate = async () => { if (!await confirmAction({ title: 'تفعيل الموظف كطبيب؟', description: 'سيتم إنشاء DoctorProfile مستقل مرتبط بملف الموظف.', confirmLabel: 'تفعيل كطبيب' })) return; try { await doctorApi.create(accessToken!, employee.id, specialty); await onUpdated(); await showSuccess('تم تفعيل الموظف كطبيب') } catch { await showActionError('تعذر تفعيل الموظف كطبيب. يجب أن يكون الموظف نشطًا وله حساب نظام.') } }; return <Card className="p-5 sm:p-6"><div className="flex items-center gap-2"><Stethoscope className="size-5" /><h2 className="font-bold">تفعيل صفة الطبيب</h2></div><p className="mt-2 text-sm text-ink-500">هذا الإجراء ينشئ DoctorProfile بعد اكتمال ملف الموظف وحسابه.</p><div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"><Input label="التخصص" value={specialty} onChange={(e) => setSpecialty(e.target.value)} /><Button onClick={() => void activate()}>تفعيل كطبيب</Button></div></Card> }

function DoctorSection({ doctor, onUpdated }: { doctor: Awaited<ReturnType<typeof doctorApi.create>>; onUpdated: () => Promise<void> }) { const { accessToken, can } = useAuth(); const [specialty, setSpecialty] = useState(doctor.specialty ?? ''); useEffect(() => setSpecialty(doctor.specialty ?? ''), [doctor]); const save = async () => { try { await doctorApi.update(accessToken!, doctor.id, specialty); await onUpdated(); await showSuccess('تم تحديث بيانات الطبيب') } catch { await showActionError('تعذر حفظ بيانات الطبيب.') } }; const updateStatus = async () => { const active = doctor.status === 'ACTIVE'; if (!await confirmAction({ title: active ? 'تعطيل صفة الطبيب؟' : 'إعادة تفعيل الطبيب؟', description: active ? 'لن يظهر الطبيب ضمن القوائم النشطة للأعمال الجديدة.' : 'سيعود الطبيب للقوائم النشطة إذا كان الموظف نفسه نشطًا.', confirmLabel: active ? 'تعطيل صفة الطبيب' : 'إعادة التفعيل', tone: active ? 'danger' : 'warning' })) return; try { if (active) await doctorApi.deactivate(accessToken!, doctor.id); else await doctorApi.reactivate(accessToken!, doctor.id); await onUpdated(); await showSuccess('تم تحديث حالة الطبيب') } catch (error) { await showActionError(doctorAvailabilityConflictMessage(error) ?? 'تعذر تحديث حالة الطبيب.') } }; return <Section icon={<Stethoscope />} title="معلومات الطبيب"><Details items={[["التخصص", doctor.specialty || '—'], ["حالة الطبيب", doctor.status]]} />{can('doctors.manage') && <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"><Input label="التخصص" value={specialty} onChange={(e) => setSpecialty(e.target.value)} /><Button onClick={() => void save()}>حفظ التخصص</Button><Button variant="secondary" onClick={() => void updateStatus()}>{doctor.status === 'ACTIVE' ? 'تعطيل صفة الطبيب' : 'إعادة تفعيل الطبيب'}</Button></div>}</Section> }

async function saveAccountAccess(label: string, save: () => Promise<unknown>, onUpdated: () => Promise<void>) { if (!await confirmAction({ title: `حفظ ${label}؟`, description: 'التغيير سيؤثر على صلاحيات وصول الموظف للنظام.', confirmLabel: 'حفظ التغيير' })) return; try { await save(); await onUpdated(); await showSuccess(`تم حفظ ${label}`) } catch { await showActionError(label === 'فروع الدخول' ? 'فروع الدخول يجب أن تكون ضمن فروع العمل للموظف.' : 'تعذر حفظ الأدوار.') } }
function SessionManager({ user, token }: { user: ManagedUser; token: string }) { const [open, setOpen] = useState(false); const [sessions, setSessions] = useState<ActiveSession[]>([]); const [loading, setLoading] = useState(false); const load = async () => { setLoading(true); try { setSessions(await authApi.listActiveSessions(token, user.id)) } catch { await showActionError('تعذر تحميل الجلسات النشطة لهذا الموظف.') } finally { setLoading(false) } }; const toggle = async () => { const next = !open; setOpen(next); if (next) await load() }; const terminate = async (session: ActiveSession) => { if (!await confirmAction({ title: 'إنهاء هذه الجلسة؟', description: `سيتم تسجيل خروج ${user.name} من ${session.device} — ${session.browser} فقط.`, confirmLabel: 'إنهاء الجلسة', tone: 'danger' })) return; try { await authApi.terminateSession(token, user.id, session.id); await load() } catch { await showActionError('تعذر إنهاء هذه الجلسة. ربما انتهت بالفعل.') } }; return <div className="border-t border-black/10 pt-4"><Button size="sm" variant="ghost" icon={<Laptop className="size-4" />} onClick={() => void toggle()}>{open ? 'إخفاء الجلسات النشطة' : 'عرض الجلسات النشطة'}</Button>{open && <div className="mt-3 rounded-xl border border-black/10 bg-white/60 p-3"><p className="text-xs font-bold">الجلسات النشطة</p>{loading ? <p className="mt-3 text-xs text-ink-500">جاري التحميل…</p> : sessions.length === 0 ? <p className="mt-3 text-xs text-ink-500">لا توجد جلسات نشطة.</p> : <div className="mt-2 divide-y divide-black/10">{sessions.map((session) => <div key={session.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><p className="text-sm font-semibold">{session.device} — {session.browser}</p><p className="mt-1 text-xs text-ink-500">آخر نشاط: {lastActiveLabel(session.lastActiveAt)}</p></div><Button size="sm" variant="secondary" className="text-danger" onClick={() => void terminate(session)}>إنهاء الجلسة</Button></div>)}</div>}</div>}</div> }
function lastActiveLabel(value: string) { const minutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60_000)); if (minutes < 2) return 'الآن'; if (minutes < 60) return `منذ ${minutes} دقيقة`; const hours = Math.round(minutes / 60); if (hours < 24) return hours === 2 ? 'منذ ساعتين' : `منذ ${hours} ساعات`; const days = Math.round(hours / 24); return days === 1 ? 'منذ يوم' : `منذ ${days} أيام` }
function Section({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) { return <Card className="p-5 sm:p-6"><div className="flex items-center gap-2 text-ink-950">{icon}<h2 className="font-bold">{title}</h2></div><div className="mt-5">{children}</div></Card> }
function Details({ items }: { items: Array<[string, string]> }) { return <dl className="grid gap-5 sm:grid-cols-2">{items.map(([label, value]) => <div key={label}><dt className="text-xs font-semibold text-ink-500">{label}</dt><dd className="mt-1 text-sm font-semibold text-ink-950">{value}</dd></div>)}</dl> }
function Selection({ title, options, selected, setSelected }: { title: string; options: Array<{ id: string; name: string }>; selected: string[]; setSelected: (ids: string[]) => void }) { return <fieldset><legend className="text-xs font-bold">{title}</legend><div className="mt-2 flex flex-wrap gap-2">{options.map((option) => <label key={option.id} className="flex items-center gap-2 rounded-lg border border-black/10 px-3 py-2 text-xs"><input type="checkbox" checked={selected.includes(option.id)} onChange={() => setSelected(selected.includes(option.id) ? selected.filter((id) => id !== option.id) : [...selected, option.id])} />{option.name}</label>)}</div></fieldset> }
function date(value: string | null) { return value ? new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium' }).format(new Date(`${value}T00:00:00`)) : '—' }
