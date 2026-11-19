import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Search, UsersRound } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Badge } from '../../../shared/components/ui/Badge'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { Input } from '../../../shared/components/ui/Input'
import { showActionError } from '../../../shared/lib/confirmAction'
import { showSuccess } from '../../../shared/lib/notifications'
import { authApi } from '../../auth/api/authApi'
import { useAuth } from '../../auth/hooks/useAuth'
import { employeeApi } from '../api/teamApi'
import { EmployeeFormDialog } from '../components/EmployeeFormDialog'
import { matchesTeamFilter, type TeamFilter } from '../model/teamPresentation'
import type { CreateEmployeeInput } from '../model/types'
import { employeeCreateFeedback, type EmployeeCreateFeedback } from '../model/employeeFormFeedback'

const filters: Array<{ key: TeamFilter; label: string }> = [{ key: 'ALL', label: 'الكل' }, { key: 'RECEPTION', label: 'الاستقبال' }, { key: 'CALL_CENTER', label: 'الكول سنتر' }, { key: 'OWNER', label: 'الإدارة / المالك' }, { key: 'INACTIVE', label: 'غير النشطين' }]

export function TeamPage() {
  const { accessToken, can } = useAuth(); const navigate = useNavigate(); const client = useQueryClient()
  const [search, setSearch] = useState(''); const [filter, setFilter] = useState<TeamFilter>('ALL'); const [adding, setAdding] = useState(false); const [createFeedback, setCreateFeedback] = useState<EmployeeCreateFeedback | null>(null)
  const employees = useQuery({ queryKey: ['employees', search], queryFn: () => employeeApi.list(accessToken!, search), enabled: Boolean(accessToken) })
  const canCreateEmployee = can('employees.create') && can('users.manage')
  const reference = useQuery({ queryKey: ['account-reference'], queryFn: () => authApi.accountReferenceData(accessToken!), enabled: Boolean(accessToken && canCreateEmployee) })
  const visible = (employees.data?.items ?? []).filter((employee) => matchesTeamFilter(employee, new Set(), filter))
  const create = useMutation({ mutationFn: (input: CreateEmployeeInput) => employeeApi.create(accessToken!, input), onMutate: () => setCreateFeedback(null), onSuccess: async ({ employee }, input) => { setAdding(false); setCreateFeedback(null); await client.invalidateQueries({ queryKey: ['employees'] }); await showSuccess(input.onboardingMethod === 'TEMPORARY_PASSWORD' ? 'تم إنشاء الحساب المعلّق. افتح ملف الموظف لإصدار كلمة المرور المؤقتة.' : 'تم إنشاء الموظف وإرسال الدعوة'); navigate(`/team/${employee.id}`) }, onError: async (error) => { const feedback = employeeCreateFeedback(error); setCreateFeedback(feedback); if (feedback.accountCreated) { setAdding(false); await client.invalidateQueries({ queryKey: ['employees'] }); await showActionError(feedback.message) } } })
  return <div className="page-container space-y-6"><header className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-sm font-semibold text-gold-500">إدارة الفريق</p><h1 className="mt-1 text-2xl font-bold">الفريق</h1><p className="mt-2 text-sm text-ink-500">ملفات الموظفين وحساباتهم وأماكن عملهم.</p></div>{canCreateEmployee && <Button icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>إضافة موظف</Button>}</header>
    <Card className="p-4 sm:p-5"><div className="grid gap-4 lg:grid-cols-[minmax(260px,1fr)_auto]"><Input search aria-label="بحث في الفريق" placeholder="الاسم، الهاتف، البريد أو اسم المستخدم" value={search} onChange={(e) => setSearch(e.target.value)} /><div className="flex flex-wrap gap-2">{filters.map((item) => <button key={item.key} onClick={() => setFilter(item.key)} className={`rounded-full px-3 py-2 text-xs font-semibold ${filter === item.key ? 'bg-ink-950 text-white' : 'bg-ink-950/[0.05] text-ink-600'}`}>{item.label}</button>)}</div></div></Card>
    {employees.isLoading ? <Card className="p-10 text-center text-sm text-ink-500">جاري تحميل الفريق…</Card> : employees.isError ? <Card className="p-10 text-center text-sm text-danger">تعذر تحميل بيانات الفريق.</Card> : visible.length === 0 ? <Card className="p-10 text-center"><Search className="mx-auto size-7 text-ink-400" /><p className="mt-3 text-sm text-ink-500">لا توجد نتائج مطابقة.</p></Card> : <div className="grid gap-3">{visible.map((employee) => <button key={employee.id} onClick={() => navigate(`/team/${employee.id}`)} className="text-right"><Card className="p-4 transition hover:-translate-y-0.5 hover:shadow-md sm:p-5"><div className="flex flex-wrap items-center justify-between gap-4"><div className="flex min-w-0 items-center gap-3"><span className="grid size-11 shrink-0 place-items-center rounded-xl bg-ink-950 text-gold-400"><UsersRound className="size-5" /></span><div className="min-w-0"><h2 className="truncate font-bold text-ink-950">{employee.fullName}</h2><p className="mt-1 text-xs text-ink-500">{employee.jobTitle || employee.department || 'لم يحدد المسمى الوظيفي'} · {employee.workBranches.map((b) => b.name).join('، ')}</p></div></div><div className="flex gap-2"><Badge tone={employee.employmentStatus === 'ACTIVE' ? 'success' : 'danger'}>{employee.employmentStatus === 'ACTIVE' ? 'موظف نشط' : 'موظف غير نشط'}</Badge>{employee.account && <Badge tone={employee.account.status === 'ACTIVE' ? 'info' : 'warning'}>{employee.account.status}</Badge>}</div></div></Card></button>)}</div>}
    {adding && reference.data && <EmployeeFormDialog reference={reference.data} busy={create.isPending} feedback={createFeedback} onClose={() => { setAdding(false); setCreateFeedback(null) }} onSubmit={(input) => create.mutate(input)} />}
  </div>
}
