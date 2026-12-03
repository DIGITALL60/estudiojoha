import { Router } from "express";
import { db, clients, appointments, professionals, services, professional_schedules, vouchers, blocked_dates } from "@workspace/db";
import { eq, and, inArray } from "drizzle-orm";
import { cloudSendText, cloudSendTemplate } from "../lib/whatsapp-cloud.js";
import { logger } from "../lib/logger.js";
import { randomUUID } from "crypto";
import { validate } from "../middlewares/validate.js";
import { createBookingSchema } from "../schemas/bookings.js";
import { computeAvailableTimesForDate, findComboChainsForDate, getArgNow, isTimeSlotAvailable } from "../lib/availability.js";
import { getBoolSetting, getSetting } from "../lib/settings.js";
import { phonesMatch } from "../lib/phone.js";

const router = Router();

router.post("/", validate(createBookingSchema), async (req, res) => {
  try {
    const { client, appointment } = req.body;

    const rawSteps = Array.isArray(appointment.steps) && appointment.steps.length > 0 ? appointment.steps : null;
    const serviceIds = rawSteps
      ? rawSteps.map((st: any) => st.serviceId)
      : (appointment.serviceIds || appointment.services || (appointment.serviceId ? [appointment.serviceId] : []));
    if (!serviceIds.length) {
      return res.status(400).json({ error: "No se seleccionaron servicios" });
    }

    // Fetch the services from DB or fallback
    const selectedServicesDB = [];
    for (const sId of serviceIds) {
      const [srv] = await db.select().from(services).where(eq(services.id, sId)).limit(1);
      if (srv) {
        selectedServicesDB.push(srv);
      } else {
        // Fallback or dynamic insert for standard services
        const newSrvId = randomUUID();
        const fallbackName = "Servicio de Belleza";
        const duration = appointment.duration || 45;
        const price = appointment.price || 0;
        db.insert(services).values({
          id: newSrvId,
          name: fallbackName,
          category: "General",
          duration,
          price,
        }).run();
        selectedServicesDB.push({
          id: newSrvId,
          name: fallbackName,
          category: "General",
          duration,
          price,
          imageUrl: null,
          createdAt: new Date(),
        });
      }
    }

    const totalDuration = appointment.duration || selectedServicesDB.reduce((acc, s) => acc + s.duration, 0);
    const totalPrice = appointment.price ?? selectedServicesDB.reduce((acc, s) => acc + s.price, 0);

    const parseToMins = (t: string) => {
      const [h, m] = t.split(":").map(Number);
      return h * 60 + m;
    };

    if (rawSteps) {
      // Check internal overlaps if the same professional is assigned multiple steps
      const seenByProf = new Map<string, { start: number; end: number }[]>();
      for (let i = 0; i < rawSteps.length; i++) {
        const st = rawSteps[i];
        const stAvail = await isTimeSlotAvailable(appointment.date, st.professionalId, st.duration, st.time);
        if (!stAvail.available) {
          return res.status(409).json({
            error: stAvail.reason || `El horario ${st.time} ya no está disponible para uno de los servicios`,
          });
        }
        const start = parseToMins(st.time);
        const end = start + st.duration;
        const prevList = seenByProf.get(st.professionalId) ?? [];
        if (prevList.some((p) => start < p.end && end > p.start)) {
          return res.status(409).json({ error: "Hay horarios superpuestos para una misma profesional" });
        }
        seenByProf.set(st.professionalId, [...prevList, { start, end }]);
      }
    } else {
      const availability = await isTimeSlotAvailable(
        appointment.date,
        appointment.professionalId,
        totalDuration,
        appointment.time
      );
      if (!availability.available) {
        return res.status(409).json({ error: availability.reason || "Horario no disponible" });
      }
    }

    // 1. Find or create client (matching by normalized phone)
    const allExistingClients = db.select().from(clients).all();
    const existingClient = allExistingClients.find(c => phonesMatch(c.phone, client.phone));
    let clientId = existingClient?.id;

    if (!clientId) {
      clientId = randomUUID();
      db.insert(clients).values({
        id: clientId,
        name: client.name,
        phone: client.phone,
        birthday: client.birthday || null,
        notes: client.notes || null,
        createdAt: new Date(),
      }).run();
    } else if (existingClient) {
      // Reutilizar cliente existente y enriquecer datos si faltaban
      const updates: Record<string, any> = {};
      if (client.birthday && !existingClient.birthday) updates.birthday = client.birthday;
      if (client.name && (!existingClient.name || existingClient.name.toLowerCase().includes("whatsapp"))) {
        updates.name = client.name;
      }
      if (Object.keys(updates).length > 0) {
        db.update(clients).set(updates).where(eq(clients.id, clientId)).run();
      }
    }

    // 2. Create appointments
    let finalNotes = appointment.notes || "";
    if (appointment.voucherCode) {
      finalNotes = finalNotes
        ? `${finalNotes}\n(Voucher usado: ${appointment.voucherCode})`
        : `(Voucher usado: ${appointment.voucherCode})`;
    }

    const addMinutes = (timeStr: string, minutes: number) => {
      const [h, m] = timeStr.split(":").map(Number);
      const total = h * 60 + m + minutes;
      return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
    };

    let currentStartTime = appointment.time;
    const appointmentIds = [];
    const serviceNames = [];
    const createdStepsInfo: { professionalId: string; serviceName: string; time: string }[] = [];
    let remainingPrice = totalPrice;

    for (let i = 0; i < selectedServicesDB.length; i++) {
      const srv = selectedServicesDB[i];
      const step = rawSteps ? rawSteps[i] : null;
      const stepProfId = step ? step.professionalId : appointment.professionalId;
      const stepTime = step ? step.time : currentStartTime;
      const stepDuration = step ? step.duration : srv.duration;

      const appId = randomUUID();
      appointmentIds.push(appId);
      serviceNames.push(srv.name);
      createdStepsInfo.push({ professionalId: stepProfId, serviceName: srv.name, time: stepTime });

      let priceForThisService = step?.price ?? srv.price;
      if (i === selectedServicesDB.length - 1) {
        priceForThisService = remainingPrice;
      } else {
        priceForThisService = Math.min(priceForThisService, remainingPrice);
        remainingPrice -= priceForThisService;
      }

      db.insert(appointments).values({
        id: appId,
        clientId,
        professionalId: stepProfId,
        serviceId: srv.id,
        date: appointment.date,
        time: stepTime,
        duration: stepDuration,
        price: Math.max(0, priceForThisService),
        status: "agendado",
        paymentMethod: appointment.paymentMethod || null,
        notes: finalNotes || null,
        createdAt: new Date(),
      }).run();

      currentStartTime = addMinutes(currentStartTime, srv.duration);
    }

    // 3. Deactivate voucher if used
    if (appointment.voucherCode) {
      db.update(vouchers)
        .set({ isActive: false })
        .where(eq(vouchers.code, appointment.voucherCode.toUpperCase()))
        .run();
    }

    // 4. Fetch details for messages
    const allProfessionals = await db.select().from(professionals);
    const profById = new Map(allProfessionals.map(p => [p.id, p]));
    const admin = allProfessionals.find(p => p.role?.toLowerCase() === "admin");

    const distinctProfIds = [...new Set(createdStepsInfo.map(s => s.professionalId))];
    const distinctProfs = distinctProfIds.map(id => profById.get(id)).filter((p): p is NonNullable<typeof p> => Boolean(p));
    const professionalName = distinctProfs.length > 0
      ? distinctProfs.map(p => p.name).join(" / ")
      : "el profesional";

    const servicesListString = rawSteps
      ? createdStepsInfo.map(s => `${s.serviceName} (${s.time} hs · ${profById.get(s.professionalId)?.name ?? "Profesional"})`).join(", ")
      : serviceNames.join(", ");

    const businessAddress = await getSetting("business_address", "Río Segundo, Córdoba");
    const whatsappEnabled = await getBoolSetting("whatsapp_notif");

    const paymentLabel = appointment.paymentMethod
      ? (appointment.paymentMethod === "Efectivo" ? "Efectivo (10% OFF aplicado)" : appointment.paymentMethod)
      : null;

    // 5. Send WhatsApp Notifications (Non-blocking)
    const clientMsg =
      `¡Hola ${client.name}! 👋\n\n` +
      `Tu turno en *Estudio Joha Molinero* está confirmado ✅\n\n` +
      `📅 Fecha: *${appointment.date}*\n` +
      `⏰ Hora: *${appointment.time}*\n` +
      `💅 Servicio/s: ${servicesListString}\n` +
      `👩‍🎨 Profesional: ${professionalName}\n` +
      (paymentLabel ? `💳 Forma de pago: ${paymentLabel}\n` : "") +
      `\n📍 ${businessAddress}\n\n` +
      `Si necesitás reprogramar, avisanos con al menos 24hs de anticipación.\n¡Gracias por elegirnos! 💜`;

    const adminMsg =
      `🆕 *Nuevo turno reservado* (web)\n\n` +
      `👤 Cliente: ${client.name} — ${client.phone}\n` +
      `📅 Fecha: ${appointment.date} a las ${appointment.time}\n` +
      `💅 Servicio/s: ${servicesListString}\n` +
      `👩‍🎨 A cargo de: ${professionalName}` +
      (paymentLabel ? `\n💳 Forma de pago: ${paymentLabel}` : "");

    const notifyAdminTurns = await getBoolSetting("notify_admin_turns");
    const notifyStaffTurns = await getBoolSetting("notify_staff_turns");

    if (whatsappEnabled) {
      const promises: Promise<any>[] = [
        // Notificar al cliente
        cloudSendTemplate(client.phone, "confirmacion_turno", "es_AR", [
          client.name,
          appointment.date,
          appointment.time,
          servicesListString,
          professionalName
        ]).then((sent) => {
          if (!sent) {
            logger.info(`Template falló, fallback a texto libre para ${client.phone}`);
            return cloudSendText(client.phone, clientMsg);
          }
          return true;
        })
      ];

      // Notificar a cada profesional asignada ÚNICAMENTE sobre sus turnos
      if (notifyStaffTurns) {
        for (const p of distinctProfs) {
          if (!p.phone) continue;
          const pSteps = createdStepsInfo.filter(s => s.professionalId === p.id);
          const pServicesText = pSteps.map(s => `${s.serviceName} (${s.time} hs)`).join(", ");
          const profMsg =
            `🔔 *Nuevo turno asignado*\n\n` +
            `👤 Cliente: ${client.name}\n` +
            `📱 Teléfono: ${client.phone}\n` +
            `📅 Fecha: ${appointment.date}\n` +
            `⏰ Hora de inicio: ${pSteps[0]?.time ?? appointment.time}\n` +
            `💅 Servicio/s: ${pServicesText}` +
            (paymentLabel ? `\n💳 Forma de pago: ${paymentLabel}` : "");
          promises.push(cloudSendText(p.phone, profMsg));
        }
      }

      // Notificar a la administradora SOLO si el switch está activado
      if (notifyAdminTurns && admin?.phone && !distinctProfs.some(p => p.phone === admin.phone)) {
        promises.push(cloudSendText(admin.phone, adminMsg));
      }

      Promise.all(promises).catch(err => {
        logger.error({ err }, "Error sending WhatsApp notifications");
      });
    }

    return res.json({ success: true, appointmentId: appointmentIds[0] });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.error({ error, errMsg }, "Error processing booking");
    return res.status(500).json({ error: `Error al procesar la reserva: ${errMsg}` });
  }
});

// GET upsell suggestion — disponibilidad real para servicio complementario
router.get("/upsell-suggestion", async (req, res) => {
  try {
    const { date, professionalId, endTime, bookedCategories } = req.query;

    if (!date || !professionalId || !endTime) {
      return res.status(400).json({ suggestion: null });
    }

    const excludedCats = String(bookedCategories || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    // Buscar servicios cortos (<=30 min) de otras categorías con precio
    const allServices = db.select().from(services).all();
    const candidates = allServices.filter(
      (s) =>
        s.price > 0 &&
        s.duration <= 30 &&
        !excludedCats.includes(s.category)
    );

    if (candidates.length === 0) {
      return res.json({ suggestion: null });
    }

    // Mezclar para no mostrar siempre el mismo
    const shuffled = candidates.sort(() => Math.random() - 0.5);

    const suggestions = [];
    for (const svc of shuffled) {
      const avail = await isTimeSlotAvailable(
        String(date),
        String(professionalId),
        svc.duration,
        String(endTime)
      );

      if (avail.available) {
        suggestions.push({
          service: svc,
          time: String(endTime),
          date: String(date),
        });
        if (suggestions.length >= 3) break;
      }
    }

    return res.json({
      suggestion: suggestions[0] || null,
      suggestions,
    });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.error({ error, errMsg }, "Error fetching upsell suggestion");
    return res.json({ suggestion: null, suggestions: [] });
  }
});

// GET available times
router.get("/availability", async (req, res) => {
  try {
    const { date, professionalId, serviceDuration } = req.query;

    if (!date || !professionalId || serviceDuration === undefined) {
      return res.status(400).json({ error: "Missing required query parameters: date, professionalId, serviceDuration" });
    }

    const requestedDate = String(date);
    const duration = Number(serviceDuration);
    const profId = String(professionalId);

    const [yyyy, mm, dd] = requestedDate.split("-").map(Number);
    const dateObj = new Date(Date.UTC(yyyy, mm - 1, dd));
    if (isNaN(dateObj.getTime())) {
      return res.status(400).json({ error: "Invalid date format" });
    }

    const [blockedRows, schedules, existingAppointments] = await Promise.all([
      db.select({ date: blocked_dates.date }).from(blocked_dates).where(eq(blocked_dates.professionalId, profId)),
      db.select().from(professional_schedules).where(eq(professional_schedules.professionalId, profId)),
      db.select({
        date: appointments.date,
        time: appointments.time,
        duration: appointments.duration,
        status: appointments.status,
      }).from(appointments).where(eq(appointments.professionalId, profId)),
    ]);

    const { nowArgDate, nowMinutes } = getArgNow();
    const availableTimes = computeAvailableTimesForDate({
      date: requestedDate,
      duration,
      schedules,
      blockedDatesSet: new Set(blockedRows.map((b) => b.date)),
      appointments: existingAppointments,
      nowArgDate,
      nowMinutes,
    });

    return res.json({ availableTimes });
  } catch (error) {
    logger.error({ error }, "Error fetching availability");
    return res.status(500).json({ error: "Internal server error" });
  }
});

// GET available times across multiple days and professionals (batch)
router.get("/availability-days", async (req, res) => {
  try {
    const { professionalIds, professionalId, serviceDuration, dates } = req.query;
    const rawProfs = professionalIds ? String(professionalIds) : professionalId ? String(professionalId) : "";
    const profList = [...new Set(rawProfs.split(",").map((s) => s.trim()).filter(Boolean))].slice(0, 20);

    if (profList.length === 0 || serviceDuration === undefined) {
      return res.status(400).json({ error: "Missing required query parameters: professionalIds, serviceDuration" });
    }

    const duration = Number(serviceDuration);
    const { nowArgDate, nowMinutes } = getArgNow();

    let dateList: string[] = [];
    if (dates) {
      dateList = String(dates)
        .split(",")
        .map((d) => d.trim())
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        .slice(0, 31);
    }
    if (dateList.length === 0) {
      const [y, m, d] = nowArgDate.split("-").map(Number);
      for (let i = 0; i < 21; i++) {
        const dt = new Date(Date.UTC(y, m - 1, d + i));
        dateList.push(dt.toISOString().slice(0, 10));
      }
    }

    const [allBlocked, allSchedules, allAppointments] = await Promise.all([
      db.select().from(blocked_dates).where(inArray(blocked_dates.professionalId, profList)),
      db.select().from(professional_schedules).where(inArray(professional_schedules.professionalId, profList)),
      db.select({
        professionalId: appointments.professionalId,
        date: appointments.date,
        time: appointments.time,
        duration: appointments.duration,
        status: appointments.status,
      }).from(appointments).where(inArray(appointments.professionalId, profList)),
    ]);

    const daysByProfessional: Record<string, Record<string, string[]>> = {};

    for (const profId of profList) {
      const profBlocked = new Set(allBlocked.filter((b) => b.professionalId === profId).map((b) => b.date));
      const profSchedules = allSchedules.filter((s) => s.professionalId === profId);
      const profAppointments = allAppointments.filter((a) => a.professionalId === profId);

      const perDate: Record<string, string[]> = {};
      for (const dateStr of dateList) {
        perDate[dateStr] = computeAvailableTimesForDate({
          date: dateStr,
          duration,
          schedules: profSchedules,
          blockedDatesSet: profBlocked,
          appointments: profAppointments,
          nowArgDate,
          nowMinutes,
        });
      }
      daysByProfessional[profId] = perDate;
    }

    return res.json({ daysByProfessional, dates: dateList });
  } catch (error) {
    logger.error({ error }, "Error fetching availability-days");
    return res.status(500).json({ error: "Internal server error" });
  }
});

// POST multi-professional sequential combo availability across next days
router.post("/combo-availability", async (req, res) => {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const items = rawItems
      .map((it: any) => ({
        serviceId: String(it?.serviceId || ""),
        duration: Number(it?.duration) || 30,
        professionalIds: Array.isArray(it?.professionalIds)
          ? [...new Set(it.professionalIds.map((p: any) => String(p)).filter(Boolean))]
          : [],
      }))
      .filter((it: any) => it.serviceId && it.professionalIds.length > 0);

    if (items.length < 2) {
      return res.status(400).json({ error: "Se requieren al menos 2 servicios con profesionales asignados" });
    }

    const { nowArgDate, nowMinutes } = getArgNow();
    let dateList: string[] = Array.isArray(req.body?.dates)
      ? req.body.dates
          .map((d: any) => String(d).trim())
          .filter((d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d))
          .slice(0, 31)
      : [];

    if (dateList.length === 0) {
      const [y, m, d] = nowArgDate.split("-").map(Number);
      for (let i = 0; i < 21; i++) {
        const dt = new Date(Date.UTC(y, m - 1, d + i));
        dateList.push(dt.toISOString().slice(0, 10));
      }
    }

    const allProfIds = [...new Set<string>(items.flatMap((it: any) => it.professionalIds))];
    const [allBlocked, allSchedules, allAppointments] = await Promise.all([
      db.select().from(blocked_dates).where(inArray(blocked_dates.professionalId, allProfIds)),
      db.select().from(professional_schedules).where(inArray(professional_schedules.professionalId, allProfIds)),
      db.select({
        professionalId: appointments.professionalId,
        date: appointments.date,
        time: appointments.time,
        duration: appointments.duration,
        status: appointments.status,
      }).from(appointments).where(inArray(appointments.professionalId, allProfIds)),
    ]);

    const schedulesByProf = new Map<string, typeof allSchedules>();
    const blockedByProf = new Map<string, Set<string>>();
    const appointmentsByProf = new Map<string, typeof allAppointments>();

    for (const profId of allProfIds) {
      schedulesByProf.set(profId, allSchedules.filter((s) => s.professionalId === profId));
      blockedByProf.set(profId, new Set(allBlocked.filter((b) => b.professionalId === profId).map((b) => b.date)));
      appointmentsByProf.set(profId, allAppointments.filter((a) => a.professionalId === profId));
    }

    const days: Record<string, ReturnType<typeof findComboChainsForDate>> = {};
    for (const dateStr of dateList) {
      days[dateStr] = findComboChainsForDate({
        date: dateStr,
        items,
        schedulesByProf,
        blockedByProf,
        appointmentsByProf,
        nowArgDate,
        nowMinutes,
      });
    }

    return res.json({ days, dates: dateList });
  } catch (error) {
    logger.error({ error }, "Error fetching combo-availability");
    return res.status(500).json({ error: "Internal server error" });
  }
});

// ─── CLIENT PORTAL ─────────────────────────────────────────

router.get("/client/:phone", async (req, res) => {
  try {
    const { phone } = req.params as { phone: string };
    if (!phone) return res.status(400).json({ error: "Phone number required" });

    // Find client by normalized phone
    const allClients = await db.select().from(clients);
    const client = allClients.find(c => phonesMatch(c.phone, phone));
    if (!client) {
      return res.json([]); // No client found, no appointments
    }

    // Fetch upcoming appointments
    const allApps = await db
      .select({
        id: appointments.id,
        date: appointments.date,
        time: appointments.time,
        status: appointments.status,
        serviceName: services.name,
        professionalName: professionals.name,
      })
      .from(appointments)
      .leftJoin(services, eq(appointments.serviceId, services.id))
      .leftJoin(professionals, eq(appointments.professionalId, professionals.id))
      .where(eq(appointments.clientId, client.id));

    // Sort by date descending and filter only upcoming (agendado)
    const upcoming = allApps
      .filter(a => a.status === "agendado")
      .sort((a, b) => {
        const da = new Date(a.date + "T" + a.time);
        const db = new Date(b.date + "T" + b.time);
        return da.getTime() - db.getTime();
      });

    return res.json(upcoming);
  } catch (error) {
    logger.error({ error }, "Error fetching client appointments");
    return res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/cancel/:id", async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const [app] = await db.select().from(appointments).where(eq(appointments.id, id)).limit(1);

    if (!app) return res.status(404).json({ error: "Turno no encontrado" });
    if (app.status !== "agendado") return res.status(400).json({ error: "El turno ya no puede ser cancelado" });

    // Check 24 hour rule
    const appDate = new Date(app.date + "T" + app.time);
    const now = new Date();
    const hoursDiff = (appDate.getTime() - now.getTime()) / (1000 * 60 * 60);

    if (hoursDiff < 24) {
      return res.status(400).json({ error: "No podés cancelar turnos con menos de 24hs de anticipación." });
    }

    await db.update(appointments).set({ status: "cancelado" }).where(eq(appointments.id, id));

    // Optional: Send cancellation WhatsApp to professional/admin here

    return res.json({ success: true });
  } catch (error) {
    logger.error({ error }, "Error canceling appointment");
    return res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
