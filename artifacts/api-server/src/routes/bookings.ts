import { Router } from "express";
import { db, clients, appointments, professionals, services, professional_schedules, vouchers, blocked_dates } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import { cloudSendText, cloudSendTemplate } from "../lib/whatsapp-cloud.js";
import { logger } from "../lib/logger.js";
import { randomUUID } from "crypto";
import { validate } from "../middlewares/validate.js";
import { createBookingSchema } from "../schemas/bookings.js";
import { isTimeSlotAvailable } from "../lib/availability.js";
import { getBoolSetting, getSetting } from "../lib/settings.js";
import { phonesMatch } from "../lib/phone.js";

const router = Router();

router.post("/", validate(createBookingSchema), async (req, res) => {
  try {
    const { client, appointment } = req.body;

    const serviceIds = appointment.serviceIds || appointment.services || (appointment.serviceId ? [appointment.serviceId] : []);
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

    const availability = await isTimeSlotAvailable(
      appointment.date,
      appointment.professionalId,
      totalDuration,
      appointment.time
    );
    if (!availability.available) {
      return res.status(409).json({ error: availability.reason || "Horario no disponible" });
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
    let remainingPrice = appointment.price;

    for (let i = 0; i < selectedServicesDB.length; i++) {
      const srv = selectedServicesDB[i];
      const appId = randomUUID();
      appointmentIds.push(appId);
      serviceNames.push(srv.name);

      let priceForThisService = srv.price;
      if (i === selectedServicesDB.length - 1) {
        priceForThisService = remainingPrice;
      } else {
        priceForThisService = Math.min(priceForThisService, remainingPrice);
        remainingPrice -= priceForThisService;
      }

      db.insert(appointments).values({
        id: appId,
        clientId,
        professionalId: appointment.professionalId,
        serviceId: srv.id,
        date: appointment.date,
        time: currentStartTime,
        duration: srv.duration,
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
    const [prof] = await db.select().from(professionals).where(eq(professionals.id, appointment.professionalId)).limit(1);
    const allProfessionals = await db.select().from(professionals);
    const admin = allProfessionals.find(p => p.role?.toLowerCase() === "admin");

    const professionalName = prof?.name ?? "el profesional";
    const servicesListString = serviceNames.join(", ");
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

    const profMsg =
      `🔔 *Nuevo turno asignado*\n\n` +
      `👤 Cliente: ${client.name}\n` +
      `📱 Teléfono: ${client.phone}\n` +
      `📅 Fecha: ${appointment.date}\n` +
      `⏰ Hora de inicio: ${appointment.time}\n` +
      `💅 Servicio/s: ${servicesListString}` +
      (paymentLabel ? `\n💳 Forma de pago: ${paymentLabel}` : "");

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

      // Notificar a la profesional asignada ÚNICAMENTE sobre su turno
      if (notifyStaffTurns && prof?.phone) {
        promises.push(cloudSendText(prof.phone, profMsg));
      }

      // Notificar a la administradora SOLO si el switch está activado
      if (notifyAdminTurns && admin?.phone && admin.phone !== prof?.phone) {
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

    if (!date || !professionalId || !serviceDuration) {
      return res.status(400).json({ error: "Missing required query parameters: date, professionalId, serviceDuration" });
    }

    const requestedDate = String(date);
    const duration = Number(serviceDuration);

    // Parse date to get day of week (0 = Sunday, 1 = Monday, ..., 6 = Saturday)
    const [yyyy, mm, dd] = requestedDate.split("-").map(Number);
    const dateObj = new Date(Date.UTC(yyyy, mm - 1, dd));
    if (isNaN(dateObj.getTime())) {
      return res.status(400).json({ error: "Invalid date format" });
    }

    const dayOfWeek = dateObj.getUTCDay();

    // Sunday is closed
    if (dayOfWeek === 0) {
      return res.json({ availableTimes: [] });
    }

    // Check if date is blocked for this professional (vacations, holidays)
    const [blocked] = await db
      .select()
      .from(blocked_dates)
      .where(and(eq(blocked_dates.professionalId, String(professionalId)), eq(blocked_dates.date, requestedDate)))
      .limit(1);
    if (blocked) {
      return res.json({ availableTimes: [] });
    }

    // 1. Fetch professional schedules for that day
    const schedules = await db.select().from(professional_schedules).where(
      eq(professional_schedules.professionalId, String(professionalId))
    );

    let daySchedules = schedules.filter(s => s.dayOfWeek === dayOfWeek);

    // Fallback to default salon schedule if no schedule rows exist for this professional
    if (schedules.length === 0) {
      daySchedules = [{ id: "def", professionalId: String(professionalId), dayOfWeek, startTime: "09:00", endTime: "20:00" }];
    } else if (daySchedules.length === 0) {
      return res.json({ availableTimes: [] });
    }

    // 2. Fetch existing appointments for that professional on that date
    const existingAppointments = await db
      .select({
        date: appointments.date,
        time: appointments.time,
        duration: appointments.duration,
        status: appointments.status,
      })
      .from(appointments)
      .where(eq(appointments.professionalId, String(professionalId)));

    const dayAppointments = existingAppointments.filter(a => a.date === requestedDate && a.status !== "cancelado");

    // Helper to parse HH:mm to minutes from midnight
    const parseTime = (timeStr: string) => {
      const [h, m] = timeStr.split(":").map(Number);
      return h * 60 + m;
    };

    // Helper to format minutes to HH:mm
    const formatTime = (mins: number) => {
      const h = Math.floor(mins / 60).toString().padStart(2, "0");
      const m = (mins % 60).toString().padStart(2, "0");
      return `${h}:${m}`;
    };

    const nowArgDate = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
    const nowArgTime = new Date().toLocaleTimeString("en-GB", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit" });
    const [nowH, nowM] = nowArgTime.split(":").map(Number);
    const nowMinutes = nowH * 60 + nowM;

    let availableBlocks: number[] = [];
    const INTERVAL = 30; // Check every 30 minutes

    for (const schedule of daySchedules) {
      const startMins = parseTime(schedule.startTime);
      const endMins = parseTime(schedule.endTime);

      for (let time = startMins; time + duration <= endMins; time += INTERVAL) {
        // If requested date is TODAY, filter out past time slots (with 15 min buffer)
        if (requestedDate === nowArgDate && time <= nowMinutes + 15) {
          continue;
        }

        // Check if [time, time + duration] overlaps with any existing appointment
        const hasOverlap = dayAppointments.some(app => {
          const appStart = parseTime(app.time);
          const appEnd = appStart + app.duration;
          return time < appEnd && (time + duration) > appStart;
        });

        if (!hasOverlap) {
          availableBlocks.push(time);
        }
      }
    }

    // Convert minutes back to HH:mm
    const availableTimes = [...new Set(availableBlocks)].sort((a, b) => a - b).map(formatTime);

    return res.json({ availableTimes });
  } catch (error) {
    logger.error({ error }, "Error fetching availability");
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
