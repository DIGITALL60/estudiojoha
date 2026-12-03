import { Router } from "express";
import { db, professionals, services, clients, appointments, professional_schedules, professional_services, products, service_products, expenses, app_settings, blocked_dates, vouchers, suppliers, consumed_supplies, presupuestos } from "@workspace/db";

import { eq, inArray } from "drizzle-orm";
import { randomUUID } from "crypto";
import { cloudSendText, cloudSendTemplate } from "../lib/whatsapp-cloud.js";
import { logger } from "../lib/logger.js";
import { requireAuth } from "../middlewares/auth.js";
import { getAllSettings, upsertSettings, getBoolSetting, getSetting } from "../lib/settings.js";
import { isTimeSlotAvailable } from "../lib/availability.js";
import { uploadToCloudinary, deleteFromCloudinary } from "../lib/cloudinary.js";
import { phonesMatch } from "../lib/phone.js";

const router = Router();

// ─── UPLOAD IMAGE ───────────────────────────────────────────────────────────
router.post("/upload", requireAuth, async (req, res) => {
  try {
    const { image, folder } = req.body as { image: string; folder?: string };
    if (!image) return res.status(400).json({ error: "No image provided" });

    const cloudEnabled = !!(process.env.CLOUDINARY_URL || process.env.CLOUDINARY_CLOUD_NAME);
    if (!cloudEnabled) {
      // Cloudinary not configured — return the base64 as-is (fallback)
      return res.json({ url: image });
    }

    const url = await uploadToCloudinary(image, folder ?? "estudiojoha/services");
    return res.json({ url });
  } catch (err) {
    logger.error({ err }, "Error uploading image to Cloudinary");
    return res.status(500).json({ error: "Failed to upload image" });
  }
});

// ─── DELETE IMAGE ────────────────────────────────────────────────────────────
router.delete("/upload", requireAuth, async (req, res) => {
  try {
    const { url } = req.body as { url: string };
    if (url && url.includes("cloudinary.com")) {
      await deleteFromCloudinary(url);
    }
    return res.json({ success: true });
  } catch (err) {
    logger.error({ err }, "Error deleting image from Cloudinary");
    return res.status(500).json({ error: "Failed to delete image" });
  }
});


const DAY_NAMES = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const DAY_NAMES_FULL = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

function summarizeBusinessHours(schedules: { dayOfWeek: number; startTime: string; endTime: string }[]) {
  if (schedules.length === 0) {
    return {
      openDaysLabel: "Martes a Sábado",
      hoursLabel: "10:00 — 20:00 hs",
      closedLabel: "Dom y Lun: Cerrado",
    };
  }

  const byDay: Record<number, { starts: string[]; ends: string[] }> = {};
  for (const s of schedules) {
    if (!byDay[s.dayOfWeek]) byDay[s.dayOfWeek] = { starts: [], ends: [] };
    byDay[s.dayOfWeek].starts.push(s.startTime);
    byDay[s.dayOfWeek].ends.push(s.endTime);
  }

  const openDays = Object.keys(byDay).map(Number).sort((a, b) => a - b);
  const closedDays = [0, 1, 2, 3, 4, 5, 6].filter(d => !openDays.includes(d));

  const earliest = schedules.reduce((min, s) => (s.startTime < min ? s.startTime : min), schedules[0].startTime);
  const latest = schedules.reduce((max, s) => (s.endTime > max ? s.endTime : max), schedules[0].endTime);

  const formatRange = (days: number[]) => {
    if (days.length === 0) return "";
    if (days.length === 1) return DAY_NAMES_FULL[days[0]];
    if (days.length === 7) return "Todos los días";
    const consecutive = days.every((d, i) => i === 0 || d === days[i - 1] + 1);
    if (consecutive && days.length > 1) {
      return `${DAY_NAMES_FULL[days[0]]} a ${DAY_NAMES_FULL[days[days.length - 1]]}`;
    }
    return days.map(d => DAY_NAMES[d]).join(", ");
  };

  return {
    openDaysLabel: formatRange(openDays),
    hoursLabel: `${earliest} — ${latest} hs`,
    closedLabel: closedDays.length > 0 ? `${formatRange(closedDays)}: Cerrado` : "",
  };
}

// Public info for landing + booking wizard
router.get("/public-info", async (_req, res) => {
  try {
    const settings = await getAllSettings();
    const schedules = await db.select().from(professional_schedules);
    const hours = summarizeBusinessHours(schedules);

    res.json({
      settings: {
        business_name: settings.business_name,
        business_email: settings.business_email,
        business_phone: settings.business_phone,
        business_address: settings.business_address,
        business_instagram: settings.business_instagram,
        whatsapp_link: settings.whatsapp_link,
        carousel_images: settings.carousel_images ? JSON.parse(settings.carousel_images) : [],
      },
      hours,
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch public info" });
  }
});

// ─── SERVICES ─────────────────────────────────────────────
router.get("/services", async (req, res) => {
  try {
    const data = await db.select().from(services);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch services" });
  }
});

// ─── REPORTS ──────────────────────────────────────────────
router.get("/reports/services-30d", async (req, res) => {
  try {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const dateString = thirtyDaysAgo.toISOString().split("T")[0]; // YYYY-MM-DD

    const apps = await db
      .select({
        id: appointments.id,
        date: appointments.date,
        price: appointments.price,
        serviceId: appointments.serviceId,
        status: appointments.status,
      })
      .from(appointments)
      .where(eq(appointments.status, "completado"));
    
    // Filter in memory to ensure date correctness (simple approach)
    const recentApps = apps.filter(a => a.date >= dateString);

    let totalRevenue = 0;
    const serviceStats: Record<string, { revenue: number, sales: number }> = {};

    for (const app of recentApps) {
      totalRevenue += app.price;
      
      if (!serviceStats[app.serviceId]) {
        serviceStats[app.serviceId] = { revenue: 0, sales: 0 };
      }
      serviceStats[app.serviceId].revenue += app.price;
      serviceStats[app.serviceId].sales += 1;
    }

    const paidSales = recentApps.length;
    const averageTicket = paidSales > 0 ? Math.round(totalRevenue / paidSales) : 0;

    res.json({
      totalRevenue,
      paidSales,
      averageTicket,
      serviceStats
    });
  } catch (err) {
    logger.error({ err }, "Error generating service reports");
    res.status(500).json({ error: "Failed to generate reports" });
  }
});

router.post("/services", requireAuth, async (req, res) => {
  try {
    const { name, category, duration, price, cod, recipes, imageUrl, laborCost } = req.body;
    if (!name || !category) return res.status(400).json({ error: "Name and category required" });
    const id = randomUUID();
    await db.insert(services).values({
      id, name, category,
      duration: Number(duration),
      price: Number(price),
      cod,
      imageUrl,
      laborCost: laborCost !== undefined ? Number(laborCost) : 0,
    });
    
    // Handle recipes
    if (recipes && Array.isArray(recipes)) {
      for (const recipe of recipes) {
        await db.insert(service_products).values({
          id: randomUUID(),
          serviceId: id,
          productId: recipe.productId,
          amount: Number(recipe.amount)
        });
      }
    }

    const [created] = await db.select().from(services).where(eq(services.id, id)).limit(1);
    return res.status(201).json(created);
  } catch (err) {
    return res.status(500).json({ error: "Failed to create service" });
  }
});

router.patch("/services/move-category", requireAuth, async (req, res) => {
  try {
    const { serviceIds, category } = req.body as { serviceIds?: string[]; category?: string };
    if (!Array.isArray(serviceIds) || serviceIds.length === 0 || !category?.trim()) {
      return res.status(400).json({ error: "serviceIds and category are required" });
    }
    const cleanCategory = category.trim();
    await db.update(services).set({ category: cleanCategory }).where(inArray(services.id, serviceIds));
    const updated = await db.select().from(services).where(inArray(services.id, serviceIds));
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ error: "Failed to move services" });
  }
});

router.patch("/services/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const { name, category, duration, price, cod, recipes, imageUrl, laborCost } = req.body;
    const updateData: Record<string, any> = {};
    if (name !== undefined) updateData.name = name;
    if (category !== undefined) updateData.category = category;
    if (duration !== undefined) updateData.duration = Number(duration);
    if (price !== undefined) updateData.price = Number(price);
    if (cod !== undefined) updateData.cod = cod;
    if (imageUrl !== undefined) updateData.imageUrl = imageUrl;
    if (laborCost !== undefined) updateData.laborCost = Number(laborCost);

    if (Object.keys(updateData).length > 0) {
      await db.update(services).set(updateData).where(eq(services.id, id));
    }

    // Only update recipes when explicitly sent (prevents accidental wipe on edit)
    if (recipes !== undefined && Array.isArray(recipes)) {
      await db.delete(service_products).where(eq(service_products.serviceId, id));
      for (const recipe of recipes) {
        await db.insert(service_products).values({
          id: randomUUID(),
          serviceId: id,
          productId: recipe.productId,
          amount: Number(recipe.amount)
        });
      }
    }

    const [updated] = await db.select().from(services).where(eq(services.id, id)).limit(1);
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: "Failed to update service" });
  }
});

router.delete("/services/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    await db.delete(services).where(eq(services.id, id));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete service" });
  }
});

// ─── PROFESSIONALS ─────────────────────────────────────────
router.get("/professionals", async (req, res) => {
  try {
    const data = await db.select().from(professionals);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch professionals" });
  }
});

router.post("/professionals", requireAuth, async (req, res) => {
  try {
    const { name, role, username, email, phone, password, color, initial, commissionRate, baseSalary, salesTarget, photo } = req.body;
    if (!name) return res.status(400).json({ error: "Name is required" });
    
    let photoUrl = null;
    if (photo && photo.startsWith("data:image")) {
      try {
        const url = await uploadToCloudinary(photo, "estudiojoha/staff");
        photoUrl = url;
      } catch (err) {
        logger.error({ err }, "Error uploading professional photo to Cloudinary");
      }
    }

    const id = randomUUID();
    await db.insert(professionals).values({
      id, name, role: role || "Staff", username, email, phone, password,
      color: color || "#7c3aed", initial,
      photo: photoUrl,
      commissionRate: commissionRate !== undefined ? Number(commissionRate) : 0,
      baseSalary: baseSalary !== undefined ? Number(baseSalary) : 0,
      salesTarget: salesTarget !== undefined ? Number(salesTarget) : 0
    });
    const [created] = await db.select().from(professionals).where(eq(professionals.id, id)).limit(1);
    
    // Notify admin about new staff
    try {
      const allStaff = await db.select().from(professionals);
      const totalStaff = allStaff.length;
      const targetPhone = "5493472629600";
      const message = `🔔 *Nuevo Profesional Agregado*\n\nLa administradora acaba de agregar a *${name}* al sistema.\n\n📊 *Total de staff actual:* ${totalStaff} profesionales.\n\n(Notificación automática de suscripción)`;
      await cloudSendText(targetPhone, message);
    } catch (notifErr) {
      logger.error({ notifErr }, "Error sending new staff notification");
    }

    return res.status(201).json(created);
  } catch (err) {
    logger.error({ err }, "Failed to create professional");
    return res.status(500).json({ error: "Failed to create professional" });
  }
});

router.patch("/professionals/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const { name, role, username, email, phone, password, color, initial, commissionRate, baseSalary, salesTarget, photo } = req.body;
    const updateData: any = { name, role, username, email, phone, color, initial };
    
    // Handle photo updates
    if (photo !== undefined) {
      const [existingProf] = await db.select().from(professionals).where(eq(professionals.id, id)).limit(1);
      
      if (photo === null || photo === "") {
        // User removed photo
        if (existingProf?.photo && existingProf.photo.includes("cloudinary.com")) {
          try {
            await deleteFromCloudinary(existingProf.photo);
          } catch (err) {
            logger.error({ err }, "Error deleting old photo from Cloudinary");
          }
        }
        updateData.photo = null;
      } else if (photo.startsWith("data:image")) {
        // User uploaded new photo
        try {
          const newUrl = await uploadToCloudinary(photo, "estudiojoha/staff");
          if (existingProf?.photo && existingProf.photo.includes("cloudinary.com")) {
            try {
              await deleteFromCloudinary(existingProf.photo);
            } catch (err) {
              logger.error({ err }, "Error deleting old photo from Cloudinary");
            }
          }
          updateData.photo = newUrl;
        } catch (err) {
          logger.error({ err }, "Error uploading new photo to Cloudinary");
        }
      }
    }

    if (password !== undefined && password !== "") {
      updateData.password = password;
    }
    if (commissionRate !== undefined) {
      updateData.commissionRate = Number(commissionRate);
    }
    if (baseSalary !== undefined) {
      updateData.baseSalary = Number(baseSalary);
    }
    if (salesTarget !== undefined) {
      updateData.salesTarget = Number(salesTarget);
    }
    await db.update(professionals).set(updateData).where(eq(professionals.id, id));
    const [updated] = await db.select().from(professionals).where(eq(professionals.id, id)).limit(1);
    if (!updated) return res.status(404).json({ error: "Not found" });
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ error: "Failed to update professional" });
  }
});

router.delete("/professionals/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    // Delete all dependent records first (SQLite has no ON DELETE CASCADE for these)
    await db.delete(professional_services).where(eq(professional_services.professionalId, id));
    await db.delete(professional_schedules).where(eq(professional_schedules.professionalId, id));
    await db.delete(professionals).where(eq(professionals.id, id));
    res.json({ success: true });
  } catch (err) {
    logger.error({ err }, "Failed to delete professional");
    res.status(500).json({ error: "Failed to delete professional" });
  }
});

// ─── CLIENTS ─────────────────────────────────────────────────────────────────
router.get("/clients", requireAuth, async (req, res) => {
  try {
    const data = await db.select().from(clients);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch clients" });
  }
});

router.post("/clients", requireAuth, async (req, res) => {
  try {
    const { name, phone, email, birthday, notes } = req.body;
    if (!name || !phone) return res.status(400).json({ error: "Nombre y teléfono son obligatorios" });

    // Verificar si ya existe un cliente con este teléfono
    const allClients = await db.select().from(clients);
    const existing = allClients.find(c => phonesMatch(c.phone, phone));
    if (existing) {
      return res.status(409).json({ 
        error: `Ya existe un cliente con este teléfono: "${existing.name}" (${existing.phone}). Podés editar su ficha en lugar de crear uno nuevo.` 
      });
    }

    const id = randomUUID();
    await db.insert(clients).values({ id, name, phone, email, birthday, notes, createdAt: new Date() });
    const [created] = await db.select().from(clients).where(eq(clients.id, id)).limit(1);
    return res.status(201).json(created);
  } catch (err) {
    logger.error({ err }, "Failed to create client");
    return res.status(500).json({ error: "Error al crear el cliente" });
  }
});

router.patch("/clients/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const { name, phone, email, birthday, notes } = req.body;

    // Si se modifica el teléfono, comprobar que no colisione con el de otro cliente
    if (phone) {
      const allClients = await db.select().from(clients);
      const duplicate = allClients.find(c => c.id !== id && phonesMatch(c.phone, phone));
      if (duplicate) {
        return res.status(409).json({ 
          error: `El teléfono ya pertenece a otro cliente registrado: "${duplicate.name}".` 
        });
      }
    }

    await db.update(clients).set({ name, phone, email, birthday, notes }).where(eq(clients.id, id));
    const [updated] = await db.select().from(clients).where(eq(clients.id, id)).limit(1);
    return res.json(updated);
  } catch (err) {
    logger.error({ err }, "Failed to update client");
    return res.status(500).json({ error: "Error al actualizar el cliente" });
  }
});

router.delete("/clients/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };

    const [client] = await db.select().from(clients).where(eq(clients.id, id)).limit(1);
    if (!client) {
      return res.status(404).json({ error: "Cliente no encontrado" });
    }

    // Desvincular vouchers asociados para no violar FK
    await db.update(vouchers).set({ clientId: null }).where(eq(vouchers.clientId, id));

    // Eliminar turnos vinculados al cliente para mantener la integridad
    await db.delete(appointments).where(eq(appointments.clientId, id));

    // Eliminar el cliente
    await db.delete(clients).where(eq(clients.id, id));

    logger.info({ clientId: id, name: client.name }, "Cliente y turnos asociados eliminados");
    return res.json({ success: true, message: `Cliente ${client.name} eliminado correctamente` });
  } catch (err) {
    logger.error({ err }, "Failed to delete client");
    return res.status(500).json({ error: "Error al eliminar el cliente" });
  }
});

// ─── APPOINTMENTS ──────────────────────────────────────────
router.get("/appointments", requireAuth, async (req, res) => {
  try {
    // Join with client, professional, service info
    const rows = await db
      .select({
        id: appointments.id,
        date: appointments.date,
        time: appointments.time,
        duration: appointments.duration,
        price: appointments.price,
        status: appointments.status,
        paymentMethod: appointments.paymentMethod,
        notes: appointments.notes,
        shopSales: appointments.shopSales,
        clientId: appointments.clientId,
        professionalId: appointments.professionalId,
        serviceId: appointments.serviceId,
        clientName: clients.name,
        clientPhone: clients.phone,
        clientNotes: clients.notes,
        professionalName: professionals.name,
        professionalColor: professionals.color,
        serviceName: services.name,
      })
      .from(appointments)
      .leftJoin(clients, eq(appointments.clientId, clients.id))
      .leftJoin(professionals, eq(appointments.professionalId, professionals.id))
      .leftJoin(services, eq(appointments.serviceId, services.id));
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch appointments" });
  }
});

router.post("/appointments", requireAuth, async (req, res) => {
  try {
    const { clientId, professionalId, serviceId, serviceIds, date, time, duration, price, status, notes } = req.body;
    const sIds: string[] = (Array.isArray(serviceIds) && serviceIds.length > 0)
      ? serviceIds
      : (serviceId ? [serviceId] : []);

    if (sIds.length === 0) {
      return res.status(400).json({ error: "Al menos un servicio es obligatorio" });
    }

    const dur = Number(duration);

    // Multi-service flow (ej: semi + capping, manos y pies)
    if (sIds.length > 1) {
      if (status !== "completado") {
        const availability = await isTimeSlotAvailable(date, professionalId, dur, time);
        if (!availability.available) {
          return res.status(409).json({ error: availability.reason || "Horario no disponible para la duración total seleccionada" });
        }
      }

      const allSelectedServices = await db.select().from(services).where(inArray(services.id, sIds));
      const orderedServices = sIds
        .map(id => allSelectedServices.find(s => s.id === id))
        .filter((s): s is typeof allSelectedServices[number] => Boolean(s));

      const addMinutes = (timeStr: string, minutes: number) => {
        const [h, m] = timeStr.split(":").map(Number);
        const total = h * 60 + m + minutes;
        return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
      };

      let currentStartTime = time;
      let remainingPrice = Number(price);
      let remainingDuration = dur || orderedServices.reduce((acc, s) => acc + (s.duration || 60), 0);
      const createdAppointments = [];
      const serviceNames: string[] = [];

      for (let i = 0; i < orderedServices.length; i++) {
        const srv = orderedServices[i];
        const appId = randomUUID();
        serviceNames.push(srv.name);

        let srvPrice = srv.price;
        if (i === orderedServices.length - 1) {
          srvPrice = remainingPrice;
        } else {
          srvPrice = Math.min(srv.price, remainingPrice);
          remainingPrice -= srvPrice;
        }

        let srvDur = srv.duration || 60;
        if (i === orderedServices.length - 1) {
          srvDur = remainingDuration;
        } else {
          srvDur = Math.min(srvDur, remainingDuration);
          remainingDuration -= srvDur;
        }

        const appointmentNotes = notes
          ? `${notes}\n(Combo: ${srv.name})`
          : `(Combo: ${srv.name})`;

        await db.insert(appointments).values({
          id: appId,
          clientId,
          professionalId,
          serviceId: srv.id,
          date,
          time: currentStartTime,
          duration: srvDur,
          price: Math.max(0, srvPrice),
          status: status ?? "agendado",
          paymentMethod: req.body.paymentMethod || "Efectivo",
          notes: appointmentNotes,
          shopSales: i === 0 && req.body.shopSales ? Number(req.body.shopSales) : 0,
          createdAt: new Date(),
        });

        const [created] = await db.select().from(appointments).where(eq(appointments.id, appId)).limit(1);
        createdAppointments.push(created);

        if (status === "completado") {
          const recipes = await db.select().from(service_products).where(eq(service_products.serviceId, srv.id));
          for (const recipe of recipes) {
            const [product] = await db.select().from(products).where(eq(products.id, recipe.productId));
            if (product) {
              await db.update(products).set({ stock: product.stock - recipe.amount }).where(eq(products.id, product.id));
            }
          }
        }

        currentStartTime = addMinutes(currentStartTime, srvDur);
      }

      if (status === "completado" && notes) {
        const match = notes.match(/\[SHOP_SALES\](.*?)\[\/SHOP_SALES\]/);
        if (match) {
          try {
            const shopItems = JSON.parse(match[1]);
            for (const item of shopItems) {
              const [product] = await db.select().from(products).where(eq(products.id, item.id));
              if (product) {
                await db.update(products).set({ stock: product.stock - item.qty }).where(eq(products.id, product.id));
              }
            }
          } catch(e) {}
        }
      }

      // WhatsApp unified notification
      try {
        const [client] = await db.select().from(clients).where(eq(clients.id, clientId)).limit(1);
        const [prof] = await db.select().from(professionals).where(eq(professionals.id, professionalId)).limit(1);
        const allProfessionals = await db.select().from(professionals);
        const admin = allProfessionals.find(p => p.role.toLowerCase() === "admin");
        const whatsappEnabled = await getBoolSetting("whatsapp_notif");
        const businessAddress = await getSetting("business_address", "Río Segundo, Córdoba");

        if (client && prof && whatsappEnabled) {
          const joinedServices = serviceNames.join(" + ");
          const clientMsg =
            `¡Hola ${client.name}! 👋\n\n` +
            `Tu turno en *Estudio Joha Molinero* está confirmado ✅\n\n` +
            `📅 Fecha: *${date}*\n` +
            `⏰ Horario: *${time} a ${currentStartTime}hs* (${dur} min)\n` +
            `💅 Servicios: *${joinedServices}*\n` +
            `💰 Total: *$${Number(price).toLocaleString("es-AR")}*\n` +
            `👩‍🎨 Profesional: ${prof.name}\n\n` +
            `📍 ${businessAddress}\n\n` +
            `Si necesitás cancelar o reprogramar, avisanos con anticipación.\n¡Gracias por elegirnos! 💜`;

          await cloudSendText(client.phone, clientMsg);

          const notifyAdminTurns = await getBoolSetting("notify_admin_turns");
          const notifyStaffTurns = await getBoolSetting("notify_staff_turns");

          if (notifyStaffTurns && prof.phone) {
            const profMsg =
              `🔔 *Nuevo turno asignado (manual)*\n\n` +
              `👤 Cliente: ${client.name}\n` +
              `📱 Teléfono: ${client.phone}\n` +
              `📅 Fecha: ${date}\n` +
              `⏰ Horario: ${time} a ${currentStartTime}hs (${dur} min)\n` +
              `💅 Servicios: ${joinedServices}`;
            await cloudSendText(prof.phone, profMsg);
          }

          if (notifyAdminTurns && admin?.phone && admin.phone !== prof.phone) {
            const adminMsg =
              `🆕 *Nuevo turno cargado en agenda*\n\n` +
              `👤 Cliente: ${client.name} — ${client.phone}\n` +
              `📅 Fecha: ${date} a las ${time}hs\n` +
              `💅 Servicios: ${joinedServices}\n` +
              `👩‍🎨 A cargo de: ${prof.name}`;
            await cloudSendText(admin.phone, adminMsg);
          }
        }
      } catch (msgErr) {
        logger.error({ msgErr }, "Error sending WhatsApp notifications for multi-service manual appointment");
      }

      return res.status(201).json(createdAppointments[0]);
    }

    // Single-service flow
    const singleServiceId = sIds[0];
    if (status !== "completado") {
      const availability = await isTimeSlotAvailable(date, professionalId, dur, time);
      if (!availability.available) {
        return res.status(409).json({ error: availability.reason || "Horario no disponible" });
      }
    }

    const id = randomUUID();
    await db.insert(appointments).values({
      id, clientId, professionalId, serviceId: singleServiceId,
      date, time,
      duration: Number(duration),
      price: Number(price),
      status: status ?? "agendado",
      paymentMethod: req.body.paymentMethod || "Efectivo",
      notes,
      shopSales: req.body.shopSales ? Number(req.body.shopSales) : 0,
      createdAt: new Date(),
    });
    const [created] = await db.select().from(appointments).where(eq(appointments.id, id)).limit(1);

    // If created as completado (manual sale), deduct stock immediately
    if (status === "completado") {
      const recipes = await db.select().from(service_products).where(eq(service_products.serviceId, singleServiceId));
      for (const recipe of recipes) {
        const [product] = await db.select().from(products).where(eq(products.id, recipe.productId));
        if (product) {
          await db.update(products).set({ stock: product.stock - recipe.amount }).where(eq(products.id, product.id));
        }
      }

      if (notes) {
        const match = notes.match(/\[SHOP_SALES\](.*?)\[\/SHOP_SALES\]/);
        if (match) {
          try {
            const shopItems = JSON.parse(match[1]);
            for (const item of shopItems) {
              const [product] = await db.select().from(products).where(eq(products.id, item.id));
              if (product) {
                await db.update(products).set({ stock: product.stock - item.qty }).where(eq(products.id, product.id));
              }
            }
          } catch(e) {}
        }
      }
    }

    // Fetch details for WhatsApp notification
    try {
      const { cloudSendText, cloudSendTemplate } = await import("../lib/whatsapp-cloud.js");
      const [client] = await db.select().from(clients).where(eq(clients.id, clientId)).limit(1);
      const [prof] = await db.select().from(professionals).where(eq(professionals.id, professionalId)).limit(1);
      const [srv] = await db.select().from(services).where(eq(services.id, singleServiceId)).limit(1);
      
      const allProfessionals = await db.select().from(professionals);
      const admin = allProfessionals.find(p => p.role.toLowerCase() === "admin");
      const whatsappEnabled = await getBoolSetting("whatsapp_notif");
      const businessAddress = await getSetting("business_address", "Río Segundo, Córdoba");

      if (client && prof && srv && whatsappEnabled) {
        const clientMsg =
          `¡Hola ${client.name}! 👋\n\n` +
          `Tu turno en *Estudio Joha Molinero* está confirmado ✅\n\n` +
          `📅 Fecha: *${date}*\n` +
          `⏰ Hora: *${time}*\n` +
          `💅 Servicio: ${srv.name}\n` +
          `👩‍🎨 Profesional: ${prof.name}\n\n` +
          `📍 ${businessAddress}\n\n` +
          `Si necesitás cancelar o reprogramar, avisanos con anticipación.\n¡Gracias por elegirnos! 💜`;
        
        await cloudSendText(client.phone, clientMsg).then(async (sent) => {
          if (!sent) {
            logger.info(`Fallback a template para ${client.phone} (turno manual)`);
            return await cloudSendTemplate(client.phone, "confirmacion_turno", "es_AR", [
              client.name,
              date,
              time,
              srv.name,
              prof.name
            ]);
          }
          return true;
        });

        const notifyAdminTurns = await getBoolSetting("notify_admin_turns");
        const notifyStaffTurns = await getBoolSetting("notify_staff_turns");

        // 1. Notificar a la profesional asignada ÚNICAMENTE de su turno
        if (notifyStaffTurns && prof.phone) {
          const profMsg =
            `🔔 *Nuevo turno asignado (manual)*\n\n` +
            `👤 Cliente: ${client.name}\n` +
            `📱 Teléfono: ${client.phone}\n` +
            `📅 Fecha: ${date}\n` +
            `⏰ Hora: ${time}\n` +
            `💅 Servicio: ${srv.name}`;
          await cloudSendText(prof.phone, profMsg);
        }

        // 2. Notificar a la administradora SOLO si el switch está activado
        if (notifyAdminTurns && admin?.phone && admin.phone !== prof.phone) {
          const adminMsg =
            `🆕 *Nuevo turno cargado en agenda*\n\n` +
            `👤 Cliente: ${client.name} — ${client.phone}\n` +
            `📅 Fecha: ${date} a las ${time}\n` +
            `💅 Servicio: ${srv.name}\n` +
            `👩‍🎨 A cargo de: ${prof.name}`;
          await cloudSendText(admin.phone, adminMsg);
        }
      }
    } catch (msgErr) {
      logger.error({ msgErr }, "Error sending WhatsApp notifications for manual appointment");
    }

    return res.status(201).json(created);
  } catch (err) {
    return res.status(500).json({ error: "Failed to create appointment" });
  }
});

router.delete("/appointments/all", requireAuth, async (req, res) => {
  try {
    await db.delete(appointments).run();
    return res.status(200).json({ success: true, message: "Todos los turnos han sido eliminados" });
  } catch (err) {
    return res.status(500).json({ error: "Failed to delete appointments" });
  }
});

router.delete("/appointments/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const [current] = await db.select().from(appointments).where(eq(appointments.id, id));
    if (!current) return res.status(404).json({ error: "Turno no encontrado" });

    // Si el turno estaba completado, devolver el stock que se había descontado
    if (current.status === "completado") {
      const recipes = await db.select().from(service_products).where(eq(service_products.serviceId, current.serviceId));
      for (const recipe of recipes) {
        const [product] = await db.select().from(products).where(eq(products.id, recipe.productId));
        if (product) {
          await db.update(products).set({ stock: product.stock + recipe.amount }).where(eq(products.id, product.id));
        }
      }

      if (current.notes) {
        const match = current.notes.match(/\[SHOP_SALES\](.*?)\[\/SHOP_SALES\]/);
        if (match) {
          try {
            const shopItems = JSON.parse(match[1]);
            for (const item of shopItems) {
              const [product] = await db.select().from(products).where(eq(products.id, item.id));
              if (product) {
                await db.update(products).set({ stock: product.stock + item.qty }).where(eq(products.id, product.id));
              }
            }
          } catch (e) {}
        }
      }
    }

    await db.delete(appointments).where(eq(appointments.id, id));
    return res.json({ success: true, message: "Turno eliminado permanentemente" });
  } catch (err) {
    logger.error({ err }, "Error al eliminar turno");
    return res.status(500).json({ error: "Error al eliminar el turno" });
  }
});

router.patch("/appointments/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const { status, notes, price, duration, paymentMethod, professionalId, date, time, serviceId, notifyWhatsApp } = req.body;

    const [current] = await db.select().from(appointments).where(eq(appointments.id, id));
    if (!current) return res.status(404).json({ error: "Appointment not found" });

    // Handle stock deduction / refund
    if (status !== undefined && current.status !== status) {
      const isCompleting = status === "completado";
      const isReverting = current.status === "completado" && status !== "completado";

      if (isCompleting || isReverting) {
        // Find products for this service
        const recipes = await db.select().from(service_products).where(eq(service_products.serviceId, current.serviceId));
        
        for (const recipe of recipes) {
          const [product] = await db.select().from(products).where(eq(products.id, recipe.productId));
          if (product) {
            const newStock = isCompleting 
              ? product.stock - recipe.amount 
              : product.stock + recipe.amount;
              
            await db.update(products).set({ stock: newStock }).where(eq(products.id, product.id));
          }
        }

        // Handle shop sales stock deduction / refund by parsing notes
        const parseShopSales = (notesStr: string | null) => {
          if (!notesStr) return [];
          const match = notesStr.match(/\[SHOP_SALES\](.*?)\[\/SHOP_SALES\]/);
          if (match) {
            try { return JSON.parse(match[1]); } catch(e) { return []; }
          }
          return [];
        };

        const oldShopSales = parseShopSales(current.notes);
        const newShopSales = parseShopSales(notes);

        if (isCompleting) {
          // Deduct stock for newShopSales
          for (const item of newShopSales) {
            const [product] = await db.select().from(products).where(eq(products.id, item.id));
            if (product) {
              await db.update(products).set({ stock: product.stock - item.qty }).where(eq(products.id, product.id));
            }
          }
        } else if (isReverting) {
          // Refund stock for oldShopSales
          for (const item of oldShopSales) {
            const [product] = await db.select().from(products).where(eq(products.id, item.id));
            if (product) {
              await db.update(products).set({ stock: product.stock + item.qty }).where(eq(products.id, product.id));
            }
          }
        }
      }
    }

    // If appointment remains completed and its service changed, adjust recipe stock
    if (
      current.status === "completado" &&
      (status === undefined || status === "completado") &&
      serviceId &&
      serviceId !== current.serviceId
    ) {
      const oldRecipes = await db.select().from(service_products).where(eq(service_products.serviceId, current.serviceId));
      for (const recipe of oldRecipes) {
        const [product] = await db.select().from(products).where(eq(products.id, recipe.productId));
        if (product) {
          await db.update(products).set({ stock: product.stock + recipe.amount }).where(eq(products.id, product.id));
        }
      }

      const newRecipes = await db.select().from(service_products).where(eq(service_products.serviceId, serviceId));
      for (const recipe of newRecipes) {
        const [product] = await db.select().from(products).where(eq(products.id, recipe.productId));
        if (product) {
          await db.update(products).set({ stock: product.stock - recipe.amount }).where(eq(products.id, product.id));
        }
      }
    }

    const isRescheduled = 
      (date !== undefined && date !== current.date) || 
      (time !== undefined && time !== current.time) || 
      (professionalId !== undefined && professionalId !== current.professionalId);

    await db.update(appointments).set({ 
      status: status !== undefined ? status : undefined, 
      notes: notes !== undefined ? notes : undefined, 
      price: price !== undefined ? Number(price) : undefined,
      duration: duration !== undefined ? Number(duration) : undefined,
      shopSales: req.body.shopSales !== undefined ? Number(req.body.shopSales) : undefined,
      paymentMethod: paymentMethod !== undefined ? paymentMethod : undefined,
      professionalId: professionalId !== undefined ? professionalId : undefined,
      date: date !== undefined ? date : undefined,
      time: time !== undefined ? time : undefined,
      serviceId: serviceId !== undefined ? serviceId : undefined,
    }).where(eq(appointments.id, id));
    const [updated] = await db.select().from(appointments).where(eq(appointments.id, id)).limit(1);

    // If reschedule occurred and notifyWhatsApp is requested
    if (notifyWhatsApp && isRescheduled && updated) {
      try {
        const [client] = await db.select().from(clients).where(eq(clients.id, updated.clientId)).limit(1);
        const [prof] = await db.select().from(professionals).where(eq(professionals.id, updated.professionalId)).limit(1);
        const [srv] = await db.select().from(services).where(eq(services.id, updated.serviceId)).limit(1);
        const whatsappEnabled = await getBoolSetting("whatsapp_notif");
        const businessAddress = await getSetting("business_address", "Río Segundo, Córdoba");

        if (client?.phone && whatsappEnabled && prof && srv) {
          const [y, m, d] = (updated.date || "").split("-");
          const dateDisplay = (d && m && y) ? `${d}/${m}/${y}` : updated.date;
          const rescheduleMsg =
            `¡Hola ${client.name}! 👋\n\n` +
            `Tu turno en *Estudio Joha Molinero* fue reprogramado con éxito ✅\n\n` +
            `📅 Nueva fecha: *${dateDisplay}*\n` +
            `⏰ Nueva hora: *${updated.time}hs*\n` +
            `💅 Servicio: ${srv.name}\n` +
            `👩‍🎨 Profesional: ${prof.name}\n\n` +
            `📍 ${businessAddress}\n\n` +
            `Si necesitás hacer algún cambio adicional, avisanos.\n¡Te esperamos! 💜`;

          await cloudSendText(client.phone, rescheduleMsg);
        }
      } catch (waErr) {
        logger.error({ waErr }, "Error enviando notificación de turno reprogramado por WhatsApp");
      }
    }

    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ error: "Failed to update appointment" });
  }
});

router.post("/appointments/:id/remind", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const [app] = await db.select().from(appointments).where(eq(appointments.id, id)).limit(1);
    if (!app) return res.status(404).json({ error: "Appointment not found" });

    const [client] = await db.select().from(clients).where(eq(clients.id, app.clientId)).limit(1);
    const [prof] = await db.select().from(professionals).where(eq(professionals.id, app.professionalId)).limit(1);
    const [srv] = await db.select().from(services).where(eq(services.id, app.serviceId)).limit(1);
    
    if (!client || !client.phone) {
      return res.status(400).json({ error: "Client phone not found" });
    }

    const professionalName = prof?.name ?? "el profesional";
    const serviceName = srv?.name ?? "tu servicio";
    const [d, m, y] = app.date.split("-");
    const dateDisplay = `${d}/${m}/${y}`;

    // Try to send with official template to avoid 24h window blocking
    try {
      const { cloudSendTemplate } = await import("../lib/whatsapp-cloud.js");
      const sent = await cloudSendTemplate(client.phone, "recordatorio_turno", "en", [
        client.name,
        dateDisplay,
        app.time,
        serviceName,
        professionalName
      ]);

      if (!sent) {
        throw new Error("Template failed");
      }
    } catch {
      // Fallback to plain text only if template fails entirely (and if there's an open 24h window)
      const { cloudSendText } = await import("../lib/whatsapp-cloud.js");
      const msg =
        `¡Hola ${client.name}! 👋\n\n` +
        `Te recordamos tu turno en *Estudio Joha Molinero* 💅\n\n` +
        `📅 ${dateDisplay} a las *${app.time}hs*\n` +
        `💅 Servicio: ${serviceName}\n` +
        `👩‍🎨 Profesional: ${professionalName}\n\n` +
        `¿Podés confirmar tu asistencia o avisarnos si necesitás reprogramar?`;
        
      await cloudSendText(client.phone, msg);
    }
    
    // Mark as reminded
    await db.update(appointments).set({ reminderSent: true }).where(eq(appointments.id, id));
    
    return res.json({ success: true });
  } catch (err) {
    logger.error({ err }, "Error sending manual reminder");
    return res.status(500).json({ error: "Failed to send reminder" });
  }
});



// ─── SCHEDULES ─────────────────────────────────────────────
router.get("/schedules", async (req, res) => {
  try {
    const data = await db.select().from(professional_schedules);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch schedules" });
  }
});

router.post("/schedules", requireAuth, async (req, res) => {
  try {
    const { professionalId, dayOfWeek, startTime, endTime } = req.body;
    if (!professionalId || dayOfWeek === undefined || !startTime || !endTime) {
      return res.status(400).json({ error: "Missing required fields" });
    }
    const id = randomUUID();
    await db.insert(professional_schedules).values({
      id, professionalId, dayOfWeek: Number(dayOfWeek), startTime, endTime
    });
    const [created] = await db.select().from(professional_schedules).where(eq(professional_schedules.id, id)).limit(1);
    return res.status(201).json(created);
  } catch (err) {
    return res.status(500).json({ error: "Failed to create schedule" });
  }
});

router.delete("/schedules/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    await db.delete(professional_schedules).where(eq(professional_schedules.id, id));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete schedule" });
  }
});

// ─── BLOCKED DATES ─────────────────────────────────────────────
router.get("/blocked-dates", async (req, res) => {
  try {
    const data = await db.select().from(blocked_dates);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch blocked dates" });
  }
});

router.post("/blocked-dates", requireAuth, async (req, res) => {
  try {
    const { professionalId, date, reason } = req.body;
    if (!professionalId || !date) {
      return res.status(400).json({ error: "professionalId and date are required" });
    }
    // Check if already blocked
    const existing = await db.select().from(blocked_dates)
      .where(eq(blocked_dates.professionalId, professionalId))
      .all?.() ?? await db.select().from(blocked_dates).where(eq(blocked_dates.professionalId, professionalId));
    const alreadyBlocked = (Array.isArray(existing) ? existing : []).find((b: any) => b.date === date);
    if (alreadyBlocked) {
      return res.status(409).json({ error: "Date already blocked" });
    }
    const id = randomUUID();
    await db.insert(blocked_dates).values({ id, professionalId, date, reason: reason || null });
    const [created] = await db.select().from(blocked_dates).where(eq(blocked_dates.id, id)).limit(1);
    return res.status(201).json(created);
  } catch (err) {
    logger.error({ err }, "Failed to create blocked date");
    return res.status(500).json({ error: "Failed to create blocked date" });
  }
});

router.delete("/blocked-dates/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    await db.delete(blocked_dates).where(eq(blocked_dates.id, id));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete blocked date" });
  }
});


// ─── PROFESSIONAL SERVICES ─────────────────────────────────
router.get("/professional-services", async (req, res) => {
  try {
    const data = await db.select().from(professional_services);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch professional services" });
  }
});

router.post("/professional-services", requireAuth, async (req, res) => {
  try {
    const { professionalId, serviceId } = req.body;
    if (!professionalId || !serviceId) {
      return res.status(400).json({ error: "Missing required fields" });
    }
    const id = randomUUID();
    await db.insert(professional_services).values({
      id, professionalId, serviceId
    });
    const [created] = await db.select().from(professional_services).where(eq(professional_services.id, id)).limit(1);
    return res.status(201).json(created);
  } catch (err) {
    return res.status(500).json({ error: "Failed to create professional service" });
  }
});

router.delete("/professional-services/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    await db.delete(professional_services).where(eq(professional_services.id, id as string));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete professional service" });
  }
});

// Sync all service assignments for a professional (replaces existing)
router.put("/professional-services/sync", requireAuth, async (req, res) => {
  try {
    const { professionalId, serviceIds } = req.body;
    if (!professionalId || !Array.isArray(serviceIds)) {
      return res.status(400).json({ error: "professionalId and serviceIds[] required" });
    }

    const existing = await db.select().from(professional_services).where(eq(professional_services.professionalId, professionalId));
    for (const row of existing) {
      await db.delete(professional_services).where(eq(professional_services.id, row.id));
    }

    for (const serviceId of serviceIds) {
      await db.insert(professional_services).values({
        id: randomUUID(),
        professionalId,
        serviceId,
      });
    }

    const updated = await db.select().from(professional_services).where(eq(professional_services.professionalId, professionalId));
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ error: "Failed to sync professional services" });
  }
});

// ─── APP SETTINGS ───────────────────────────────────────────
router.get("/settings", async (_req, res) => {
  try {
    const settings = await getAllSettings();
    res.json(settings);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch settings" });
  }
});

router.patch("/settings", requireAuth, async (req, res) => {
  try {
    await upsertSettings(req.body);
    const settings = await getAllSettings();
    res.json(settings);
  } catch (err) {
    res.status(500).json({ error: "Failed to update settings" });
  }
});

// ─── PRODUCTS (STOCK) ──────────────────────────────────────
router.get("/products", async (req, res) => {
  try {
    const data = await db.select().from(products);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch products" });
  }
});

router.post("/products", requireAuth, async (req, res) => {
  try {
    const { name, category, stock, minStock, unit, price, imageUrl, supplierId, supplierName, services: linkedServices } = req.body;
    if (!name || !category || !unit) return res.status(400).json({ error: "Name, category and unit required" });
    const id = randomUUID();

    let resolvedSupplierName = supplierName || null;
    if (supplierId && !resolvedSupplierName) {
      const [s] = await db.select().from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
      if (s) resolvedSupplierName = s.name;
    }

    await db.insert(products).values({
      id, name, category,
      stock: Number(stock || 0),
      minStock: Number(minStock || 0),
      unit,
      price: Number(price || 0),
      imageUrl: imageUrl || null,
      supplierId: supplierId || null,
      supplierName: resolvedSupplierName,
    });

    if (linkedServices && Array.isArray(linkedServices)) {
      for (const link of linkedServices) {
        await db.insert(service_products).values({
          id: randomUUID(),
          serviceId: link.serviceId,
          productId: id,
          amount: Number(link.amount || 1)
        });
      }
    }

    const [created] = await db.select().from(products).where(eq(products.id, id)).limit(1);
    return res.status(201).json(created);
  } catch (err) {
    return res.status(500).json({ error: "Failed to create product" });
  }
});

router.patch("/products/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const { name, category, stock, minStock, unit, price, imageUrl, supplierId, supplierName, services: linkedServices } = req.body;

    let resolvedSupplierName = supplierName;
    if (supplierId && resolvedSupplierName === undefined) {
      const [s] = await db.select().from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
      if (s) resolvedSupplierName = s.name;
    } else if (supplierId === null || supplierId === "") {
      resolvedSupplierName = null;
    }

    await db.update(products).set({
      name, category,
      stock: stock !== undefined ? Number(stock) : undefined,
      minStock: minStock !== undefined ? Number(minStock) : undefined,
      unit,
      price: price !== undefined ? Number(price) : undefined,
      imageUrl: imageUrl !== undefined ? imageUrl : undefined,
      supplierId: supplierId !== undefined ? (supplierId || null) : undefined,
      supplierName: resolvedSupplierName !== undefined ? (resolvedSupplierName || null) : undefined,
    }).where(eq(products.id, id as string));

    if (linkedServices && Array.isArray(linkedServices)) {
      await db.delete(service_products).where(eq(service_products.productId, id));
      for (const link of linkedServices) {
        await db.insert(service_products).values({
          id: randomUUID(),
          serviceId: link.serviceId,
          productId: id,
          amount: Number(link.amount || 1)
        });
      }
    }

    const [updated] = await db.select().from(products).where(eq(products.id, id as string)).limit(1);
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: "Failed to update product" });
  }
});

router.delete("/products/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    await db.delete(products).where(eq(products.id, id as string));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete product" });
  }
});

// ─── SERVICE PRODUCTS (RECIPES) ────────────────────────────
router.get("/service-products", requireAuth, async (req, res) => {
  try {
    const data = await db.select().from(service_products);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch service products" });
  }
});

router.post("/service-products", requireAuth, async (req, res) => {
  try {
    const { serviceId, productId, amount } = req.body;
    if (!serviceId || !productId || amount === undefined) {
      return res.status(400).json({ error: "Missing required fields" });
    }
    const id = randomUUID();
    await db.insert(service_products).values({
      id, serviceId, productId, amount: Number(amount)
    });
    const [created] = await db.select().from(service_products).where(eq(service_products.id, id)).limit(1);
    return res.status(201).json(created);
  } catch (err) {
    return res.status(500).json({ error: "Failed to link product to service" });
  }
});

router.delete("/service-products/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    await db.delete(service_products).where(eq(service_products.id, id as string));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete service product link" });
  }
});

// ─── SUPPLIERS (PROVEEDORES) ──────────────────────────────
router.get("/suppliers", requireAuth, async (req, res) => {
  try {
    const data = await db.select().from(suppliers);
    const sorted = (data || []).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    return res.json(sorted);
  } catch (err) {
    logger.error({ err }, "Error fetching suppliers");
    return res.status(500).json({ error: "Failed to fetch suppliers" });
  }
});

router.post("/suppliers", requireAuth, async (req, res) => {
  try {
    const { name, phone, email, category, contactName, address, paymentMethod, payment_method, notes } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: "El nombre del proveedor es obligatorio" });
    }
    const finalPaymentMethod = (paymentMethod || payment_method || "Efectivo").trim();
    const id = randomUUID();
    await db.insert(suppliers).values({
      id,
      name: name.trim(),
      phone: phone ? phone.trim() : null,
      email: email ? email.trim() : null,
      category: category ? category.trim() : "Insumos",
      contactName: contactName ? contactName.trim() : null,
      address: address ? address.trim() : null,
      paymentMethod: finalPaymentMethod,
      notes: notes ? notes.trim() : null,
      createdAt: new Date(),
    });
    const [created] = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
    return res.status(201).json(created);
  } catch (err) {
    logger.error({ err }, "Error creating supplier");
    return res.status(500).json({ error: "Failed to create supplier" });
  }
});

router.patch("/suppliers/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const { name, phone, email, category, contactName, address, paymentMethod, payment_method, notes } = req.body;
    const finalPaymentMethod = paymentMethod !== undefined ? paymentMethod : payment_method;
    await db.update(suppliers).set({
      name: name !== undefined ? name.trim() : undefined,
      phone: phone !== undefined ? phone.trim() : undefined,
      email: email !== undefined ? email.trim() : undefined,
      category: category !== undefined ? category.trim() : undefined,
      contactName: contactName !== undefined ? contactName.trim() : undefined,
      address: address !== undefined ? (address ? address.trim() : null) : undefined,
      paymentMethod: finalPaymentMethod !== undefined ? (finalPaymentMethod ? finalPaymentMethod.trim() : null) : undefined,
      notes: notes !== undefined ? notes.trim() : undefined,
    }).where(eq(suppliers.id, id));

    const [updated] = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
    return res.json(updated);
  } catch (err) {
    logger.error({ err }, "Error updating supplier");
    return res.status(500).json({ error: "Failed to update supplier" });
  }
});

router.delete("/suppliers/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    await db.delete(suppliers).where(eq(suppliers.id, id));
    return res.json({ success: true });
  } catch (err) {
    logger.error({ err }, "Error deleting supplier");
    return res.status(500).json({ error: "Failed to delete supplier" });
  }
});

// ─── EXPENSES (CAJA - EGRESOS) ─────────────────────────────
router.get("/expenses", requireAuth, async (req, res) => {
  try {
    const data = await db.select().from(expenses);
    const normalized = (data || []).map((e: any) => ({
      ...e,
      paymentMethod: e.paymentMethod || e.payment_method || "Efectivo",
      payment_method: e.paymentMethod || e.payment_method || "Efectivo",
      expenseType: e.expenseType || e.expense_type || "variable",
      expense_type: e.expenseType || e.expense_type || "variable",
      supplierId: e.supplierId || e.supplier_id || null,
      supplierName: e.supplierName || e.supplier_name || null,
    }));
    res.json(normalized);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch expenses" });
  }
});

router.post("/expenses", requireAuth, async (req, res) => {
  try {
    const { concept, amount, category, paymentMethod, payment_method, expenseType, expense_type, date, professionalId, supplierId, supplierName } = req.body;
    if (!concept || amount === undefined || !date) {
      return res.status(400).json({ error: "Missing required fields" });
    }
    const resolvedMethod = paymentMethod || payment_method || "Efectivo";
    const resolvedType = expenseType || expense_type || "variable";
    
    // Resolve supplier name if ID provided but not name
    let resolvedSupplierName = supplierName;
    if (supplierId && !resolvedSupplierName) {
      const [found] = await db.select().from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
      if (found) resolvedSupplierName = found.name;
    }

    const id = randomUUID();
    await db.insert(expenses).values({
      id,
      concept,
      amount: Number(amount),
      category: category || "General",
      paymentMethod: resolvedMethod,
      expenseType: resolvedType,
      date,
      professionalId,
      supplierId: supplierId || null,
      supplierName: resolvedSupplierName || null,
      createdAt: new Date(),
    });
    const [created] = await db.select().from(expenses).where(eq(expenses.id, id)).limit(1);
    const result = created ? {
      ...created,
      paymentMethod: created.paymentMethod || resolvedMethod,
      payment_method: created.paymentMethod || resolvedMethod,
      expenseType: (created as any).expenseType || resolvedType,
      expense_type: (created as any).expenseType || resolvedType,
    } : created;
    return res.status(201).json(result);
  } catch (err) {
    logger.error({ err }, "Error creating expense");
    return res.status(500).json({ error: "Failed to create expense" });
  }
});

router.delete("/expenses/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    await db.delete(expenses).where(eq(expenses.id, id as string));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete expense" });
  }
});

router.put("/expenses/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const { concept, amount, category, paymentMethod, payment_method, expenseType, expense_type, date, professionalId, supplierId, supplierName } = req.body;
    const resolvedMethod = paymentMethod !== undefined ? paymentMethod : (payment_method !== undefined ? payment_method : undefined);
    const resolvedType = expenseType !== undefined ? expenseType : (expense_type !== undefined ? expense_type : undefined);
    
    let resolvedSupplierName = supplierName;
    if (supplierId && !resolvedSupplierName) {
      const [found] = await db.select().from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
      if (found) resolvedSupplierName = found.name;
    }

    await db.update(expenses).set({
      concept: concept !== undefined ? concept : undefined,
      amount: amount !== undefined ? Number(amount) : undefined,
      category: category !== undefined ? category : undefined,
      paymentMethod: resolvedMethod,
      expenseType: resolvedType,
      date: date !== undefined ? date : undefined,
      professionalId: professionalId !== undefined ? professionalId : undefined,
      supplierId: supplierId !== undefined ? (supplierId || null) : undefined,
      supplierName: resolvedSupplierName !== undefined ? (resolvedSupplierName || null) : undefined,
    }).where(eq(expenses.id, id));
    const [updated] = await db.select().from(expenses).where(eq(expenses.id, id)).limit(1);
    const result = updated ? {
      ...updated,
      paymentMethod: updated.paymentMethod || resolvedMethod || "Efectivo",
      payment_method: updated.paymentMethod || resolvedMethod || "Efectivo",
      expenseType: (updated as any).expenseType || resolvedType || "variable",
      expense_type: (updated as any).expenseType || resolvedType || "variable",
    } : updated;
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ error: "Failed to update expense" });
  }
});

router.patch("/expenses/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const { concept, amount, category, paymentMethod, payment_method, expenseType, expense_type, date, professionalId, supplierId, supplierName } = req.body;
    const resolvedMethod = paymentMethod !== undefined ? paymentMethod : (payment_method !== undefined ? payment_method : undefined);
    const resolvedType = expenseType !== undefined ? expenseType : (expense_type !== undefined ? expense_type : undefined);
    
    let resolvedSupplierName = supplierName;
    if (supplierId && !resolvedSupplierName) {
      const [found] = await db.select().from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
      if (found) resolvedSupplierName = found.name;
    }

    await db.update(expenses).set({
      concept: concept !== undefined ? concept : undefined,
      amount: amount !== undefined ? Number(amount) : undefined,
      category: category !== undefined ? category : undefined,
      paymentMethod: resolvedMethod,
      expenseType: resolvedType,
      date: date !== undefined ? date : undefined,
      professionalId: professionalId !== undefined ? professionalId : undefined,
      supplierId: supplierId !== undefined ? (supplierId || null) : undefined,
      supplierName: resolvedSupplierName !== undefined ? (resolvedSupplierName || null) : undefined,
    }).where(eq(expenses.id, id));
    const [updated] = await db.select().from(expenses).where(eq(expenses.id, id)).limit(1);
    const result = updated ? {
      ...updated,
      paymentMethod: updated.paymentMethod || resolvedMethod || "Efectivo",
      payment_method: updated.paymentMethod || resolvedMethod || "Efectivo",
      expenseType: (updated as any).expenseType || resolvedType || "variable",
      expense_type: (updated as any).expenseType || resolvedType || "variable",
    } : updated;
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ error: "Failed to update expense" });
  }
});

// ─── CONSUMED SUPPLIES (Stock Utilizado / Insumos agotados) ───────────────
router.get("/consumed-supplies", requireAuth, async (_req, res) => {
  try {
    const data = await db.select().from(consumed_supplies);
    const sorted = (data || []).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    res.json(sorted);
  } catch (err) {
    logger.error({ err }, "Error fetching consumed supplies");
    res.status(500).json({ error: "Failed to fetch consumed supplies" });
  }
});

router.post("/consumed-supplies", requireAuth, async (req, res) => {
  try {
    const { productId, productName, category, supplierName, quantity, unit, cost, date, notes } = req.body;
    if (!productId || !productName || !date) {
      return res.status(400).json({ error: "Missing required fields" });
    }
    const id = randomUUID();
    const qty = Number(quantity) || 1;

    await db.insert(consumed_supplies).values({
      id,
      productId,
      productName,
      category: category || "Insumos",
      supplierName: supplierName || null,
      quantity: qty,
      unit: unit || "unidad",
      cost: Number(cost) || 0,
      date,
      notes: notes || null,
      createdAt: new Date(),
    });

    // Also decrement stock if product exists
    try {
      const [prod] = await db.select().from(products).where(eq(products.id, productId)).limit(1);
      if (prod) {
        const newStock = Math.max(0, (prod.stock || 0) - qty);
        await db.update(products).set({ stock: newStock }).where(eq(products.id, productId));
      }
    } catch (e) {
      logger.warn({ err: e }, "Failed to decrement product stock for consumed supply");
    }

    const [created] = await db.select().from(consumed_supplies).where(eq(consumed_supplies.id, id)).limit(1);
    return res.status(201).json(created);
  } catch (err) {
    logger.error({ err }, "Error creating consumed supply record");
    return res.status(500).json({ error: "Failed to record consumed supply" });
  }
});

router.delete("/consumed-supplies/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const [item] = await db.select().from(consumed_supplies).where(eq(consumed_supplies.id, id)).limit(1);
    if (item) {
      // Restore product stock
      try {
        const [prod] = await db.select().from(products).where(eq(products.id, item.productId)).limit(1);
        if (prod) {
          await db.update(products).set({ stock: (prod.stock || 0) + item.quantity }).where(eq(products.id, item.productId));
        }
      } catch (e) {}
      await db.delete(consumed_supplies).where(eq(consumed_supplies.id, id));
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete consumed supply record" });
  }
});

// ─── PRESUPUESTOS / CRM (Gestor de Consultas) ─────────────────────────────
router.get("/presupuestos", requireAuth, async (_req, res) => {
  try {
    // 1. Sincronizar automáticamente turnos confirmados por el bot que aún no estén en presupuestos
    try {
      const botAppointments = await db.select().from(appointments);
      const existingQuotes = await db.select().from(presupuestos);
      const existingKeys = new Set(existingQuotes.map(q => `${q.clientPhone}_${q.date}`));

      const allClients = await db.select().from(clients);
      const clientMap = new Map(allClients.map(c => [c.id, c]));

      const allServices = await db.select().from(services);
      const serviceMap = new Map(allServices.map(s => [s.id, s]));

      for (const app of botAppointments) {
        if (app.notes && (app.notes.includes("WhatsApp Bot") || app.notes.includes("Bot"))) {
          const client = clientMap.get(app.clientId);
          const srv = serviceMap.get(app.serviceId);
          const phone = client?.phone ? client.phone.replace(/\D/g, "") : "";
          const key = `${phone}_${app.date}`;

          if (phone && !existingKeys.has(key)) {
            const id = randomUUID();
            await db.insert(presupuestos).values({
              id,
              clientName: client?.name || "Cliente WhatsApp",
              clientPhone: phone,
              serviceDetails: srv?.name || "Servicio",
              estimatedTotal: app.price || 0,
              status: "agendado",
              channel: "WhatsApp Asistente (Bot)",
              date: app.date,
              notes: `Turno agendado automáticamente vía WhatsApp Bot (${app.time}hs)`,
              createdAt: app.createdAt || new Date(),
            });
            existingKeys.add(key);
          }
        }
      }
    } catch (syncErr) {
      logger.warn({ syncErr }, "Warning auto-syncing bot appointments to CRM");
    }

    const data = await db.select().from(presupuestos);
    const now = Date.now();

    // Auto-marcar como No Concretado (cancelado) tras 24hs sin respuesta
    for (const p of data) {
      if (p.status === "enviado" || p.status === "nuevo") {
        const createdMs = p.createdAt ? new Date(p.createdAt).getTime() : 0;
        if (createdMs && (now - createdMs) >= 24 * 60 * 60 * 1000) {
          const timestampStr = new Date().toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
          const updatedNotes = (p.notes ? p.notes + "\n" : "") + `[Cancelado automáticamente tras 24 hs sin respuesta el ${timestampStr}]`;
          p.status = "rechazado";
          p.notes = updatedNotes;
          p.followupSent = 1;
          await db.update(presupuestos).set({
            status: "rechazado",
            notes: updatedNotes,
            followupSent: 1,
          } as any).where(eq(presupuestos.id, p.id)).catch(() => {});
        }
      }
    }

    const mapped = (data || []).map(p => ({
      ...p,
      serviceName: p.serviceDetails || "Servicio",
      amount: p.estimatedTotal || 0,
      deposit: 0,
    })).sort((a, b) => (b.date || "").localeCompare(a.date || ""));

    res.json(mapped);
  } catch (err) {
    logger.error({ err }, "Error fetching presupuestos");
    res.status(500).json({ error: "Failed to fetch presupuestos" });
  }
});

router.post("/presupuestos", requireAuth, async (req, res) => {
  try {
    const { clientName, clientPhone, serviceDetails, serviceName, estimatedTotal, amount, status, channel, notes, date, deposit } = req.body;
    if (!clientName || !clientPhone) {
      return res.status(400).json({ error: "Client name and phone are required" });
    }
    const id = randomUUID();
    const today = new Date().toISOString().split("T")[0];
    const details = (serviceDetails || serviceName || "Consulta general").trim();
    const total = Number(estimatedTotal !== undefined ? estimatedTotal : amount) || 0;

    await db.insert(presupuestos).values({
      id,
      clientName: clientName.trim(),
      clientPhone: clientPhone.trim(),
      serviceDetails: details,
      estimatedTotal: total,
      status: status || "nuevo",
      channel: channel || "WhatsApp Empresa (Manual)",
      notes: notes || null,
      date: date || today,
      createdAt: new Date(),
    });

    const [created] = await db.select().from(presupuestos).where(eq(presupuestos.id, id)).limit(1);
    return res.status(201).json({
      ...created,
      serviceName: created.serviceDetails,
      amount: created.estimatedTotal,
      deposit: Number(deposit || 0),
    });
  } catch (err) {
    logger.error({ err }, "Error creating presupuesto");
    return res.status(500).json({ error: "Failed to create presupuesto" });
  }
});

router.patch("/presupuestos/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const { clientName, clientPhone, serviceDetails, serviceName, estimatedTotal, amount, status, channel, notes, date, deposit } = req.body;
    
    const details = serviceDetails !== undefined ? serviceDetails : serviceName;
    const total = estimatedTotal !== undefined ? Number(estimatedTotal) : (amount !== undefined ? Number(amount) : undefined);

    await db.update(presupuestos).set({
      clientName: clientName !== undefined ? clientName.trim() : undefined,
      clientPhone: clientPhone !== undefined ? clientPhone.trim() : undefined,
      serviceDetails: details !== undefined ? details.trim() : undefined,
      estimatedTotal: total !== undefined ? total : undefined,
      status: status !== undefined ? status : undefined,
      channel: channel !== undefined ? channel : undefined,
      notes: notes !== undefined ? notes : undefined,
      date: date !== undefined ? date : undefined,
    }).where(eq(presupuestos.id, id));

    const [updated] = await db.select().from(presupuestos).where(eq(presupuestos.id, id)).limit(1);
    return res.json({
      ...updated,
      serviceName: updated.serviceDetails,
      amount: updated.estimatedTotal,
      deposit: Number(deposit || 0),
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to update presupuesto" });
  }
});

router.delete("/presupuestos/:id", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    await db.delete(presupuestos).where(eq(presupuestos.id, id));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete presupuesto" });
  }
});

router.post("/presupuestos/:id/followup", requireAuth, async (req, res) => {
  try {
    const { id } = req.params as { id: string };
    const [item] = await db.select().from(presupuestos).where(eq(presupuestos.id, id)).limit(1);
    if (!item) {
      return res.status(404).json({ error: "Presupuesto no encontrado" });
    }

    const clientFirstName = (item.clientName || "").split(" ")[0].trim();
    const serviceText = item.serviceDetails || "nuestros servicios";
    const msg =
      `¡Hola ${clientFirstName || ""}! 😊✨\n\n` +
      `Te escribimos de *Estudio Joha Molinero* para consultarte si te gustaría coordinar tu turno para *${serviceText}*.\n\n` +
      `Tenemos lugares disponibles para estos días con nuestras profesionales 💅\n\n` +
      `Respondé *SÍ* y te paso los horarios libres, o avisanos si tenés alguna duda sobre el servicio. ¡Te esperamos! 💜`;

    const cleanPhone = item.clientPhone.replace(/\D/g, "");
    const whatsappUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`;

    const sent = await cloudSendText(item.clientPhone, msg);

    const timestampStr = new Date().toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
    const methodTag = sent ? "vía Asistente Bot" : "vía WhatsApp directo";
    const updatedNotes = (item.notes ? item.notes + "\n" : "") + `[⚡ Seguimiento ARM enviado (${methodTag}) el ${timestampStr}]`;

    await db.update(presupuestos).set({
      followupSent: 1,
      followupSentAt: new Date().toISOString(),
      notes: updatedNotes,
    } as any).where(eq(presupuestos.id, id));

    const [updated] = await db.select().from(presupuestos).where(eq(presupuestos.id, id)).limit(1);
    return res.json({
      success: true,
      sentViaApi: sent,
      whatsappUrl,
      item: {
        ...updated,
        serviceName: updated.serviceDetails,
        amount: updated.estimatedTotal,
      },
    });
  } catch (err) {
    logger.error({ err }, "Error sending manual ARM follow-up");
    return res.status(500).json({ error: "Error al enviar seguimiento comercial" });
  }
});

router.post("/purge-test-data", requireAuth, async (_req, res) => {
  try {
    await db.delete(appointments);
    await db.delete(clients);
    await db.delete(expenses);
    await db.delete(vouchers);
    await db.delete(blocked_dates);
    logger.info("Purged all test data (appointments, clients, expenses, vouchers, blocked_dates)");
    return res.json({ success: true, message: "Todas las pruebas fueron eliminadas. Sistema limpio." });
  } catch (err) {
    logger.error({ err }, "Failed to purge test data");
    return res.status(500).json({ error: "Failed to purge test data" });
  }
});

export default router;
