import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { X, CheckCircle2, ChevronDown, MapPin, Instagram, MessageCircle, Clock, AlertCircle, Sparkles, Tag, Banknote, Landmark, CreditCard, Wallet } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { fetchAPI } from "@/lib/api";
import { DEFAULT_SERVICES } from "@/lib/defaultServices";
import {
  fetchPublicInfo,
  instagramHandle,
  whatsappUrl,
  mapsUrl,
  type PublicInfo,
} from "@/lib/publicInfo";

interface Service { id: string; name: string; category: string; duration: number; price: number; }
interface Professional { id: string; name: string; role: string; color: string; initial: string; photo?: string; }
interface ComboStep { serviceId: string; professionalId: string; time: string; endTime: string; duration: number; }
interface ComboOption { startTime: string; endTime: string; totalGapMinutes: number; steps: ComboStep[]; }

interface BookingWizardProps {
  onClose: () => void;
  initialServiceId?: string;
  publicInfo?: PublicInfo | null;
}

const norm = (s: string) => s.toLowerCase().trim();

const PAYMENT_OPTIONS = [
  { id: "Efectivo", label: "Efectivo", badge: "10% OFF", icon: Banknote },
  { id: "Transferencia", label: "Transferencia", badge: null, icon: Landmark },
  { id: "Mercado Pago", label: "Mercado Pago", badge: null, icon: Wallet },
  { id: "Tarjeta", label: "Tarjeta", badge: null, icon: CreditCard },
] as const;

export default function BookingWizard({ onClose, initialServiceId, publicInfo: publicInfoProp }: BookingWizardProps) {
  const [services, setServices] = useState<Service[]>(DEFAULT_SERVICES);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [professionalServices, setProfessionalServices] = useState<{ id: string; professionalId: string; serviceId: string }[]>([]);
  const [professionalSchedules, setProfessionalSchedules] = useState<{ dayOfWeek: number }[]>([]);
  const [blockedDates, setBlockedDates] = useState<string[]>([]); // YYYY-MM-DD array

  const [publicInfo, setPublicInfo] = useState<PublicInfo | null>(publicInfoProp ?? null);
  const [dataLoading, setDataLoading] = useState(true);
  const [dataError, setDataError] = useState(false);

  const [openCategory, setOpenCategory] = useState<string | null>(null);
  const [selectedServices, setSelectedServices] = useState<Service[]>([]);
  const [selectedProfessional, setSelectedProfessional] = useState<Professional | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [selectedTime, setSelectedTime] = useState<string>("");
  const [clientData, setClientData] = useState({ name: "", phone: "", birthday: "", notes: "" });
  const [paymentMethod, setPaymentMethod] = useState<string>("");

  const [voucherCode, setVoucherCode] = useState("");
  const [voucherDiscount, setVoucherDiscount] = useState<{ type: string; value: number } | null>(null);
  const [voucherStatus, setVoucherStatus] = useState<"idle" | "validating" | "valid" | "invalid">("idle");
  const [voucherMessage, setVoucherMessage] = useState("");

  const [availableTimes, setAvailableTimes] = useState<string[]>([]);
  const [loadingTimes, setLoadingTimes] = useState(false);
  const [availabilityByProf, setAvailabilityByProf] = useState<Record<string, Record<string, string[]>>>({});
  const [loadingDays, setLoadingDays] = useState(false);
  const [comboDays, setComboDays] = useState<Record<string, ComboOption[]>>({});
  const [loadingCombo, setLoadingCombo] = useState(false);
  const [selectedComboOption, setSelectedComboOption] = useState<ComboOption | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [serviceWarning, setServiceWarning] = useState("");
  const [success, setSuccess] = useState(false);
  const [initialized, setInitialized] = useState(false);

  // Upsell post-confirmación (con disponibilidad real)
  interface UpsellSuggestion { service: Service; time: string; date: string; }
  const [upsellSuggestions, setUpsellSuggestions] = useState<UpsellSuggestion[]>([]);
  const [selectedUpsellIndex, setSelectedUpsellIndex] = useState<number>(0);
  const [upsellLoading, setUpsellLoading] = useState(false);
  const [upsellDismissed, setUpsellDismissed] = useState(false);
  const [upsellBookingLoading, setUpsellBookingLoading] = useState(false);
  const [upsellBookingSuccess, setUpsellBookingSuccess] = useState(false);
  const [upsellBookingError, setUpsellBookingError] = useState("");
  const [firstAppointmentId, setFirstAppointmentId] = useState("");
  const [altDiscountApplied, setAltDiscountApplied] = useState(false);

  const timesSectionRef = useRef<HTMLDivElement | null>(null);
  const detailsSectionRef = useRef<HTMLDivElement | null>(null);

  const loadData = () => {
    setDataLoading(true);
    setDataError(false);
    Promise.all([
      fetchAPI("/api/data/services")
        .then(async r => {
          if (!r.ok) return DEFAULT_SERVICES;
          const data = await r.json();
          return Array.isArray(data) && data.length > 0 ? data : DEFAULT_SERVICES;
        })
        .catch(() => DEFAULT_SERVICES),
      fetchAPI("/api/data/professionals")
        .then(async r => {
          if (!r.ok) return [];
          return r.json();
        })
        .catch(() => []),
      fetchAPI("/api/data/professional-services")
        .then(async r => {
          if (!r.ok) return [];
          return r.json();
        })
        .catch(() => []),
      publicInfoProp ? Promise.resolve(publicInfoProp) : fetchPublicInfo(),
    ])
      .then(([svcs, profs, links, info]) => {
        setServices(Array.isArray(svcs) && svcs.length > 0 ? svcs : DEFAULT_SERVICES);
        setProfessionals(Array.isArray(profs) ? profs : []);
        setProfessionalServices(Array.isArray(links) ? links : []);
        setPublicInfo(info);
      })
      .catch(() => {
        setServices(DEFAULT_SERVICES);
      })
      .finally(() => setDataLoading(false));
  };

  useEffect(() => { loadData(); }, [publicInfoProp]);

  const activeProfessionals = useMemo(
    () => professionals.filter(p => norm(p.role) !== "admin"),
    [professionals]
  );

  const canProfessionalPerformService = useCallback((p: Professional, svc: Service) => {
    if (norm(p.role) === "admin") return false;
    const hasExplicit = professionalServices.some(ps => ps.professionalId === p.id && ps.serviceId === svc.id);
    if (hasExplicit) return true;
    const hasAnyMapping = professionalServices.some(ps => ps.professionalId === p.id);
    if (!hasAnyMapping) {
      const cats = (p.role || "").split(",").map(r => norm(r.trim()));
      return cats.includes(norm(svc.category));
    }
    return false;
  }, [professionalServices]);

  const professionalsByServiceId = useMemo(() => {
    const map = new Map<string, Professional[]>();
    for (const svc of services) {
      map.set(svc.id, activeProfessionals.filter(p => canProfessionalPerformService(p, svc)));
    }
    return map;
  }, [services, activeProfessionals, canProfessionalPerformService]);

  const hasLoadedProfessionals = !dataLoading && activeProfessionals.length > 0;

  useEffect(() => {
    if (initialized || dataLoading || !initialServiceId || services.length === 0) return;
    const svc = services.find(s => s.id === initialServiceId);
    if (svc) {
      setOpenCategory(svc.category);
      const svcProfs = professionalsByServiceId.get(svc.id) ?? [];
      if (hasLoadedProfessionals && svcProfs.length === 0) {
        setServiceWarning(`"${svc.name}" no tiene una profesional asignada en este momento y no se puede reservar.`);
      } else {
        setSelectedServices([svc]);
      }
    }
    setInitialized(true);
  }, [initialized, dataLoading, initialServiceId, services, professionalsByServiceId, hasLoadedProfessionals]);

  useEffect(() => {
    setProfessionalSchedules([]);
    setBlockedDates([]);
    if (!selectedProfessional) return;

    let cancelled = false;
    const profId = selectedProfessional.id;

    fetchAPI("/api/data/schedules")
      .then(r => (r.ok ? r.json() : []))
      .then(data => {
        if (!cancelled) {
          setProfessionalSchedules(Array.isArray(data) ? data.filter((s: any) => s.professionalId === profId) : []);
        }
      })
      .catch(console.error);

    fetchAPI("/api/data/blocked-dates")
      .then(r => (r.ok ? r.json() : []))
      .then((data: any[]) => {
        if (!cancelled) {
          setBlockedDates(Array.isArray(data) ? data.filter(b => b.professionalId === profId).map(b => b.date) : []);
        }
      })
      .catch(console.error);

    return () => {
      cancelled = true;
    };
  }, [selectedProfessional]);


  const categories = useMemo(() => [...new Set(services.map(s => s.category))], [services]);

  const filteredProfessionals = useMemo(() => {
    if (selectedServices.length === 0) return activeProfessionals;
    return activeProfessionals.filter(p =>
      selectedServices.every(selSvc => canProfessionalPerformService(p, selSvc))
    );
  }, [activeProfessionals, selectedServices, canProfessionalPerformService]);

  const servicesWithoutProf = useMemo(() => {
    if (!hasLoadedProfessionals) return [];
    return selectedServices.filter(s => (professionalsByServiceId.get(s.id)?.length ?? 0) === 0);
  }, [hasLoadedProfessionals, selectedServices, professionalsByServiceId]);

  const formatISO = (d: Date) => {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  };

  const DAYS_SHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

  const next21Days = useMemo(() => {
    const days: Date[] = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (let i = 0; i < 21; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() + i);
      days.push(d);
    }
    return days;
  }, []);

  const next21DateStrings = useMemo(() => next21Days.map(formatISO).join(","), [next21Days]);

  const formatShortDate = (dateISO: string) => {
    const [y, m, d] = dateISO.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return `${DAYS_SHORT[dt.getDay()]} ${d} ${dt.toLocaleString("es", { month: "short" })}`;
  };

  const totalSelectedDuration = useMemo(
    () => selectedServices.reduce((acc, s) => acc + (Number(s.duration) || 0), 0),
    [selectedServices]
  );

  const allowedDaysOfWeek = useMemo(
    () => Array.from(new Set(professionalSchedules.map(s => s.dayOfWeek))),
    [professionalSchedules]
  );
  const blockedDatesSet = useMemo(() => new Set(blockedDates), [blockedDates]);

  const availableDays = useMemo(() => {
    return next21Days.filter(d => {
      const dateISO = formatISO(d);
      const isAllowed = allowedDaysOfWeek.length === 0 || allowedDaysOfWeek.includes(d.getDay());
      const isBlocked = blockedDatesSet.has(dateISO);
      return isAllowed && !isBlocked;
    });
  }, [next21Days, allowedDaysOfWeek, blockedDatesSet]);

  const profIdsKey = useMemo(
    () => filteredProfessionals.map(p => p.id).join(","),
    [filteredProfessionals]
  );

  const isComboMode =
    selectedServices.length > 1 &&
    filteredProfessionals.length === 0 &&
    servicesWithoutProf.length === 0 &&
    hasLoadedProfessionals;

  const comboRequestItems = useMemo(() => {
    return selectedServices.map(s => ({
      serviceId: s.id,
      duration: Number(s.duration) || 30,
      professionalIds: (professionalsByServiceId.get(s.id) ?? []).map(p => p.id),
    }));
  }, [selectedServices, professionalsByServiceId]);

  const comboItemsKey = useMemo(() => JSON.stringify(comboRequestItems), [comboRequestItems]);

  useEffect(() => {
    if (!isComboMode) {
      setComboDays({});
      setLoadingCombo(false);
      setSelectedComboOption(null);
      return;
    }

    let cancelled = false;
    setLoadingCombo(true);
    fetchAPI("/api/bookings/combo-availability", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: comboRequestItems,
        dates: next21Days.map(formatISO),
      }),
    })
      .then(async r => (r.ok ? r.json() : null))
      .then(data => {
        if (cancelled) return;
        setComboDays(data?.days && typeof data.days === "object" ? data.days : {});
      })
      .catch(() => {
        if (!cancelled) setComboDays({});
      })
      .finally(() => {
        if (!cancelled) setLoadingCombo(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isComboMode, comboItemsKey, comboRequestItems, next21Days]);

  const nearestComboSlots = useMemo(() => {
    if (!isComboMode) return [];
    const list: { date: string; option: ComboOption }[] = [];
    for (const d of next21Days) {
      const dateStr = formatISO(d);
      const options = comboDays[dateStr];
      if (!Array.isArray(options) || options.length === 0) continue;
      for (const opt of options) {
        list.push({ date: dateStr, option: opt });
      }
    }
    list.sort(
      (a, b) =>
        a.option.totalGapMinutes - b.option.totalGapMinutes ||
        a.date.localeCompare(b.date) ||
        a.option.startTime.localeCompare(b.option.startTime)
    );
    return list.slice(0, 4);
  }, [isComboMode, next21Days, comboDays]);

  useEffect(() => {
    if (selectedServices.length === 0 || !profIdsKey) {
      setAvailabilityByProf({});
      setLoadingDays(false);
      return;
    }

    let cancelled = false;
    setLoadingDays(true);
    fetchAPI(
      `/api/bookings/availability-days?professionalIds=${encodeURIComponent(profIdsKey)}&serviceDuration=${totalSelectedDuration}&dates=${encodeURIComponent(next21DateStrings)}`
    )
      .then(async r => (r.ok ? r.json() : null))
      .then(data => {
        if (cancelled) return;
        setAvailabilityByProf(data?.daysByProfessional && typeof data.daysByProfessional === "object" ? data.daysByProfessional : {});
      })
      .catch(() => {
        if (!cancelled) setAvailabilityByProf({});
      })
      .finally(() => {
        if (!cancelled) setLoadingDays(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedServices.length, profIdsKey, totalSelectedDuration, next21DateStrings]);

  const earliestSlotByProfId = useMemo(() => {
    const map = new Map<string, { date: string; time: string }>();
    for (const p of filteredProfessionals) {
      const profDays = availabilityByProf[p.id];
      if (!profDays) continue;
      const datesSorted = Object.keys(profDays).sort();
      for (const d of datesSorted) {
        const times = profDays[d];
        if (Array.isArray(times) && times.length > 0) {
          map.set(p.id, { date: d, time: times[0] });
          break;
        }
      }
    }
    return map;
  }, [filteredProfessionals, availabilityByProf]);

  const nearestSlots = useMemo(() => {
    if (selectedServices.length === 0 || filteredProfessionals.length === 0) return [];
    const allSlots: { prof: Professional; date: string; time: string }[] = [];
    for (const prof of filteredProfessionals) {
      const profDays = availabilityByProf[prof.id];
      if (!profDays) continue;
      for (const [date, times] of Object.entries(profDays)) {
        if (!Array.isArray(times)) continue;
        for (const time of times) {
          allSlots.push({ prof, date, time });
        }
      }
    }
    allSlots.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));

    const picked: { prof: Professional; date: string; time: string }[] = [];
    const seen = new Set<string>();

    // Ensure each eligible professional's earliest opening is represented first
    const perProfEarliest = filteredProfessionals
      .map(p => {
        const slot = earliestSlotByProfId.get(p.id);
        return slot ? { prof: p, date: slot.date, time: slot.time } : null;
      })
      .filter((x): x is { prof: Professional; date: string; time: string } => x !== null)
      .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));

    for (const s of perProfEarliest) {
      if (picked.length >= 4) break;
      const key = `${s.prof.id}-${s.date}-${s.time}`;
      if (!seen.has(key)) {
        seen.add(key);
        picked.push(s);
      }
    }

    for (const s of allSlots) {
      if (picked.length >= 4) break;
      const key = `${s.prof.id}-${s.date}-${s.time}`;
      if (!seen.has(key)) {
        seen.add(key);
        picked.push(s);
      }
    }

    return picked.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  }, [selectedServices.length, filteredProfessionals, availabilityByProf, earliestSlotByProfId]);

  useEffect(() => {
    if (selectedDate && selectedProfessional && selectedServices.length > 0) {
      const seededTimes = availabilityByProf[selectedProfessional.id]?.[selectedDate];
      if (Array.isArray(seededTimes)) {
        setAvailableTimes(seededTimes);
        setLoadingTimes(false);
      } else {
        setLoadingTimes(true);
      }

      const totalDuration = selectedServices.reduce((acc, s) => acc + (Number(s.duration) || 0), 0);
      fetchAPI(`/api/bookings/availability?date=${selectedDate}&professionalId=${selectedProfessional.id}&serviceDuration=${totalDuration}`)
        .then(async r => {
          if (!r.ok) {
            console.error("Error fetching availability:", r.status);
            return { availableTimes: [] };
          }
          return r.json();
        })
        .then(data => {
          const times: string[] = data?.availableTimes || [];
          const nowArgDate = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
          const nowArgTime = new Date().toLocaleTimeString("en-GB", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit" });
          const [nowH, nowM] = nowArgTime.split(":").map(Number);
          const nowMinutes = nowH * 60 + nowM;

          const filtered = times.filter(t => {
            if (selectedDate === nowArgDate) {
              const [h, m] = t.split(":").map(Number);
              const slotMins = h * 60 + m;
              return slotMins > nowMinutes + 15;
            }
            return true;
          });

          setAvailableTimes(filtered);
          setSelectedTime(prev => (prev && filtered.includes(prev) ? prev : ""));
        })
        .catch(err => {
          console.error(err);
          if (!Array.isArray(seededTimes)) {
            setAvailableTimes([]);
          }
        })
        .finally(() => setLoadingTimes(false));
    }
  }, [selectedDate, selectedProfessional, selectedServices, availabilityByProf]);

  useEffect(() => {
    if (isComboMode) {
      if (selectedDate) return;
      const firstComboDay = next21Days.find(d => (comboDays[formatISO(d)]?.length ?? 0) > 0);
      if (firstComboDay) {
        setSelectedDate(formatISO(firstComboDay));
      }
      return;
    }
    if (!selectedProfessional || selectedDate) return;
    const profDays = availabilityByProf[selectedProfessional.id];
    if (!profDays) return;
    const firstAvailable = next21Days.find(d => (profDays[formatISO(d)]?.length ?? 0) > 0);
    if (firstAvailable) {
      setSelectedDate(formatISO(firstAvailable));
    }
  }, [isComboMode, comboDays, selectedProfessional, selectedDate, availabilityByProf, next21Days]);

  useEffect(() => {
    if (filteredProfessionals.length === 1) {
      setSelectedProfessional(prev => prev?.id === filteredProfessionals[0].id ? prev : filteredProfessionals[0]);
    } else if (selectedProfessional && !filteredProfessionals.some(p => p.id === selectedProfessional.id)) {
      setSelectedProfessional(null);
      setSelectedDate("");
      setSelectedTime("");
    }
  }, [filteredProfessionals, selectedProfessional]);

  const toggleService = (s: Service) => {
    const alreadySelected = selectedServices.some(sel => sel.id === s.id);
    if (alreadySelected) {
      setSelectedServices(selectedServices.filter(sel => sel.id !== s.id));
      setServiceWarning("");
    } else {
      const svcProfs = professionalsByServiceId.get(s.id) ?? [];
      if (hasLoadedProfessionals && svcProfs.length === 0) {
        setServiceWarning(`"${s.name}" no tiene una profesional asignada en este momento y no se puede seleccionar.`);
        return;
      }
      setSelectedServices([...selectedServices, s]);
      setServiceWarning("");
    }
    setSelectedProfessional(null);
    setSelectedComboOption(null);
    setSelectedDate("");
    setSelectedTime("");
    setSubmitError("");
  };

  const validateVoucher = async () => {
    if (!voucherCode) return;
    setVoucherStatus("validating");
    try {
      const res = await fetchAPI("/api/vouchers/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: voucherCode }),
      });
      const data = await res.json();
      if (data.valid) {
        setVoucherStatus("valid");
        setVoucherDiscount({ type: data.discountType, value: data.discountValue });
        setVoucherMessage(data.message);
      } else {
        setVoucherStatus("invalid");
        setVoucherDiscount(null);
        setVoucherMessage(data.error);
      }
    } catch {
      setVoucherStatus("invalid");
      setVoucherMessage("Error de conexión");
    }
  };

  const addMinutes = (timeStr: string, minutes: number): string => {
    const [h, m] = timeStr.split(":").map(Number);
    const total = h * 60 + m + minutes;
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  };

  const handleUpsellBooking = async () => {
    const currentUpsell = upsellSuggestions[selectedUpsellIndex];
    const targetProfId = selectedProfessional?.id || selectedComboOption?.steps[selectedComboOption.steps.length - 1]?.professionalId;
    if (!currentUpsell || !targetProfId) return;
    setUpsellBookingLoading(true);
    setUpsellBookingError("");
    try {
      const baseUpsellPrice = Math.round(currentUpsell.service.price * 0.95);
      const discountedPrice = paymentMethod === "Efectivo" ? Math.round(baseUpsellPrice * 0.90) : baseUpsellPrice;
      const res = await fetchAPI("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client: clientData,
          appointment: {
            serviceIds: [currentUpsell.service.id],
            professionalId: targetProfId,
            date: currentUpsell.date,
            time: currentUpsell.time,
            duration: currentUpsell.service.duration,
            price: discountedPrice,
            paymentMethod: paymentMethod || undefined,
            notes: `UPSELL_5PCT - vinculado a turno ${firstAppointmentId}`,
          },
        }),
      });
      if (res.ok) {
        setUpsellBookingSuccess(true);
        setUpsellDismissed(true);
      } else {
        const data = await res.json().catch(() => ({}));
        setUpsellBookingError(data.error || "No se pudo reservar. Intentá de nuevo.");
      }
    } catch {
      setUpsellBookingError("Error de conexión al intentar reservar.");
    } finally {
      setUpsellBookingLoading(false);
    }
  };

  const computeFinalPrice = (basePrice: number) => {
    let total = basePrice;
    if (altDiscountApplied) {
      total = total - total * 0.05;
    }
    if (voucherStatus === "valid" && voucherDiscount) {
      if (voucherDiscount.type === "percent") {
        total = total - total * (voucherDiscount.value / 100);
      } else if (voucherDiscount.type === "fixed") {
        total = Math.max(0, total - voucherDiscount.value);
      }
    }
    if (paymentMethod === "Efectivo") {
      total = total * 0.90;
    }
    return Math.max(0, Math.round(total));
  };

  const handleSubmit = async () => {
    if (isComboMode) {
      if (!selectedComboOption || !selectedDate) {
        setSubmitError("Elegí un horario combinado para continuar");
        return;
      }
    } else if (!selectedProfessional) {
      setSubmitError("Elegí una profesional para continuar");
      return;
    }
    const phone = clientData.phone.replace(/\D/g, "");
    if (phone.length < 10) {
      setSubmitError("Ingresá un teléfono válido con código de área");
      return;
    }
    if (!paymentMethod) {
      setSubmitError("Elegí una forma de pago para continuar");
      return;
    }

    setLoading(true);
    setSubmitError("");
    try {
      const totalDuration = selectedServices.reduce((acc, s) => acc + s.duration, 0);
      const basePrice = selectedServices.reduce((acc, s) => acc + s.price, 0);
      const totalPrice = computeFinalPrice(basePrice);

      const serviceMap = new Map(selectedServices.map(s => [s.id, s]));
      let comboStepsPayload: { serviceId: string; professionalId: string; time: string; duration: number; price: number }[] | undefined;

      if (isComboMode && selectedComboOption) {
        let remaining = totalPrice;
        comboStepsPayload = selectedComboOption.steps.map((st, idx) => {
          const svcPrice = serviceMap.get(st.serviceId)?.price ?? 0;
          let stepPrice = basePrice > 0 ? Math.round((svcPrice / basePrice) * totalPrice) : 0;
          if (idx === selectedComboOption.steps.length - 1) {
            stepPrice = Math.max(0, remaining);
          } else {
            stepPrice = Math.min(Math.max(0, stepPrice), remaining);
            remaining -= stepPrice;
          }
          return {
            serviceId: st.serviceId,
            professionalId: st.professionalId,
            time: st.time,
            duration: st.duration,
            price: stepPrice,
          };
        });
      }

      const primaryProfId = isComboMode && selectedComboOption
        ? selectedComboOption.steps[0].professionalId
        : selectedProfessional!.id;
      const startTimeToSend = isComboMode && selectedComboOption
        ? selectedComboOption.startTime
        : selectedTime;

      const payload = {
        serviceId: selectedServices[0]?.id,
        serviceIds: selectedServices.map(s => s.id),
        services: selectedServices.map(s => s.id),
        professionalId: primaryProfId,
        date: selectedDate,
        time: startTimeToSend,
        duration: totalDuration,
        price: totalPrice,
        clientName: clientData.name,
        clientPhone: clientData.phone,
        clientBirthday: clientData.birthday || undefined,
        notes: clientData.notes || undefined,
        paymentMethod,
        voucherCode: voucherStatus === "valid" ? voucherCode.toUpperCase() : undefined,
        steps: comboStepsPayload,
      };

      const res = await fetchAPI("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client: clientData,
          appointment: payload,
        }),
      });

      if (res.ok) {
        const contentType = res.headers.get("content-type") || "";
        let appointmentId = "";
        if (contentType.includes("application/json")) {
          const data = await res.json().catch(() => ({}));
          appointmentId = data.appointmentId || "";
        }
        setFirstAppointmentId(appointmentId);
        setUpsellDismissed(false);
        setUpsellBookingSuccess(false);
        setUpsellBookingError("");
        setSuccess(true);

        // Buscar sugerencia con disponibilidad real
        const endTime = isComboMode && selectedComboOption
          ? selectedComboOption.endTime
          : addMinutes(selectedTime, totalDuration);
        const upsellProfId = isComboMode && selectedComboOption
          ? selectedComboOption.steps[selectedComboOption.steps.length - 1].professionalId
          : selectedProfessional!.id;
        const bookedCats = encodeURIComponent(selectedServices.map(s => s.category).join(","));
        setUpsellLoading(true);
        fetchAPI(`/api/bookings/upsell-suggestion?date=${selectedDate}&professionalId=${upsellProfId}&endTime=${endTime}&bookedCategories=${bookedCats}`)
          .then(r => (r.ok && (r.headers.get("content-type") || "").includes("json") ? r.json() : null))
          .then(d => {
            const list = d?.suggestions || (d?.suggestion ? [d.suggestion] : []);
            setUpsellSuggestions(list);
            setSelectedUpsellIndex(0);
          })
          .catch(() => setUpsellSuggestions([]))
          .finally(() => setUpsellLoading(false));
        return;
      }

      const errData = await res.json().catch(() => ({}));
      let rawError = errData.error || "";
      if (rawError === "Validation error") {
        rawError = "Por favor verificá que todos los datos estén completos correctamente.";
      }
      setSubmitError(rawError || "No se pudo confirmar el turno. Intentá de nuevo.");
    } catch {
      setSubmitError("Error de conexión. Verificá tu internet e intentá nuevamente.");
    } finally {
      setLoading(false);
    }
  };

  const settings = publicInfo?.settings;
  const businessName = settings?.business_name || "Estudio Joha Molinero";
  const address = settings?.business_address || "Río Segundo, Córdoba";
  const igHandle = instagramHandle(settings?.business_instagram || "estudiojohamolinero");
  const waLink = whatsappUrl(settings?.business_phone || "", settings?.whatsapp_link || "");
  const mapLink = mapsUrl(address);

  const originalPrice = selectedServices.reduce((acc, s) => acc + s.price, 0);
  const finalPrice = computeFinalPrice(originalPrice);

  return (
    <motion.div
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 z-[100] bg-background text-foreground overflow-y-auto scrollbar-thin"
    >
      <div className="w-full max-w-lg min-h-screen mx-auto relative pb-28">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 z-50 p-2 text-muted-foreground hover:text-primary transition-colors"
          aria-label="Cerrar"
        >
          <X size={20} />
        </button>

        {success ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 min-h-screen">
            <motion.div
              initial={{ scale: 0.5, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: "spring", stiffness: 200, damping: 15 }}
              className="w-20 h-20 bg-primary/20 rounded-full flex items-center justify-center mb-6 border border-primary/30"
            >
              <CheckCircle2 size={36} className="text-primary" />
            </motion.div>

            <motion.h2
              initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 }}
              className="text-2xl font-serif text-center mb-3 text-foreground"
            >
              ¡Turno Confirmado!
            </motion.h2>
            <motion.p
              initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.22 }}
              className="text-muted-foreground text-center mb-2 max-w-sm text-sm"
            >
              Tu turno quedó registrado, <strong className="text-foreground">{clientData.name}</strong>.
            </motion.p>
            <motion.p
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.3 }}
              className="text-muted-foreground text-center mb-4 max-w-sm text-xs"
            >
              Tu reserva ya está registrada en la agenda del estudio.
            </motion.p>
            {paymentMethod && (
              <motion.div
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.34 }}
                className="mb-6 px-4 py-2 rounded-full border border-border/60 bg-card text-xs text-muted-foreground flex items-center gap-2"
              >
                <span>Forma de pago: <strong className="text-foreground">{paymentMethod}</strong></span>
                {paymentMethod === "Efectivo" && (
                  <span className="text-[10px] font-bold text-emerald-500 bg-emerald-500/10 px-2 py-0.5 rounded-full">10% OFF</span>
                )}
                <span>· Total: <strong className="text-foreground">${finalPrice.toLocaleString("es-AR")}</strong></span>
              </motion.div>
            )}

            {/* Confirmación de segundo turno agregado */}
            <AnimatePresence>
              {upsellBookingSuccess && (
                <motion.div
                  initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                  className="w-full max-w-sm flex items-start gap-3 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl px-4 py-3 mb-4"
                >
                  <CheckCircle2 size={18} className="text-emerald-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-emerald-400">¡Segundo turno reservado!</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {upsellSuggestions[selectedUpsellIndex]?.service?.name} a las {upsellSuggestions[selectedUpsellIndex]?.time} hs.
                      Te llega un WhatsApp con los detalles.
                    </p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Card de 3 Ofertas Exclusivas con disponibilidad real */}
            <AnimatePresence>
              {!upsellDismissed && (upsellLoading || upsellSuggestions.length > 0) && (
                <motion.div
                  initial={{ opacity: 0, y: 20, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 10, scale: 0.97 }}
                  transition={{ delay: 0.4, duration: 0.4, ease: "easeOut" }}
                  className="w-full max-w-sm rounded-2xl border border-primary/50 bg-gradient-to-br from-primary/15 via-primary/5 to-transparent p-5 mb-6 relative overflow-hidden text-left"
                >
                  <div className="absolute -top-8 -right-8 w-32 h-32 bg-primary/10 rounded-full blur-2xl pointer-events-none" />

                  <div className="relative">
                    <div className="flex items-center gap-2 mb-3">
                      <Sparkles size={14} className="text-primary flex-shrink-0" />
                      <span className="text-[11px] font-bold text-primary uppercase tracking-wider">Ofertas Exclusivas con 5% OFF</span>
                    </div>

                    {upsellLoading ? (
                      <div className="py-4 flex items-center justify-center gap-2 text-muted-foreground">
                        <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1, ease: "linear" }}>
                          <Clock size={14} />
                        </motion.div>
                        <span className="text-xs">Buscando servicios disponibles...</span>
                      </div>
                    ) : upsellSuggestions.length > 0 ? (
                      <>
                        <p className="text-xs text-foreground leading-snug mb-3 font-medium">
                          Al finalizar tu turno, ¿te gustaría aprovechar alguna de estas opciones disponibles?
                        </p>

                        <div className="space-y-2 mb-4">
                          {upsellSuggestions.map((item, idx) => {
                            const isSelected = selectedUpsellIndex === idx;
                            const discPrice = Math.round(item.service.price * 0.95);
                            return (
                              <button
                                key={item.service.id + idx}
                                onClick={() => setSelectedUpsellIndex(idx)}
                                className={`w-full p-3 rounded-xl border text-left transition-all flex items-start justify-between ${
                                  isSelected
                                    ? "border-primary bg-primary/10 shadow-sm"
                                    : "border-border/40 bg-card/60 hover:bg-card"
                                }`}
                              >
                                <div className="flex items-start gap-2.5 min-w-0 pr-2">
                                  <div className={`w-4 h-4 rounded-full border flex items-center justify-center mt-0.5 flex-shrink-0 ${
                                    isSelected ? "border-primary bg-primary" : "border-muted-foreground/40"
                                  }`}>
                                    {isSelected && <div className="w-1.5 h-1.5 rounded-full bg-primary-foreground" />}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-xs font-semibold text-foreground truncate">{item.service.name}</p>
                                    <p className="text-[10px] text-muted-foreground mt-0.5 flex items-center gap-1">
                                      <Clock size={9} /> {item.service.duration} min • <span className="font-semibold text-primary">a las {item.time} hs</span>
                                    </p>
                                  </div>
                                </div>
                                {item.service.price > 0 && (
                                  <div className="text-right flex-shrink-0">
                                    <p className="text-[10px] text-muted-foreground line-through">${item.service.price.toLocaleString("es-AR")}</p>
                                    <p className="text-xs font-bold text-primary">${discPrice.toLocaleString("es-AR")}</p>
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>

                        {upsellBookingError && (
                          <p className="text-xs text-red-400 mb-3 flex items-center gap-1">
                            <AlertCircle size={11} /> {upsellBookingError}
                          </p>
                        )}

                        <div className="flex gap-2">
                          <button
                            onClick={handleUpsellBooking}
                            disabled={upsellBookingLoading}
                            className="flex-1 bg-primary text-primary-foreground text-xs font-bold py-3 rounded-xl hover:bg-primary/90 transition-all disabled:opacity-60"
                          >
                            {upsellBookingLoading ? "Reservando..." : "¡Sí, agregar este servicio!"}
                          </button>
                          <button
                            onClick={() => setUpsellDismissed(true)}
                            disabled={upsellBookingLoading}
                            className="text-xs text-muted-foreground border border-border/50 px-3 py-3 rounded-xl hover:border-primary/30 transition-colors"
                          >
                            No, gracias
                          </button>
                        </div>
                      </>
                    ) : (
                      <p className="text-xs text-muted-foreground text-center py-3">
                        No hay turnos disponibles para agregar hoy.
                      </p>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <motion.button
              initial={{ opacity: 0 }} animate={{ opacity: 1 }}
              transition={{ delay: 0.5 }}
              onClick={onClose}
              className="bg-secondary text-secondary-foreground font-medium px-8 py-3 rounded-full hover:bg-secondary/80 transition-colors text-sm"
            >
              Cerrar
            </motion.button>
          </div>
        ) : dataLoading ? (
          <div className="flex items-center justify-center min-h-screen text-sm text-muted-foreground">
            Cargando reserva...
          </div>
        ) : dataError ? (
          <div className="flex flex-col items-center justify-center p-12 min-h-screen text-center">
            <AlertCircle size={40} className="text-red-400 mb-4" />
            <h2 className="text-lg font-serif mb-2 text-foreground">No se pudo conectar al servidor</h2>
            <p className="text-muted-foreground text-sm max-w-sm mb-6">
              El sistema de reservas necesita el API activo. Ejecutá en la terminal:{" "}
              <code className="text-primary text-xs">pnpm dev</code> desde la carpeta del proyecto.
            </p>
            <button
              onClick={loadData}
              className="bg-primary text-primary-foreground font-medium px-6 py-2.5 rounded-full hover:bg-primary/90 transition-colors text-sm"
            >
              Reintentar
            </button>
          </div>
        ) : (
          <div className="pt-12">
            <div className="flex flex-col items-center px-6">
              <div className="w-20 h-20 rounded-full bg-primary/20 flex items-center justify-center mb-3 border border-primary/30">
                <span className="font-serif text-2xl text-primary">JM</span>
              </div>
              <h1 className="font-serif text-xl font-bold text-center text-foreground">{businessName}</h1>
              <p className="text-[11px] text-muted-foreground mt-2 text-center max-w-sm leading-relaxed">
                {address}
              </p>

              <div className="flex items-center gap-4 mt-5">
                <a href={mapLink} target="_blank" rel="noreferrer" className="w-10 h-10 rounded-full border border-primary/30 flex items-center justify-center text-primary hover:bg-primary/10 transition-colors" aria-label="Ver en mapa">
                  <MapPin size={16} />
                </a>
                <a href={`https://instagram.com/${igHandle}`} target="_blank" rel="noreferrer" className="w-10 h-10 rounded-full border border-primary/30 flex items-center justify-center text-primary hover:bg-primary/10 transition-colors" aria-label="Instagram">
                  <Instagram size={16} />
                </a>
                <a href={waLink} target="_blank" rel="noreferrer" className="w-10 h-10 rounded-full border border-primary/30 flex items-center justify-center text-primary hover:bg-primary/10 transition-colors" aria-label="WhatsApp">
                  <MessageCircle size={16} />
                </a>
              </div>
            </div>

            <div className="w-full mt-8 px-6 space-y-10">
              <div className="h-px w-full bg-gradient-to-r from-transparent via-primary/30 to-transparent" />

              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold flex items-center gap-2 text-foreground">
                    <span className="text-primary text-lg leading-none">✦</span> Elegí tus servicios
                  </h2>
                  <span className="text-[10px] font-medium text-primary bg-primary/10 border border-primary/20 px-2 py-0.5 rounded-full">Podés elegir más de uno</span>
                </div>

                {services.length === 0 ? (
                  <p className="text-xs text-muted-foreground text-center py-6">No hay servicios disponibles en este momento.</p>
                ) : (
                  <div className="space-y-4">
                    {/* Chips for selected services */}
                    {selectedServices.length > 0 && (
                      <div className="space-y-1.5 mb-4">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-medium text-muted-foreground">
                            Servicios seleccionados ({selectedServices.length})
                          </span>
                          {selectedServices.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedServices([]);
                                setSelectedProfessional(null);
                                setSelectedComboOption(null);
                                setSelectedDate("");
                                setSelectedTime("");
                                setSubmitError("");
                                setServiceWarning("");
                              }}
                              className="text-[11px] text-muted-foreground hover:text-primary underline-offset-2 hover:underline"
                            >
                              Limpiar todo
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {selectedServices.map(sel => {
                            const selHasNoProf = hasLoadedProfessionals && (professionalsByServiceId.get(sel.id)?.length ?? 0) === 0;
                            return (
                              <span
                                key={sel.id}
                                className={`flex items-center gap-1.5 text-[10px] font-bold tracking-wide uppercase px-3 py-1.5 rounded-full border ${
                                  selHasNoProf
                                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40"
                                    : "bg-primary/10 text-primary border-primary/20"
                                }`}
                              >
                                {selHasNoProf && <AlertCircle size={11} className="shrink-0" />}
                                {sel.name}
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); toggleService(sel); }}
                                  className="hover:opacity-70"
                                  aria-label={`Quitar ${sel.name}`}
                                >
                                  <X size={12} />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {serviceWarning && (
                      <div className="flex items-start justify-between gap-2.5 text-amber-700 dark:text-amber-300 text-xs bg-amber-500/10 border border-amber-500/30 rounded-xl px-3.5 py-3">
                        <div className="flex items-start gap-2">
                          <AlertCircle size={15} className="shrink-0 mt-0.5" />
                          <span>{serviceWarning}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setServiceWarning("")}
                          className="text-amber-600/70 hover:text-amber-600 dark:text-amber-400/70 dark:hover:text-amber-400 shrink-0"
                          aria-label="Cerrar aviso"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    )}

                    {selectedServices.length > 0 && hasLoadedProfessionals && servicesWithoutProf.length > 0 && (
                      <div className="flex flex-col gap-2 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3.5 py-3 text-xs text-amber-700 dark:text-amber-300">
                        <div className="flex items-start gap-2">
                          <AlertCircle size={15} className="shrink-0 mt-0.5" />
                          <span>
                            {`No hay profesional asignado para: ${servicesWithoutProf.map(s => s.name).join(", ")}.`}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 pl-6">
                          {servicesWithoutProf.map(sel => (
                            <button
                              key={sel.id}
                              type="button"
                              onClick={() => toggleService(sel)}
                              className="inline-flex items-center gap-1 bg-background/70 hover:bg-background border border-amber-500/30 rounded-full px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors"
                            >
                              Quitar {sel.name} <X size={11} />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {openCategory === null ? (
                      <div className="grid grid-cols-2 gap-3">
                        {categories.map(cat => {
                          const catServices = services.filter(s => s.category === cat);
                          const catSelectedCount = selectedServices.filter(sel => sel.category === cat).length;
                          const isSelected = catSelectedCount > 0;
                          return (
                            <button
                              key={cat}
                              onClick={() => {
                                setOpenCategory(cat);
                                setServiceWarning("");
                              }}
                              className={`flex flex-col items-start p-4 rounded-2xl border transition-all hover:border-primary/50 text-left ${
                                isSelected ? "border-primary bg-primary/5" : "border-border/50 bg-card"
                              }`}
                            >
                              <span className="font-semibold text-sm text-foreground mb-1 leading-tight">{cat}</span>
                              <span className="text-[10px] text-muted-foreground uppercase tracking-widest">
                                {catServices.length} servicios
                                {catSelectedCount > 0 && (
                                  <span className="text-primary font-bold"> · {catSelectedCount} elegido{catSelectedCount > 1 ? "s" : ""}</span>
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="border border-border/50 rounded-2xl overflow-hidden bg-card">
                        <button
                          onClick={() => {
                            setOpenCategory(null);
                            setServiceWarning("");
                          }}
                          className="w-full p-4 flex items-center gap-3 text-left border-b border-border/50 bg-muted/20 hover:bg-muted/40 transition-colors"
                        >
                          <ChevronDown size={16} className="rotate-90 text-muted-foreground" />
                          <div>
                            <span className="font-medium text-sm text-foreground block">{openCategory}</span>
                            <span className="text-[10px] text-muted-foreground uppercase tracking-widest">Volver a categorías</span>
                          </div>
                        </button>
                        <div className="p-2 space-y-1">
                          {services.filter(s => s.category === openCategory).map(s => {
                            const isSelected = selectedServices.some(sel => sel.id === s.id);
                            const hasNoProf = hasLoadedProfessionals && (professionalsByServiceId.get(s.id)?.length ?? 0) === 0;
                            return (
                              <button
                                key={s.id}
                                onClick={() => toggleService(s)}
                                className={`w-full p-4 rounded-xl flex items-center justify-between transition-colors text-left border ${
                                  isSelected
                                    ? "border-primary bg-primary/5"
                                    : hasNoProf
                                    ? "border-amber-500/25 bg-amber-500/5 opacity-80 hover:opacity-100"
                                    : "border-transparent hover:bg-accent/10"
                                }`}
                              >
                                <div className="flex-1 min-w-0 pr-3">
                                  <p className={`text-sm font-medium ${isSelected ? "text-foreground" : "text-foreground/80"}`}>{s.name}</p>
                                  <div className="flex flex-wrap items-center gap-2 mt-1">
                                    <span className="text-xs text-muted-foreground flex items-center gap-1">
                                      <Clock size={10} /> {s.duration} min
                                    </span>
                                    {hasNoProf && (
                                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded-full">
                                        <AlertCircle size={10} /> Sin profesional asignado
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <div className="flex items-center gap-3 flex-shrink-0">
                                  {s.price > 0 && (
                                    <span className={`font-bold text-sm ${isSelected ? "text-primary" : "text-foreground"}`}>
                                      ${s.price.toLocaleString("es-AR")}
                                    </span>
                                  )}
                                  {hasNoProf && !isSelected ? (
                                    <div className="w-5 h-5 rounded-full border border-amber-500/40 bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400">
                                      <AlertCircle size={12} />
                                    </div>
                                  ) : (
                                    <div className={`w-5 h-5 rounded-full border flex items-center justify-center ${isSelected ? "bg-primary border-primary" : "border-muted-foreground/30"}`}>
                                      {isSelected && <CheckCircle2 size={12} className="text-primary-foreground" />}
                                    </div>
                                  )}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                )}
              </div>

              <div className={`space-y-4 transition-opacity duration-300 ${selectedServices.length === 0 ? "opacity-30 pointer-events-none" : "opacity-100"}`}>
                <h2 className="text-sm font-semibold flex items-center gap-2 text-foreground">
                  <span className="text-primary text-lg leading-none">✦</span>{" "}
                  {isComboMode ? "Profesionales y turnos combinados" : "Elegí tu profesional"}
                </h2>

                {isComboMode ? (
                  <div className="space-y-3">
                    <div className="rounded-2xl border border-border/60 bg-card p-3.5 space-y-2">
                      <p className="text-xs text-muted-foreground">
                        Tus servicios los realizan distintas profesionales. Buscamos horarios para que salgas de uno y sigas directo con el otro:
                      </p>
                      <div className="space-y-1.5">
                        {selectedServices.map((svc, idx) => {
                          const svcProfs = professionalsByServiceId.get(svc.id) ?? [];
                          return (
                            <div key={svc.id} className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-medium text-foreground truncate">
                                {idx + 1}. {svc.name} ({svc.duration} min)
                              </span>
                              <span className="text-[11px] text-primary font-semibold shrink-0">
                                {svcProfs.map(p => p.name).join(" / ")}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {(loadingCombo || nearestComboSlots.length > 0 || Object.keys(comboDays).length > 0) && (
                      <div className="rounded-2xl border border-primary/25 bg-primary/5 p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-primary flex items-center gap-1.5">
                            <Sparkles size={12} /> Próximos turnos seguidos más cercanos
                          </span>
                        </div>
                        {loadingCombo && nearestComboSlots.length === 0 ? (
                          <p className="text-xs text-muted-foreground animate-pulse py-1">Combinando agendas de las profesionales...</p>
                        ) : nearestComboSlots.length === 0 ? (
                          <p className="text-xs text-muted-foreground py-1">
                            No encontramos horarios seguidos disponibles para estos servicios en los próximos 21 días. Probá reservando por separado.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 gap-2">
                            {nearestComboSlots.map(({ date, option }) => {
                              const isCurrent =
                                selectedDate === date &&
                                selectedComboOption?.startTime === option.startTime &&
                                selectedComboOption.steps.map(s => s.professionalId + s.serviceId).join() ===
                                  option.steps.map(s => s.professionalId + s.serviceId).join();
                              return (
                                <button
                                  key={`${date}-${option.startTime}-${option.steps.map(s => s.professionalId + s.serviceId).join("-")}`}
                                  type="button"
                                  onClick={() => {
                                    setSelectedDate(date);
                                    setSelectedComboOption(option);
                                    setSelectedTime(option.startTime);
                                    requestAnimationFrame(() => {
                                      detailsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                                    });
                                  }}
                                  className={`p-3 rounded-xl border text-left transition-all flex items-center justify-between gap-3 ${
                                    isCurrent
                                      ? "border-primary bg-primary/15 shadow-sm"
                                      : "border-border/60 bg-card hover:border-primary/50"
                                  }`}
                                >
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="text-xs font-bold text-foreground">
                                        {formatShortDate(date)} · {option.startTime} a {option.endTime} hs
                                      </span>
                                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                                        option.totalGapMinutes === 0
                                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                                          : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                      }`}>
                                        {option.totalGapMinutes === 0 ? "Sin espera" : `${option.totalGapMinutes} min entre turnos`}
                                      </span>
                                    </div>
                                    <div className="space-y-0.5 text-[11px] text-muted-foreground">
                                      {option.steps.map((st, idx) => {
                                        const svcName = selectedServices.find(s => s.id === st.serviceId)?.name ?? "Servicio";
                                        const profName = professionals.find(p => p.id === st.professionalId)?.name ?? "Profesional";
                                        return (
                                          <p key={`${st.serviceId}-${idx}`} className="truncate">
                                            <span className="font-semibold text-foreground">{st.time}</span> {svcName} · <span className="text-primary font-medium">{profName}</span>
                                          </p>
                                        );
                                      })}
                                    </div>
                                  </div>
                                  <span className={`text-[10px] font-bold px-2.5 py-1 rounded-full shrink-0 ${
                                    isCurrent ? "bg-primary text-primary-foreground" : "bg-primary/10 text-primary"
                                  }`}>
                                    {isCurrent ? "Elegido" : "Elegir"}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-4 overflow-x-auto pb-4 scrollbar-thin">
                      {filteredProfessionals.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          {selectedServices.length > 0 && hasLoadedProfessionals
                            ? "Revisá el aviso de arriba para continuar."
                            : "No hay profesionales disponibles para estos servicios."}
                        </p>
                      ) : (
                        filteredProfessionals.map(p => {
                          const isSelected = selectedProfessional?.id === p.id;
                          const earliest = earliestSlotByProfId.get(p.id);
                          const hasProfAvailabilityData = Boolean(availabilityByProf[p.id]);
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => {
                                setSelectedProfessional(p);
                                setSelectedComboOption(null);
                                setSelectedDate("");
                                setSelectedTime("");
                              }}
                              className={`flex flex-col items-center min-w-[84px] gap-1.5 transition-all ${isSelected ? "opacity-100 scale-105" : "opacity-75 hover:opacity-100"}`}
                            >
                              <div
                                className={`w-16 h-16 rounded-full flex items-center justify-center font-bold text-lg overflow-hidden ${isSelected ? "ring-2 ring-primary ring-offset-2 ring-offset-background" : ""}`}
                                style={{ backgroundColor: p.color + "22", border: `1px solid ${p.color}44`, color: p.color }}
                              >
                                {p.photo ? (
                                  <img src={p.photo} alt={p.name} className="w-full h-full object-cover" />
                                ) : (
                                  p.initial
                                )}
                              </div>
                              <span className={`text-xs font-medium text-center ${isSelected ? "text-primary" : "text-foreground"}`}>{p.name}</span>
                              {hasProfAvailabilityData && (
                                <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap ${
                                  earliest
                                    ? "bg-primary/10 text-primary"
                                    : "bg-muted text-muted-foreground"
                                }`}>
                                  {earliest ? `${formatShortDate(earliest.date)} · ${earliest.time}` : "Sin turnos"}
                                </span>
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>

                    {selectedServices.length > 0 && filteredProfessionals.length > 0 && (loadingDays || nearestSlots.length > 0 || Object.keys(availabilityByProf).length > 0) && (
                      <div className="rounded-2xl border border-primary/25 bg-primary/5 p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-primary flex items-center gap-1.5">
                            <Sparkles size={12} />
                            {selectedServices.length > 1 ? "Próximos turnos seguidos más cercanos" : "Turnos más cercanos disponibles"}
                          </span>
                          {selectedServices.length > 1 && totalSelectedDuration > 0 && (
                            <span className="text-[10px] text-muted-foreground font-medium">
                              {totalSelectedDuration} min de corrido
                            </span>
                          )}
                        </div>
                        {loadingDays && nearestSlots.length === 0 ? (
                          <p className="text-xs text-muted-foreground animate-pulse py-1">Buscando los turnos más cercanos...</p>
                        ) : nearestSlots.length === 0 ? (
                          <p className="text-xs text-muted-foreground py-1">
                            {selectedServices.length > 1 && totalSelectedDuration > 0
                              ? `No hay un bloque continuo de ${totalSelectedDuration} min en los próximos 21 días. Probá reservando los servicios por separado.`
                              : "No hay turnos disponibles en los próximos 21 días para estos servicios."}
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {nearestSlots.map(slot => {
                              const endTime = addMinutes(slot.time, totalSelectedDuration || 30);
                              const isCurrent =
                                selectedProfessional?.id === slot.prof.id &&
                                selectedDate === slot.date &&
                                selectedTime === slot.time;
                              return (
                                <button
                                  key={`${slot.prof.id}-${slot.date}-${slot.time}`}
                                  type="button"
                                  onClick={() => {
                                    setSelectedProfessional(slot.prof);
                                    setSelectedComboOption(null);
                                    setSelectedDate(slot.date);
                                    setSelectedTime(slot.time);
                                    requestAnimationFrame(() => {
                                      detailsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                                    });
                                  }}
                                  className={`p-2.5 rounded-xl border text-left transition-all flex items-center justify-between gap-2 ${
                                    isCurrent
                                      ? "border-primary bg-primary/15 shadow-sm"
                                      : "border-border/60 bg-card hover:border-primary/50"
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <p className="text-xs font-bold text-foreground truncate">
                                      {formatShortDate(slot.date)} · {slot.time}
                                      {selectedServices.length > 1 && totalSelectedDuration > 0 ? ` a ${endTime} hs` : " hs"}
                                    </p>
                                    <p className="text-[11px] text-muted-foreground truncate">
                                      con <span className="font-medium text-foreground">{slot.prof.name}</span>
                                    </p>
                                  </div>
                                  <span className={`text-[10px] font-bold px-2 py-1 rounded-full shrink-0 ${
                                    isCurrent ? "bg-primary text-primary-foreground" : "bg-primary/10 text-primary"
                                  }`}>
                                    {isCurrent ? "Elegido" : "Elegir"}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className={`space-y-4 transition-opacity duration-300 ${(!selectedServices.length || (!selectedProfessional && !isComboMode)) ? "opacity-30 pointer-events-none" : "opacity-100"}`}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold flex items-center gap-2 text-foreground">
                    <span className="text-primary text-lg leading-none">✦</span> Elegí fecha y hora
                  </h2>
                  {selectedServices.length > 0 && totalSelectedDuration > 0 && (
                    <span className="text-[11px] font-medium text-muted-foreground flex items-center gap-1">
                      <Clock size={11} /> {totalSelectedDuration} min
                    </span>
                  )}
                </div>

                {(() => {
                  const daysList = isComboMode ? next21Days.filter(d => d.getDay() !== 0) : availableDays;
                  if (daysList.length === 0) {
                    return (
                      <p className="text-xs text-muted-foreground text-center py-4 border border-dashed border-border/50 rounded-xl">
                        No hay días disponibles en las próximas 3 semanas.
                      </p>
                    );
                  }
                  return (
                    <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-thin">
                      {daysList.map(d => {
                        const dateISO = formatISO(d);
                        const isSelected = selectedDate === dateISO;
                        const hasNoTimes = isComboMode
                          ? Object.keys(comboDays).length > 0 && (comboDays[dateISO]?.length ?? 0) === 0
                          : (() => {
                              const profDays = selectedProfessional ? availabilityByProf[selectedProfessional.id] : undefined;
                              const dayTimes = profDays?.[dateISO];
                              return Boolean(profDays) && Array.isArray(dayTimes) && dayTimes.length === 0;
                            })();

                        return (
                          <button
                            key={dateISO}
                            type="button"
                            disabled={hasNoTimes}
                            onClick={() => {
                              if (hasNoTimes) return;
                              setSelectedDate(dateISO);
                              if (isComboMode) {
                                setSelectedComboOption(null);
                                setSelectedTime("");
                              }
                              requestAnimationFrame(() => {
                                timesSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                              });
                            }}
                            className={`flex flex-col items-center justify-center min-w-[68px] h-[74px] rounded-xl border transition-all flex-shrink-0 ${
                              hasNoTimes
                                ? "bg-muted/40 border-border/30 text-muted-foreground/50 opacity-55 cursor-not-allowed"
                                : isSelected
                                ? "bg-primary/10 border-primary text-primary"
                                : "bg-transparent border-border/50 hover:border-primary/50 text-muted-foreground"
                            }`}
                          >
                            <span className="text-[10px] font-bold uppercase tracking-wider">{DAYS_SHORT[d.getDay()]}</span>
                            <span className={`text-xl font-bold my-0.5 ${isSelected ? "text-primary" : hasNoTimes ? "line-through text-muted-foreground/60" : "text-foreground"}`}>
                              {d.getDate()}
                            </span>
                            <span className={`text-[9px] uppercase tracking-wider ${hasNoTimes ? "font-semibold text-muted-foreground/80" : ""}`}>
                              {hasNoTimes ? "Sin turnos" : d.toLocaleString("es", { month: "short" })}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}

                <div ref={timesSectionRef} className="space-y-3">
                  {selectedDate ? (
                    isComboMode ? (
                      <div className="pt-2 space-y-2.5">
                        {loadingCombo ? (
                          <p className="text-xs text-muted-foreground animate-pulse text-center py-4">Buscando combinaciones disponibles...</p>
                        ) : (comboDays[selectedDate]?.length ?? 0) === 0 ? (
                          <p className="text-xs text-muted-foreground text-center py-4 border border-dashed border-border/50 rounded-xl">
                            No hay horarios combinados disponibles para esta fecha. Probá con otro día arriba.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {(comboDays[selectedDate] ?? []).map((opt, idx) => {
                              const sig = opt.steps.map(s => `${s.serviceId}-${s.professionalId}-${s.time}`).join("|");
                              const currentSig = selectedComboOption?.steps.map(s => `${s.serviceId}-${s.professionalId}-${s.time}`).join("|");
                              const isCurrent = sig === currentSig;
                              return (
                                <button
                                  key={`${sig}-${idx}`}
                                  type="button"
                                  onClick={() => {
                                    setSelectedComboOption(opt);
                                    setSelectedTime(opt.startTime);
                                    requestAnimationFrame(() => {
                                      detailsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                                    });
                                  }}
                                  className={`w-full p-3.5 rounded-xl border text-left transition-all flex items-center justify-between gap-3 ${
                                    isCurrent
                                      ? "border-primary bg-primary/10 shadow-sm"
                                      : "border-border/50 bg-card hover:border-primary/50"
                                  }`}
                                >
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="text-sm font-bold text-foreground">
                                        {opt.startTime} a {opt.endTime} hs
                                      </span>
                                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                                        opt.totalGapMinutes === 0
                                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                                          : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                      }`}>
                                        {opt.totalGapMinutes === 0 ? "Turnos seguidos sin espera" : `${opt.totalGapMinutes} min entre turnos`}
                                      </span>
                                    </div>
                                    <div className="space-y-0.5 text-xs text-muted-foreground">
                                      {opt.steps.map((st, sIdx) => {
                                        const svcName = selectedServices.find(s => s.id === st.serviceId)?.name ?? "Servicio";
                                        const profName = professionals.find(p => p.id === st.professionalId)?.name ?? "Profesional";
                                        return (
                                          <p key={`${st.serviceId}-${sIdx}`} className="truncate">
                                            <span className="font-semibold text-foreground">{st.time} – {st.endTime}</span> · {svcName} (<span className="text-primary font-medium">{profName}</span>)
                                          </p>
                                        );
                                      })}
                                    </div>
                                  </div>
                                  <div className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
                                    isCurrent ? "bg-primary border-primary" : "border-muted-foreground/30"
                                  }`}>
                                    {isCurrent && <CheckCircle2 size={12} className="text-primary-foreground" />}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="pt-2 space-y-3">
                        {loadingTimes ? (
                          <p className="text-xs text-muted-foreground animate-pulse text-center py-4">Cargando horarios...</p>
                        ) : availableTimes.length === 0 ? (
                          <p className="text-xs text-muted-foreground text-center py-4 border border-dashed border-border/50 rounded-xl">
                            No hay horarios disponibles para esta fecha. Probá con otro día arriba.
                          </p>
                        ) : (
                          <>
                            <div className="grid grid-cols-3 gap-3">
                              {availableTimes.map(t => (
                                <button
                                  key={t}
                                  type="button"
                                  onClick={() => {
                                    setSelectedTime(t);
                                    requestAnimationFrame(() => {
                                      detailsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                                    });
                                  }}
                                  className={`py-3 rounded-xl text-sm font-medium border transition-all ${
                                    selectedTime === t ? "bg-primary border-primary text-primary-foreground" : "bg-transparent border-border/50 hover:border-primary/50 text-foreground"
                                  }`}
                                >
                                  {t}
                                </button>
                              ))}
                            </div>

                            {selectedServices.length > 1 && selectedTime && totalSelectedDuration > 0 && (
                              <div className="rounded-xl border border-primary/25 bg-primary/5 p-3.5 space-y-2 text-xs">
                                <div className="flex items-center justify-between font-semibold text-foreground">
                                  <span>Turnos seguidos sin espera</span>
                                  <span className="text-primary">
                                    {selectedTime} a {addMinutes(selectedTime, totalSelectedDuration)} hs
                                  </span>
                                </div>
                                <div className="space-y-1 text-[11px] text-muted-foreground">
                                  {(() => {
                                    let cursor = selectedTime;
                                    return selectedServices.map((svc, idx) => {
                                      const start = cursor;
                                      const end = addMinutes(cursor, Number(svc.duration) || 0);
                                      cursor = end;
                                      return (
                                        <div key={svc.id} className="flex items-center justify-between">
                                          <span className="truncate pr-2">
                                            {idx + 1}. {svc.name}
                                          </span>
                                          <span className="font-medium text-foreground shrink-0">
                                            {start} – {end}
                                          </span>
                                        </div>
                                      );
                                    });
                                  })()}
                                </div>
                                <p className="text-[10px] text-muted-foreground">
                                  Ingresás a un servicio y seguís directo con el siguiente, sin turnos intermedios.
                                </p>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )
                  ) : (
                    selectedServices.length > 0 && (selectedProfessional || isComboMode) && (
                      <p className="text-xs text-muted-foreground text-center py-3 border border-dashed border-border/50 rounded-xl">
                        Tocá un día arriba para ver los horarios disponibles
                      </p>
                    )
                  )}
                </div>
              </div>

              <div ref={detailsSectionRef} className={`space-y-4 pt-8 border-t border-border/30 ${(!selectedServices.length || !selectedDate || (isComboMode ? !selectedComboOption : (!selectedProfessional || !selectedTime))) ? "hidden" : "block"}`}>
                <h2 className="text-sm font-semibold flex items-center gap-2 text-foreground">
                  <span className="text-primary text-lg leading-none">✦</span> Completá tus datos
                </h2>
                <div className="space-y-4">
                  <input
                    type="text"
                    placeholder="Nombre completo"
                    value={clientData.name}
                    onChange={(e) => setClientData({ ...clientData, name: e.target.value })}
                    className="w-full bg-transparent border border-border/50 rounded-xl px-4 py-3.5 text-sm focus:outline-none focus:border-primary text-foreground"
                  />
                  <input
                    type="tel"
                    placeholder="Teléfono WhatsApp (ej: 351 000 0000)"
                    value={clientData.phone}
                    onChange={(e) => setClientData({ ...clientData, phone: e.target.value })}
                    className="w-full bg-transparent border border-border/50 rounded-xl px-4 py-3.5 text-sm focus:outline-none focus:border-primary text-foreground"
                  />
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs text-muted-foreground pl-1">Fecha de cumpleaños (Opcional)</label>
                    <input
                      type="date"
                      value={clientData.birthday}
                      onChange={(e) => setClientData({ ...clientData, birthday: e.target.value })}
                      className="w-full bg-transparent border border-border/50 rounded-xl px-4 py-3.5 text-sm focus:outline-none focus:border-primary text-foreground"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs text-muted-foreground pl-1">Observaciones / Notas (Opcional)</label>
                    <textarea
                      value={clientData.notes}
                      onChange={(e) => setClientData({ ...clientData, notes: e.target.value })}
                      placeholder="Alguna alergia, preferencia, o algo que debamos saber..."
                      rows={2}
                      className="w-full bg-transparent border border-border/50 rounded-xl px-4 py-3.5 text-sm focus:outline-none focus:border-primary text-foreground resize-none"
                    />
                  </div>


                  <div className="flex flex-col gap-1.5 pt-2">
                    <label className="text-xs text-muted-foreground pl-1">Código de descuento (Opcional)</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="Ej: VOLVISTE-10OFF"
                        value={voucherCode}
                        onChange={(e) => {
                          setVoucherCode(e.target.value.toUpperCase());
                          setVoucherStatus("idle");
                          setVoucherMessage("");
                        }}
                        className="flex-1 bg-transparent border border-border/50 rounded-xl px-4 py-3.5 text-sm uppercase focus:outline-none focus:border-primary text-foreground"
                      />
                      <button
                        onClick={validateVoucher}
                        disabled={!voucherCode || voucherStatus === "validating"}
                        className="bg-secondary text-secondary-foreground font-medium px-4 py-3.5 rounded-xl text-sm disabled:opacity-50 hover:bg-secondary/80 transition-colors"
                      >
                        {voucherStatus === "validating" ? "..." : "Aplicar"}
                      </button>
                    </div>
                    {voucherMessage && (
                      <p className={`text-xs pl-1 ${voucherStatus === "valid" ? "text-emerald-500" : "text-red-500"}`}>{voucherMessage}</p>
                    )}
                  </div>

                  {/* Forma de pago */}
                  <div className="flex flex-col gap-2 pt-2">
                    <div className="flex items-center justify-between pl-1">
                      <label className="text-xs font-medium text-muted-foreground">Forma de pago *</label>
                      <span className="text-[10px] font-bold text-emerald-500 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-full">
                        Efectivo 10% OFF
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      {PAYMENT_OPTIONS.map(opt => {
                        const Icon = opt.icon;
                        const isSelected = paymentMethod === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setPaymentMethod(opt.id);
                              setSubmitError("");
                            }}
                            className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 ${
                              isSelected
                                ? "border-primary bg-primary/10 shadow-sm"
                                : "border-border/50 bg-transparent hover:border-primary/40"
                            }`}
                          >
                            <div className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                              isSelected ? "bg-primary border-primary text-primary-foreground" : "border-muted-foreground/40"
                            }`}>
                              {isSelected && <CheckCircle2 size={11} />}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <Icon size={13} className={isSelected ? "text-primary shrink-0" : "text-muted-foreground shrink-0"} />
                                <span className="text-xs font-semibold text-foreground truncate">{opt.label}</span>
                              </div>
                              {opt.badge && (
                                <span className="inline-block mt-1 text-[10px] font-bold text-emerald-500 bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.5 rounded">
                                  {opt.badge}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {submitError && (
                    <div className="flex items-center gap-2 text-red-400 text-xs bg-red-400/10 border border-red-400/20 rounded-xl px-3 py-2">
                      <AlertCircle size={14} />
                      {submitError}
                    </div>
                  )}

                  <button
                    onClick={handleSubmit}
                    disabled={loading || !clientData.name || !clientData.phone}
                    className="w-full mt-2 bg-primary text-primary-foreground font-bold py-4 rounded-xl hover:bg-primary/90 transition-colors disabled:opacity-50 flex flex-col items-center justify-center gap-1"
                  >
                    <span>{loading ? "Confirmando..." : "Confirmar Turno"}</span>
                    {selectedServices.length > 0 && (
                      <div className="flex items-center gap-2 text-xs opacity-90 font-medium">
                        {finalPrice !== originalPrice && (
                          <span className="line-through opacity-70">${originalPrice.toLocaleString("es-AR")}</span>
                        )}
                        <span>Total: ${finalPrice.toLocaleString("es-AR")}</span>
                        {paymentMethod === "Efectivo" && (
                          <span className="text-[10px] font-bold bg-primary-foreground/20 px-1.5 py-0.5 rounded">
                            10% OFF Efectivo
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}
