import { ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { Input } from '../../../shared/components/ui/Input'
import type { PatientFormInput } from '../model/types'

interface Props {
  value: PatientFormInput
  onChange: (value: PatientFormInput) => void
  showAdditionalInitially?: boolean
  disabled?: boolean
  errors?: Partial<Record<keyof PatientFormInput, string>>
}

export function PatientFormFields({ value, onChange, showAdditionalInitially = false, disabled, errors = {} }: Props) {
  const [additionalOpen, setAdditionalOpen] = useState(showAdditionalInitially)
  const set = (field: keyof PatientFormInput, fieldValue: string) => onChange({ ...value, [field]: fieldValue })

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><Input name="fullName" label="الاسم الكامل *" hint={errors.fullName} value={value.fullName} onChange={(event) => set('fullName', event.target.value)} required disabled={disabled} autoFocus /></div>
        <Input name="phone" label="رقم الهاتف *" hint={errors.phone} value={value.phone} onChange={(event) => set('phone', event.target.value)} required disabled={disabled} inputMode="tel" />
        <Input name="dateOfBirth" label="تاريخ الميلاد" hint={errors.dateOfBirth} type="date" max={new Date().toISOString().slice(0, 10)} value={value.dateOfBirth ?? ''} onChange={(event) => set('dateOfBirth', event.target.value)} disabled={disabled} />
        <label className="block text-sm font-medium text-ink-700">
          النوع
          <select name="gender" value={value.gender ?? ''} onChange={(event) => set('gender', event.target.value)} disabled={disabled} className="focus-ring mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3.5 text-sm">
            <option value="">غير محدد</option><option value="male">ذكر</option><option value="female">أنثى</option>
          </select>
        </label>
      </div>

      <button type="button" onClick={() => setAdditionalOpen((open) => !open)} className="focus-ring flex w-full items-center justify-between rounded-xl bg-ink-950/[0.035] px-4 py-3 text-sm font-semibold text-ink-700" aria-expanded={additionalOpen}>
        بيانات إضافية
        <ChevronDown className={`size-4 transition ${additionalOpen ? 'rotate-180' : ''}`} />
      </button>

      {additionalOpen && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Input name="email" label="البريد الإلكتروني" hint={errors.email} type="email" value={value.email ?? ''} onChange={(event) => set('email', event.target.value)} disabled={disabled} />
          <Input name="secondaryPhone" label="رقم هاتف إضافي" value={value.secondaryPhone ?? ''} onChange={(event) => set('secondaryPhone', event.target.value)} disabled={disabled} inputMode="tel" />
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium text-ink-700">العنوان<textarea name="address" value={value.address ?? ''} onChange={(event) => set('address', event.target.value)} disabled={disabled} rows={3} className="focus-ring mt-2 w-full resize-none rounded-xl border border-black/10 bg-white px-3.5 py-3 text-sm" /></label>
          </div>
          <Input name="emergencyContactName" label="اسم جهة اتصال للطوارئ" value={value.emergencyContactName ?? ''} onChange={(event) => set('emergencyContactName', event.target.value)} disabled={disabled} />
          <Input name="emergencyContactPhone" label="رقم هاتف للطوارئ" value={value.emergencyContactPhone ?? ''} onChange={(event) => set('emergencyContactPhone', event.target.value)} disabled={disabled} inputMode="tel" />
          <Input name="emergencyContactRelationship" label="صلة القرابة" value={value.emergencyContactRelationship ?? ''} onChange={(event) => set('emergencyContactRelationship', event.target.value)} disabled={disabled} />
          <Input name="occupation" label="المهنة" value={value.occupation ?? ''} onChange={(event) => set('occupation', event.target.value)} disabled={disabled} />
          <label className="block text-sm font-medium text-ink-700">مصدر معرفة العيادة
            <select name="referralSource" value={value.referralSource ?? ''} onChange={(event) => set('referralSource', event.target.value)} disabled={disabled} className="focus-ring mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3.5 text-sm">
              <option value="">غير مسجل</option><option value="GOOGLE">Google</option><option value="INSTAGRAM">Instagram</option><option value="FACEBOOK">Facebook</option><option value="ADVERTISEMENT">إعلان</option><option value="PERSON_REFERRAL">ترشيح من شخص</option><option value="OTHER">أخرى</option>
            </select>
          </label>
          {(value.referralSource === 'PERSON_REFERRAL' || value.referralSource === 'OTHER') && <Input name="referralSourceNote" label="تفاصيل المصدر" value={value.referralSourceNote ?? ''} onChange={(event) => set('referralSourceNote', event.target.value)} disabled={disabled} />}
        </div>
      )}
    </div>
  )
}
