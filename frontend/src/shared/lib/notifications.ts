import Swal from 'sweetalert2'

export function showSuccess(message: string): Promise<unknown> {
  return Swal.fire({
    toast: true,
    position: 'top-start',
    icon: 'success',
    title: message,
    showConfirmButton: false,
    timer: 2200,
    timerProgressBar: true,
    background: '#FCFAF5',
    color: '#171717',
  })
}
