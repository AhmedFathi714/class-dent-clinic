import Swal from 'sweetalert2'
import 'sweetalert2/dist/sweetalert2.min.css'

interface ConfirmActionOptions {
  title: string
  description: string
  confirmLabel: string
  cancelLabel?: string
  tone?: 'warning' | 'danger'
}

export async function confirmAction({
  title,
  description,
  confirmLabel,
  cancelLabel = 'رجوع',
  tone = 'warning',
}: ConfirmActionOptions): Promise<boolean> {
  const result = await Swal.fire({
    title,
    text: description,
    icon: tone === 'danger' ? 'warning' : 'question',
    showCancelButton: true,
    reverseButtons: true,
    focusCancel: true,
    confirmButtonText: confirmLabel,
    cancelButtonText: cancelLabel,
    confirmButtonColor: tone === 'danger' ? '#B44545' : '#171717',
    cancelButtonColor: '#746F66',
    background: '#FCFAF5',
    color: '#171717',
    customClass: {
      popup: 'class-dent-confirm',
      confirmButton: 'class-dent-confirm-button',
      cancelButton: 'class-dent-confirm-button',
    },
  })
  return result.isConfirmed
}

export function showActionError(message = 'تعذر إتمام الإجراء. لم يتم تغيير حالة الحساب.'): Promise<unknown> {
  return Swal.fire({
    title: 'لم يكتمل الإجراء',
    text: message,
    icon: 'error',
    confirmButtonText: 'حسنًا',
    confirmButtonColor: '#171717',
    background: '#FCFAF5',
    color: '#171717',
    customClass: { popup: 'class-dent-confirm', confirmButton: 'class-dent-confirm-button' },
  })
}

export async function confirmActionWithReason(options: Omit<ConfirmActionOptions, 'tone'> & { inputLabel: string }): Promise<string | null> {
  const result = await Swal.fire({
    title: options.title,
    text: options.description,
    input: 'textarea',
    inputLabel: options.inputLabel,
    inputAttributes: { maxlength: '500', dir: 'rtl' },
    showCancelButton: true,
    reverseButtons: true,
    focusCancel: true,
    confirmButtonText: options.confirmLabel,
    cancelButtonText: options.cancelLabel ?? 'إلغاء',
    confirmButtonColor: '#B44A4A',
    cancelButtonColor: '#746F66',
    background: '#FCFAF5',
    color: '#171717',
    customClass: { popup: 'class-dent-confirm', confirmButton: 'class-dent-confirm-button', cancelButton: 'class-dent-confirm-button' },
  })
  return result.isConfirmed ? String(result.value ?? '').trim() : null
}
