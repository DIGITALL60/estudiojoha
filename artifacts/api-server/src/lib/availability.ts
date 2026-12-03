import { db, appointments, professional_schedules, blocked_dates } from "@workspace/db";
import { eq, and } from "drizzle-orm";

function parseTime(timeStr: string): number {
  const [h, m] = timeStr.split(":").map(Number);
  return h * 60 + m;
}

function formatTime(mins: number): string {
  const h = Math.floor(mins / 60).toString().padStart(2, "0");
  const m = (mins % 60).toString().padStart(2, "0");
  return `${h}:${m}`;
}

export function getArgNow() {
  const nowArgDate = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  const nowArgTime = new Date().toLocaleTimeString("en-GB", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit" });
  const [nowH, nowM] = nowArgTime.split(":").map(Number);
  return { nowArgDate, nowMinutes: nowH * 60 + nowM };
}

export interface ScheduleRow {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

export interface AppointmentSlotRow {
  date: string;
  time: string;
  duration: number;
  status: string;
}

export interface ComboInputItem {
  serviceId: string;
  duration: number;
  professionalIds: string[];
}

export interface ComboStepOption {
  serviceId: string;
  professionalId: string;
  time: string;
  endTime: string;
  duration: number;
}

export interface ComboChainOption {
  startTime: string;
  endTime: string;
  totalGapMinutes: number;
  steps: ComboStepOption[];
}

function getDaySchedules(schedules: ScheduleRow[], dayOfWeek: number): ScheduleRow[] {
  if (schedules.length === 0) {
    return [{ dayOfWeek, startTime: "09:00", endTime: "20:00" }];
  }
  return schedules.filter((s) => s.dayOfWeek === dayOfWeek);
}

export function isIntervalFreeOnDate(params: {
  date: string;
  startMins: number;
  duration: number;
  schedules: ScheduleRow[];
  blockedDatesSet: Set<string>;
  appointments: AppointmentSlotRow[];
  nowArgDate: string;
  nowMinutes: number;
  extraBusy?: { startMins: number; endMins: number }[];
}): boolean {
  const { date, startMins, duration, schedules, blockedDatesSet, appointments, nowArgDate, nowMinutes, extraBusy } = params;
  const safeDuration = duration > 0 ? duration : 30;

  if (date < nowArgDate || blockedDatesSet.has(date)) return false;
  if (date === nowArgDate && startMins <= nowMinutes + 15) return false;

  const [yyyy, mm, dd] = date.split("-").map(Number);
  const dateObj = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (isNaN(dateObj.getTime())) return false;

  const dayOfWeek = dateObj.getUTCDay();
  if (dayOfWeek === 0) return false;

  const daySchedules = getDaySchedules(schedules, dayOfWeek);
  if (daySchedules.length === 0) return false;

  const endMins = startMins + safeDuration;
  const withinSchedule = daySchedules.some((s) => {
    const sStart = parseTime(s.startTime);
    const sEnd = parseTime(s.endTime);
    if (isNaN(sStart) || isNaN(sEnd) || sStart >= sEnd) return false;
    return startMins >= sStart && endMins <= sEnd;
  });
  if (!withinSchedule) return false;

  const dayAppointments = appointments.filter((a) => a.date === date && a.status !== "cancelado");
  const hasAppOverlap = dayAppointments.some((app) => {
    const appStart = parseTime(app.time);
    const appDur = Math.max(0, Number(app.duration) || 0);
    if (isNaN(appStart)) return false;
    const appEnd = appStart + appDur;
    return startMins < appEnd && endMins > appStart;
  });
  if (hasAppOverlap) return false;

  if (extraBusy && extraBusy.some((b) => startMins < b.endMins && endMins > b.startMins)) {
    return false;
  }

  return true;
}

/**
 * Computes contiguous available start times for a single date and total duration.
 * Candidates include the 30-min grid and exact end times of existing appointments
 * so consecutive services can be booked without forced gaps.
 */
export function computeAvailableTimesForDate(params: {
  date: string;
  duration: number;
  schedules: ScheduleRow[];
  blockedDatesSet: Set<string>;
  appointments: AppointmentSlotRow[];
  nowArgDate: string;
  nowMinutes: number;
}): string[] {
  const { date, duration, schedules, blockedDatesSet, appointments, nowArgDate, nowMinutes } = params;
  const safeDuration = duration > 0 ? duration : 30;

  if (date < nowArgDate || blockedDatesSet.has(date)) {
    return [];
  }

  const [yyyy, mm, dd] = date.split("-").map(Number);
  const dateObj = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (isNaN(dateObj.getTime())) {
    return [];
  }

  const dayOfWeek = dateObj.getUTCDay();
  if (dayOfWeek === 0) {
    return [];
  }

  const daySchedules = getDaySchedules(schedules, dayOfWeek);
  if (daySchedules.length === 0) {
    return [];
  }

  const dayAppointments = appointments.filter((a) => a.date === date && a.status !== "cancelado");
  const INTERVAL = 30;
  const availableBlocks: number[] = [];

  for (const schedule of daySchedules) {
    const startMins = parseTime(schedule.startTime);
    const endMins = parseTime(schedule.endTime);
    if (isNaN(startMins) || isNaN(endMins) || startMins >= endMins) {
      continue;
    }

    const candidates = new Set<number>();
    for (let t = startMins; t + safeDuration <= endMins; t += INTERVAL) {
      candidates.add(t);
    }
    for (const app of dayAppointments) {
      const appStart = parseTime(app.time);
      const appDur = Math.max(0, Number(app.duration) || 0);
      if (isNaN(appStart)) continue;
      const appEnd = appStart + appDur;
      if (appEnd >= startMins && appEnd + safeDuration <= endMins) {
        candidates.add(appEnd);
      }
    }

    for (const time of candidates) {
      if (
        isIntervalFreeOnDate({
          date,
          startMins: time,
          duration: safeDuration,
          schedules,
          blockedDatesSet,
          appointments,
          nowArgDate,
          nowMinutes,
        })
      ) {
        availableBlocks.push(time);
      }
    }
  }

  return [...new Set(availableBlocks)].sort((a, b) => a - b).map(formatTime);
}

function buildOrders(items: ComboInputItem[]): ComboInputItem[][] {
  if (items.length <= 1) return [items];
  if (items.length > 3) {
    return [items, [...items].reverse()];
  }
  const result: ComboInputItem[][] = [];
  const used = new Array(items.length).fill(false);
  const current: ComboInputItem[] = [];
  const permute = () => {
    if (current.length === items.length) {
      result.push([...current]);
      return;
    }
    for (let i = 0; i < items.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      current.push(items[i]);
      permute();
      current.pop();
      used[i] = false;
    }
  };
  permute();
  return result;
}

/**
 * Finds sequential multi-professional chains on a given date so a client can finish
 * one service and immediately continue with the next (gap = 0 preferred, up to 30m fallback).
 */
export function findComboChainsForDate(params: {
  date: string;
  items: ComboInputItem[];
  schedulesByProf: Map<string, ScheduleRow[]>;
  blockedByProf: Map<string, Set<string>>;
  appointmentsByProf: Map<string, AppointmentSlotRow[]>;
  nowArgDate: string;
  nowMinutes: number;
}): ComboChainOption[] {
  const { date, items, schedulesByProf, blockedByProf, appointmentsByProf, nowArgDate, nowMinutes } = params;
  if (items.length === 0 || date < nowArgDate) return [];

  const [yyyy, mm, dd] = date.split("-").map(Number);
  const dateObj = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (isNaN(dateObj.getTime()) || dateObj.getUTCDay() === 0) return [];
  const dayOfWeek = dateObj.getUTCDay();

  // Gather candidate start times from schedules + existing appointment end times
  const candidateStartsSet = new Set<number>();
  for (const item of items) {
    for (const profId of item.professionalIds) {
      const schedules = schedulesByProf.get(profId) ?? [];
      const daySchedules = getDaySchedules(schedules, dayOfWeek);
      for (const s of daySchedules) {
        const sStart = parseTime(s.startTime);
        const sEnd = parseTime(s.endTime);
        if (isNaN(sStart) || isNaN(sEnd) || sStart >= sEnd) continue;
        for (let t = sStart; t < sEnd; t += 30) {
          candidateStartsSet.add(t);
        }
      }
      const apps = appointmentsByProf.get(profId) ?? [];
      for (const app of apps) {
        if (app.date !== date || app.status === "cancelado") continue;
        const aStart = parseTime(app.time);
        const aDur = Math.max(0, Number(app.duration) || 0);
        if (!isNaN(aStart)) candidateStartsSet.add(aStart + aDur);
      }
    }
  }

  const candidateStarts = [...candidateStartsSet].sort((a, b) => a - b);
  const orders = buildOrders(items);
  const results: ComboChainOption[] = [];
  const seenSignatures = new Set<string>();

  const runSearch = (allowedGaps: number[], maxGapTotal: number) => {
    for (const t0 of candidateStarts) {
      if (results.length >= 24) break;
      for (const order of orders) {
        if (results.length >= 24) break;

        const searchStep = (
          idx: number,
          prevEnd: number | null,
          gapAcc: number,
          accSteps: ComboStepOption[],
          usedByProf: Map<string, { startMins: number; endMins: number }[]>
        ): boolean => {
          if (idx === order.length) {
            const sig = accSteps.map((s) => `${s.serviceId}@${s.professionalId}@${s.time}`).join("|");
            if (!seenSignatures.has(sig)) {
              seenSignatures.add(sig);
              results.push({
                startTime: accSteps[0].time,
                endTime: accSteps[accSteps.length - 1].endTime,
                totalGapMinutes: gapAcc,
                steps: [...accSteps],
              });
            }
            return true;
          }

          const item = order[idx];
          const dur = item.duration > 0 ? item.duration : 30;
          const gapsToTry = idx === 0 ? [0] : allowedGaps;

          for (const gap of gapsToTry) {
            if (gapAcc + gap > maxGapTotal) continue;
            const startMins = idx === 0 ? t0 : (prevEnd ?? t0) + gap;
            const endMins = startMins + dur;

            for (const profId of item.professionalIds) {
              const ok = isIntervalFreeOnDate({
                date,
                startMins,
                duration: dur,
                schedules: schedulesByProf.get(profId) ?? [],
                blockedDatesSet: blockedByProf.get(profId) ?? new Set(),
                appointments: appointmentsByProf.get(profId) ?? [],
                nowArgDate,
                nowMinutes,
                extraBusy: usedByProf.get(profId),
              });
              if (!ok) continue;

              const nextUsed = new Map(usedByProf);
              nextUsed.set(profId, [...(nextUsed.get(profId) ?? []), { startMins, endMins }]);

              accSteps.push({
                serviceId: item.serviceId,
                professionalId: profId,
                time: formatTime(startMins),
                endTime: formatTime(endMins),
                duration: dur,
              });

              const found = searchStep(idx + 1, endMins, gapAcc + gap, accSteps, nextUsed);
              accSteps.pop();
              if (found && results.length >= 24) return true;
            }
          }
          return false;
        };

        searchStep(0, null, 0, [], new Map());
      }
    }
  };

  // Pass 1: exact back-to-back (0 min wait)
  runSearch([0], 0);

  // Pass 2: if few/no exact back-to-back slots exist, allow up to 30m wait
  if (results.length < 4) {
    runSearch([0, 15, 30], 30);
  }

  return results
    .sort((a, b) => a.totalGapMinutes - b.totalGapMinutes || a.startTime.localeCompare(b.startTime))
    .slice(0, 20);
}

export async function isTimeSlotAvailable(
  date: string,
  professionalId: string,
  duration: number,
  time: string,
  excludeAppointmentId?: string
): Promise<{ available: boolean; reason?: string }> {
  const { nowArgDate, nowMinutes } = getArgNow();

  if (date < nowArgDate) {
    return { available: false, reason: "No se pueden reservar turnos para fechas pasadas" };
  }

  if (date === nowArgDate) {
    const slotStartMins = parseTime(time);
    if (slotStartMins <= nowMinutes + 15) {
      return { available: false, reason: "El horario seleccionado ya ha transcurrido" };
    }
  }

  const [yyyy, mm, dd] = date.split("-").map(Number);
  const dateObj = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (isNaN(dateObj.getTime())) {
    return { available: false, reason: "Fecha inválida" };
  }

  // Check blocked dates first
  const blocked = await db
    .select()
    .from(blocked_dates)
    .where(and(
      eq(blocked_dates.professionalId, professionalId),
      eq(blocked_dates.date, date)
    ));

  if (blocked.length > 0) {
    const reason = blocked[0].reason ? `Día bloqueado: ${blocked[0].reason}` : "La profesional no está disponible ese día";
    return { available: false, reason };
  }

  const dayOfWeek = dateObj.getUTCDay(); // 0 = Sunday, 1 = Monday, 2 = Tuesday, ..., 6 = Saturday
  const schedules = await db
    .select()
    .from(professional_schedules)
    .where(eq(professional_schedules.professionalId, professionalId));

  // Sunday is closed
  if (dayOfWeek === 0) {
    return { available: false, reason: "Los domingos el estudio permanece cerrado" };
  }

  let daySchedules = schedules.filter((s) => s.dayOfWeek === dayOfWeek);
  // Fallback to default salon working hours (09:00 - 20:00) if no custom schedule is registered
  if (schedules.length === 0) {
    daySchedules = [{ id: "default", professionalId, dayOfWeek, startTime: "09:00", endTime: "20:00" }];
  } else if (daySchedules.length === 0) {
    return { available: false, reason: "La profesional no trabaja ese día" };
  }

  const slotStart = parseTime(time);
  const slotEnd = slotStart + duration;

  const withinSchedule = daySchedules.some((s) => {
    const startMins = parseTime(s.startTime);
    const endMins = parseTime(s.endTime);
    return slotStart >= startMins && slotEnd <= endMins;
  });

  if (!withinSchedule) {
    return { available: false, reason: "Horario fuera del turno de la profesional" };
  }

  const existingAppointments = await db
    .select({
      id: appointments.id,
      date: appointments.date,
      time: appointments.time,
      duration: appointments.duration,
      status: appointments.status,
    })
    .from(appointments)
    .where(eq(appointments.professionalId, professionalId));

  const dayAppointments = existingAppointments.filter(
    (a) => a.date === date && a.status !== "cancelado" && a.id !== excludeAppointmentId
  );

  const hasOverlap = dayAppointments.some((app) => {
    const appStart = parseTime(app.time);
    const appEnd = appStart + app.duration;
    return slotStart < appEnd && slotEnd > appStart;
  });

  if (hasOverlap) {
    return { available: false, reason: "Ya existe un turno en ese horario" };
  }

  return { available: true };
}
