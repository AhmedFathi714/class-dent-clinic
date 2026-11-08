import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarRange,
  Headphones,
  MessageCircle,
  MoreHorizontal,
  Phone,
  Plus,
} from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "../../../shared/components/ui/Button";
import { Card } from "../../../shared/components/ui/Card";
import { TableToolbar } from "../../../shared/components/TableToolbar";
import { confirmActionWithReason } from "../../../shared/lib/confirmAction";
import { confirmAction } from "../../../shared/lib/confirmAction";
import { showSuccess } from "../../../shared/lib/notifications";
import { useAuth } from "../../auth/hooks/useAuth";
import { AppointmentDialog } from "../../journey/components/AppointmentDialog";
import {
  journeyApi,
  type Appointment,
  type AppointmentDisposition,
  type ContactResult,
  type FollowUpTask,
  type JourneyApiError,
} from "../../journey/api/journeyApi";
import { PatientQuickSearch } from "../../patients/components/PatientQuickSearch";
import { patientFileLabel } from "../../patients/model/patientFile";

const purposeLabels: Record<string, string> = {
  FIRST_VISIT: "كشف أول مرة",
  CONSULTATION: "استشارة",
  FOLLOW_UP: "متابعة",
  TREATMENT_SESSION: "جلسة علاج",
  ORTHODONTIC_FOLLOW_UP: "متابعة تقويم",
  EMERGENCY: "طوارئ",
  OTHER: "أخرى",
};
const communicationLabel = (value: Appointment["communicationStatus"]) =>
  ({
    NOT_CONTACTED: "بدون قرار",
    CONFIRMED_BY_PATIENT: "تم التأكيد",
    NO_ANSWER: "بدون قرار",
    RESCHEDULE_REQUESTED: "طلب تغيير",
    CANCEL_REQUESTED: "طلب إلغاء",
  })[value];
const communicationColor = (value: Appointment["communicationStatus"]) =>
  ({
    NOT_CONTACTED: "text-amber-700",
    CONFIRMED_BY_PATIENT: "text-emerald-700",
    NO_ANSWER: "text-orange-700",
    RESCHEDULE_REQUESTED: "text-purple-700",
    CANCEL_REQUESTED: "text-red-700",
  })[value];
const contactResultLabel = (value: string | null) =>
  (
    ({
      CONTACTED: "تم التواصل",
      NO_ANSWER: "لم يرد",
      BUSY: "مشغول",
      CALL_BACK_LATER: "اتصل لاحقًا",
    }) as Record<string, string>
  )[value ?? ""] ?? "لا توجد";
type PermissionCheck = ReturnType<typeof useAuth>["can"];
type CallCenterAgent = { id: string; fullName: string; branchId: string };
export function CallCenterWorkspacePage({
  view,
}: {
  view?: "followups";
}) {
  const { accessToken, can, currentUser } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const confirmationView=params.get("section")==="confirmations"||(currentUser?.roles.includes("CONFIRMATION_AGENT")&&!can("followups.manage"));
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [contacting, setContacting] = useState<Appointment | null>(null);
  const [confirmationFilter, setConfirmationFilter] = useState<
    "ALL" | Appointment["communicationStatus"] | "NO_ANSWER_ATTEMPT"
  >("ALL");
  const today = new Date().toLocaleDateString("en-CA", {
    timeZone: "Africa/Cairo",
  });
  const [date, setDate] = useState(today);
  const confirmationEnd = new Date(`${date}T12:00:00`);
  confirmationEnd.setDate(confirmationEnd.getDate() + 30);
  const confirmationDateTo = confirmationEnd.toLocaleDateString("en-CA", {
    timeZone: "Africa/Cairo",
  });
  const query = useQuery({
    queryKey: ["call-center-appointments", confirmationView?"confirmations":view, date, confirmationDateTo],
    queryFn: () =>
      journeyApi.appointments(
        accessToken!,
        confirmationView
          ? { dateFrom: date, dateTo: confirmationDateTo }
          : { date },
      ),
    enabled: Boolean(accessToken),
    refetchInterval: 8_000,
    refetchOnWindowFocus: true,
  });
  const followUps = useQuery({
    queryKey: ["follow-ups-active"],
    queryFn: async () => [
      ...(await journeyApi.followUps(accessToken!, "OPEN")),
      ...(await journeyApi.followUps(accessToken!, "IN_PROGRESS")),
    ],
    enabled: Boolean(accessToken && can("followups.manage")),
    refetchInterval: 8_000,
    refetchOnWindowFocus: true,
  });
  const assignmentOptions = useQuery({
    queryKey: ["settings", "call-center-agents"],
    queryFn: async () => {
      const response = await fetch("/api/settings", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok) throw new Error("تعذر تحميل الموظفين المؤهلين");
      return (
        (await response.json()) as {
          data: { callCenterAgents: CallCenterAgent[] };
        }
      ).data.callCenterAgents;
    },
    enabled: Boolean(
      accessToken &&
      currentUser?.roles.includes("OWNER") &&
      can("followups.assign"),
    ),
  });
  const noShow = useMutation({
    mutationFn: (item: Appointment) =>
      journeyApi.noShow(accessToken!, item.id, item.version),
    onSuccess: () => refresh(),
  });
  function refresh() {
    void queryClient.invalidateQueries({
      queryKey: ["call-center-appointments"],
    });
    void queryClient.invalidateQueries({ queryKey: ["appointments"] });
    void queryClient.invalidateQueries({ queryKey: ["follow-ups-active"] });
  }
  async function cancel(item: Appointment) {
    const reason = await confirmActionWithReason({
      title: `إلغاء موعد ${item.patientName}؟`,
      description: "سيُحفظ سبب الإلغاء في سجل الموعد.",
      inputLabel: "سبب الإلغاء",
      confirmLabel: "تأكيد الإلغاء",
      cancelLabel: "رجوع",
    });
    if (reason)
      await journeyApi
        .cancel(accessToken!, item.id, item.version, reason)
        .then(refresh);
  }
  async function reassign(task: FollowUpTask, employeeId: string | null) {
    const employee = assignmentOptions.data?.find(
      (item) => item.id === employeeId,
    );
    if (
      !(await confirmAction({
        title: "تغيير مسؤول المتابعة؟",
        description: employee
          ? `سيتم إسناد المهمة إلى ${employee.fullName} مع الاحتفاظ بكل المحاولات السابقة.`
          : "ستظل المهمة ظاهرة للإدارة كغير مسندة حتى اختيار مسؤول مؤهل.",
        confirmLabel: "تأكيد التغيير",
        cancelLabel: "رجوع",
      }))
    )
      return;
    await journeyApi.reassignFollowUp(accessToken!, task.id, employeeId);
    refresh();
    await showSuccess("تم تحديث مسؤول المتابعة");
  }
  useEffect(() => {
    const requested = (
      {
        reschedule: "RESCHEDULE_REQUESTED",
        "no-answer": "NO_ANSWER_ATTEMPT",
        confirmed: "CONFIRMED_BY_PATIENT",
        cancel: "CANCEL_REQUESTED",
      } as const
    )[params.get("state") ?? ""];
    if (requested) setConfirmationFilter(requested);
  }, [params]);
  if (confirmationView)
    return (
      <ConfirmationsWorkspace
        items={query.data?.items ?? []}
        loading={query.isLoading}
        failed={query.isError}
        filter={confirmationFilter}
        setFilter={setConfirmationFilter}
        date={date}
        today={today}
        setDate={setDate}
        can={can}
        editing={editing}
        setEditing={setEditing}
        contacting={contacting}
        setContacting={setContacting}
        refresh={refresh}
        cancel={cancel}
        markNoShow={(item) => noShow.mutate(item)}
        retry={() => void query.refetch()}
      />
    );
  const appointments = (query.data?.items ?? []).map((item) => ({
    ...item,
    doctorName: `${item.doctorName} · ${purposeLabels[item.purpose] ?? "موعد"}`,
  }));
  const confirmationQueue = appointments.filter(
    (item) =>
      !item.outcome &&
      item.journeyState === "NOT_STARTED" &&
      item.confirmationQueueBucket !== "NONE",
  );
  const tasks = followUps.data ?? [];
  const queueFilter = (params.get("queue") ?? "actionable") as
    "actionable" | "upcoming" | "retry" | "exhausted";
  const assignmentFilter = params.get("assignment");
  const visibleTasks = tasks.filter(
    (task) =>
      (!params.get("due") ||
        task.dueBucket === params.get("due")!.toUpperCase()) &&
      (!params.get("reason") ||
        params.get("reason") !== "no-show" ||
        task.reasonType === "NO_SHOW") &&
      (assignmentFilter !== "unassigned" || task.unassigned),
  );
  const queueTasks =
    assignmentFilter === "unassigned"
      ? visibleTasks
      : visibleTasks.filter(
          (task) =>
            task.queueBucket ===
            (
              {
                actionable: "ACTIONABLE",
                upcoming: "UPCOMING",
                retry: "RETRY",
                exhausted: "EXHAUSTED",
              } as const
            )[queueFilter],
        );
  return (
    <div className="page-container pb-24 lg:pb-8">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="flex items-center gap-2 text-sm font-bold text-gold-500">
            <Headphones className="size-4" />
            مساحة خدمة العملاء
          </p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">
            {view === "followups"
              ? "المتابعات"
              : `صباح الخير يا ${currentUser?.name.split(" ")[0] ?? ""}`}
          </h1>
          <p className="mt-2 text-sm text-ink-500">
            {view
              ? "قائمة تشغيلية من السجلات الحقيقية."
              : "إيه المطلوب مني دلوقتي؟"}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Link to="/call-center/booking">
            <Button
              className="min-h-11 w-full"
              variant="gold"
              icon={<Plus className="size-4" />}
            >
              + حجز موعد
            </Button>
          </Link>
          <Link to="/call-center/schedule">
            <Button
              className="min-h-11 w-full"
              variant="secondary"
              icon={<CalendarRange className="size-4" />}
            >
              جدول الأطباء
            </Button>
          </Link>
        </div>
      </header>
      {!view && (
        <div className="mt-6">
          <PatientQuickSearch
            directoryPath="/call-center/patients"
            contextLabel="خدمة العملاء"
          />
        </div>
      )}
      {!view && (
        <section
          className="mt-6 grid grid-cols-2 gap-2 lg:grid-cols-3"
          aria-label="شغل اليوم"
        >
          <Queue
            to="/call-center?section=confirmations"
            label="تحتاج تأكيد"
            value={
              confirmationQueue.filter(
                (item) => item.communicationStatus === "NOT_CONTACTED",
              ).length
            }
          />
          <Queue
            to="/call-center?section=confirmations&state=reschedule"
            label="إعادة جدولة"
            value={
              confirmationQueue.filter(
                (item) => item.communicationStatus === "RESCHEDULE_REQUESTED",
              ).length
            }
          />
          <Queue
            to="/call-center/followups?due=today"
            label="متابعات اليوم"
            value={
              tasks.filter(
                (item) =>
                  item.dueBucket === "TODAY" &&
                  item.queueBucket !== "EXHAUSTED",
              ).length
            }
          />
          <Queue
            to="/call-center/followups?due=overdue"
            label="متأخرة"
            value={
              tasks.filter(
                (item) =>
                  item.dueBucket === "OVERDUE" &&
                  item.queueBucket !== "EXHAUSTED",
              ).length
            }
          />
          <Queue
            to="/call-center/followups?reason=no-show"
            label="عدم حضور"
            value={tasks.filter((item) => item.reasonType === "NO_SHOW").length}
          />
          <Queue
            to="/call-center/followups?queue=exhausted"
            label="تعذر التواصل"
            value={
              tasks.filter((item) => item.queueBucket === "EXHAUSTED").length
            }
          />
        </section>
      )}
      <section className="mt-6">
          <div className="flex items-end justify-between">
            <div>
              <h2 className="section-title">
                {assignmentFilter === "unassigned"
                  ? "متابعات غير مسندة"
                  : currentUser?.roles.includes("OWNER")
                    ? "كل المتابعات التشغيلية"
                    : "المتابعات المسندة لي"}
              </h2>
              <p className="section-description">
                نافذة ترتيب المتابعة تبدأ قبل التاريخ المستهدف بـ3 أيام، وتظل
                منفصلة عن تأكيد الموعد.
              </p>
            </div>
            {followUps.data && (
              <span className="text-sm font-bold text-gold-500">
                {visibleTasks.length} مفتوحة
              </span>
            )}
          </div>
          {assignmentFilter !== "unassigned" && (
            <div className="mt-4 grid grid-cols-2 gap-2 sm:flex">
              {(
                [
                  ["actionable", "المطلوب منك الآن"],
                  ["upcoming", "قادمة"],
                  ["retry", "إعادة محاولة"],
                  ["exhausted", "تعذر التواصل"],
                ] as const
              ).map(([key, label]) => (
                <Link key={key} to={`/call-center/followups?queue=${key}`}>
                  <Button
                    className="w-full"
                    size="sm"
                    variant={queueFilter === key ? "primary" : "secondary"}
                  >
                    {label} ·{" "}
                    {
                      visibleTasks.filter(
                        (task) =>
                          task.queueBucket ===
                          (
                            {
                              actionable: "ACTIONABLE",
                              upcoming: "UPCOMING",
                              retry: "RETRY",
                              exhausted: "EXHAUSTED",
                            } as const
                          )[key],
                      ).length
                    }
                  </Button>
                </Link>
              ))}
            </div>
          )}
          {followUps.isLoading ? (
            <p className="mt-3 text-sm text-ink-500">جاري تحميل المتابعات…</p>
          ) : followUps.isError ? (
            <Card className="mt-3 p-6 text-center">
              <p>تعذر تحميل المتابعات.</p>
              <Button
                className="mt-3"
                size="sm"
                variant="secondary"
                onClick={() => void followUps.refetch()}
              >
                إعادة المحاولة
              </Button>
            </Card>
          ) : queueTasks.length ? (
            <div className="mt-4 grid gap-3 xl:grid-cols-2">
              {[...queueTasks]
                .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
                .map((task) => (
                  <FollowUpCard
                    key={task.id}
                    task={task}
                    actionable={
                      task.queueBucket === "ACTIONABLE" ||
                      task.queueBucket === "RETRY"
                    }
                    canOperate={Boolean(
                      currentUser?.roles.includes("CALL_CENTER") &&
                      task.assignedEmployeeId,
                    )}
                    canAssign={Boolean(
                      currentUser?.roles.includes("OWNER") &&
                      can("followups.assign"),
                    )}
                    agents={(assignmentOptions.data ?? []).filter(
                      (agent) => agent.branchId === task.branchId,
                    )}
                    onAssign={(employeeId) => reassign(task, employeeId)}
                    onBook={() =>
                      navigate("/call-center/booking", {
                        state: { followUp: task },
                      })
                    }
                    onSaved={refresh}
                  />
                ))}
            </div>
          ) : (
            <Card className="mt-4 p-8 text-center text-sm text-ink-500">
              لا توجد متابعات في القائمة دي.
            </Card>
          )}
      </section>
      <AppointmentDialog
        open={Boolean(editing)}
        source="CALL_CENTER"
        appointment={editing}
        onClose={() => setEditing(null)}
        onSaved={refresh}
      />
      {contacting && (
        <AppointmentContactDialog
          appointment={contacting}
          onClose={() => setContacting(null)}
          onSaved={() => {
            setContacting(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function ConfirmationsWorkspace({
  items,
  loading,
  failed,
  filter,
  setFilter,
  date,
  today,
  setDate,
  can,
  editing,
  setEditing,
  contacting,
  setContacting,
  refresh,
  cancel,
  markNoShow,
  retry,
}: {
  items: Appointment[];
  loading: boolean;
  failed: boolean;
  filter: "ALL" | Appointment["communicationStatus"] | "NO_ANSWER_ATTEMPT";
  setFilter: (
    value: "ALL" | Appointment["communicationStatus"] | "NO_ANSWER_ATTEMPT",
  ) => void;
  date: string;
  today: string;
  setDate: (value: string) => void;
  can: PermissionCheck;
  editing: Appointment | null;
  setEditing: (item: Appointment | null) => void;
  contacting: Appointment | null;
  setContacting: (item: Appointment | null) => void;
  refresh: () => void;
  cancel: (item: Appointment) => Promise<void>;
  markNoShow: (item: Appointment) => void;
  retry: () => void;
}) {
  const [menu, setMenu] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [doctor, setDoctor] = useState("");
  const [contactResult, setContactResult] = useState("");
  const [decision, setDecision] = useState("");
  const queue = items.filter(
    (item) =>
      !item.outcome &&
      item.journeyState === "NOT_STARTED" &&
      item.confirmationQueueBucket !== "NONE",
  );
  const doctors = [
    ...new Map(queue.map((item) => [item.doctorId, item.doctorName])).entries(),
  ];
  const normalizedSearch = search.trim().toLocaleLowerCase("ar");
  const visible = queue
    .filter(
      (item) =>
        (filter === "ALL" ||
          (filter === "NO_ANSWER_ATTEMPT"
            ? item.lastContactResult === "NO_ANSWER"
            : item.communicationStatus === filter)) &&
        (!normalizedSearch ||
          `${item.patientName} ${item.fileNumber} ${item.phone}`
            .toLocaleLowerCase("ar")
            .includes(normalizedSearch)) &&
        (!doctor || item.doctorId === doctor) &&
        (!contactResult || item.lastContactResult === contactResult) &&
        (!decision || item.communicationStatus === decision),
    )
    .sort(
      (a, b) =>
        ({ ACTIONABLE: 0, EXHAUSTED: 1, UPCOMING: 2, NONE: 3 })[
          a.confirmationQueueBucket
        ] -
          { ACTIONABLE: 0, EXHAUSTED: 1, UPCOMING: 2, NONE: 3 }[
            b.confirmationQueueBucket
          ] || a.plannedStartAt.localeCompare(b.plannedStartAt),
    );
  const recent = items
    .filter((item) => item.lastContactAt)
    .sort(
      (a, b) =>
        new Date(b.lastContactAt!).getTime() -
        new Date(a.lastContactAt!).getTime(),
    )
    .slice(0, 5);
  const hasFilters = Boolean(
    search ||
    doctor ||
    contactResult ||
    decision ||
    filter !== "ALL" ||
    date !== today,
  );
  const clearFilters = () => {
    setSearch("");
    setDoctor("");
    setContactResult("");
    setDecision("");
    setFilter("ALL");
    setDate(today);
  };
  return (
    <div className="page-container pb-24 lg:pb-8">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="flex items-center gap-2 text-sm font-bold text-gold-500">
            <Headphones className="size-4" />
            مساحة خدمة العملاء
          </p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">التأكيدات</h1>
          <p className="mt-2 text-sm text-ink-500">
            المطلوب الآن يبدأ قبل الموعد حسب إعداد العيادة؛ المواعيد الأبعد تظل
            في «قادمة».
          </p>
        </div>
        {can("appointments.create") && (
          <Link to="/call-center/booking">
            <Button variant="gold" icon={<Plus className="size-4" />}>
              + حجز موعد
            </Button>
          </Link>
        )}
      </header>
      <div className="mt-6">
        <TableToolbar active={hasFilters} onClear={clearFilters}>
          <label className="min-w-48 flex-1 text-xs font-bold">
            بحث
            <input
              className="field mt-1"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="الاسم، رقم الملف أو الهاتف"
            />
          </label>
          <label className="min-w-36 text-xs font-bold">
            الطبيب
            <select
              className="field mt-1"
              value={doctor}
              onChange={(event) => setDoctor(event.target.value)}
            >
              <option value="">كل الأطباء</option>
              {doctors.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-36 text-xs font-bold">
            نتيجة التواصل
            <select
              className="field mt-1"
              value={contactResult}
              onChange={(event) => setContactResult(event.target.value)}
            >
              <option value="">كل النتائج</option>
              <option value="CONTACTED">تم التواصل</option>
              <option value="NO_ANSWER">لم يرد</option>
              <option value="BUSY">مشغول</option>
              <option value="CALL_BACK_LATER">اتصل لاحقًا</option>
            </select>
          </label>
          <label className="min-w-36 text-xs font-bold">
            قرار الموعد
            <select
              className="field mt-1"
              value={decision}
              onChange={(event) => setDecision(event.target.value)}
            >
              <option value="">كل القرارات</option>
              <option value="NOT_CONTACTED">بدون قرار</option>
              <option value="CONFIRMED_BY_PATIENT">تم التأكيد</option>
              <option value="RESCHEDULE_REQUESTED">طلب تغيير</option>
              <option value="CANCEL_REQUESTED">طلب إلغاء</option>
            </select>
          </label>
          <label className="min-w-36 text-xs font-bold">
            من تاريخ
            <input
              className="field mt-1"
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
        </TableToolbar>
      </div>
      <Card className="mt-4 overflow-visible">
        <div className="border-b border-black/[0.06] p-5">
          <h2 className="section-title">مواعيد الـ30 يوم القادمة</h2>
          <div className="mt-3 flex gap-2 overflow-x-auto">
            {(
              [
                ["ALL", "الكل"],
                ["NOT_CONTACTED", "بدون قرار"],
                ["CONFIRMED_BY_PATIENT", "تم التأكيد"],
                ["NO_ANSWER_ATTEMPT", "محاولة بدون رد"],
                ["RESCHEDULE_REQUESTED", "طلب تغيير"],
                ["CANCEL_REQUESTED", "طلب إلغاء"],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                size="sm"
                variant={filter === value ? "primary" : "ghost"}
                onClick={() => setFilter(value)}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
        {loading ? (
          <p className="p-10 text-center text-sm text-ink-500">
            جاري تحميل المواعيد…
          </p>
        ) : failed ? (
          <div className="p-10 text-center">
            <p className="font-bold">تعذر تحميل المواعيد.</p>
            <Button className="mt-4" variant="secondary" onClick={retry}>
              إعادة المحاولة
            </Button>
          </div>
        ) : visible.length ? (
          <div className="divide-y divide-black/[0.06]">
            {visible.map((item) => {
              const eligibleNoShow =
                Date.now() >=
                new Date(item.plannedStartAt).getTime() + 30 * 60_000;
              const actionable = item.confirmationQueueBucket === "ACTIONABLE";
              const exhausted = item.confirmationQueueBucket === "EXHAUSTED";
              const canCancel =
                can("appointments.cancel") &&
                (can("appointments.reschedule") ||
                  item.communicationStatus === "CANCEL_REQUESTED");
              const hasMenuActions =
                can("appointments.reschedule") ||
                canCancel ||
                (eligibleNoShow && can("appointments.mark_no_show"));
              return (
                <article
                  key={item.id}
                  className="grid gap-3 p-4 lg:grid-cols-[1fr_1fr_auto] lg:items-center"
                >
                  <div>
                    {can("patients.view") ? (
                      <Link
                        to={`/patients/${item.patientId}`}
                        state={{ returnTo: "/call-center?section=confirmations" }}
                        className="font-bold hover:text-gold-500"
                      >
                        {item.patientName}
                      </Link>
                    ) : (
                      <strong>{item.patientName}</strong>
                    )}
                    <p className="number-ltr mt-1 text-right text-xs text-ink-500">
                      {patientFileLabel(item.fileNumber)} · {item.phone}
                    </p>
                    <p className="mt-1 text-xs text-ink-500">
                      {item.doctorName} · {purposeLabels[item.purpose]} ·{" "}
                      {new Date(item.plannedStartAt).toLocaleString("ar-EG", {
                        timeZone: "Africa/Cairo",
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </p>
                  </div>
                  <div className="text-sm">
                    <p
                      className={`font-bold ${exhausted ? "text-danger" : actionable ? "text-gold-600" : "text-blue-700"}`}
                    >
                      {exhausted
                        ? "تعذر التواصل بعد 3 محاولات"
                        : actionable
                          ? "مطلوب التواصل الآن"
                          : "قادمة"}
                    </p>
                    <p
                      className={`mt-1 text-xs font-bold ${communicationColor(item.communicationStatus)}`}
                    >
                      قرار الموعد:{" "}
                      {communicationLabel(item.communicationStatus)}
                    </p>
                    <p className="mt-1 text-xs text-ink-500">
                      المحاولات: {item.contactAttemptCount} · آخر محاولة:{" "}
                      {contactResultLabel(item.lastContactResult)}
                      {item.lastContactActor
                        ? ` · ${item.lastContactActor}`
                        : ""}
                    </p>
                    {item.lastContactNote && (
                      <p className="mt-1 text-xs text-ink-500">
                        آخر ملاحظة: {item.lastContactNote}
                      </p>
                    )}
                  </div>
                  <div className="relative flex items-center gap-2">
                    {actionable &&
                      can("appointments.communication.manage") &&
                      can("contact_attempts.create") && (
                        <Button
                          size="sm"
                          variant="gold"
                          icon={<Phone className="size-3.5" />}
                          onClick={() => setContacting(item)}
                        >
                          سجل نتيجة التواصل
                        </Button>
                      )}
                    {hasMenuActions && (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="المزيد"
                        icon={<MoreHorizontal className="size-4" />}
                        onClick={() =>
                          setMenu(menu === item.id ? null : item.id)
                        }
                      />
                    )}
                    {hasMenuActions && menu === item.id && (
                      <div className="absolute left-0 top-11 z-20 min-w-44 rounded-xl border border-black/[0.07] bg-cream-50 p-1.5 shadow-float">
                        {can("appointments.reschedule") && (
                          <button
                            className="block w-full rounded-lg px-3 py-2 text-right text-sm font-semibold hover:bg-black/[0.04]"
                            onClick={() => {
                              setMenu(null);
                              setEditing(item);
                            }}
                          >
                            تعديل / إعادة جدولة
                          </button>
                        )}
                        {canCancel && (
                          <button
                            className="block w-full rounded-lg px-3 py-2 text-right text-sm font-semibold text-danger hover:bg-danger/[0.06]"
                            onClick={() => {
                              setMenu(null);
                              void cancel(item);
                            }}
                          >
                            إلغاء الموعد
                          </button>
                        )}
                        {eligibleNoShow && can("appointments.mark_no_show") && (
                          <button
                            className="block w-full rounded-lg px-3 py-2 text-right text-sm font-semibold hover:bg-black/[0.04]"
                            onClick={() => {
                              setMenu(null);
                              markNoShow(item);
                            }}
                          >
                            لم يحضر
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <p className="p-10 text-center text-sm text-ink-500">
            لا توجد مواعيد تحتاج تواصل في هذا الفلتر.
          </p>
        )}
      </Card>
      {recent.length > 0 && (
        <section className="mt-6">
          <h2 className="section-title">آخر نشاط</h2>
          <div className="mt-3 divide-y divide-black/[0.06] rounded-2xl border border-black/[0.07] bg-white">
            {recent.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 p-4 text-sm"
              >
                <div>
                  <b>{item.patientName}</b>
                  <p className="mt-1 text-xs text-ink-500">
                    محاولة: {contactResultLabel(item.lastContactResult)} ·
                    القرار: {communicationLabel(item.communicationStatus)}
                  </p>
                </div>
                <time className="shrink-0 text-xs text-ink-500">
                  {new Date(item.lastContactAt!).toLocaleString("ar-EG", {
                    timeZone: "Africa/Cairo",
                  })}
                </time>
              </div>
            ))}
          </div>
        </section>
      )}
      <AppointmentDialog
        open={Boolean(editing)}
        source="CALL_CENTER"
        appointment={editing}
        onClose={() => setEditing(null)}
        onSaved={refresh}
      />
      {contacting && (
        <AppointmentContactDialog
          appointment={contacting}
          onClose={() => setContacting(null)}
          onSaved={() => {
            setContacting(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function Queue({
  label,
  value,
  to,
}: {
  label: string;
  value: number;
  to: string;
}) {
  return (
    <Link to={to} className="focus-ring min-w-0 rounded-xl">
      <Card className="flex h-full min-w-0 items-center gap-2 p-3 transition hover:border-gold-400/50">
        <p className="shrink-0 text-xl font-bold">{value}</p>
        <p className="min-w-0 text-xs font-semibold leading-5 text-ink-500">
          {label}
        </p>
      </Card>
    </Link>
  );
}

function FollowUpCard({
  task,
  actionable,
  canOperate,
  canAssign,
  agents,
  onAssign,
  onBook,
  onSaved,
}: {
  task: FollowUpTask;
  actionable: boolean;
  canOperate: boolean;
  canAssign: boolean;
  agents: CallCenterAgent[];
  onAssign: (employeeId: string | null) => Promise<void>;
  onBook: () => void;
  onSaved: () => void;
}) {
  const { accessToken, currentUser } = useAuth();
  const [attemptId, setAttemptId] = useState(() => crypto.randomUUID());
  const [channel, setChannel] = useState<"CALL" | "WHATSAPP">("CALL");
  const [result, setResult] = useState<ContactResult>("NO_ANSWER");
  const [note, setNote] = useState("");
  const [nextRetryAt, setNextRetryAt] = useState("");
  const [noShowReason, setNoShowReason] = useState<
    | "FORGOT"
    | "EMERGENCY"
    | "TIME_NOT_SUITABLE"
    | "TRANSPORTATION"
    | "COST"
    | "NO_LONGER_NEEDED"
    | "OTHER"
    | ""
  >("");
  const [rebookResult, setRebookResult] = useState<
    "NOT_APPLICABLE" | "BOOKED" | "DECLINED" | "PENDING"
  >("PENDING");
  const [recording, setRecording] = useState(false);
  const [messageOpen, setMessageOpen] = useState(false);
  const defaultMessage = task.linkedAppointmentStartAt
    ? `أهلًا ${task.patientName}، بنأكد موعدك مع ${task.preferredDoctorName ?? "الطبيب"} يوم ${new Date(task.linkedAppointmentStartAt).toLocaleDateString("ar-EG", { timeZone: "Africa/Cairo" })} الساعة ${new Date(task.linkedAppointmentStartAt).toLocaleTimeString("ar-EG", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit" })}. برجاء التواصل مع العيادة لو محتاج تعدّل الموعد.`
    : task.reasonType === "NO_SHOW"
      ? `أهلًا ${task.patientName}، حاولنا نطمن عليك بعد عدم حضور الموعد. برجاء التواصل مع العيادة لترتيب موعد مناسب.`
      : `أهلًا ${task.patientName}، مطلوب التواصل مع العيادة لترتيب ${task.specialization === "ORTHODONTICS" ? "متابعة التقويم" : "موعد المتابعة"} المقترحة حوالين يوم ${task.dueDate}. ده اقتراح متابعة وليس حجزًا مؤكدًا.`;
  const [message, setMessage] = useState(defaultMessage);
  const [latest, setLatest] = useState(task.lastAttempt);
  useEffect(() => setLatest(task.lastAttempt), [task.lastAttempt]);
  const mutation = useMutation({
    mutationFn: () =>
      journeyApi.recordContactAttempt(accessToken!, task.id, {
        attemptId,
        channel,
        result,
        ...(note ? { note } : {}),
        ...(result === "CALL_BACK_LATER"
          ? { nextRetryAt: new Date(nextRetryAt).toISOString() }
          : {}),
        ...(task.reasonType === "NO_SHOW" && noShowReason
          ? { noShowReason }
          : {}),
        ...(task.reasonType === "NO_SHOW" ? { rebookResult } : {}),
      }),
    onSuccess: async () => {
      setLatest({
        result,
        appointmentDecision:
          task.reasonType === "NO_SHOW" ? rebookResult : null,
        actor: currentUser?.name ?? "مستخدم النظام",
        occurredAt: new Date().toISOString(),
        note: note || null,
        nextRetryAt:
          result === "CALL_BACK_LATER"
            ? new Date(nextRetryAt).toISOString()
            : null,
      });
      setAttemptId(crypto.randomUUID());
      setNote("");
      setNextRetryAt("");
      setNoShowReason("");
      setRebookResult("PENDING");
      setRecording(false);
      onSaved();
      await showSuccess("تم تسجيل محاولة التواصل");
    },
  });
  const whatsApp = task.phone.replace(/\D/g, "").replace(/^0/, "20");
  const dueLabel =
    task.dueBucket === "OVERDUE"
      ? "متأخرة"
      : task.dueBucket === "TODAY"
        ? "اليوم"
        : "قادمة";
  const decisionLabel = latest?.appointmentDecision
    ? (
        {
          NOT_APPLICABLE: "غير مطلوب",
          BOOKED: "تم الحجز",
          DECLINED: "رفض الحجز",
          PENDING: "القرار معلق",
        } as Record<string, string>
      )[latest.appointmentDecision]
    : "لا يوجد قرار";
  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <Link
            to={`/patients/${task.patientId}`}
            className="font-bold hover:text-gold-500"
          >
            {task.patientName}
          </Link>
          <p className="number-ltr mt-1 text-right text-xs text-ink-500">
            {patientFileLabel(task.fileNumber)} · {task.phone}
          </p>
        </div>
        <span
          className={`rounded-full px-2 py-1 text-[10px] font-bold ${task.dueBucket === "OVERDUE" ? "bg-danger/10 text-danger" : "bg-gold-400/10 text-gold-600"}`}
        >
          {dueLabel} · {task.dueDate}
        </span>
      </div>
      <p className="mt-3 text-sm">{task.reason}</p>
      <p className="mt-1 text-xs font-bold text-gold-700">
        {task.specialization === "ORTHODONTICS"
          ? "متابعة التقويم"
          : "التركيبات وباقي الخدمات"}{" "}
        · {task.assignedEmployeeName ?? "غير مسندة — تحتاج تعيين مسؤول"}
      </p>
      <p className="mt-1 text-xs text-ink-500">
        {task.reasonType === "NO_SHOW" ? "متابعة عدم حضور · " : ""}
        {task.preferredDoctorName ?? "أي طبيب"} · يبدأ التواصل{" "}
        {task.contactFromDate}
      </p>
      {latest && (
        <div className="mt-3 rounded-xl border border-success/15 bg-success/[0.06] p-3">
          <p className="text-xs font-bold text-success">
            آخر محاولة · إجمالي المحاولات {task.attemptCount}
          </p>
          <p className="mt-1 text-sm font-semibold">
            {contactResultLabel(latest.result)} · {decisionLabel}
          </p>
          <p className="mt-1 text-xs text-ink-500">
            {latest.actor} ·{" "}
            {new Date(latest.occurredAt).toLocaleString("ar-EG", {
              timeZone: "Africa/Cairo",
            })}
          </p>
        </div>
      )}
      {canAssign && (
        <label className="mt-4 block text-xs font-bold">
          مسؤول المتابعة
          <select
            className="field mt-1"
            value={task.assignedEmployeeId ?? ""}
            onChange={(event) => void onAssign(event.target.value || null)}
          >
            <option value="">غير مسندة — تحتاج تعيين مسؤول</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.fullName}
              </option>
            ))}
          </select>
        </label>
      )}
      {actionable && canOperate ? (
        <>
          <div className="mt-4 flex flex-wrap gap-2">
            <a
              href={`tel:${task.phone}`}
              onClick={() => {
                setChannel("CALL");
                setRecording(true);
              }}
            >
              <Button
                size="sm"
                variant="secondary"
                icon={<Phone className="size-3.5" />}
              >
                اتصال
              </Button>
            </a>
            <Button
              size="sm"
              variant="secondary"
              icon={<MessageCircle className="size-3.5" />}
              onClick={() => setMessageOpen((value) => !value)}
            >
              معاينة رسالة
            </Button>
            <Button size="sm" variant="gold" onClick={onBook}>
              حجز المتابعة
            </Button>
            {!recording && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setRecording(true)}
              >
                سجل النتيجة
              </Button>
            )}
          </div>
          {messageOpen && (
            <div className="mt-3 rounded-xl border border-black/[0.07] p-3">
              <p className="text-xs font-bold">رسالة إدارية قابلة للتعديل</p>
              <textarea
                className="field mt-2 min-h-28"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
              />
              <p className="mt-2 text-[11px] text-ink-500">
                فتح WhatsApp لا يعني إن الرسالة اتبعتت أو إن الموعد اتأكد. سجّل
                النتيجة بعد التواصل.
              </p>
              <a
                href={`https://wa.me/${whatsApp}?text=${encodeURIComponent(message)}`}
                target="_blank"
                rel="noreferrer"
                onClick={() => {
                  setChannel("WHATSAPP");
                  setRecording(true);
                }}
              >
                <Button className="mt-2" size="sm" variant="secondary">
                  فتح WhatsApp بالنص
                </Button>
              </a>
            </div>
          )}
          {recording && (
            <div className="mt-3 rounded-xl border border-black/[0.07] p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <select
                  className="field"
                  value={result}
                  onChange={(event) =>
                    setResult(event.target.value as ContactResult)
                  }
                >
                  <option value="CONTACTED">تم التواصل</option>
                  <option value="NO_ANSWER">لم يرد</option>
                  <option value="BUSY">مشغول</option>
                  <option value="CALL_BACK_LATER">اتصال لاحقًا</option>
                </select>
                <input
                  className="field"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder={
                    task.failedAttemptCount >= 2
                      ? "ملاحظة المحاولة الأخيرة (مطلوبة) المراد مراجعتها"
                      : task.reasonType === "NO_SHOW"
                        ? "ملاحظة (مطلوبة مع أخرى)"
                        : "ملاحظة اختيارية"
                  }
                />
              </div>
              {result === "CALL_BACK_LATER" && (
                <label className="mt-2 block text-xs font-bold">
                  موعد إعادة الاتصال
                  <input
                    className="field mt-1"
                    type="datetime-local"
                    value={nextRetryAt}
                    onChange={(event) => setNextRetryAt(event.target.value)}
                  />
                </label>
              )}
              {task.reasonType === "NO_SHOW" && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <select
                    className="field"
                    value={noShowReason}
                    onChange={(event) =>
                      setNoShowReason(event.target.value as typeof noShowReason)
                    }
                  >
                    <option value="">سبب عدم الحضور غير معروف</option>
                    <option value="FORGOT">نسي الموعد</option>
                    <option value="EMERGENCY">ظرف طارئ</option>
                    <option value="TIME_NOT_SUITABLE">الوقت غير مناسب</option>
                    <option value="TRANSPORTATION">مواصلات</option>
                    <option value="COST">التكلفة</option>
                    <option value="NO_LONGER_NEEDED">لا يحتاج الموعد</option>
                    <option value="OTHER">سبب آخر</option>
                  </select>
                  <select
                    className="field"
                    value={rebookResult}
                    onChange={(event) =>
                      setRebookResult(event.target.value as typeof rebookResult)
                    }
                  >
                    <option value="PENDING">إعادة الحجز معلقة</option>
                    <option value="BOOKED">تمت إعادة الحجز</option>
                    <option value="DECLINED">رفض إعادة الحجز</option>
                    <option value="NOT_APPLICABLE">غير مطلوب</option>
                  </select>
                </div>
              )}
              {mutation.isError && (
                <p className="mt-2 text-xs text-danger">
                  {mutation.error instanceof Error
                    ? mutation.error.message
                    : "تعذر تسجيل المحاولة."}
                </p>
              )}
              <div className="mt-3 flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={mutation.isPending}
                  onClick={() => setRecording(false)}
                >
                  إلغاء
                </Button>
                <Button
                  size="sm"
                  disabled={
                    mutation.isPending ||
                    (task.reasonType === "NO_SHOW" &&
                      noShowReason === "OTHER" &&
                      !note.trim()) ||
                    (task.failedAttemptCount >= 2 &&
                      ["NO_ANSWER", "BUSY"].includes(result) &&
                      !note.trim()) ||
                    (result === "CALL_BACK_LATER" && !nextRetryAt)
                  }
                  onClick={() => mutation.mutate()}
                >
                  {mutation.isPending ? "جاري الحفظ…" : "تسجيل المكالمة"}
                </Button>
              </div>
            </div>
          )}
        </>
      ) : (
        <p
          className={`mt-4 rounded-xl p-3 text-xs font-bold ${task.queueBucket === "EXHAUSTED" ? "bg-danger/[0.07] text-danger" : task.unassigned ? "bg-amber-50 text-amber-800" : "bg-blue-50 text-blue-700"}`}
        >
          {task.queueBucket === "EXHAUSTED"
            ? "تم استنفاد 3 محاولات. آخر ملاحظة محفوظة للمراجعة، ولن يتم إلغاء الموعد تلقائيًا."
            : task.unassigned
              ? "غير مسندة — تحتاج تعيين مسؤول مؤهل قبل التواصل."
              : "قادمة — لا يلزم التواصل الآن، ولن يتم إنشاء موعد تلقائي."}
        </p>
      )}
    </Card>
  );
}

function AppointmentContactDialog({
  appointment,
  onClose,
  onSaved,
}: {
  appointment: Appointment;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const [attemptId] = useState(() => crypto.randomUUID());
  const [channel, setChannel] = useState<"CALL" | "WHATSAPP">("CALL");
  const [result, setResult] = useState<ContactResult>("CONTACTED");
  const [appointmentDisposition, setAppointmentDisposition] =
    useState<AppointmentDisposition>("NO_CHANGE");
  const [note, setNote] = useState("");
  const [nextRetryAt, setNextRetryAt] = useState("");
  const mutation = useMutation({
    mutationFn: () =>
      journeyApi.recordPatientContactAttempt(
        accessToken!,
        appointment.patientId,
        {
          attemptId,
          appointmentId: appointment.id,
          channel,
          result,
          appointmentDisposition,
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(result === "CALL_BACK_LATER"
            ? { nextRetryAt: new Date(nextRetryAt).toISOString() }
            : {}),
        },
      ),
    onSuccess: onSaved,
    onError: () => {
      void queryClient.invalidateQueries({
        queryKey: ["call-center-appointments"],
      });
    },
  });
  const whatsApp = appointment.phone.replace(/\D/g, "").replace(/^0/, "20");
  const appointmentLabel =
    appointment.purpose === "ORTHODONTIC_FOLLOW_UP"
      ? "متابعة التقويم"
      : [
            "GENERAL_FOLLOW_UP",
            "PROSTHODONTIC_FOLLOW_UP",
            "IMPLANT_FOLLOW_UP",
          ].includes(appointment.purpose)
        ? "موعد المتابعة"
        : "موعد الكشف";
  const appointmentDate = new Date(
    appointment.plannedStartAt,
  ).toLocaleDateString("ar-EG", { timeZone: "Africa/Cairo" });
  const appointmentTime = new Date(
    appointment.plannedStartAt,
  ).toLocaleTimeString("ar-EG", {
    timeZone: "Africa/Cairo",
    hour: "2-digit",
    minute: "2-digit",
  });
  const [confirmationMessage, setConfirmationMessage] = useState(
    `أهلًا ${appointment.patientName}، بنأكد مع حضرتك ${appointmentLabel} مع ${appointment.doctorName} يوم ${appointmentDate} الساعة ${appointmentTime}. برجاء التواصل مع العيادة لو محتاج تعدّل الموعد.`,
  );
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
    >
      <Card className="w-full max-w-lg p-5">
        <div>
          <p className="text-xs font-bold text-gold-500">
            {appointment.patientName} ·{" "}
            {patientFileLabel(appointment.fileNumber)}
          </p>
          <h2 className="mt-1 text-xl font-bold">سجل نتيجة التواصل</h2>
          <p className="mt-2 text-sm text-ink-500">
            محاولة التواصل وقرار الموعد حقيقتان منفصلتان، وكل محاولة تتحفظ كسجل
            جديد.
          </p>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <a
            href={`tel:${appointment.phone}`}
            onClick={() => setChannel("CALL")}
          >
            <Button
              className="w-full"
              variant={channel === "CALL" ? "primary" : "secondary"}
              icon={<Phone className="size-4" />}
            >
              اتصال
            </Button>
          </a>
          <a
            href={`https://wa.me/${whatsApp}?text=${encodeURIComponent(confirmationMessage)}`}
            target="_blank"
            rel="noreferrer"
            onClick={() => setChannel("WHATSAPP")}
          >
            <Button
              className="w-full"
              variant={channel === "WHATSAPP" ? "primary" : "secondary"}
              icon={<MessageCircle className="size-4" />}
            >
              WhatsApp بنص التأكيد
            </Button>
          </a>
        </div>
        <label className="mt-3 block text-xs font-bold">
          معاينة رسالة التأكيد وتعديلها
          <textarea
            className="field mt-1 min-h-24"
            value={confirmationMessage}
            onChange={(event) => setConfirmationMessage(event.target.value)}
          />
        </label>
        <p className="mt-2 text-[11px] text-ink-500">
          فتح WhatsApp لا يثبت الإرسال أو التأكيد. سجّل نتيجة التواصل وقرار
          الموعد بشكل منفصل.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-bold">
            نتيجة محاولة التواصل
            <select
              className="field mt-1"
              value={result}
              onChange={(e) => setResult(e.target.value as ContactResult)}
            >
              <option value="CONTACTED">تم التواصل</option>
              <option value="NO_ANSWER">لم يرد</option>
              <option value="BUSY">مشغول</option>
              <option value="CALL_BACK_LATER">اتصل لاحقًا</option>
            </select>
          </label>
          <label className="text-xs font-bold">
            قرار الموعد
            <select
              className="field mt-1"
              value={appointmentDisposition}
              onChange={(e) =>
                setAppointmentDisposition(
                  e.target.value as AppointmentDisposition,
                )
              }
            >
              <option value="NO_CHANGE">لا تغيير</option>
              <option value="CONFIRMED">تم التأكيد</option>
              <option value="RESCHEDULE_REQUESTED">طلب إعادة جدولة</option>
              <option value="CANCEL_REQUESTED">طلب إلغاء</option>
            </select>
          </label>
        </div>
        {result === "CALL_BACK_LATER" && (
          <label className="mt-3 block text-xs font-bold">
            موعد إعادة الاتصال
            <input
              className="field mt-1"
              type="datetime-local"
              value={nextRetryAt}
              onChange={(e) => setNextRetryAt(e.target.value)}
            />
          </label>
        )}
        <label className="mt-3 block text-xs font-bold">
          {appointment.failedContactAttemptCount >= 2 &&
          ["NO_ANSWER", "BUSY"].includes(result)
            ? "ملاحظة المحاولة الأخيرة (مطلوبة)"
            : "ملاحظة اختيارية"}
          <textarea
            className="field mt-1 min-h-20"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        {mutation.isError && (
          <p className="mt-3 text-sm text-danger">
            {(mutation.error as JourneyApiError).message}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            إلغاء
          </Button>
          <Button
            variant="gold"
            disabled={
              mutation.isPending ||
              (result === "CALL_BACK_LATER" && !nextRetryAt) ||
              (appointment.failedContactAttemptCount >= 2 &&
                ["NO_ANSWER", "BUSY"].includes(result) &&
                !note.trim())
            }
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? "جاري الحفظ…" : "حفظ المحاولة"}
          </Button>
        </div>
      </Card>
    </div>
  );
}
